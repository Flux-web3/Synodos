# Runbook: tests, CI, databases, archives

## 1. Tests

**The tests empty the database they are given.** Never use port 5432 or the cluster `/var/lib/postgresql/16/main`. Make a new server first:

```bash
export D=$(mktemp -d /var/tmp/synodos-test.XXXX) PW=$(openssl rand -hex 16)
echo "$PW" > "$D/pw" && chown -R postgres "$D"
runuser -u postgres -- /usr/lib/postgresql/16/bin/initdb -D "$D/data" -U synodos -A scram-sha-256 --pwfile="$D/pw"
runuser -u postgres -- /usr/lib/postgresql/16/bin/pg_ctl -D "$D/data" -l "$D/log" -o "-p 55451 -k $D" -w start
psql "postgres://synodos:$PW@localhost:55451/postgres" -c 'create database synodos_test'
export TEST_ADMIN_DATABASE_URL="postgres://synodos:$PW@localhost:55451/synodos_test"
export TEST_DATABASE_URL="postgres://synodos_app:synodos_app_local@localhost:55451/synodos_test"
psql "$TEST_ADMIN_DATABASE_URL" -c 'show data_directory'     # must be your new directory
```

| Gate | Command |
| --- | --- |
| Static | `pnpm format:check && pnpm lint && pnpm typecheck && pnpm build && pnpm audit --audit-level high` |
| Unit | `pnpm test:unit && pnpm test:scripts` |
| API and database | `pnpm test:integration` |
| Migrations twice, privileges | as in `.github/workflows/ci.yml`, steps "Migrations" and "Database lockdown" |
| Provider emulation | `PROVIDER=neon EMU_SUPERUSER_URL=… scripts/db/provider-emulation-test.sh`, then `supabase`. **Each run needs its own new, empty server** |
| PgBouncer | `POOLER_ADMIN_URL="$TEST_ADMIN_DATABASE_URL" scripts/db/pooler-transaction-test.sh` |
| Browser, three modes | `pnpm test:e2e`; `E2E_API_MODE=embedded pnpm test:e2e`; `pnpm --filter @synodos/web test:e2e:embedded-staging` |

Two traps, both met on 31 December: a script can end with code 0 although every one of its cases ended with an error, so read the counts; and
servers do not survive a restart of the container, so check `show data_directory` before each run.

## 2. Hosted CI

`.github/workflows/ci.yml` runs for pull requests, for pushes to `main`, and by hand; **not** for a branch without a pull request: the main job, the secret scan and the browser job. It has read access only, uses no secrets,
deploys nothing and starts no worker. `staging-health.yml` only reads a staging address, if one is configured.

| Question | Answer |
| --- | --- |
| Is the PgBouncer correction in the right place? | `apt-get update` is in `d2853c3`, so in PR #11's corrected branch, the portfolio branch and the candidate. **Not in `fix/pr10-migrations` alone**: it arrives there when `main` is merged into it |
| Does a failed installation stop the job? | Yes. GitHub runs the step with `bash -e`, and the run of 31 December stopped there with code 100. Only the normal output is hidden, not the errors |
| Does it work on a clean GitHub runner? | **Not proven.** Only a push can prove it |

After a push, compare the commit of the run with the commit you mean, and read each job:

```bash
gh api "repos/Flux-web3/Synodos/actions/runs?head_sha=<full commit>" --jq '.workflow_runs[]|[.id,.head_sha,.run_attempt,.status,.conclusion]|@tsv'
gh api repos/Flux-web3/Synodos/actions/runs/<run>/jobs --jq '.jobs[]|[.name,.conclusion,(.steps|length)]|@tsv'
```

`success` only counts if the jobs have steps. `skipped` and `cancelled` are not passes. "flaky" in the browser job is a failure to examine.

## 3. The 44 databases

- They are in `/var/lib/postgresql/16/main`, in a container that is temporary. Start setting: the cluster was off on every check of 31 December.
- **Do not start, change, move or delete it.** Do not run `pg_ctlcluster`, `service postgresql start` or tests without a named server.
- Check without starting:

```bash
pg_lsclusters                                                                      # must say: down
/usr/lib/postgresql/16/bin/pg_controldata /var/lib/postgresql/16/main | grep state # shut down
```

- To compare the files, take the checksum of every file except `global/1260` (passwords) and compare with `evidence/original-cluster/` in the archive.
- The cold copy `synodos-evidence-databases-cold.tar` holds the files of all 44. `sh check-databases.sh` in it unpacks them, checks every file and reads every
  table **without a server**. It does not start as it is, because users and passwords were left out.
- **To get a running server from it** (shown on 1 January, 12 seconds), as an ordinary user, into a directory that does not exist yet:

```bash
scripts/release/restore-evidence-databases.sh synodos-evidence-databases-cold.tar /some/new/directory
```

  It checks every file, makes a new cluster with the roles but without passwords, and compares all tables and row counts. Never point anything at the original cluster.
- The other 35 test databases of the cluster are in the earlier archive `synodos-test-history.tar.gz` as exports.

## 4. Archives

Make one: `evidence/pack.sh` in the archive is the script that was used. It refuses to overwrite. It collects the git bundle of all branches, patches, logs and
documents, writes `SHA256SUMS` for every file, and packs with fixed order, owner and dates. No passwords, keys or server settings are included.

Restore, without network, into an empty directory:

```bash
sha256sum -c synodos-owner-handover-2027-01-01.sha256
tar xzf synodos-owner-handover-2027-01-01.tar.gz && cd synodos-owner-handover-2027-01-01
sha256sum -c --quiet SHA256SUMS
git clone synodos-all-branches.bundle ../synodos       # the warning about HEAD is normal
git -C ../synodos bundle verify "$PWD/synodos-all-branches.bundle"
cd ../synodos && git fsck --full && git checkout handover/2027-01-01
git rev-parse origin/candidate/2027-01-01^{tree}                 # 8cfe588c4b3b636e886bafdd44b77e4270b0e442
git rev-parse origin/integration/redesign-2027-01-01^{tree}     # 7a6036f017146e87f0081bf26d6a8fef4b0f1609
```

The archive has no npm packages: `pnpm install` needs the network. `VERIFY.sh` in the archive does all of this by itself, and builds both merge
orders again; it needs only `bash`, `git`, `tar`, `sha256sum`. Run it on the other computer: its last line must be `VERIFY: PASS`.

**Continuing the work does not need an archive**, only a clone ([NEXT-CLAUDE-SESSION](../../NEXT-CLAUDE-SESSION.md)). Archives hold databases, raw logs and replaced candidates.

**An archive in the working container is not a backup.** It counts as stored only when a checksum computed at the other place agrees.
