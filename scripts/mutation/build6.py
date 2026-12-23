#!/usr/bin/env python3
"""Build 6 mutation campaign (closed paper loop). LOCAL ONLY.

  MUTATION_ADMIN_URL=postgres://owner:pw@host:port/postgres python3 scripts/mutation/build6.py [--checkout <dir> ...] [--only A1,S7] [--out docs/perf/...json]

Each --checkout is a separate, installed and built working copy (default: this one); mutants are spread over
them and run in parallel, each checkout on its own *_test databases. Rules:
  * a mutant must match its anchor exactly once, or the campaign aborts (nothing is "killed" by a typo);
  * every checkout must be GREEN unmutated first;
  * KILLED needs at least one test that ran and failed an ASSERTION. If tests failed only by throwing or timing
    out the result is ERRORED (investigated by hand, never counted as a kill). A run where no test executed
    (compile, import or environment error) is INVALID;
  * a mutant that survives its target file is re-run against the whole package suite before it is SURVIVED;
  * the original is restored from a backup copy taken before the first mutation (never from Git) and its
    SHA-256 is verified after every mutant.
"""
import argparse, concurrent.futures as cf, hashlib, json, os, queue, re, shutil, subprocess, sys, tempfile, time
from urllib.parse import urlsplit

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DOM, API = 'packages/domain', 'apps/api'
SET = f'{DOM}/src/settlement/market.ts'
BIN = f'{DOM}/src/forecasts/binary.ts'
SCO = f'{DOM}/src/scoring/forecast.ts'
SVC = f'{API}/src/trading/paperService.ts'
RES = f'{API}/src/loop/resolution.ts'
REP = f'{API}/src/trading/repository.ts'
JOB = f'{API}/src/intel/jobs.ts'
PRC = f'{API}/src/intel/processing.ts'
OPS = f'{API}/src/intel/ops.ts'
STL = f'{API}/src/loop/marketSettlement.ts'
FCS = f'{API}/src/loop/forecasts.ts'
ANA = f'{API}/src/loop/analytics.ts'
MIG = f'{API}/migrations/0015_close_the_paper_loop.sql'

