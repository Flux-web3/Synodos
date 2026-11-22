import 'server-only';

/** API origin for server-side code. Falls back to the local API only in development. */
export function serverApiOrigin(): string {
  const origin = process.env.API_ORIGIN;
  if (origin) return origin.replace(/\/$/, '');
  if (process.env.NODE_ENV === 'development') return 'http://127.0.0.1:4000';
  throw new Error('API_ORIGIN is not configured');
}

/**
 * Headers every server-side call to the API must carry. INTERNAL_PROXY_SECRET proves the request came
 * through this web application (the API rejects direct calls when it is configured). Never sent to,
 * or readable by, the browser.
 */
export function serverApiHeaders(): Record<string, string> {
  const secret = process.env.INTERNAL_PROXY_SECRET;
  return secret ? { 'x-synodos-proxy-auth': secret } : {};
}
