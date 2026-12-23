// Preloaded into a real worker process (node --import): no official source answers.
import { offlineFetch } from './official-feeds';

globalThis.fetch = offlineFetch(() => new Response('maintenance', { status: 503 })) as typeof fetch;