# id, file, anchor (must be unique), replacement, what the mutation breaks
MUTANTS = [
    # --- domain arithmetic and validation
    ('D1', SET, 'const won = r.outcomeId === b.outcomeId;', 'const won = r.outcomeId !== b.outcomeId;', 'pays losers instead of winners'),
    ('D2', SET, "payout: b.costBasis, realizedPnl: ZERO", "payout: ZERO, realizedPnl: b.costBasis.negated()", 'VOID does not refund'),
    ('D3', SET, "if (r.status === 'DISPUTED') return null;", "if (r.status === 'DISPUTED') return { basis: 'VOID', payout: b.costBasis, realizedPnl: ZERO };", 'a dispute moves money'),
    ('D4', SET, 'return target.payout.minus(alreadyPaid);', 'return target.payout;', 'corrections ignore what was already paid'),
    ('D5', BIN, "if (input.probabilityNo != null && !probability(input.probabilityNo, 'probabilityNo').equals(no))", 'if (false)', 'YES + NO need not equal 1'),
    ('D6', BIN, 'now.getTime() < f.expiresAt.getTime();', 'now.getTime() <= f.expiresAt.getTime();', 'forecast still active at its expiry instant'),
    ('D7', BIN, 'new Date(Math.min(createdAt.getTime() + ttl * 1000, marketCloseTime.getTime()))', 'new Date(createdAt.getTime() + ttl * 1000)', 'forecast outlives the market close'),
    ('D8', SCO, "const key = `${yes ? 'Y' : 'N'}${clamped.toString()}`;", 'const key = clamped.toString();', 'log-loss memo mixes outcomes'),
    # --- durable execution and the resolution race
    ('A1', SVC, 'if (await effectiveResolution(tx, a.marketId))', 'if (false)', 'fill transaction does not re-check the resolution'),
    ('A2', SVC, "await lockMarketResolution(tx, a.marketId, 'shared');", '', 'fill transaction does not lock out resolutions'),
    ('A3', SVC, """        await lockMarketResolution(tx, e.ctx.market.marketId, 'shared');
        await assertMarketUnresolved(tx, e.ctx.market.marketId);
        // Every entry, manual or signal, is authorized here: an activation either committed first (refused
        // now) or waits until this entry is committed (and stops it before its fill).
        await lockKillSwitch(tx, 'shared');
        await assertEntriesAllowed(tx);
        // Risk reservation: serialise entries per portfolio and re-check cash/exposure net of open reservations.
        // NO KEY: an exit or a rejection of the same user holds the market row while it refers to the
        // portfolio. A plain FOR UPDATE would make it wait here, and this entry for the market: a deadlock.
        await lockPortfolio(tx);
""", """        await lockPortfolio(tx);
        await lockMarketResolution(tx, e.ctx.market.marketId, 'shared');
        await assertMarketUnresolved(tx, e.ctx.market.marketId);
        await lockKillSwitch(tx, 'shared');
        await assertEntriesAllowed(tx);
""", 'lock order inverted (portfolio before resolution): deadlock with a fill'),
    ('A4', SVC, 'await assertMarketUnresolved(tx, e.ctx.market.marketId);', '', 'entries authorized on a resolved market'),
    ('A5', SVC, 'await assertMarketUnresolved(tx, r.market_id);', '', 'exits authorized on a resolved market'),
    ('A6', SVC, 'const expired = now.getTime() >= new Date(p.authorizedAt).getTime() + p.deadlineMs;', 'const expired = false;', 'stale orders are filled after the deadline'),
    ('A7', SVC, '      await fn(tx);\n      await ctx.complete(tx);', '      await fn(tx);', 'job acknowledgement not in the effects transaction'),
    ('A8', SVC, '      await ctx.fence(tx);\n      await fn(tx);\n      await ctx.complete(tx);', '      await fn(tx);\n      await ctx.complete(tx).catch(() => undefined);', 'a stale worker can commit (no fence, ack refusal ignored)'),
    ('A9', SVC, 'p.profile.version !== ord.capability_version ||', 'false ||', 'frozen capability version not checked against the order'),
    ('A10', SVC, 'p.feeSchedule.version !== ord.fee_schedule_version', 'false', 'frozen fee schedule version not checked against the order'),
    ('A11', SVC, """    await transitionOrder(tx, a.orderId, 'AUTHORIZED', ['EXPIRED'], actor, reason, a.correlationId);
    await tx.query(`UPDATE orders SET reserved_amount = 0, cancel_reason""", """    await transitionOrder(tx, a.orderId, 'AUTHORIZED', ['EXPIRED'], actor, reason, a.correlationId);
    await tx.query(`UPDATE orders SET cancel_reason""", 'an expired order keeps its cash reservation'),
    ('A12', SVC, "if (ord.status !== 'AUTHORIZED') return;", '', 'already executed orders are simulated again'),
    # --- resolution chain
    ('R1', RES, "if (provider.dataClass !== 'SYNTHETIC') return { checked: 0, recorded: 0 };", '', 'a non-SYNTHETIC provider may resolve markets'),
    ('R2', RES, "if (m[0].data_class !== 'SYNTHETIC')", 'if (false)', 'non-SYNTHETIC markets may be resolved'),
    ('R3', RES, 'if ((head?.event_id ?? null) !== input.supersedesEventId)', 'if (false)', 'stale head accepted by the service'),
    ('R4', RES, "'SETTLE_MARKET',\n      { marketId: input.marketId, eventId },", "'SETTLE_MARKET',\n      { marketId: input.marketId, eventId: input.supersedesEventId ?? eventId },", 'a correction enqueues settlement of the superseded event'),
    ('R5', RES, 'input.outcomeId !== null &&\n      !m[0]', 'false &&\n      !m[0]', 'unknown outcome accepted'),
    ('R6', RES, 'ORDER BY ${NEWEST} DESC LIMIT 1', 'ORDER BY id DESC LIMIT 1', 'event ids sorted as text: 9 counts as newer than 10'),
    ('R7', RES, 'WHERE market_id = $1 ORDER BY ${NEWEST}`', 'WHERE market_id = $1 ORDER BY id`', 'the resolution history is listed in text order'),
    # --- market reference rows
    ('U1', REP, 'ON CONFLICT DO NOTHING`,', 'ON CONFLICT (market_id) DO NOTHING`,', 'simultaneous first entries on a market fail on its second unique key'),
    ('U2', REP, "throw new Error('another market is already registered under this venue market id');", '', 'a market clashing on its venue id is silently not stored'),
    # --- deferral limit
    ('J1', JOB, "if ('ok' in result && result.defer && job.defer_count >= MAX_DEFERS)", 'if (false)', 'a job may be deferred without any limit'),
    ('J2', JOB, "error: new PermanentJobError(\n        `still blocked after ${MAX_DEFERS} deferrals: ${result.defer.reason}`,\n      ),\n    };", 'ok: true };', 'a job out of deferrals counts as done although its work was not'),
    ('J3', PRC, ' && job.defer_count < MAX_DEFERS', '', 'evaluation is never planned while the catalogue is busy'),
    ('J4', OPS, 'attempts = 0, defer_count = 0, run_after', 'attempts = 0, run_after', 'an operator retry gets no new deferrals'),
    # --- settlement
    ('S1', STL, 'if (!r.skipped && r.inFlight > 0)', 'if (false)', 'settlement does not wait for in-flight executions'),
    ('S2', STL, 'return head && head.event_id === eventId ? head : null;', 'return head;', 'a superseded event applied after the head moved mid-run'),
    ('S3', STL, "if (head.event_id !== eventId) return { ...out, skipped: 'SUPERSEDED' };", '', 'a job for a superseded event is not skipped'),
    ('S4', STL, "if (viaProposition) return 'SKIPPED';", '', 'cross-path report not skipped'),
    ('S5', STL, "const realized = dec(p.realized_pnl).plus(target.realizedPnl);", 'const realized = target.realizedPnl;', 'settlement discards P&L realized by an earlier partial exit'),
    ('S7', STL, '[marketId, eventId, [...visited], BATCH],', '[marketId, eventId, [...done, ...visited], BATCH],', 'a correction overtaking a settlement in progress is lost'),
    ('S6', STL, 'const realized = dec(p.realized_pnl).plus(priorCorrections).plus(delta);', 'const realized = dec(p.realized_pnl).plus(delta);', 'corrected P&L on the timeline omits earlier corrections'),
    # --- forecasts
    ('F1', FCS, 'WHERE f.id = $1 AND f.user_id = $2`,\n    [forecastId, userId],', 'WHERE f.id = $1 AND $2::uuid IS NOT NULL`,\n    [forecastId, userId],', "an entry may use another user's forecast"),
    ('F2', FCS, 'if (!isForecastActive({ expiresAt: f.expires_at }, now))', 'if (false)', 'an expired forecast authorizes an entry'),
    ('F3', FCS, 'if (replayed && row.request_hash !== requestHash)', 'if (false)', 'idempotency key reused for a different forecast'),
    ('F4', FCS, "await lockMarketResolution(tx, ctx.market.marketId, 'shared');", '', 'forecast can be recorded after the outcome'),
    ('F5', FCS, 'if (f.market_id !== marketId || f.outcome_id !== outcomeId)', 'if (f.market_id !== marketId)', "a forecast for the other outcome authorizes an entry"),
    # --- analytics
    ('N1', ANA, '      AND ($2::text IS NULL OR f.model_id = $2)', '      OR ($2::text IS NULL OR f.model_id = $2)', 'analytics not scoped to the user'),
    ('N2', ANA, "(i) => i.status === 'YES' || i.status === 'NO' || i.status === 'VOID',", "(i) => i.status !== 'UNRESOLVED',", 'disputed forecasts reach the scoring engine'),
    # --- database guards
    ('M1', MIG, """CREATE TRIGGER market_resolution_events_chain_guard BEFORE INSERT ON market_resolution_events
  FOR EACH ROW EXECUTE FUNCTION market_resolution_chain_guard();""", '', 'resolution chain guard missing'),
    ('M2', MIG, """CREATE TRIGGER market_settlements_path_guard BEFORE INSERT ON market_settlements
  FOR EACH ROW EXECUTE FUNCTION market_settlements_guard();""", '', 'market path may pay a proposition-settled report'),
    ('M3', MIG, """CREATE TRIGGER paper_settlements_path_guard BEFORE INSERT ON paper_settlements
  FOR EACH ROW EXECUTE FUNCTION paper_settlements_guard();""", '', 'proposition path may pay a market-settled report'),
    ('M4', MIG, """CREATE TRIGGER market_settlements_append_only BEFORE UPDATE OR DELETE ON market_settlements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();""", '', 'settlement records can be rewritten by the owner'),
    ('M5', MIG, ' OR NEW.forecast_id IS DISTINCT FROM OLD.forecast_id', '', "a report's forecast link can be changed"),
]
TARGET = {DOM: ['test/forecast-settlement.test.ts', 'test/scoring.test.ts'], API: ['test/paper-loop.test.ts']}
# vitest reports failed .rejects/.resolves assertions with these messages under a plain Error name
ASSERTION = re.compile(r'AssertionError|Error: promise (resolved|rejected) .* instead of (rejecting|resolving)|Error: expected ', re.S)
sha = lambda b: hashlib.sha256(b).hexdigest()
read = lambda p: open(p, 'rb').read()


