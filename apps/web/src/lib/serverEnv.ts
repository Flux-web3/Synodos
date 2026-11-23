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

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-fA-F:]{2,39}$/;

/**
 * End-user IP to assert to the API (header x-synodos-client-ip), read from the platform header named
 * by TRUSTED_CLIENT_IP_HEADER — only set this where the platform OVERWRITES that header at its edge
 * (on Vercel: x-forwarded-for / x-vercel-forwarded-for). Unset (default) → no assertion, and the API
 * falls back to its own view of the peer, which errs towards stricter, shared rate limiting rather than
 * a spoofable one. Only the first entry is used and it must be a literal IP address.
 */
export function trustedClientIp(get: (name: string) => string | null): string | null {
  const header = process.env.TRUSTED_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (!header) return null;
  const first = get(header)?.split(',')[0]?.trim();
  if (!first) return null;
  return IPV4.test(first) || (first.includes(':') && IPV6.test(first)) ? first : null;
}
