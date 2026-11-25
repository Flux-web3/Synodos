# ADR-012 — SYNODOS application identity and session management

**Status:** Proposed · **Depends on:** DEC-011 · **Traceability:** SYN-8; FR-001–005

## Context
This ADR governs identity for the **SYNODOS application account only**. Users register and sign in to SYNODOS to access their workspace; this must not be confused with authentication to a prediction-market venue. SYNODOS does not request venue website usernames/passwords and does not automate venue website login. Venue-account authorization is a separate future integration contract described in [venue-account-authorization.md](../venue-account-authorization.md).

Earlier architecture research considered Supabase Auth. The current implementation uses SYNODOS-owned sessions; Supabase Auth is not adopted. SYN-8's provider choice and DEC-011 hosting decision remain open, and nothing may be provisioned without approval. The app must continue to run locally with working SYNODOS-account auth.

## Decision
App-owned identity in the API, behind `IdentityService`:
* Passwords: **argon2id** (`@node-rs/argon2`, OWASP parameters m=19 MiB, t=2, p=1), min length 12, max 128, no composition rules (NIST 800-63B).
* Sessions: 256-bit random opaque token in an `HttpOnly`, `SameSite=Lax`, `Secure` (non-local) cookie; only its SHA-256 hash is stored. Idle timeout (default 12 h) and absolute lifetime (default 7 d). Session id rotated on login; revoked on logout; all sessions revoked on password reset.
* CSRF: state-changing requests require a custom header (`x-synodos-csrf: 1`), which cross-site forms cannot send without a CORS preflight the API never approves, plus `SameSite=Lax`.
* Password reset: 256-bit single-use token, hashed at rest, 30-minute expiry; request endpoint always returns 202 (no account enumeration).
* Login failure returns one generic error. Auth routes are rate limited per IP (in-memory store; **single-instance only**, a shared store is required before horizontal scaling).
* Mail is a `Mailer` port; only a local console mailer exists. Resend adapter not implemented.

## Not done (tracked)
Email verification (A-5), MFA, account lockout beyond rate limit, OAuth for SYNODOS application identity. These are not venue-account authorization methods. Venue OAuth/API-key/delegated-wallet connections are separate and are not implemented by this ADR. Docs caution against parallel application identity systems: if Supabase Auth is chosen, replace this implementation rather than run both.
