import 'server-only';

/** API origin for server-side code. Falls back to the local API only in development. */
export function serverApiOrigin(): string {
  const origin = process.env.API_ORIGIN;
  if (origin) return origin.replace(/\/$/, '');
  if (process.env.NODE_ENV === 'development') return 'http://127.0.0.1:4000';
  throw new Error('API_ORIGIN is not configured');
}
