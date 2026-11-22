# ADR-012 — Identity and session management

**Status:** Proposed · **Depends on:** DEC-011 · **Traceability:** SYN-8; FR-001–005

## Context
Docs recommend Supabase Auth but SYN-8's identity-provider dependency is explicitly unresolved, DEC-011 is open and nothing can be provisioned. The app must run locally with working auth.

## Decision
App-owned identity in the API, behind `IdentityService`:
* Passwords: **argon2id** (`@node-rs/argon2`, OWASP parameters m=19 MiB, t=2, p=1), min length 12, max 128, no composition rules (NIST 800-63B).
* Sessions: 256-bit random opaque token in an `HttpOnly`, `SameSite=Lax`, `Secure` (non-local) cookie; only its SHA-256 hash is stored. Idle timeout (default 12 h) and absolute lifetime (default 7 d). Session id rotated on login; revoked on logout; all sessions revoked on password reset.
* CSRF: state-changing requests require a custom header (`x-synodos-csrf: 1`), which cross-site forms cannot send without a CORS preflight the API never approves, plus `SameSite=Lax`.
* Password reset: 256-bit single-use token, hashed at rest, 30-minute expiry; request endpoint always returns 202 (no account enumeration).
* Login failure returns one generic error. Auth routes are rate limited per IP (in-memory store; **single-instance only**, a shared store is required before horizontal scaling).
* Mail is a `Mailer` port; only a local console mailer exists. Resend adapter not implemented.

## Not done (tracked)
Email verification (A-5), MFA, account lockout beyond rate limit, OAuth. Docs caution against parallel identity systems: if Supabase Auth is chosen, replace this implementation rather than run both.
