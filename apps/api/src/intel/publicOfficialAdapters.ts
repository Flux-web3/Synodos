import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  entryLabel,
  eventEnvelopeSchema,
  FeedInvalidError,
  FeedUnavailableError,
  type FeedSummary,
  type FundamentalEventAdapter,
  type UnreadableEntry,
} from './eventIngestion';
import type { SourceObservationInput } from './fundamentalEvents';

const BLS_SOURCE = 'bls-release-calendar';
const FED_SOURCE = 'fed-board-monetary-policy';
const USGS_SOURCE = 'usgs-significant-earthquakes';

export const PUBLIC_OFFICIAL_FEEDS = {
  blsCalendar: 'https://www.bls.gov/schedule/news_release/bls.ics',
  federalReserveMonetaryPolicy: 'https://www.federalreserve.gov/feeds/press_monetary.xml',
  usgsSignificantEarthquakes:
    'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant_day.geojson',
} as const;

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeHttpsUrl(value: unknown, allowedDomain: string): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      !(url.hostname === allowedDomain || url.hostname.endsWith('.' + allowedDomain))
    )
      return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function fetchBounded(
  fetchImpl: FetchLike,
  url: string,
  signal: AbortSignal,
  maxBytes: number,
  timeoutMs: number,
): Promise<string> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  const unavailable = (err: unknown) => {
    if (signal.aborted) return err; // the worker lost or gave up the job: not the fault of the source
    if ((err as Error)?.name === 'TimeoutError')
      return new FeedUnavailableError(`Official source did not answer within ${timeoutMs} ms.`);
    const code = ((err as Error)?.cause as { code?: unknown } | undefined)?.code;
    return new FeedUnavailableError(
      `Official source could not be reached${typeof code === 'string' && /^[A-Z_]{3,40}$/u.test(code) ? ` (${code})` : ''}.`,
    );
  };
  const response = await fetchImpl(url, {
    method: 'GET',
    redirect: 'error',
    headers: {
      accept:
        'application/geo+json, application/json, application/rss+xml, text/calendar, application/xml, text/xml',
      'user-agent': 'SYNODOS-Fundamental-Scanner/0.1',
    },
    signal: requestSignal,
  }).catch((err: unknown) => {
    throw unavailable(err);
  });
  if (!response.ok)
    throw new FeedUnavailableError('Official source responded with HTTP ' + response.status + '.');
  const length = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > maxBytes)
    throw new FeedInvalidError('Official source response exceeds the configured size limit.');
  const body = await response.text().catch((err: unknown) => {
    throw unavailable(err);
  });
  if (new TextEncoder().encode(body).byteLength > maxBytes)
    throw new FeedInvalidError('Official source response exceeds the configured size limit.');
  return body;
}

function parseOffsetCursor(cursor: string | null, itemCount: number): number {
  if (cursor === null) return 0;
  if (!/^\d{1,8}$/u.test(cursor)) throw new Error('Official source pagination cursor is invalid.');
  const offset = Number(cursor);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > itemCount)
    throw new Error('Official source pagination cursor is out of range.');
  return offset;
}

function page(items: unknown[], cursor: string | null, limit: number) {
  const offset = parseOffsetCursor(cursor, items.length);
  return {
    items: items.slice(offset, offset + limit),
    nextCursor: offset + limit < items.length ? String(offset + limit) : null,
  };
}

function stableHash(input: unknown): string {
  return sha256(JSON.stringify(input) ?? 'null');
}

function cleanIcsText(value: string): string {
  return value
    .replace(/\\n/giu, '\n')
    .replace(/\\,/gu, ',')
    .replace(/\\;/gu, ';')
    .replace(/\\\\/gu, '\\');
}

function isTimeZone(name: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat('en-US', { timeZone: name }));
  } catch {
    return false;
  }
}

