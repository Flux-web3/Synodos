#!/usr/bin/env bash
# Zero-cost logical backup of the staging database: pg_dump (custom format) streamed straight into
# `age` public-key encryption. Plaintext never touches disk, and the machine taking the backup only needs
# the PUBLIC key — the private key stays offline with the founder.
#
#   BACKUP_DATABASE_URL='postgres://<owner>@<host>/<db>?sslmode=verify-full' \
#   BACKUP_AGE_RECIPIENT='age1…'   (public key from: age-keygen -o synodos-backup.key)
#   scripts/db/backup-encrypted.sh [output-dir]
#
# Use the schema OWNER (or a dedicated read-only role) URL from the operator's workstation. Never store it
# on the hosting platform. pg_dump must be the same major version as the server or newer.
# Output: synodos-<db>-<UTC timestamp>.dump.age and a .sha256 next to it. Nothing is uploaded anywhere.
set -euo pipefail
umask 077
: "${BACKUP_DATABASE_URL:?BACKUP_DATABASE_URL is required}"
: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT (age public key) is required}"
command -v age >/dev/null || { echo 'age is required (https://age-encryption.org)'; exit 1; }
out_dir="${1:-.}"
mkdir -p "$out_dir"
db="$(psql "$BACKUP_DATABASE_URL" -X -At -c 'SELECT current_database()')"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$out_dir/synodos-$db-$stamp.dump.age"
migrations="$(psql "$BACKUP_DATABASE_URL" -X -At -c 'SELECT count(*) FROM schema_migrations')"

pg_dump "$BACKUP_DATABASE_URL" --format=custom --no-owner --no-privileges --compress=6 \
  | age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$file"
(cd "$out_dir" && sha256sum "$(basename "$file")" > "$(basename "$file").sha256")
echo "backup written: $file ($(du -h "$file" | cut -f1)), migrations=$migrations"
echo "store it on encrypted local storage plus one offline copy; test a restore monthly (runbook)."