def owner_url(database):
    """MUTATION_ADMIN_URL with another database. No default: the campaign drops databases on that server."""
    url = os.environ.get('MUTATION_ADMIN_URL') or sys.exit('MUTATION_ADMIN_URL is not set: owner URL of a disposable PostgreSQL server')
    return urlsplit(url)._replace(path=f'/{database}')


def suite(co, shard, pkg, files):
    env = dict(os.environ)
    owner = owner_url(f'synodos_mut{shard}_test')
    env['TEST_ADMIN_DATABASE_URL'] = owner.geturl()
    env['TEST_DATABASE_URL'] = owner._replace(netloc='synodos_app:synodos_app_local@' + owner.netloc.rpartition('@')[2]).geturl()
    with tempfile.NamedTemporaryFile(suffix='.json') as f:
        r = subprocess.run(['npx', 'vitest', 'run', *files, '--reporter=json', f'--outputFile={f.name}'],
                           cwd=os.path.join(co, pkg), env=env, capture_output=True, text=True)
        try:
            d = json.load(open(f.name))
        except ValueError:
            return {'ran': 0, 'failed': [], 'log': (r.stdout + r.stderr)[-600:]}
    tests = [t for s in d['testResults'] for t in s['assertionResults'] if t['status'] in ('passed', 'failed')]
    bad = [{'test': t['fullName'], 'why': (t['failureMessages'] or ['?'])[0].split('\n')[0][:200],
            'assertion': any(ASSERTION.match(x) for x in t['failureMessages'])} for t in tests if t['status'] == 'failed']
    broken = [s['message'][:300] for s in d['testResults'] if s['status'] == 'failed' and not s['assertionResults']]
    return {'ran': len(tests), 'failed': bad, 'log': ' | '.join(broken)}