/** Convert iCalendar local wall time in the supplied TZID (BLS calendar uses Eastern time) to UTC. */
function parseIcsInstant(
  raw: string,
  timezone: string,
): { at: string; precision: 'EXACT' | 'DATE' } | null {
  /** 31 February or 25 o'clock would otherwise become another, wrong day without a word. */
  const exists = (ms: number, ...parts: number[]) => {
    const d = new Date(ms);
    return [
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      d.getUTCDate(),
      d.getUTCHours(),
      d.getUTCMinutes(),
    ].every((v, i) => v === (parts[i] ?? 0));
  };
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/u.exec(raw);
  if (dateOnly) {
    const date = new Date(
      Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])),
    );
    if (!exists(date.getTime(), ...dateOnly.slice(1).map(Number))) return null;
    return { at: date.toISOString(), precision: 'DATE' };
  }
  const dt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/u.exec(raw);
  if (!dt) return null;
  const y = Number(dt[1]);
  const mo = Number(dt[2]);
  const d = Number(dt[3]);
  const h = Number(dt[4]);
  const mi = Number(dt[5]);
  const sec = Number(dt[6] ?? '00');
  if (sec > 60 || !exists(Date.UTC(y, mo - 1, d, h, mi), y, mo, d, h, mi)) return null;
  if (dt[7])
    return { at: new Date(Date.UTC(y, mo - 1, d, h, mi, sec)).toISOString(), precision: 'EXACT' };
  if (!isTimeZone(timezone || 'America/New_York')) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone || 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(Date.UTC(y, mo - 1, d, h, mi, sec)));
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const represented = Date.UTC(
    read('year'),
    read('month') - 1,
    read('day'),
    read('hour'),
    read('minute'),
    read('second'),
  );
  const wanted = Date.UTC(y, mo - 1, d, h, mi, sec);
  return { at: new Date(wanted + (wanted - represented)).toISOString(), precision: 'EXACT' };
}

function parseIcsProperties(block: string): Map<string, { params: string; value: string }> {
  const unfolded = block.replace(/\r?\n[ \t]/gu, '');
  const map = new Map<string, { params: string; value: string }>();
  for (const line of unfolded.split(/\r?\n/u)) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const left = line.slice(0, colon);
    const sep = left.indexOf(';');
    const name = (sep < 0 ? left : left.slice(0, sep)).toUpperCase();
    const params = sep < 0 ? '' : left.slice(sep + 1);
    map.set(name, { params, value: line.slice(colon + 1) });
  }
  return map;
}

export interface FeedReading extends FeedSummary {
  items: unknown[];
}

type Envelope = { observation: SourceObservationInput };

/** The ID of an entry in at most 240 characters. A longer one keeps its start and a hash of the whole. */
const entryId = (id: string): string =>
  id.length <= 240 ? id : `${id.slice(0, 175)}:${sha256(id)}`;

/** Reads a feed entry by entry. One that cannot be read is named and left out; the others are kept. */
function readFeed(
  name: string,
  complete: boolean,
  entries: readonly unknown[],
  now: Date,
  read: (entry: never) => {
    id?: string | null;
    envelope?: unknown;
    reason?: UnreadableEntry['reason'];
  },
): FeedReading {
  // As an empty result it would look like a source without news, and nobody would notice that it is lost.
  if (!complete) throw new FeedInvalidError(`${name} answer is not a complete feed.`);
  const items: Envelope[] = [];
  const sample: UnreadableEntry[] = [];
  entries.forEach((entry, index) => {
    const r = read(entry as never);
    let reason = r.reason;
    if (!reason) {
      // Here, not when it is stored: there one bad entry would stop the whole scan.
      const parsed = eventEnvelopeSchema.safeParse(r.envelope);
      if (!parsed.success) reason = 'INVALID_FIELD';
      else {
        const { publishedAt, sourceUpdatedAt } = parsed.data.observation;
        if ([publishedAt, sourceUpdatedAt].some((at) => at && Date.parse(at) > now.getTime()))
          reason = 'FUTURE_DATE';
      }
    }
    if (!reason) items.push(r.envelope as Envelope);
    else if (sample.length < 20)
      sample.push({ entry: entryLabel(`entry ${index + 1}`, r.id), reason });
  });
  if (entries.length > 0 && items.length === 0)
    throw new FeedInvalidError(
      `${name} feed has entries, but none can be read (first: ${sample[0]!.reason}).`,
    );
  const contents = new Map<string, Set<string>>();
  for (const { observation: o } of items)
    contents.set(
      o.sourceEventId,
      (contents.get(o.sourceEventId) ?? new Set()).add(o.contentSha256),
    );
  return {
    items: items.map((item) =>
      contents.get(item.observation.sourceEventId)!.size > 1
        ? { ...item, sharedEntryId: true }
        : item,
    ),
    entries: entries.length,
    unreadable: entries.length - items.length,
    sample,
  };
}

