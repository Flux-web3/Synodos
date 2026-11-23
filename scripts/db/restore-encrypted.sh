#!/usr/bin/env bash
# Restore an encrypted logical backup into an EMPTY database, re-apply least-privilege grants and run the
# lockdown verification. Refuses a target that already has tables (no accidental overwrite).
#
#   RESTORE_DATABASE_URL='postgres://<owner>@<host>/<empty db>' \
#   AGE_IDENTITY_FILE=/secure/path/synodos-backup.key \
#   scripts/db/restore-encrypted.sh synodos-<db>-<stamp>.dump.age
#
# Prerequisite on the target cluster: the runtime role exists (scripts/db/create-app-role.sql).
set -euo pipefail
: "${RESTORE_DATABASE_URL:?RESTORE_DATABASE_URL is required}"
: "${AGE_IDENTITY_FILE:?AGE_IDENTITY_FILE (age private key file) is required}"
file="${1:?usage: restore-encrypted.sh <backup.dump.age>}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Integrity first: the checksum file is mandatory (age also authenticates the ciphertext on decryption).
[ -f "$file.sha256" ] || { echo "missing $file.sha256: refusing to restore an unverified file"; exit 1; }
(cd "$(dirname "$file")" && sha256sum --check --quiet "$(basename "$file").sha256")
existing="$(psql "$RESTORE_DATABASE_URL" -X -At -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
if [ "$existing" != "0" ]; then echo "target has $existing tables in public: refusing to restore over it"; exit 1; fi
psql "$RESTORE_DATABASE_URL" -X -At -c "SELECT 1 FROM pg_roles WHERE rolname = 'synodos_app'" | grep -q 1 \
  || { echo 'role synodos_app is missing: run scripts/db/create-app-role.sql first'; exit 1; }

age --decrypt --identity "$AGE_IDENTITY_FILE" "$file" \
  | pg_restore --dbname "$RESTORE_DATABASE_URL" --no-owner --no-privileges --exit-on-error --single-transaction
psql "$RESTORE_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c 'SELECT apply_app_grants()' >/dev/null
if ! psql "$RESTORE_DATABASE_URL" -X -q -v runtime_role=synodos_app -f "$ROOT/scripts/db/verify-lockdown.sql" \
  | tee /dev/stderr | grep -q 'OVERALL: PASS'; then
  # Fail closed: the runtime role can no longer connect to this database until an operator fixes it.
  db="$(psql "$RESTORE_DATABASE_URL" -X -At -c 'SELECT current_database()')"
  psql "$RESTORE_DATABASE_URL" -X -q -c "REVOKE CONNECT ON DATABASE \"$db\" FROM PUBLIC, synodos_app"
  echo "RESTORED, BUT LOCKDOWN FAILED: runtime CONNECT revoked on $db; do not point the application at it"
  exit 1
fi
echo "restore complete and lockdown PASS: $(psql "$RESTORE_DATABASE_URL" -X -At -c 'SELECT count(*) FROM schema_migrations') migrations"
