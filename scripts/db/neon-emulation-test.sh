#!/usr/bin/env bash
# Neon-compatible privilege emulation (LOCAL / CI ONLY — never point this at a real database).
#
# Neon gives a project owner that is NOT a superuser: console/API-created roles are members of
# `neon_superuser` (CREATEDB, CREATEROLE, BYPASSRLS, REPLICATION), and the default database is owned by
# that role. Our usual CI database owner is a real superuser, which hides anything that needs superuser.
# This script rebuilds Neon's shape on an EMPTY throwaway cluster and runs the full staging procedure as
# the non-superuser owner:
#   1. as the cluster superuser (bootstrap only, as Neon does internally): neon_superuser, the owner role,
#      the owned databases, and the test-only emulation roles the integration suite needs;
#   2. as the OWNER (what the founder would run against Neon): create-app-role.sql, migrations twice
#      (idempotence), verify-lockdown.sql;
#   3. as the RUNTIME role: verify-runtime-negative.sql;
#   4. the API integration suite with owner = the emulated Neon owner and runtime = synodos_app;
#   5. negative control: a runtime role created through Neon's console (member of neon_superuser) must be
#      rejected by verify-lockdown.sql and by the API startup privilege check.
#
# Usage: NEON_EMU_SUPERUSER_URL=postgres://postgres:<pw>@localhost:5433/postgres scripts/db/neon-emulation-test.sh
# The cluster must be empty and disposable. Passwords below are emulation placeholders, not secrets.
set -euo pipefail

: "${NEON_EMU_SUPERUSER_URL:?set NEON_EMU_SUPERUSER_URL to the superuser URL of an EMPTY throwaway cluster}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="${NEON_EMU_OUT:-$ROOT/neon-emulation-output}"
mkdir -p "$OUT"

base="${NEON_EMU_SUPERUSER_URL%/*}"   # scheme://user:pw@host:port
hostport="${base##*@}"
OWNER=neondb_owner
OWNER_PW=neon_emu_owner_local
APP_PW=synodos_app_local
DB=neondb_test

owner_url="postgres://$OWNER:$OWNER_PW@$hostport/$DB"
app_url="postgres://synodos_app:$APP_PW@$hostport/$DB"

echo "== 1. bootstrap Neon-shaped roles (superuser) =="
psql "$NEON_EMU_SUPERUSER_URL" -X -q -v ON_ERROR_STOP=1 -v owner="$OWNER" -v owner_pw="$OWNER_PW" -v db="$DB" <<'SQL'
SELECT current_setting('server_version_num')::int >= 150000 AS pg15plus \gset
\if :pg15plus
\else
  \echo 'PostgreSQL 15+ required (Neon runs 14-17; staging targets 16)'
  \quit
\endif
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('neon_superuser', 'synodos_app')) THEN
    RAISE EXCEPTION 'cluster is not empty: refusing to run (use a throwaway cluster)';
  END IF;
END $$;
CREATE ROLE neon_superuser NOLOGIN CREATEDB CREATEROLE BYPASSRLS REPLICATION;
-- Neon documents that neon_superuser members can read and write data in all tables.
GRANT pg_read_all_data, pg_write_all_data TO neon_superuser;
-- Role ATTRIBUTES are never inherited through membership, so the owner needs CREATEDB/CREATEROLE on
-- itself to create roles and databases as Neon documents. It is NOT a superuser.
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER CREATEDB CREATEROLE IN ROLE neon_superuser', :'owner', :'owner_pw') \gexec
-- A runtime role created the WRONG way (Neon console/API): it becomes a member of neon_superuser.
CREATE ROLE console_runtime LOGIN PASSWORD 'console_runtime_local' IN ROLE neon_superuser;
SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'owner') \gexec
-- Test-only scaffolding for the integration suite (emulated Supabase Data API roles and a role that
-- inherits the owner). They do not exist on Neon; creating them needs ADMIN on the owner role.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
SELECT format('CREATE ROLE synodos_owner_member LOGIN PASSWORD %L IN ROLE %I', 'synodos_owner_member_local', :'owner') \gexec
SQL

echo "== owner attributes (must be NOSUPERUSER; member of neon_superuser) =="
psql "$owner_url" -X -At -v ON_ERROR_STOP=1 -c \
  "SELECT 'owner='||current_user||' superuser='||rolsuper||' member_of_neon_superuser='||pg_has_role(current_user,'neon_superuser','MEMBER') FROM pg_roles WHERE rolname = current_user" \
  | tee "$OUT/owner.txt"
grep -q 'superuser=false' "$OUT/owner.txt"

echo "== 2a. create-app-role.sql as the Neon owner =="
psql "$owner_url" -X -q -v ON_ERROR_STOP=1 -v app_password="$APP_PW" -f "$ROOT/scripts/db/create-app-role.sql"

echo "== 2b. migrations as the Neon owner (twice: idempotence) =="
export APP_ENV=test WEB_ORIGIN=http://localhost:3000 PUBLIC_WEB_URL=http://localhost:3000
export DATABASE_URL="$app_url" DATABASE_MIGRATION_URL="$owner_url"
pnpm --dir "$ROOT/apps/api" exec tsx src/db/migrateCli.ts | tee "$OUT/migrate-1.txt"
pnpm --dir "$ROOT/apps/api" exec tsx src/db/migrateCli.ts | tee "$OUT/migrate-2.txt"

echo "== 2c. verify-lockdown.sql as the Neon owner =="
psql "$owner_url" -X -q -v runtime_role=synodos_app -f "$ROOT/scripts/db/verify-lockdown.sql" | tee "$OUT/lockdown.txt"
grep -q 'OVERALL: PASS' "$OUT/lockdown.txt"

echo "== 3. verify-runtime-negative.sql as synodos_app =="
psql "$app_url" -X -q -f "$ROOT/scripts/db/verify-runtime-negative.sql" | tee "$OUT/negative.txt"
grep -q 'OVERALL: PASS' "$OUT/negative.txt"

echo "== 4. API integration suite (owner = $OWNER, runtime = synodos_app) =="
TEST_ADMIN_DATABASE_URL="$owner_url" TEST_DATABASE_URL="$app_url" \
  pnpm --dir "$ROOT" test:integration 2>&1 | tee "$OUT/integration.txt"

echo "== 5. negative control: a console-created runtime role must be REJECTED =="
psql "$owner_url" -X -q -v runtime_role=console_runtime -f "$ROOT/scripts/db/verify-lockdown.sql" | tee "$OUT/console-role-lockdown.txt"
if grep -q 'OVERALL: PASS' "$OUT/console-role-lockdown.txt"; then
  echo 'console-created role was NOT rejected by verify-lockdown.sql'; exit 1
fi
pnpm --dir "$ROOT/apps/api" exec tsx -e "
  import pg from 'pg';
  import { runtimePrivilegeProblems } from './src/db/startupChecks';
  const pool = new pg.Pool({ connectionString: 'postgres://console_runtime:console_runtime_local@$hostport/$DB' });
  runtimePrivilegeProblems(pool).then(async (problems) => {
    await pool.end();
    console.log(JSON.stringify(problems));
    if (problems.length === 0) { console.error('startup check accepted a console-created role'); process.exit(1); }
  });
" | tee "$OUT/console-role-startup.txt"

echo "NEON EMULATION: PASS"