export function readBlsCalendar(body: string, now: Date): FeedReading {
  if (body.length > 2_000_000 || /<!DOCTYPE|<!ENTITY/iu.test(body))
    throw new FeedInvalidError('BLS calendar payload is invalid or too large.');
  const normalized = body.replace(/\r?\n[ \t]/gu, '');
  // Cut before each entry, so one that never ends cannot swallow the one after it.
  const blocks = normalized.split(/(?=^BEGIN:VEVENT\b)/imu).slice(1);
  const complete = /^\s*BEGIN:VCALENDAR\b[\s\S]*END:VCALENDAR\b/iu.test(body);
  return readFeed('BLS calendar', complete, blocks, now, (raw: string) => {
    const end = raw.search(/^END:VEVENT\b/imu);
    const fields = parseIcsProperties(end < 0 ? raw : raw.slice(0, end));
    const summary = fields.get('SUMMARY')?.value;
    const uid = fields.get('UID')?.value;
    const start = fields.get('DTSTART');
    if (end < 0) return { id: uid, reason: 'INCOMPLETE_ENTRY' };
    if (!uid) return { reason: 'MISSING_ID' };
    if (!summary) return { id: uid, reason: 'MISSING_TITLE' };
    if (!start) return { id: uid, reason: 'MISSING_DATE' };
    const tz =
      /(?:^|;)TZID=([^;]+)/iu.exec(start.params)?.[1]?.replace(/^"|"$/gu, '') ?? 'America/New_York';
    const scheduled = parseIcsInstant(start.value, tz);
    if (!scheduled) return { id: uid, reason: 'INVALID_DATE' };
    const url =
      safeHttpsUrl(fields.get('URL')?.value, 'bls.gov') ?? PUBLIC_OFFICIAL_FEEDS.blsCalendar;
    const sourceUpdatedRaw = fields.get('LAST-MODIFIED')?.value ?? fields.get('DTSTAMP')?.value;
    const sourceUpdated = sourceUpdatedRaw
      ? (parseIcsInstant(sourceUpdatedRaw, 'UTC')?.at ?? null)
      : null;
    const cancelled = fields.get('STATUS')?.value.toUpperCase() === 'CANCELLED';
    const title = cleanIcsText(summary);
    const sourceEventId = entryId(uid);
    const hashInput = {
      uid,
      title,
      scheduledAt: scheduled.at,
      status: cancelled ? 'RETRACTED' : 'SCHEDULED',
      url,
    };
    const observation: SourceObservationInput = {
      sourceId: BLS_SOURCE,
      sourceEventId,
      canonicalUrl: url,
      publisher: 'U.S. Bureau of Labor Statistics',
      headline: title,
      contentSha256: stableHash(hashInput),
      language: 'en',
      observedCategory: 'MACRO',
      publishedAt: null,
      eventOccurredAt: scheduled.at,
      sourceUpdatedAt: sourceUpdated,
      firstSeenAt: now.toISOString(),
      dataClass: 'PUBLIC_EXTERNAL',
    };
    const envelope = {
      observation,
      event: {
        category: 'MACRO',
        status: cancelled ? 'RETRACTED' : 'SCHEDULED',
        severity: 'UNKNOWN',
        title,
        summary: null,
        eventOccurredAt: scheduled.at,
        timePrecision: scheduled.precision,
        facts: [
          { factType: 'SCHEDULED_RELEASE', subject: 'BLS release calendar', valueText: title },
        ],
        geographies: ['United States'],
        assetIdsForFingerprint: [],
      },
    };
    return { id: uid, envelope };
  });
}

export const parseBlsCalendarEvents = (body: string, now: Date): unknown[] =>
  readBlsCalendar(body, now).items;

function decodeXml(value: string): string {
  const noCdata = value.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/u, '$1');
  return noCdata
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/giu, (_match, entity: string) => {
      const key = entity.toLowerCase();
      if (key === 'amp') return '&';
      if (key === 'lt') return '<';
      if (key === 'gt') return '>';
      if (key === 'quot') return '"';
      if (key === 'apos') return "'";
      const code = key.startsWith('#x')
        ? Number.parseInt(key.slice(2), 16)
        : Number.parseInt(key.slice(1), 10);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .trim();
}

function xmlTag(item: string, tag: 'title' | 'link' | 'guid' | 'pubDate'): string | null {
  const match = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '\\s*>', 'iu').exec(item);
  return match ? decodeXml(match[1]!) : null;
}

