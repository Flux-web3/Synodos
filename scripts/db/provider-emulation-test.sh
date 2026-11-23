#!/usr/bin/env bash
# Managed-provider privilege emulation (LOCAL / CI ONLY — never point this at a real database).
#
# Managed PostgreSQL providers give the project owner a NON-superuser role. Our usual CI owner is a real
# superuser, which could hide anything that needs superuser. This script rebuilds a provider's role
# shape on an EMPTY throwaway cluster and runs the full release procedure as that non-superuser owner.
# It is a simulation, not verification against a real project.
#
#   PROVIDER=supabase (cluster superuser must be named supabase_admin, as on Supabase)
#     owner `postgres`: NOSUPERUSER, CREATEDB, CREATEROLE, REPLICATION, BYPASSRLS; Data API roles anon,
#     authenticated, service_role (BYPASSRLS) and authenticator; the LEGACY default privileges that grant
#     every new table in public to the Data API roles, for both postgres and supabase_admin.
#   PROVIDER=neon
#     owner `neondb_owner`: NOSUPERUSER, CREATEDB, CREATEROLE, member of neon_superuser (which can read and
#     write all data).
#
# Steps:
#   1. bootstrap the provider shape (superuser, as the provider does internally);
#   2. as the OWNER: create-app-role.sql, migrations twice (idempotence), verify-lockdown.sql;
#   3. as the RUNTIME role: verify-runtime-negative.sql;
#   4. the API integration suite (owner = provider owner, runtime = synodos_app);
#   5. negative control: a runtime role created the provider's convenient way (Neon console role /
#      a Supabase BYPASSRLS role) must be REJECTED by verify-lockdown.sql and the API startup check.
#
# Usage: PROVIDER=supabase EMU_SUPERUSER_URL=postgres://supabase_admin:<pw>@localhost:5434/postgres \
#          scripts/db/provider-emulation-test.sh
set -euo pipefail
: "${PROVIDER:?PROVIDER must be neon or supabase}"
: "${EMU_SUPERUSER_URL:?set EMU_SUPERUSER_URL to the superuser URL of an EMPTY throwaway cluster}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="${EMU_OUT:-$ROOT/emulation-output/$PROVIDER}"
mkdir -p "$OUT"
hostport="${EMU_SUPERUSER_URL%/*}"; hostport="${hostport##*@}"
APP_PW=synodos_app_local # emulation placeholders below are not secrets

case "$PROVIDER" in
  neon) OWNER=neondb_owner; OWNER_PW=neon_emu_owner_local; DB=neondb_test; BAD=console_runtime ;;
  supabase) OWNER=postgres; OWNER_PW=sb_emu_owner_local; DB=postgres_test; BAD=bypass_runtime ;;
  *) echo "unknown PROVIDER=$PROVIDER"; exit 2 ;;
esac
owner_url="postgres://$OWNER:$OWNER_PW@$hostport/$DB"
app_url="postgres://synodos_app:$APP_PW@$hostport/$DB"
bad_url="postgres://$BAD:bad_runtime_local@$hostport/$DB"

echo "== 1. bootstrap $PROVIDER-shaped roles (superuser) =="
psql "$EMU_SUPERUSER_URL" -X -q -v ON_ERROR_STOP=1 -c "SELECT 1" >/dev/null
if psql "$EMU_SUPERUSER_URL" -XAtc "SELECT 1 FROM pg_roles WHERE rolname IN ('synodos_app','neon_superuser','anon')" | grep -q 1; then
  echo 'cluster is not empty: refusing to run (use a throwaway cluster)'; exit 1
fi
if [ "$PROVIDER" = neon ]; then
  psql "$EMU_SUPERUSER_URL" -X -q -v ON_ERROR_STOP=1 -v owner="$OWNER" -v owner_pw="$OWNER_PW" -v db="$DB" <<'SQL'
CREATE ROLE neon_superuser NOLOGIN CREATEDB CREATEROLE BYPASSRLS REPLICATION;
-- Neon documents that neon_superuser members can read and write data in all tables.
GRANT pg_read_all_data, pg_write_all_data TO neon_superuser;
-- Role ATTRIBUTES are never inherited through membership, so the owner holds CREATEDB/CREATEROLE itself.
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER CREATEDB CREATEROLE IN ROLE neon_superuser', :'owner', :'owner_pw') \gexec
-- The WRONG way to create a runtime role (Neon console/API): it joins neon_superuser.
CREATE ROLE console_runtime LOGIN PASSWORD 'bad_runtime_local' IN ROLE neon_superuser;
SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'owner') \gexec
-- Test-only scaffolding for the integration suite (they do not exist on Neon).
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
SELECT format('CREATE ROLE synodos_owner_member LOGIN PASSWORD %L IN ROLE %I', 'synodos_owner_member_local', :'owner') \gexec
SQL
else
  if [ "$(psql "$EMU_SUPERUSER_URL" -XAtc 'SELECT current_user')" != supabase_admin ]; then
    echo 'PROVIDER=supabase needs the cluster superuser to be supabase_admin (so `postgres` can be a non-superuser)'; exit 1
  fi
  psql "$EMU_SUPERUSER_URL" -X -q -v ON_ERROR_STOP=1 -v owner_pw="$OWNER_PW" -v db="$DB" <<'SQL'
