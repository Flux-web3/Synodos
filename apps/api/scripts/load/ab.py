#!/usr/bin/env python3
"""Interleaved A/B/C attribution of pipeline wall time. LOCAL ONLY, $0, SYNTHETIC data.

Each round runs every arm once on a fresh database, and the arm order rotates by one per round, so drift of
the machine hits all arms alike. Paired ratios (same round) are the evidence; single runs are not.

  python3 apps/api/scripts/load/ab.py --profile medium --rounds 10 --out docs/perf/results/ab-medium.json \\
      --arm build4=/path/to/build4-worktree --arm no0016=.:jobs_queue_claim_idx --arm build6=.

An arm is <name>=<repository checkout>[:<index to drop after migrating>]. Checkouts must have their
dependencies installed and contain this version of harness.ts. The first arm is the reference.
"""
import argparse, json, os, random, statistics as st, subprocess, tempfile, time

p = argparse.ArgumentParser()
p.add_argument('--profile', default='medium')
p.add_argument('--rounds', type=int, default=10)
p.add_argument('--arm', action='append', required=True)
p.add_argument('--out', required=True)
a = p.parse_args()
arms = {}
for s in a.arm:
    name, _, spec = s.partition('=')
    path, _, index = spec.partition(':')
    arms[name] = (os.path.abspath(path), index)
names = list(arms)


def run(name):
    path, index = arms[name]
    with tempfile.NamedTemporaryFile(suffix='.json') as f:
        cmd = ['npx', 'tsx', 'scripts/load/harness.ts', '--profile', a.profile, '--variants', 'optimized',
               '--pipeline-only', '--out', f.name] + (['--drop-index', index] if index else [])
        subprocess.run(cmd, cwd=os.path.join(path, 'apps/api'), check=True, stdout=subprocess.DEVNULL)
        r = json.load(open(f.name))['pipeline'][0]
    assert r['counts']['dead_jobs'] == 0 and r['counts']['unfinished_jobs'] == 0, r['counts']
    kinds = {k['kind']: k['total_ms'] for k in r['kinds']}
    return {'arm': name, 'wallMs': r['wallMs'], 'jobs': r['jobs']['claimed'], 'load1': os.getloadavg()[0],
            'signalVersions': r['counts']['signal_versions'], 'kindTotalMs': kinds}


def ci(xs):
    """Percentile bootstrap 95 % interval of the median (fixed seed)."""
    rnd = random.Random(1)
    m = sorted(st.median(rnd.choices(xs, k=len(xs))) for _ in range(10000))
    return [round(m[250], 3), round(m[9749], 3)]


rounds = []
for i in range(a.rounds):
    k = i % len(names)
    rounds.append([run(n) for n in names[k:] + names[:k]])
    print(i + 1, {r['arm']: r['wallMs'] for r in rounds[-1]}, flush=True)
by = {n: [next(r['wallMs'] for r in rd if r['arm'] == n) for rd in rounds] for n in names}
summary = {n: {'medianMs': st.median(v), 'meanMs': round(st.mean(v)), 'cvPercent': round(100 * st.stdev(v) / st.mean(v), 1),
               'minMs': min(v), 'maxMs': max(v)} for n, v in by.items()}
pairs = {}
for x in names:
    for y in names:
        if names.index(y) > names.index(x):
            q = [b / c for b, c in zip(by[y], by[x])]
            pairs[f'{y}/{x}'] = {'medianRatio': round(st.median(q), 3), 'ci95': ci(q), 'ratios': [round(z, 3) for z in q]}
sha = {n: subprocess.run(['git', 'rev-parse', '--short', 'HEAD'], cwd=v[0], capture_output=True, text=True).stdout.strip()
       + (f' without {v[1]}' if v[1] else '') for n, v in arms.items()}
cpu = next((l.split(':')[1].strip() for l in open('/proc/cpuinfo') if l.startswith('model name')), '')
json.dump({'harness': 'apps/api/scripts/load/ab.py', 'profile': a.profile, 'rounds': a.rounds, 'arms': sha,
           'environment': {'cpu': cpu, 'cpus': os.cpu_count(),
                           'node': subprocess.run(['node', '-v'], capture_output=True, text=True).stdout.strip()},
           'measuredAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
           'dataClass': 'SYNTHETIC', 'summary': summary, 'pairedRatios': pairs, 'runs': rounds},
          open(a.out, 'w'), indent=2)
print(json.dumps({'summary': summary, 'paired': {k: [v['medianRatio'], v['ci95']] for k, v in pairs.items()}}, indent=1))
