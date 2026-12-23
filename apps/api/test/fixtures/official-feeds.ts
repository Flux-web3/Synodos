/**
 * The three official feeds as small offline files, in the formats of the real ones. `tag` marks who fetched
 * them, so a test can tell an event stored by the API process from one stored by a worker process.
 */
export const FED = 'fed-board-monetary-policy';
export const BLS = 'bls-release-calendar';
export const USGS = 'usgs-significant-earthquakes';

const URLS: Record<string, string> = {
  'https://www.federalreserve.gov/feeds/press_monetary.xml': FED,
  'https://www.bls.gov/schedule/news_release/bls.ics': BLS,
  'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant_day.geojson': USGS,
};

export const fedFeed = (...titles: string[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Press</title>${titles
    .map(
      (t, i) =>
        `<item><title>${t}</title><link>https://www.federalreserve.gov/newsevents/${encodeURIComponent(t)}.htm</link>` +
        `<guid>${t}</guid><pubDate>Fri, 20 Nov 2026 1${i}:00:00 GMT</pubDate></item>`,
    )
    .join('')}</channel></rss>`;

export const titles = (tag: string): Record<string, string> => ({
  [FED]: `Offline policy statement ${tag}`,
  [BLS]: `Offline price index ${tag}`,
  [USGS]: `M 6.1 offline earthquake ${tag}`,
});

export function feed(source: string, tag: string): string {
  const title = titles(tag)[source]!;
  if (source === FED) return fedFeed(title);
  if (source === BLS)
    return [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      `UID:offline-${tag}@bls.gov`,
      'DTSTAMP:20261101T120000Z',
      'DTSTART;TZID=America/New_York:20270113T083000',
      `SUMMARY:${title}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
  return JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        id: `offline-${tag}`,
        properties: {
          mag: 6.1,
          place: 'Offline test region',
          time: Date.parse('2026-11-20T04:00:00Z'),
          updated: Date.parse('2026-11-20T05:00:00Z'),
          url: `https://earthquake.usgs.gov/earthquakes/eventpage/offline-${tag}`,
          title,
          status: 'reviewed',
        },
        geometry: { coordinates: [10, 20, 30] },
      },
    ],
  });
}

/** Stands in for `fetch`: serves the feeds and refuses every other address, so nothing leaves the machine. */
export const offlineFetch =
  (answer: (source: string) => Response | Promise<Response>) =>
  async (input: unknown): Promise<Response> => {
    const source = URLS[String(input)];
    if (!source) throw new Error(`unexpected request to ${String(input)}`);
    return answer(source);
  };
