import 'server-only';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serverApiOrigin } from '@/lib/serverEnv';

type FetchHandler = (request: Request) => Promise<Response>;

let embedded: Promise<FetchHandler> | null = null;

/**
 * Embedded mode (single deployment, e.g. one Vercel project): when API_EMBEDDED_MODULE names the built
 * API serverless module (apps/api/dist/serverless.js), requests are dispatched IN-PROCESS to the Fastify
 * application through its fetch handler. There is then no API network listener and no API URL that
 * could be called directly; every request still passes the API's own hooks (proxy secret, CSRF,
 * sessions, rate limits), because this module adds the same headers as before.
 *
 * The module is loaded at runtime (not bundled) so the API keeps its own dependency tree and build.
 */
function embeddedHandler(): Promise<FetchHandler> | null {
  const modulePath = process.env.API_EMBEDDED_MODULE;
  if (!modulePath) return null;
  embedded ??= import(
    /* webpackIgnore: true */ /* turbopackIgnore: true */ pathToFileURL(
      isAbsolute(modulePath)
        ? modulePath
        : resolve(/* turbopackIgnore: true */ process.cwd(), modulePath),
    ).href
  ).then((m: { createFetchHandler: () => FetchHandler }) => m.createFetchHandler());
  return embedded;
}

/** Server-side call to the SYNODOS API: in-process when embedded, otherwise over HTTP to API_ORIGIN. */
export async function apiFetch(pathAndSearch: string, init: RequestInit): Promise<Response> {
  const handler = embeddedHandler();
  if (handler)
    return (await handler)(new Request(`http://synodos-api.internal${pathAndSearch}`, init));
  return fetch(`${serverApiOrigin()}${pathAndSearch}`, init);
}
