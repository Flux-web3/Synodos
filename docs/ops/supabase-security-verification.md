# Supabase security verification package (executable; **not yet run on a real project**)

**Status:** Supabase is the **target** staging database ([ADR-014](../adr/014-zero-cost-staging-topology.md)).
This package is:

## Current implementation addendum — 24 November 2026

The procedure and evidence below were first written for the 23 November baseline (migrations 0001–0011, 15 negative privilege attempts, API integration suite 122/122). Those counts remain historical and must not be represented as the current schema state.

PR #5 adds migration **0012**, containing the Signal Registry/version/state/action tables, signal-to-report linkage, watchlists, opt-in alerts, PostgreSQL job outbox, forecasts, resolutions, settlements, kill switch, and related grants/lockdown. The current code-review test snapshot on implementation head `d888846` reports database lockdown PASS, **27/27** runtime-negative privilege attempts refused, API integration **173**, Supabase- and Neon-shaped emulation PASS, and the transaction-pooler suite **173** through PgBouncer. That is emulation and test evidence—not a real Supabase project test.

Current PR #5 head `02f67e50178d424e5f4daa90849c8f7490c9abcd` passed hosted CI run [45456750761](https://github.com/Flux-web3/Synodos/actions/runs/45456750761) on the exact head (all three required jobs green). The earlier detailed implementation-code test snapshot on `d888846` passed hosted CI run [45395168486](https://github.com/Flux-web3/Synodos/actions/runs/45395168486). PR #5 remains open/unmerged; no deployment, provider provisioning or real Supabase project verification occurred.

For a fresh test project, apply **all repository migrations through 0012** via the owner-only direct/session-mode migration connection; use the application runtime role via the transaction pooler only after role-level timeout and TLS checks pass. Re-run the current lockdown and runtime-negative suites for the real project. The pre-tester checklist below remains blocked until real-project checks are completed and the founder approves use of a Supabase slot.

- **verified locally only**, in a **Supabase-shaped emulation** (non-superuser `postgres` owner, Data API
  roles, legacy default privileges) that runs on every CI build;
- **not run against a real Supabase project.** No project was created or modified. Real-project
  verification is **OUTSTANDING** and is a precondition for admitting any tester (§4).

### Supabase-shaped emulation evidence (local + CI, 23 Nov 2026)

`PROVIDER=supabase scripts/db/provider-emulation-test.sh`, against a cluster whose superuser is
`supabase_admin`. As the non-superuser owner `postgres` it runs:

- `create-app-role.sql` → **PASS**;
- migrations 0001–0011 twice (idempotent) → **PASS**;
- `verify-lockdown.sql` → **OVERALL PASS**, including R5/R7; L4 is a WARN by design, from
  `supabase_admin`'s default privileges;
- `verify-runtime-negative.sql` → **15/15 refused**;
- the full API integration suite → **122/122**;
- negative control: a BYPASSRLS runtime role holding every runtime grant → lockdown R1 **FAIL** and the
  startup check reports BYPASSRLS. A server would refuse it.

Transaction pooling, as used on Vercel (Supavisor :6543), is stood in for by **PgBouncer in transaction
mode** with prepared statements disabled:

- a client sending `statement_timeout` as a startup parameter is **rejected**;
- the role-level timeout is in effect;
- the **full integration suite (122/122)** passes through the pooler.

That is a simulation, not Supavisor.

## 1. What this package proves

| Risk | Why it matters | Check |
| --- | --- | --- |
| Data API roles can read or write SYNODOS tables | PostgREST/GraphQL would expose financial history to anyone with the public anon key | L1, L6, HTTP-1/2 |
| Data API roles can resolve schema `public` | PostgreSQL 15+ grants USAGE to PUBLIC (found by L2 in WP3, fixed by 0009) | L2 |
| Default privileges re-grant on future tables | Supabase's default privileges grant new `public` tables to the API roles | L3, L6 |
| Default privileges of `supabase_admin` | `postgres` cannot change them (Supabase KB) | L4 (WARN), L5 |
| Runtime role can bypass integrity controls | Owner-level rights could disable append-only triggers or rewrite orders | R1–R6, NEG |
| Owner and runtime not separated | A shared credential defeats least privilege | R2 |
| Integrity controls missing or disabled | The guarantees would be documentation-only | I1, I2 |
| Plain-text connections | Credentials and data exposed in transit | I4, app `verify-full` |

