// Preloaded into a real worker process (node --import) so that it reads the official feeds offline.
import { feed, offlineFetch } from './official-feeds';

globalThis.fetch = offlineFetch(
  (source) => new Response(feed(source, process.env.OFFLINE_FEED_TAG!)),
) as typeof fetch;
