# Verified test report — 22 November 2026 (updated for the PR #1 final review, WP1)

All counts are copied from runner output in this session. None is carried over from earlier reports.
"Local" means the build container (Node 22, PostgreSQL 16 native, Chromium from `/opt/pw-browsers`).
"Hosted" means GitHub Actions (`ubuntu-24.04`, `postgres:16` service container).

## 1. Final local run (working tree = this PR's head)

| Gate | Command | Result |
| --- | --- | --- |
| Format | `pnpm format:check` | pass |
| Lint | `pnpm lint` (`--max-warnings 0`) | pass, 0 warnings |
| Typecheck | `pnpm typecheck` (all 4 workspaces) | pass |
| Domain unit | `pnpm test` → `@synodos/domain` | **81 passed / 81** (12 files) |
| Venues unit and conformance | `@synodos/venues` | **11 passed / 11** (1 file) |
| API integration (PostgreSQL, runtime role `synodos_app`) | `@synodos/api` | **82 passed / 82** (5 files) — +6 for R1–R4 |
| Build | `pnpm build` (packages, API bundle, Next.js) | pass |
| E2E (Playwright, production-like: proxy secret, least privilege, `next start`) | `pnpm test:e2e` | **7 passed / 7** |
| Dependency audit | `pnpm audit --audit-level high` | No known vulnerabilities found |

Total automated tests: **181** (81 + 11 + 82 + 7). Skipped: **0**. There are no `.only` or `.skip` in any
suite (grep).

## 2. Hosted CI (GitHub Actions)

| Run | Head | quality | secrets (gitleaks) | e2e | Notes |
| --- | --- | --- | --- | --- | --- |
| [45029524843](https://github.com/Flux-web3/Synodos/actions/runs/45029524843) | `a3bc348` | success | **failure** | success | First ever hosted run. gitleaks flagged 3 `generic-api-key` hits: a fixed UUID used as a test idempotency key in historic commits. Not a secret |
| [45062966663](https://github.com/Flux-web3/Synodos/actions/runs/45062966663) | `19b4c63` | **success** | **success** | **success** | After replacing the literals with `randomUUID()` and fingerprint-scoped `.gitleaksignore` entries for the 3 historic findings |
| [45064037567](https://github.com/Flux-web3/Synodos/actions/runs/45064037567) | `5a257c1` | **success** | **success** | **success** | Baseline for the final review |

The WP1 fix commit gets its own hosted run on the PR; its result is recorded on the PR, not predicted here.

## 3. Secret scanning

- **Genuine scan:** gitleaks `v8.24.2` (docker) runs over the **full git history** (`fetch-depth: 0`) with
  `--exit-code 1`, in hosted CI. The latest result is success.
- Local execution of gitleaks was not possible, because downloading the binary was refused in the build
  environment. The earlier local pattern grep is **not** treated as equivalent.
- The `.gitleaksignore` entries are exact fingerprints (commit:file:rule:line) for the three historic
  test-fixture UUIDs, with the justification inline. A new finding anywhere still fails CI.

## 4. Mutation and adversarial checks (local)

| Check | Result |
| --- | --- |
| Move paper `execute()` before Transaction A (report-before-submission) | 3 tests fail in the full suite; reverted cleanly |
| Committed tamper of a report snapshot via the owner role (altered field, injected key) | API reports `MISMATCH` |
| Runtime role attempts DDL, `DISABLE TRIGGER`, `DELETE`, `TRUNCATE` | all denied (`db.test.ts`) |
| Staging-mode boot drill (built artifact; 7 scenarios) | all behaved as specified; see [audit-2026-11-22.md](audit-2026-11-22.md) §4 |
| Remove migration 0008 and the startup-check fix | 6 of the new/changed DB tests fail (R1 ×3, R2 ×2, R3 ×1); restored |
| Backup/restore drill (`pg_dump -Fc`, then `pg_restore` into a fresh DB) | row counts and trigger counts identical; runtime role still denied DELETE after `apply_app_grants()` |

## 5. What is not verified

- Any provider environment (Supabase, Render, Vercel), because none exists.
- `verify-full` TLS against a real provider certificate.
- `docker compose` bring-up, because there is no Docker daemon in the build environment.
- The Supabase Data API lockdown (0007/0008) on a real Supabase project; it is emulated locally and in CI with Supabase-style roles and default privileges.
- Load, concurrency beyond the in-suite race tests, and multi-instance behaviour.
