import { describe, expect, it } from 'vitest';
import { FeedInvalidError, FeedUnavailableError } from '../src/intel/eventIngestion';
import {
  createPublicOfficialFundamentalAdapters,
  readBlsCalendar,
  readFederalReserveRss,
  readUsgsEarthquakes,
} from '../src/intel/publicOfficialAdapters';
import { BLS, FED, feed, fedFeed, USGS } from './fixtures/official-feeds';

/** What the readers of the official feeds keep, what they leave out, and what they say about it. */
const NOW = new Date('2026-12-01T00:00:00Z');
const headlines = (r: { items: unknown[] }) =>
  r.items.map((i) => (i as { observation: { headline: string } }).observation.headline);

const item = (o: Record<string, string | null> = {}) => {
  const f: Record<string, string | null> = {
    title: 'Good',
    link: 'https://www.federalreserve.gov/a.htm',
    guid: 'g-1',
    pubDate: 'Fri, 20 Nov 2026 10:00:00 GMT',
    ...o,
  };
  return `<item>${Object.entries(f)
    .map(([k, v]) => (v === null ? '' : `<${k}>${v}</${k}>`))
    .join('')}</item>`;
};
const rss = (...items: string[]) =>
  fedFeed('Kept').replace('</channel>', `${items.join('')}</channel>`);
const vevent = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const ics = (...events: string[]) =>
  feed(BLS, 'kept').replace('END:VCALENDAR', `${events.join('\r\n')}\r\nEND:VCALENDAR`);

describe('reading official feeds', () => {
  it.each([
    ['no title', item({ title: null }), 'entry 2: g-1', 'MISSING_TITLE'],
    ['empty title', item({ title: '  ' }), 'entry 2: g-1', 'MISSING_TITLE'],
    ['no link', item({ link: null }), 'entry 2: g-1', 'INVALID_LINK'],
    ['foreign link', item({ link: 'https://evil.example/x' }), 'entry 2: g-1', 'INVALID_LINK'],
    ['no date', item({ pubDate: null }), 'entry 2: g-1', 'MISSING_DATE'],
    ['a date that is none', item({ pubDate: 'soon' }), 'entry 2: g-1', 'INVALID_DATE'],
    [
      'a date to come',
      item({ pubDate: 'Fri, 20 Nov 2027 10:00:00 GMT' }),
      'entry 2: g-1',
      'FUTURE_DATE',
    ],
    [
      'a title too long to store',
      item({ title: 'x'.repeat(501) }),
      'entry 2: g-1',
      'INVALID_FIELD',
    ],
    ['no end', item().replace('</item>', ''), 'entry 2: g-1', 'INCOMPLETE_ENTRY'],
  ])(
    'Federal Reserve: an entry with %s is named, the others are kept',
    (_n, bad, entry, reason) => {
      const r = readFederalReserveRss(rss(bad, item({ title: 'After it', guid: 'g-2' })), NOW);
      expect(headlines(r)).toEqual(['Kept', 'After it']);
      expect(r).toMatchObject({ entries: 3, unreadable: 1, sample: [{ entry, reason }] });
    },
  );

  it.each([
    ['no UID', vevent('SUMMARY:x', 'DTSTART:20270101'), 'entry 2', 'MISSING_ID'],
    ['no title', vevent('UID:u1', 'DTSTART:20270101'), 'entry 2: u1', 'MISSING_TITLE'],
    ['no date', vevent('UID:u1', 'SUMMARY:x'), 'entry 2: u1', 'MISSING_DATE'],
    [
      'a date that is none',
      vevent('UID:u1', 'SUMMARY:x', 'DTSTART:tomorrow'),
      'entry 2: u1',
      'INVALID_DATE',
    ],
    [
      '30 February',
      vevent('UID:u1', 'SUMMARY:x', 'DTSTART:20270230'),
      'entry 2: u1',
      'INVALID_DATE',
    ],
    [
      'month 13',
      vevent('UID:u1', 'SUMMARY:x', 'DTSTART:20271301T083000Z'),
      'entry 2: u1',
      'INVALID_DATE',
    ],
    [
      "25 o'clock",
      vevent('UID:u1', 'SUMMARY:x', 'DTSTART:20270101T250000'),
      'entry 2: u1',
      'INVALID_DATE',
    ],
    [
      'an unknown time zone',
      vevent('UID:u1', 'SUMMARY:x', 'DTSTART;TZID=Moon/Base:20270101T083000'),
      'entry 2: u1',
      'INVALID_DATE',
    ],
    [
      'no end',
      vevent('UID:u1', 'SUMMARY:x', 'DTSTART:20270101').replace('\r\nEND:VEVENT', ''),
      'entry 2: u1',
      'INCOMPLETE_ENTRY',
    ],
  ])('BLS: an entry with %s is named, the others are kept', (_n, bad, entry, reason) => {
    const good = vevent('UID:u2', 'SUMMARY:After it', 'DTSTART:20270101');
    const r = readBlsCalendar(ics(bad, good), NOW);
    expect(headlines(r)).toEqual(['Offline price index kept', 'After it']);
    expect(r).toMatchObject({ entries: 3, unreadable: 1, sample: [{ entry, reason }] });
  });

  it('USGS: one bad earthquake no longer stops the others', () => {
    const f = JSON.parse(feed(USGS, 'kept'));
    f.features.push({ id: 'bad-1' }, null, {
      ...f.features[0],
      id: 'bad-2',
      properties: { ...f.features[0].properties, url: 'https://evil.example/x' },
    });
    const r = readUsgsEarthquakes(JSON.stringify(f), NOW);
    expect(headlines(r)).toEqual(['M 6.1 offline earthquake kept']);
    expect(r).toMatchObject({
      entries: 4,
      unreadable: 3,
      sample: [
        { entry: 'entry 2: bad-1', reason: 'INVALID_FIELD' },
        { entry: 'entry 3', reason: 'INVALID_FIELD' },
        { entry: 'entry 4: bad-2', reason: 'INVALID_LINK' },
      ],
    });
  });

  it('tells an empty feed from an invalid one and from one of which nothing can be read', () => {
    const empty = { items: [], entries: 0, unreadable: 0, sample: [] };
    expect(readFederalReserveRss(fedFeed(), NOW)).toEqual(empty);
    expect(readBlsCalendar('BEGIN:VCALENDAR\r\nEND:VCALENDAR', NOW)).toEqual(empty);
    expect(readUsgsEarthquakes('{"type":"FeatureCollection","features":[]}', NOW)).toEqual(empty);
    const invalid: [() => unknown, RegExp][] = [
      [() => readFederalReserveRss('', NOW), /not a complete feed/],
      [() => readFederalReserveRss(rss().slice(0, -8), NOW), /not a complete feed/],
      [() => readFederalReserveRss('<!DOCTYPE html>', NOW), /invalid or too large/],
      [() => readBlsCalendar('<html></html>', NOW), /not a complete feed/],
      [() => readUsgsEarthquakes('<html></html>', NOW), /not JSON/],
      [() => readUsgsEarthquakes('{"error":"x"}', NOW), /not a list of earthquakes/],
      [
        () => readFederalReserveRss(`<rss>${item({ title: null })}</rss>`, NOW),
        /none can be read \(first: MISSING_TITLE\)/,
      ],
    ];
    for (const [read, reason] of invalid) {
      expect(read).toThrow(FeedInvalidError);
      expect(read).toThrow(reason);
    }
  });

  it('names an entry without what a link or a text could carry, and lists at most 20', () => {
    const bad = (guid: string) => item({ title: null, guid });
    const r = readFederalReserveRss(
      rss(
        bad('https://user:hunter2@www.federalreserve.gov/a.htm?api_key=abc123#frag'),
        bad('id token=abc123'),
        bad('line\none'),
        bad('x'.repeat(5000)),
        ...Array<string>(30).fill(bad('more')),
      ),
      NOW,
    );
    expect(r).toMatchObject({ entries: 35, unreadable: 34 });
    expect(r.sample).toHaveLength(20);
    expect(r.sample.slice(0, 3).map((s) => s.entry)).toEqual([
      'entry 2: www.federalreserve.gov/a.htm',
      'entry 3: id token=[redacted]',
      'entry 4: line one',
    ]);
    expect(JSON.stringify(r.sample)).not.toMatch(/hunter2|abc123/);
    expect(Math.max(...r.sample.map((s) => s.entry.length))).toBeLessThanOrEqual(160);
  });
});