export function readFederalReserveRss(body: string, now: Date): FeedReading {
  if (body.length > 2_000_000 || /<!DOCTYPE|<!ENTITY/iu.test(body))
    throw new FeedInvalidError('Federal Reserve RSS payload is invalid or too large.');
  const entries = body.split(/(?=<item\b)/iu).slice(1);
  const complete = /<rss\b[\s\S]*<\/rss\s*>/iu.test(body);
  return readFeed('Federal Reserve RSS', complete, entries, now, (raw: string) => {
    const end = raw.search(/<\/item\s*>/iu);
    const item = end < 0 ? raw : raw.slice(0, end);
    const title = xmlTag(item, 'title');
    const link = xmlTag(item, 'link');
    const url = safeHttpsUrl(link, 'federalreserve.gov');
    const guid = xmlTag(item, 'guid') || url;
    const pubDate = xmlTag(item, 'pubDate');
    const published = pubDate ? new Date(pubDate) : null;
    const id = guid ?? link;
    if (end < 0) return { id, reason: 'INCOMPLETE_ENTRY' };
    if (!title) return { id, reason: 'MISSING_TITLE' };
    if (!url || !guid) return { id, reason: 'INVALID_LINK' };
    if (!published) return { id, reason: 'MISSING_DATE' };
    if (!Number.isFinite(published.getTime())) return { id, reason: 'INVALID_DATE' };
    const publishedAt = published.toISOString();
    const sourceEventId = entryId(guid);
    const observation: SourceObservationInput = {
      sourceId: FED_SOURCE,
      sourceEventId,
      canonicalUrl: url,
      publisher: 'Board of Governors of the Federal Reserve System',
      headline: title,
      contentSha256: stableHash({ title, url, guid, publishedAt }),
      language: 'en',
      observedCategory: 'MACRO',
      publishedAt,
      eventOccurredAt: publishedAt,
      sourceUpdatedAt: null,
      firstSeenAt: now.toISOString(),
      dataClass: 'PUBLIC_EXTERNAL',
    };
    const envelope = {
      observation,
      event: {
        category: 'MACRO',
        status: 'CORROBORATED',
        severity: 'UNKNOWN',
        title,
        summary: null,
        eventOccurredAt: publishedAt,
        timePrecision: 'EXACT',
        facts: [
          {
            factType: 'OFFICIAL_MACRO_ANNOUNCEMENT',
            subject: 'Federal Reserve Board',
            valueText: title,
          },
        ],
        geographies: ['United States'],
        assetIdsForFingerprint: [],
      },
    };
    return { id, envelope };
  });
}

export const parseFederalReserveMonetaryRss = (body: string, now: Date): unknown[] =>
  readFederalReserveRss(body, now).items;

const usgsFeatureSchema = z
  .object({
    id: z.string().min(1).max(120),
    properties: z
      .object({
        mag: z.number().nullable().optional(),
        place: z.string().nullable().optional(),
        time: z.number().int().positive(),
        updated: z.number().int().positive(),
        url: z.string().url(),
        title: z.string().min(1).max(500),
        alert: z.string().nullable().optional(),
        status: z.string().nullable().optional(),
        tsunami: z.number().nullable().optional(),
        sig: z.number().nullable().optional(),
        felt: z.number().nullable().optional(),
      })
      .passthrough(),
    geometry: z.object({ coordinates: z.array(z.number()).min(3).max(3) }).passthrough(),
  })
  .passthrough();