## 2. Scripts (in the repository)

| Script | Run as | Changes anything? |
| --- | --- | --- |
| [`scripts/db/verify-lockdown.sql`](../../scripts/db/verify-lockdown.sql) | **Migration owner** (`postgres` on Supabase) | No. It creates one probe table inside a transaction that is **rolled back** |
| [`scripts/db/verify-runtime-negative.sql`](../../scripts/db/verify-runtime-negative.sql) | **Runtime role** `synodos_app` | No. Every attempt runs in a sub-transaction; the script ends in ROLLBACK |

Each script prints one PASS/FAIL/WARN/INFO row per check and an `OVERALL` line. The negative script
only counts SQLSTATE `42501` (privilege refused) or `23514` (CHECK) as a pass. Any other error shows as
`UNEXPECTED`, so a broken check cannot look like a pass.

### Local evidence (22 Nov 2026, `synodos_dev`, PostgreSQL 16, roles emulated)

- `verify-lockdown.sql` → **OVERALL: PASS**, 0 failures, 0 warnings (after migration 0009). Before 0009:
  **FAIL on L2** (`anon`, `authenticated`, `service_role` had USAGE on `public` through PUBLIC).
- `verify-runtime-negative.sql` → **OVERALL: PASS**, 15 of 15 attempts refused.
- Integration test `db.test.ts` ("Supabase Data API roles have no access, now or on tables created
  later") emulates Supabase's default privileges. It now runs against a schema recreated exactly as
  PostgreSQL ships it, and fails without 0009 (mutation-checked).

## 3. Procedure for a real Supabase project (owner-authorised; zero cost on the Free plan)

**Owner authorisation required** (blocker B2: both active Free-project slots are currently used by
FortaFlow Org):

Supabase counts the two active Free projects per member across **all** Free organisations where that
member is an Owner or Administrator. A separate SYNODOS organisation is useful for resource isolation,
but it does not provide an extra free-project slot.

1. The founder must explicitly select one existing active Free project to **pause** (preferred, because
   pausing preserves its data and frees the active-project slot). Plan on a **90-day** one-click restore
   window (conservative). The earlier "up to one year" statement is *superseded/conflicting*; Supabase's
   docs (read 23 Nov 2026) say 90 days, and the question is in the Supabase enquiry (Q6), unconfirmed in
   writing. Take an encrypted `pg_dump` of the project first. Do not pause or delete either current
   project without that selection. Do not
   delete an existing project merely to free quota.
2. Once the slot is available, permission to create the SYNODOS staging project in a **separate SYNODOS
   organisation** (Free plan, $0, no payment method).
3. Permission for an operator to hold that project's `postgres` password and the throwaway
   `synodos_app` password for the duration of the test.
4. For a throwaway verification project only: agreement to **delete it afterwards**.

Do not run this against a project holding any real data.

```bash
# 0. Provider settings (dashboard), recorded in the report:
#    - Database → SSL: "Enforce SSL" ON; download the CA → ./supabase-ca.crt (public certificate)
#    - API → Data API: note whether it is enabled and which schemas are exposed (expected: public NOT exposed,
#      or the Data API disabled entirely)
export OWNER_URL='postgres://postgres.<ref>:<owner-pw>@<pooler-host>:5432/postgres?sslmode=verify-full&sslrootcert=./supabase-ca.crt'
export RUNTIME_URL='postgres://synodos_app.<ref>:<app-pw>@<pooler-host>:5432/postgres?sslmode=verify-full&sslrootcert=./supabase-ca.crt'

# 1. Create the runtime role (owner)
psql "$OWNER_URL" -v app_password="$SYNODOS_APP_DB_PASSWORD" -f scripts/db/create-app-role.sql

# 2. Migrate with the built release command, exactly as staging would
APP_ENV=staging DATABASE_URL="$RUNTIME_URL" DATABASE_MIGRATION_URL="$OWNER_URL" \
  DATABASE_SSL=verify-full DATABASE_SSL_CA_FILE=./supabase-ca.crt \
  WEB_ORIGIN=https://example.invalid PUBLIC_WEB_URL=https://example.invalid \
  INTERNAL_PROXY_SECRET="$(openssl rand -hex 32)" pnpm --filter @synodos/api db:migrate:deploy

# 3. Privilege verification (owner) and negative tests (runtime)
psql "$OWNER_URL"   -X -q -v runtime_role=synodos_app -f scripts/db/verify-lockdown.sql
psql "$RUNTIME_URL" -X -q -f scripts/db/verify-runtime-negative.sql

# 4. Data API HTTP checks (the anon key is a publishable key, but still keep it out of the repository)
curl -s -o /dev/null -w 'HTTP-1 fills via REST: %{http_code}\n' \
  "https://<ref>.supabase.co/rest/v1/fills?select=*" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY"
curl -s -w '\nHTTP-2 GraphQL: %{http_code}\n' "https://<ref>.supabase.co/graphql/v1" \
  -H "apikey: $ANON_KEY" -H 'Content-Type: application/json' \
  -d '{"query":"{ __schema { queryType { fields { name } } } }"}'

# 5. Start the built API against the project (staging mode) and confirm it reaches readiness
#    (verifies the TLS CA file, pooler session mode and the startup privilege checks on the real platform)
```

**Expected:**

- Every L, R and I check passes. L4 may WARN (supabase_admin defaults), which is acceptable only if L5
  passes.
- NEG: 15 of 15 pass.
- HTTP-1 returns `401`, `404` or `406`/`42501`, never `200` with rows.
- HTTP-2 lists no SYNODOS table.
- The API reaches readiness with `verify-full`.

**Note on the PITR/backups test:** Free projects have no backups. The restore drill runs against the
chosen staging plan (see the operations runbook) and is not part of this package.

## 4. Pre-tester checklist (all must pass on the REAL project before any external tester is admitted)

| # | Check | How | Pass criterion |
| --- | --- | --- | --- |
| P1 | One account-wide Free-project slot has been freed by explicitly pausing an existing project; SYNODOS project is in a **separate SYNODOS organisation**, Free plan, **no payment method** | Confirm paused project and quota in dashboard; then Organisation → Billing | Slot available; correct org; no card |
| P2 | **Data API disabled** | Dashboard → Integrations → Data API | Off; HTTP-1/HTTP-2 below return no SYNODOS data |
| P3 | SSL enforcement on; server root certificate downloaded | Dashboard → Database → Settings | On; `verify-full` connection succeeds |
| P4 | Owner is `postgres`: **not superuser**, has CREATEROLE | `SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user` | `f`, `t` |
| P5 | Runtime role created **with SQL**, carries a role-level `statement_timeout` | `create-app-role.sql`; `SELECT rolconfig FROM pg_roles WHERE rolname = 'synodos_app'` | Contains `statement_timeout=10s` |
| P6 | Migrations 0001–0012 applied via the owner **session/direct** connection (:5432 where Supavisor is used) | `db:migrate:deploy`; I3 | 12 applied; a re-run applies 0 |
| P7 | Public and anonymous access | `verify-lockdown.sql` L1, L2, L6 | PASS |
| P8 | `anon` / `authenticated` / `service_role` privileges and default privileges | L1–L4 (L4 WARN acceptable only with L5 PASS) | PASS (L4 WARN) |
| P9 | Runtime boundaries: no superuser/CREATEROLE/CREATEDB/BYPASSRLS, not an owner member, no CREATE, no DELETE/TRUNCATE, column UPDATE allowlist, no UPDATE on append-only tables, no EXECUTE on admin functions | R1–R7 | PASS |
| P10 | Owner/runtime separation | R2 | PASS |
| P11 | Integrity triggers enabled; PAPER CHECKs; append-only guarantees; order/position identity protection | I1, I2; current `verify-runtime-negative.sql` | PASS; **27/27** refused (current migration-0012 runtime-negative suite) |
| P12 | Unauthorised updates and deletes refused | current `verify-runtime-negative.sql` | 27/27 (42501/23514 only) |
| P13 | TLS on the runtime connection | I4; API readiness with `DATABASE_SSL=verify-full` | `ssl = t`; readiness 200 |
| P14 | Transaction pooler works for the runtime | API with `DATABASE_POOL_MODE=transaction` at :6543 reaches readiness; one paper trade end to end | Readiness 200; report VERIFIED |
| P15 | Data API exposure over HTTP | HTTP-1 / HTTP-2 below | No rows; no SYNODOS types |
| P16 | Backup and restore drill against this project (session pooler) | Runbook §3 | Restore PASS; lockdown PASS on the restored copy |

Record the results in the template below and attach them to DEC-011.

## 5. Acceptance report template

```
SYNODOS — Supabase lockdown verification
Project ref: ______  Region: ______  Plan: ______  Date (UTC): ______  Operator: ______
Repository commit: ______  Migrations applied (I3): ______
Data API: enabled? __  exposed schemas: ______   SSL enforcement: on/off   Pooler: session :5432

| Check | Result | Detail |
| L1 | | |  L2 | | |  L3 | | |  L4 | | |  L5 | | |  L6 | | |
| R1 | | |  R2 | | |  R3 | | |  R4 | | |  R5 | | |  R6 | | |
| I1 | | |  I2 | | |  I4 | | |  NEG (n/15) | | |
| HTTP-1 status | | |  HTTP-2 SYNODOS types listed? | | |  API readiness (verify-full) | | |

OVERALL: PASS / FAIL      Deviations and decisions: ______
Project deleted after test: yes/no (timestamp) ______      Signed: ______
```

## 6. Remediation if a check fails

| Failing check | Action |
| --- | --- |
| L1/L6 | Revoke the grant, then add a corrective migration. Investigate which role created the object (L5) |
| L2 | Confirm 0009 applied (I3). If a platform feature needs PUBLIC USAGE, stop and escalate; do not re-grant silently |
| L3 | Re-run `pnpm db:migrate` (it re-applies `apply_app_grants()`), then re-check |
| L4 WARN + L5 FAIL | An object was created as `supabase_admin` or another role. Recreate it as the owner |
| R* / NEG | **Stop.** Fix the role (`create-app-role.sql`) and grants. Never proceed with an over-privileged runtime |
| HTTP-1 returns rows | **Incident.** Disable the Data API, rotate the anon key, follow runbook §5 |

Sources:

- [Securing your API](https://supabase.com/docs/guides/api/securing-your-api)
- [Opt-in exposure changelog](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)
- [supabase_admin default privileges KB](https://supabase.com/kb/troubleshooting/cant-change-the-default-privileges-of-supabase_admin-in-the-public-schema)
- [SSL enforcement](https://supabase.com/docs/guides/platform/ssl-enforcement)
- [Connecting](https://supabase.com/docs/guides/database/connecting-to-postgres)
- PostgreSQL 16 docs on [privileges](https://www.postgresql.org/docs/16/ddl-priv.html), [ALTER DEFAULT PRIVILEGES](https://www.postgresql.org/docs/16/sql-alterdefaultprivileges.html) and [schemas / public](https://www.postgresql.org/docs/16/ddl-schemas.html)