def one(co, shard, m, backup):
    mid, rel, old, new, what = m
    path = os.path.join(co, rel)
    orig = read(backup)
    text = orig.decode()
    assert text.count(old) == 1, mid
    pkg = DOM if rel.startswith(DOM) else API
    t = time.time()
    try:
        open(path, 'w').write(text.replace(old, new))
        assert sha(read(path)) != sha(orig), f'{mid}: no change applied'
        r, scope = suite(co, shard, pkg, TARGET[pkg]), 'target files'
        if r['ran'] and not r['failed'] and not r['log']:
            r, scope = suite(co, shard, pkg, []), 'whole package'
    finally:
        shutil.copyfile(backup, path)
    assert sha(read(path)) == sha(orig), f'{mid}: restore failed'
    status = 'KILLED' if any(f['assertion'] for f in r['failed']) else 'ERRORED' if r['failed'] else 'SURVIVED' if r['ran'] and not r['log'] else 'INVALID'
    line = text[:text.index(old)].count('\n') + 1
    print(f"{mid:4} {status:9} {rel.split('/')[-1]}:{line} {what} [{len(r['failed'])}/{r['ran']} failed, {scope}, {time.time()-t:.0f}s]", flush=True)
    return {'id': mid, 'file': rel, 'line': line, 'breaks': what, 'status': status, 'scope': scope, 'testsRun': r['ran'],
            'failedTests': r['failed'], **({'log': r['log']} if r['log'] else {})}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--checkout', action='append')
    ap.add_argument('--only')
    ap.add_argument('--out')
    ap.add_argument('--check', action='store_true', help='verify the anchors only')
    a = ap.parse_args()
    cos = [os.path.abspath(c) for c in (a.checkout or [ROOT])]
    todo = [m for m in MUTANTS if not a.only or m[0] in a.only.split(',')]
    assert len({m[0] for m in MUTANTS}) == len(MUTANTS), 'duplicate mutant id'
    for m in todo:
        for co in cos:
            n = read(os.path.join(co, m[1])).decode().count(m[2])
            if n != 1:
                sys.exit(f'{m[0]}: anchor found {n} times in {m[1]} ({co})')
    if a.check:
        return print(f'{len(todo)} mutants: every anchor is unique')
    with tempfile.TemporaryDirectory() as tmp:
        backups = {}
        for i, co in enumerate(cos):
            for rel in {m[1] for m in todo}:
                backups[i, rel] = os.path.join(tmp, f'{i}-{rel.replace("/", "_")}')
                shutil.copyfile(os.path.join(co, rel), backups[i, rel])
        for i in range(len(cos)):  # one at a time: the first run creates cluster-wide roles
            subprocess.run(['psql', '-qX', owner_url('postgres').geturl(), '-c', f'CREATE DATABASE synodos_mut{i}_test'],
                           capture_output=True)
        def green(i):
            for pkg in {DOM if m[1].startswith(DOM) else API for m in todo}:
                r = suite(cos[i], i, pkg, [])
                if r['failed'] or r['log'] or not r['ran']:
                    raise SystemExit(f'checkout {cos[i]} is not green before mutation: {r}')
        for i in range(len(cos)):
            green(i)
        print(f'{len(cos)} checkout(s) green; {len(todo)} mutants', flush=True)
        q = queue.Queue()
        for m in todo:
            q.put(m)
        def worker(i):
            out = []
            while True:
                try:
                    m = q.get_nowait()
                except queue.Empty:
                    return out
                out.append(one(cos[i], i, m, backups[i, m[1]]))
        with cf.ThreadPoolExecutor(len(cos)) as ex:
            res = [r for f in [ex.submit(worker, i) for i in range(len(cos))] for r in f.result()]
    order = [m[0] for m in MUTANTS]
    res.sort(key=lambda r: order.index(r['id']))
    tally = {s: sum(r['status'] == s for r in res) for s in ('KILLED', 'ERRORED', 'SURVIVED', 'INVALID')}
    print(json.dumps(tally))
    if a.out:
        head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=cos[0], capture_output=True, text=True).stdout.strip()
        json.dump({'harness': 'scripts/mutation/build6.py', 'commit': head, 'tally': tally, 'mutants': res}, open(a.out, 'w'), indent=2)
    sys.exit(0 if tally['KILLED'] == len(res) else 1)


main()
