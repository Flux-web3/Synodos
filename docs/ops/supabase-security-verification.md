# Supabase security verification package (executable; **not yet run on a real project**)

**Status:** prepared and verified **locally only**, against PostgreSQL 16 with emulated
`anon`/`authenticated`/`service_role` roles. **No Supabase project was created or touched.** Real-project
verification is **OUTSTANDING**. It is required before any staging traffic if Supabase is used.

> **Zero-cost update (23 Nov 2026):** the recommended staging database is **Neon Free**
> ([ADR-014](../adr/014-zero-cost-staging-topology.md)). This package now applies only if **Supabase Free**
> becomes the fallback. The free tier has no backups and pauses after 7 days of inactivity.
>
> - The scripts and migrations 0007–0010 stay in place, and run on every CI build.
> - Check **R7** (migration 0010) is new and applies here too.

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

**Owner authorisation required:**

1. Permission to create **one throwaway Supabase project** (Free plan, $0, no payment method), or to use
   an existing empty project.
2. Permission for an operator to hold that project's `postgres` password and the throwaway
   `synodos_app` password for the duration of the test.
3. Agreement to **delete the project afterwards**.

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

## 4. Acceptance report template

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

## 5. Remediation if a check fails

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
