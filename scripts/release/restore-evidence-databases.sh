#!/usr/bin/env bash
# Makes a running PostgreSQL 16 server from the archive synodos-evidence-databases-cold.tar, in a new directory.
#   restore-evidence-databases.sh <archive.tar> <directory that does not exist yet>
# Run it as an ordinary user, not root. Needs initdb of PostgreSQL 16 (PGBIN), python3, xz and 2 GB of free space.
# The archive has no users and passwords (global/1260). This makes a new cluster, puts the archived files in it and creates
# the two roles again with their old numbers and WITHOUT a password. The server listens on a socket in the directory only.
# `psql -l` also names 35 databases whose files are not in this archive; they are in synodos-test-history.tar.gz.
# It never touches another cluster and deletes nothing.
set -euo pipefail
archive=$(realpath "$1"); [ ! -e "$2" ] || { echo "$2 exists already"; exit 2; }
[ "$(id -u)" != 0 ] || { echo "PostgreSQL does not run as root"; exit 2; }
mkdir -m 700 "$2"; dir=$(realpath "$2"); bin=${PGBIN:-/usr/lib/postgresql/16/bin}; port=${PORT:-55990}
"$bin/postgres" --version | grep -q ' 16\.' || { echo "PostgreSQL 16 is required"; exit 2; }
mkdir "$dir/archive" "$dir/files" "$dir/replaced"
tar xf "$archive" -C "$dir/archive" --no-same-owner --strip-components=1
(cd "$dir/archive" && sha256sum -c --quiet SHA256SUMS)
tar xJf "$dir/archive/data.tar.xz" -C "$dir/files" --no-same-owner
(cd "$dir/files" && sha256sum -c --quiet ../archive/FILES.sha256)
"$bin/initdb" -D "$dir/data" -U postgres -A trust --no-sync >"$dir/initdb.log" 2>&1
for d in pg_xact pg_multixact pg_subtrans pg_commit_ts; do
  mv "$dir/data/$d" "$dir/replaced/"; cp -a "$dir/files/$d" "$dir/data/"
done
cp -a "$dir/files/base/." "$dir/data/base/"
cp "$dir/files/global/pg_control" "$dir/files/global/1262" "$dir/data/global/"
chmod -R go-rwx "$dir/data"
"$bin/pg_resetwal" -f -D "$dir/data" >/dev/null # the write-ahead log is not archived; the server was shut down cleanly
echo 'REINDEX TABLE pg_database;' | "$bin/postgres" --single -P -D "$dir/data" template1 >"$dir/single.log" 2>&1
"$bin/pg_ctl" -D "$dir/data" -l "$dir/server.log" -w start \
  -o "-c listen_addresses= -c unix_socket_directories=$dir -c port=$port -c autovacuum=off" >/dev/null
export PGHOST=$dir PGPORT=$port PGUSER=postgres
psql -qX -v ON_ERROR_STOP=1 -d template1 <<'SQL'
SET allow_system_table_mods = on;
CREATE ROLE synodos SUPERUSER LOGIN;
CREATE ROLE synodos_app LOGIN;
UPDATE pg_authid SET oid = 16384 WHERE rolname = 'synodos';
UPDATE pg_authid SET oid = 16388 WHERE rolname = 'synodos_app';
REINDEX TABLE pg_authid;
SQL
python3 -I - "$dir/archive/expected" <<'PY'
import glob, json, os, subprocess, sys
bad = tables = rows = 0
files = sorted(glob.glob(sys.argv[1] + "/*.json"))
for f in files:
    db = os.path.basename(f)[:-5]
    want = {k: v["rows"] for k, v in json.load(open(f)).get("tables", {}).items() if v.get("ns") != 11}
    def q(sql): return subprocess.run(["psql", "-XAt", "-F", "\t", "-d", db, "-c", sql], check=True, capture_output=True, text=True).stdout.splitlines()
    names = q("select tablename from pg_tables where schemaname = 'public' order by 1")
    got = {n: int(c) for n, c in (l.split("\t") for l in q(" union all ".join(f"select '{n}', count(*) from public.\"{n}\"" for n in names)))} if names else {}
    tables += len(got); rows += sum(got.values())
    if got != want: bad += 1; print("DIFFERENT:", db)
print(f"{len(files) - bad} of {len(files)} databases have the recorded tables and row counts: {tables} tables, {rows} rows")
sys.exit(1 if bad or len(files) != 44 else 0)
PY
echo "running: psql -h $dir -p $port -U postgres -l"
echo "stop:    $bin/pg_ctl -D $dir/data stop"
