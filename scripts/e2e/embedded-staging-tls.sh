#!/usr/bin/env bash
# TEST FIXTURE ONLY (embedded-staging E2E, apps/web/playwright.embedded-staging.config.ts).
#
# Creates a throwaway certificate authority plus one server certificate for `localhost` / 127.0.0.1, and
# turns on TLS in the E2E PostgreSQL server with that certificate. The application under test then
# connects with DATABASE_SSL=verify-full and DATABASE_SSL_CA_FILE=<dir>/ca.crt: real certificate and
# host verification, exactly as staging requires. Nothing here relaxes the application's checks.
#
# The same certificate also serves the local HTTPS edge (apps/web/e2e-embedded-staging/stack.mjs).
# Keys are generated per run into $E2E_TLS_DIR (gitignored) and are never committed or reused.
#
# Where the PostgreSQL server runs:
#   - PG_DOCKER_CONTAINER=<id>  CI service container (files copied in; psql runs inside as the superuser
#                               named by PG_SUPERUSER, default `synodos`).
#   - otherwise                 the local Debian/Ubuntu cluster, configured as the `postgres` OS user
#                               (needs root or sudo). Set PG_TLS_SKIP_SERVER=1 if your server already
#                               presents a certificate for `localhost` signed by $E2E_TLS_DIR/ca.crt.
set -euo pipefail

DIR="${E2E_TLS_DIR:?E2E_TLS_DIR is required}"
mkdir -p "$DIR"
cd "$DIR"

# (Re)generate when missing or within an hour of expiry (the throwaway certificates live 2 days, so a
# long-lived local checkout would otherwise fail later with "certificate has expired").
if [[ ! -f ca.crt || ! -f server.crt || ! -f server.key ]] ||
  ! openssl x509 -in ca.crt -noout -checkend 3600 >/dev/null 2>&1 ||
  ! openssl x509 -in server.crt -noout -checkend 3600 >/dev/null 2>&1; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=SYNODOS E2E test CA (throwaway)" \
    -keyout ca.key -out ca.crt >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout server.key -out server.csr >/dev/null 2>&1
  printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' > ext.cnf
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 2 \
    -extfile ext.cnf -out server.crt >/dev/null 2>&1
  rm -f server.csr ext.cnf ca.srl
  chmod 600 ca.key server.key
fi

if [[ "${PG_TLS_SKIP_SERVER:-}" == "1" ]]; then
  echo "[e2e-tls] certificates ready in $DIR (server configuration skipped)"
  exit 0
fi

# ALTER SYSTEM cannot run inside a transaction block, so each statement is its own -c.
sql_args() {
  local d="$1"
  printf '%s\0' -c "ALTER SYSTEM SET ssl_cert_file = '$d/server.crt'" \
    -c "ALTER SYSTEM SET ssl_key_file = '$d/server.key'" \
    -c "ALTER SYSTEM SET ssl_ca_file = ''" \
    -c "ALTER SYSTEM SET ssl = on" \
    -c "SELECT pg_reload_conf()"
}

if [[ -n "${PG_DOCKER_CONTAINER:-}" ]]; then
  SERVER_DIR=/var/lib/postgresql/e2e-tls
  docker exec "$PG_DOCKER_CONTAINER" mkdir -p "$SERVER_DIR"
  docker cp server.crt "$PG_DOCKER_CONTAINER:$SERVER_DIR/server.crt"
  docker cp server.key "$PG_DOCKER_CONTAINER:$SERVER_DIR/server.key"
  docker exec "$PG_DOCKER_CONTAINER" sh -c "chown -R postgres:postgres $SERVER_DIR && chmod 600 $SERVER_DIR/server.key"
  mapfile -d '' ARGS < <(sql_args "$SERVER_DIR")
  docker exec -u postgres "$PG_DOCKER_CONTAINER" psql -v ON_ERROR_STOP=1 -U "${PG_SUPERUSER:-synodos}" \
    -d postgres "${ARGS[@]}" >/dev/null
else
  SERVER_DIR=/var/lib/postgresql/e2e-tls
  as_postgres() { if [[ $(id -u) -eq 0 ]]; then runuser -u postgres -- "$@"; else sudo -u postgres "$@"; fi; }
  if [[ $(id -u) -eq 0 ]]; then SUDO=(); else SUDO=(sudo); fi
  "${SUDO[@]}" mkdir -p "$SERVER_DIR"
  "${SUDO[@]}" cp server.crt server.key "$SERVER_DIR/"
  "${SUDO[@]}" chown -R postgres:postgres "$SERVER_DIR"
  "${SUDO[@]}" chmod 600 "$SERVER_DIR/server.key"
  mapfile -d '' ARGS < <(sql_args "$SERVER_DIR")
  as_postgres psql -v ON_ERROR_STOP=1 -p "${PG_PORT:-5432}" -d postgres "${ARGS[@]}" >/dev/null
fi
echo "[e2e-tls] PostgreSQL TLS enabled with the throwaway test CA ($DIR/ca.crt)"