describe('asking an official source', () => {
  const ask = (
    fetchImpl: () => Promise<Response>,
    o: { timeoutMs?: number; signal?: AbortSignal } = {},
  ) =>
    createPublicOfficialFundamentalAdapters({ fetchImpl, ...o })
      .find((a) => a.sourceId === FED)!
      .fetchBatch({
        cursor: null,
        limit: 20,
        now: NOW,
        signal: o.signal ?? new AbortController().signal,
      })
      .then(
        () => null,
        (e: Error) => e,
      );
  /** Like the real one: never answers, and gives up when its signal says so. */
  const hanging = (_url?: unknown, init?: RequestInit) =>
    new Promise<Response>((_r, reject) =>
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)),
    );

  it('no answer in time, no connection and HTTP errors: unavailable, with a reason without details', async () => {
    const secret = Object.assign(
      new TypeError('fetch failed for https://u:pw@internal.proxy/?key=1'),
      {
        cause: Object.assign(new Error('connect 10.0.0.7:443'), { code: 'ECONNREFUSED' }),
      },
    );
    const cases: [Error | null, string][] = [
      [await ask(hanging, { timeoutMs: 30 }), 'Official source did not answer within 30 ms.'],
      [
        await ask(() => Promise.reject(secret)),
        'Official source could not be reached (ECONNREFUSED).',
      ],
      [
        await ask(() => Promise.reject(new TypeError('x'))),
        'Official source could not be reached.',
      ],
      [
        await ask(async () => new Response('', { status: 429 })),
        'Official source responded with HTTP 429.',
      ],
    ];
    for (const [error, message] of cases) {
      expect(error).toBeInstanceOf(FeedUnavailableError);
      expect(error!.message).toBe(message);
    }
  });

  it('an answer that stops half way is unavailable, one that is too large is invalid', async () => {
    const broken = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('<rss>'));
        c.error(new TypeError('terminated'));
      },
    });
    expect(await ask(async () => new Response(broken))).toBeInstanceOf(FeedUnavailableError);
    expect(await ask(async () => new Response('x'.repeat(2_000_001)))).toBeInstanceOf(
      FeedInvalidError,
    );
  });

  it('a worker that lost the job is not a failure of the source', async () => {
    const lost = new AbortController();
    const reason = new Error('lease lost');
    const answer = ask(hanging, { signal: lost.signal });
    lost.abort(reason);
    expect(await answer).toBe(reason);
  });
});