export function readUsgsEarthquakes(body: string, now: Date): FeedReading {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new FeedInvalidError('USGS answer is not JSON.');
  }
  const parsed = z
    .object({
      type: z.literal('FeatureCollection'),
      features: z.array(z.unknown()).max(10_000),
    })
    .passthrough()
    .safeParse(json);
  if (!parsed.success) throw new FeedInvalidError('USGS answer is not a list of earthquakes.');
  return readFeed('USGS', true, parsed.data.features, now, (raw: unknown) => {
    const valid = usgsFeatureSchema.safeParse(raw);
    if (!valid.success) {
      const id = (raw as { id?: unknown } | null)?.id;
      return { id: typeof id === 'string' ? id : null, reason: 'INVALID_FIELD' };
    }
    const feature = valid.data;
    const p = feature.properties;
    const url = safeHttpsUrl(p.url, 'usgs.gov');
    if (!url) return { id: feature.id, reason: 'INVALID_LINK' };
    const longitude = feature.geometry.coordinates[0]!;
    const latitude = feature.geometry.coordinates[1]!;
    const depthKm = feature.geometry.coordinates[2]!;
    const observation: SourceObservationInput = {
      sourceId: USGS_SOURCE,
      sourceEventId: feature.id,
      canonicalUrl: url,
      publisher: 'U.S. Geological Survey',
      headline: p.title,
      contentSha256: stableHash(feature),
      language: 'en',
      observedCategory: 'NATURAL_HAZARD',
      publishedAt: null,
      eventOccurredAt: new Date(p.time).toISOString(),
      sourceUpdatedAt: new Date(p.updated).toISOString(),
      firstSeenAt: now.toISOString(),
      dataClass: 'PUBLIC_EXTERNAL',
    };
    const facts = [
      ...(p.mag === undefined || p.mag === null
        ? []
        : [{ factType: 'MAGNITUDE', subject: 'Earthquake', valueText: String(p.mag) }]),
      ...(p.place ? [{ factType: 'LOCATION', subject: 'Earthquake', valueText: p.place }] : []),
      ...(p.alert ? [{ factType: 'USGS_ALERT_LEVEL', subject: 'USGS', valueText: p.alert }] : []),
      ...(p.sig === undefined || p.sig === null
        ? []
        : [{ factType: 'SIGNIFICANCE', subject: 'USGS', valueText: String(p.sig) }]),
      ...(p.tsunami === undefined || p.tsunami === null
        ? []
        : [{ factType: 'TSUNAMI_FLAG', subject: 'USGS', valueText: String(p.tsunami) }]),
      ...(p.felt === undefined || p.felt === null
        ? []
        : [{ factType: 'FELT_REPORT_COUNT', subject: 'USGS', valueText: String(p.felt) }]),
      { factType: 'LONGITUDE', subject: 'Epicentre', valueText: String(longitude) },
      { factType: 'LATITUDE', subject: 'Epicentre', valueText: String(latitude) },
      { factType: 'DEPTH_KM', subject: 'Epicentre', valueText: String(depthKm) },
    ];
    const envelope = {
      observation,
      event: {
        category: 'NATURAL_HAZARD',
        status: p.status?.toLowerCase() === 'reviewed' ? 'CORROBORATED' : 'REPORTED_UNCONFIRMED',
        severity: 'UNKNOWN',
        title: p.title,
        summary: null,
        eventOccurredAt: observation.eventOccurredAt,
        timePrecision: 'EXACT',
        facts,
        geographies: p.place ? [p.place] : [],
        assetIdsForFingerprint: [],
      },
    };
    return { id: feature.id, envelope };
  });
}

export const parseUsgsSignificantEarthquakes = (body: string, now: Date): unknown[] =>
  readUsgsEarthquakes(body, now).items;

async function sourceBatch(
  fetchImpl: FetchLike,
  url: string,
  cursor: string | null,
  limit: number,
  signal: AbortSignal,
  maxBytes: number,
  read: (body: string, now: Date) => FeedReading,
  now: Date,
  timeoutMs: number,
) {
  const body = await fetchBounded(fetchImpl, url, signal, maxBytes, timeoutMs);
  const { items, ...feed } = read(body, now);
  return { ...page(items, cursor, limit), feed };
}

/** Public-information adapters. The durable handler checks owner-enabled source + rights before fetch. */
export function createPublicOfficialFundamentalAdapters(
  options: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): FundamentalEventAdapter[] {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  return [
    {
      sourceId: BLS_SOURCE,
      mode: 'PUBLIC_EXTERNAL',
      pollIntervalMs: 6 * 60 * 60 * 1000,
      async fetchBatch({ cursor, limit, now, signal }) {
        return sourceBatch(
          fetchImpl,
          PUBLIC_OFFICIAL_FEEDS.blsCalendar,
          cursor,
          limit,
          signal,
          2_000_000,
          readBlsCalendar,
          now,
          timeoutMs,
        );
      },
    },
    {
      sourceId: FED_SOURCE,
      mode: 'PUBLIC_EXTERNAL',
      pollIntervalMs: 15 * 60 * 1000,
      async fetchBatch({ cursor, limit, now, signal }) {
        return sourceBatch(
          fetchImpl,
          PUBLIC_OFFICIAL_FEEDS.federalReserveMonetaryPolicy,
          cursor,
          limit,
          signal,
          2_000_000,
          readFederalReserveRss,
          now,
          timeoutMs,
        );
      },
    },
    {
      sourceId: USGS_SOURCE,
      mode: 'PUBLIC_EXTERNAL',
      pollIntervalMs: 5 * 60 * 1000,
      async fetchBatch({ cursor, limit, now, signal }) {
        return sourceBatch(
          fetchImpl,
          PUBLIC_OFFICIAL_FEEDS.usgsSignificantEarthquakes,
          cursor,
          limit,
          signal,
          4_000_000,
          readUsgsEarthquakes,
          now,
          timeoutMs,
        );
      },
    },
  ];
}