SELECT format('CREATE ROLE postgres LOGIN PASSWORD %L NOSUPERUSER CREATEDB CREATEROLE REPLICATION BYPASSRLS', :'owner_pw') \gexec
CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD 'authenticator_emu_local';
GRANT anon, authenticated, service_role TO authenticator;
GRANT anon, authenticated, service_role TO postgres;
-- The WRONG kind of runtime role: one with BYPASSRLS (as service_role has).
CREATE ROLE bypass_runtime LOGIN PASSWORD 'bad_runtime_local' BYPASSRLS;
SELECT format('CREATE DATABASE %I OWNER postgres', :'db') \gexec
CREATE ROLE synodos_owner_member LOGIN PASSWORD 'synodos_owner_member_local' IN ROLE postgres;
SQL
  # Inside the database: Supabase's schema grants and LEGACY default privileges (what migration 0007-0011
  # must neutralise). supabase_admin's defaults cannot be changed by postgres (lockdown check L4).
  psql "${EMU_SUPERUSER_URL%/*}/$DB" -X -q -v ON_ERROR_STOP=1 <<'SQL'
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
SQL
fi

echo "== owner attributes (must be NOSUPERUSER) =="
psql "$owner_url" -X -At -v ON_ERROR_STOP=1 -c \
  "SELECT 'owner='||current_user||' superuser='||rolsuper||' createrole='||rolcreaterole FROM pg_roles WHERE rolname = current_user" \
  | tee "$OUT/owner.txt"
grep -q 'superuser=false' "$OUT/owner.txt"

echo "== 2a. create-app-role.sql as the owner =="
psql "$owner_url" -X -q -v ON_ERROR_STOP=1 -v app_password="$APP_PW" -f "$ROOT/scripts/db/create-app-role.sql"

echo "== 2b. migrations as the owner (twice: idempotence) =="
export APP_ENV=test WEB_ORIGIN=http://localhost:3000 PUBLIC_WEB_URL=http://localhost:3000
export DATABASE_URL="$app_url" DATABASE_MIGRATION_URL="$owner_url"
pnpm --dir "$ROOT/apps/api" exec tsx src/db/migrateCli.ts | tee "$OUT/migrate-1.txt"
pnpm --dir "$ROOT/apps/api" exec tsx src/db/migrateCli.ts | tee "$OUT/migrate-2.txt"
grep -q '"applied":\[\]' "$OUT/migrate-2.txt"

echo "== 2c. verify-lockdown.sql as the owner =="
psql "$owner_url" -X -q -v runtime_role=synodos_app -f "$ROOT/scripts/db/verify-lockdown.sql" | tee "$OUT/lockdown.txt"
grep -q 'OVERALL: PASS' "$OUT/lockdown.txt"

echo "== 3. verify-runtime-negative.sql as synodos_app =="
psql "$app_url" -X -q -f "$ROOT/scripts/db/verify-runtime-negative.sql" | tee "$OUT/negative.txt"
grep -q 'OVERALL: PASS' "$OUT/negative.txt"

echo "== 4. API integration suite (owner = $OWNER, runtime = synodos_app) =="
TEST_ADMIN_DATABASE_URL="$owner_url" TEST_DATABASE_URL="$app_url" \
  pnpm --dir "$ROOT" test:integration 2>&1 | tee "$OUT/integration.txt"

echo "== 5. negative control: a $BAD runtime role must be REJECTED =="
if [ "$PROVIDER" = supabase ]; then
  # Give the BYPASSRLS role every runtime grant, so the checks must catch the attribute itself.
  psql "$owner_url" -X -q -v ON_ERROR_STOP=1 -c "GRANT synodos_app TO $BAD"
fi
psql "$owner_url" -X -q -v runtime_role="$BAD" -f "$ROOT/scripts/db/verify-lockdown.sql" | tee "$OUT/bad-role-lockdown.txt"
if grep -q 'OVERALL: PASS' "$OUT/bad-role-lockdown.txt"; then
  echo "$BAD was NOT rejected by verify-lockdown.sql"; exit 1
fi
BAD_URL="$bad_url" pnpm --dir "$ROOT/apps/api" exec tsx -e "
  import pg from 'pg';
  import { runtimePrivilegeProblems } from './src/db/startupChecks';
  const pool = new pg.Pool({ connectionString: process.env.BAD_URL });
  runtimePrivilegeProblems(pool).then(async (problems) => {
    await pool.end();
    console.log(JSON.stringify(problems));
    if (problems.length === 0) { console.error('startup check accepted the bad runtime role'); process.exit(1); }
  });
" | tee "$OUT/bad-role-startup.txt"

echo "$PROVIDER EMULATION: PASS"
