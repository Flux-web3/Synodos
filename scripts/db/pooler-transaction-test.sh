#!/usr/bin/env bash
# Transaction-mode pooler compatibility (LOCAL / CI ONLY). A LOCAL SIMULATION of a serverless deployment
# on Supabase, which uses Supavisor in transaction mode on port 6543. It is not Supavisor itself.
#
# Runs PgBouncer in transaction mode with prepared statements disabled (like Supavisor's transaction
# mode) in front of the test database. It then runs the ENTIRE API integration suite with the runtime
# role connecting through the pooler and DATABASE_POOL_MODE=transaction. Owner operations (reset,
# migrations, fixtures) stay on the direct connection, as they must in production.
#
# It also proves the failure it guards against: a client that sends statement_timeout as a startup
# parameter (session mode) is rejected by a transaction pooler.
#
# Requires: pgbouncer on PATH, psql, an owner URL able to ALTER ROLE synodos_app (CI: the service superuser).
# Usage: POOLER_ADMIN_URL=postgres://owner:pw@localhost:5432/synodos_test scripts/db/pooler-transaction-test.sh
set -euo pipefail
: "${POOLER_ADMIN_URL:?POOLER_ADMIN_URL (owner/superuser URL of the *_test database) is required}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'kill "$(cat "$WORK/pgbouncer.pid" 2>/dev/null)" 2>/dev/null || true; sleep 0.5; rm -rf "$WORK"' EXIT

hostport="${POOLER_ADMIN_URL#*@}"; hostport="${hostport%%/*}"
pg_host="${hostport%%:*}"; pg_port="${hostport##*:}"
db="${POOLER_ADMIN_URL##*/}"
POOL_PORT="${POOL_PORT:-6543}"
APP_PW=synodos_app_local # test placeholder (same as the test role), not a secret

# The role-level timeout the API requires in transaction mode (scripts/db/create-app-role.sql).
# Set it if this admin may (CI: the service superuser); otherwise it must already be set (step 2 verifies).
psql "$POOLER_ADMIN_URL" -X -q -c "ALTER ROLE synodos_app SET statement_timeout = '10s'" 2>/dev/null ||
  echo "(could not ALTER ROLE as this admin; relying on an existing role-level setting)"

cat > "$WORK/userlist.txt" <<EOF
"synodos_app" "$APP_PW"
EOF
# server_idle_timeout: several test files have a database of their own. Without it the pooler keeps up to 10 idle
# connections to each for ten minutes, and the 100 that a PostgreSQL server allows run out.
cat > "$WORK/pgbouncer.ini" <<EOF
[databases]
$db = host=$pg_host port=$pg_port dbname=$db
* = host=$pg_host port=$pg_port
[pgbouncer]
listen_addr = 127.0.0.1
listen_port = $POOL_PORT
unix_socket_dir =
auth_type = plain
auth_file = $WORK/userlist.txt
pool_mode = transaction
max_prepared_statements = 0
default_pool_size = 10
max_client_conn = 200
ignore_startup_parameters = application_name,extra_float_digits
server_idle_timeout = 5
logfile = $WORK/pgbouncer.log
pidfile = $WORK/pgbouncer.pid
EOF
# PgBouncer refuses to run as root (CI runners are not root; a root dev container drops to postgres).
if [ "$(id -u)" = 0 ]; then
  chown -R postgres "$WORK"
  sudo -u postgres pgbouncer -d "$WORK/pgbouncer.ini"
else
  pgbouncer -d "$WORK/pgbouncer.ini"
fi
for _ in $(seq 1 20); do
  psql "postgres://synodos_app:$APP_PW@127.0.0.1:$POOL_PORT/$db" -XAtc 'SELECT 1' >/dev/null 2>&1 && break
  sleep 0.5
done
POOLED="postgres://synodos_app:$APP_PW@127.0.0.1:$POOL_PORT/$db"
echo "pooler up: transaction mode, prepared statements disabled"

echo "== 1. a session-mode client (statement_timeout startup parameter) is rejected by the pooler =="
if (cd "$ROOT/apps/api" && node -e "
  const pg = require('pg');
  const c = new pg.Client({ connectionString: '$POOLED', statement_timeout: 10000 });
  c.connect().then(() => c.query('SELECT 1')).then(() => { console.log('UNEXPECTED: accepted'); process.exit(1); })
   .catch((e) => { console.log('rejected as expected: ' + e.message); process.exit(0); });
"); then :; else echo 'pooler accepted a startup parameter it should reject'; exit 1; fi

echo "== 2. transaction mode: the role-level timeout is in effect through the pooler =="
psql "$POOLED" -XAtc "SELECT current_setting('statement_timeout')" | tee "$WORK/timeout.txt"
grep -qx '10s' "$WORK/timeout.txt"

echo "== 3. full API integration suite, runtime role through the transaction pooler =="
(cd "$ROOT" && TEST_DATABASE_URL="$POOLED" TEST_ADMIN_DATABASE_URL="$POOLER_ADMIN_URL" DATABASE_POOL_MODE=transaction \
  pnpm test:integration)
echo "POOLER TRANSACTION MODE: PASS"
