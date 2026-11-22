# Security notes (Sprint 0)

Scope: the web/API foundation built in Sprint 0. This is **not** the SYN-4 signer trust-boundary review,
which is blocked on venue authorization research, and not a substitute for SYN-36 (independent security
assessment before private beta).

## Trust boundaries

| Boundary | Control |
| --- | --- |
| Browser → web | Strict per-request nonce CSP (`script-src 'nonce-…' 'strict-dynamic'`, no `unsafe-inline`), `frame-ancestors 'none'`, HSTS, no-referrer, nosniff. No secrets or API origin in client code |
| Web → API | Runtime same-origin proxy forwarding an allowlist of headers; path segments validated |
| API boundary | zod validation on every body/query/param; 256 KB body limit; decimal strings only for money (max 64 chars); generic 500s; request ids |
| Identity | argon2id (OWASP params); 256-bit session tokens stored as SHA-256; HttpOnly, SameSite=Lax, Secure (`__Host-` prefix) cookies; idle + absolute expiry; rotation on login; revocation on logout/reset/change |
| CSRF | Custom header required on all non-GET requests + Origin check; no CORS |
| Account enumeration | Generic login error with timing equalisation; reset request always 202. **Gap:** registration returns 409 for an existing email (rate limited) |
| Brute force | Per-IP rate limit on auth routes. **Gap:** in-memory store (single instance); no per-account lockout |
| Proxy trust | `TRUST_PROXY_HOPS` (default 0); never trusts arbitrary `X-Forwarded-For` (tested) |
| Tenancy | Every user-owned query scoped by `user_id`; cross-tenant tests for reports, exports, exits, portfolio, idempotency keys. **Gap:** no RLS yet (ADR-004) |
| Financial integrity | DB-level PAPER-only constraints, append-only triggers, report hash verification, idempotency, risk reservations |
| Exports | Data-rights check for EXPORT purpose; internal user id redacted; CSV formula-injection neutralised; exports audited |
| Logging | Cookies, auth headers, passwords and tokens redacted; bodies never logged; dev mail printed only in local/test |
| Live execution | Structurally absent (ADR-010) |
| Credentials | SYNODOS collects no venue passwords, seed phrases or private keys; no venue credential storage exists |

## Verification performed

- 59 API integration tests including auth, CSRF, rate limiting, proxy trust, session expiry/revocation,
  password reset single-use and expiry, tenant isolation, DB immutability.
- E2E: CSP header asserted; console errors (incl. CSP violations) fail the tests.
- `pnpm audit --prod`: no known vulnerabilities (22 Nov 2026).
- Secret scan: CI runs gitleaks on full history. Locally only a pattern grep was possible (downloading the
  gitleaks binary was not permitted in the build environment); it found nothing.

## Known gaps / follow-ups

1. Email verification (readiness A-5) and MFA.
2. Distributed rate-limit store before running more than one API instance.
3. RLS defence in depth once DEC-011 is decided.
4. Production mail transport (Resend) with DPA review.
5. Dependency pinning of GitHub Actions to commit SHAs.
6. Independent security assessment (SYN-36) before private beta.
