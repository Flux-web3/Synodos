// Summarise docs/perf/results/stress-*.json into the Markdown tables used in docs/perf/README.md.
//   pnpm --filter @synodos/api exec tsx scripts/load/stress-summary.ts
import { readdirSync, readFileSync } from 'node:fs';

type R = {
  profile: { propositions: number; run: string; seed: number };
  timeline: { catalogSec: number; drainSec: number; exitCodes: (number | null)[] };
  throughput: { jobsPerSecondInWindow: number; maxBacklog: number; finalBacklog: number };
  jobs: { succeeded: number; dead: number; retried: number; defers: number };
  queueWaitMs: { p50: number; p95: number; p99: number; max: number };
  integrity: Record<string, number>;
  api: {
    requests: number;
    requestsPerSecond: number;
    status: Record<string, number>;
    overall: { p50: number; p95: number; p99: number; max: number };
  };
  resources: Record<string, number>;
  slowQueries: { over250ms: number; worst: { ms: number; query: string }[] };
  plans: Record<string, { ms: number; nodes: string[] }>;
  faults: Record<string, unknown>[];
  counts: Record<string, number | string>;
  byKind: { kind: string; n: number; p50: string; p95: string; run_p95: string; run_max: number }[];
};
const dir = new URL('../../../../docs/perf/results/', import.meta.url);
const runs: R[] = readdirSync(dir)
  .filter((f) => /^stress-\d+-run\d+\.json$/.test(f))
  .map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as R)
  .sort(
    (a, b) =>
      a.profile.propositions - b.profile.propositions || a.profile.run.localeCompare(b.profile.run),
  );
const row = (xs: (string | number | null | undefined)[]) =>
  `| ${xs.map((x) => x ?? '—').join(' | ')} |`;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const cv = (xs: number[]) => {
  if (xs.length < 2) return null;
  const m = mean(xs);
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
  return `${Math.round((sd / m) * 100)}%`;
};
const out: string[] = [];
out.push('### Per run');
out.push(
  row([
    'Propositions',
    'Run (seed)',
    'Catalogue s',
    'Jobs/s',
    'Max backlog',
    'End backlog',
    'Succeeded',
    'Dead',
    'Retried',
    'Queue wait p50 / p95 / p99 ms',
    'API req/s',
    'API p50 / p95 / p99 ms',
    'API 5xx',
    'Worker RSS MB',
    'Worker CPU %',
    'PG RSS MB',
    'PG CPU %',
    'Max conns',
  ]),
);
out.push(row(Array(18).fill('---')));
for (const r of runs)
  out.push(
    row([
      r.profile.propositions,
      `${r.profile.run} (${r.profile.seed})`,
      r.timeline.catalogSec,
      r.throughput.jobsPerSecondInWindow,
      r.throughput.maxBacklog,
      r.throughput.finalBacklog,
      r.jobs.succeeded,
      r.jobs.dead,
      r.jobs.retried,
      `${r.queueWaitMs.p50} / ${r.queueWaitMs.p95} / ${r.queueWaitMs.p99}`,
      r.api.requestsPerSecond,
      `${r.api.overall.p50} / ${r.api.overall.p95} / ${r.api.overall.p99}`,
      Object.entries(r.api.status)
        .filter(([k]) => Number(k) >= 500)
        .reduce((a, [, v]) => a + v, 0),
      r.resources.workerRssMbMax,
      r.resources.workerCpuPctMax,
      r.resources.postgresRssMbMax,
      r.resources.postgresCpuPctMax,
      r.resources.connectionsMax,
    ]),
  );
out.push('', '### Variance across repeated runs (coefficient of variation)');
out.push(
  row([
    'Propositions',
    'Runs',
    'Jobs/s mean (CV)',
    'API p95 mean ms (CV)',
    'Queue wait p95 mean ms (CV)',
  ]),
);
out.push(row(Array(5).fill('---')));
for (const n of [...new Set(runs.map((r) => r.profile.propositions))]) {
  const rs = runs.filter((r) => r.profile.propositions === n);
  const j = rs.map((r) => r.throughput.jobsPerSecondInWindow);
  const a = rs.map((r) => r.api.overall.p95);
  const w = rs.map((r) => r.queueWaitMs.p95);
  out.push(
    row([
      n,
      rs.length,
      `${Math.round(mean(j) * 10) / 10} (${cv(j) ?? 'n/a'})`,
      `${Math.round(mean(a))} (${cv(a) ?? 'n/a'})`,
      `${Math.round(mean(w))} (${cv(w) ?? 'n/a'})`,
    ]),
  );
}
out.push('', '### Integrity and fairness (every run)');
out.push(
  row([
    'Propositions',
    'Run',
    'Fairness violations',
    'Max running/queue (limit 4)',
    'Duplicate dedupe keys',
    'Duplicate enqueues accepted / attempted',
    'Identical consecutive signal versions',
    'Duplicate alerts',
    'RUNNING after drain',
    'Worker exit codes',
  ]),
);
out.push(row(Array(10).fill('---')));
for (const r of runs)
  out.push(
    row([
      r.profile.propositions,
      r.profile.run,
      r.integrity.fairnessViolations,
      r.integrity.maxSampledRunningPerQueue,
      r.integrity.duplicateDedupeKeys,
      `${r.integrity.duplicateEnqueueAccepted} / ${r.integrity.duplicateEnqueueAttempts}`,
      r.integrity.identicalConsecutiveSignalVersions,
      r.integrity.duplicateAlerts,
      r.integrity.runningAfterDrain,
      r.timeline.exitCodes.join(','),
    ]),
  );
out.push('', '### Fault recovery');
out.push(
  row([
    'Propositions',
    'Run',
    'SIGKILL worker: held jobs → freed after s',
    'Terminate all conns: DB back / probe job done / all workers heartbeating (s)',
    'PostgreSQL restart: restart s / probe job done / all workers heartbeating (s)',
    'API 5xx',
  ]),
);
out.push(row(Array(6).fill('---')));
for (const r of runs) {
  const f = (name: string) =>
    r.faults.find((x) => String(x.fault).startsWith(name)) as
      Record<string, number | null> | undefined;
  const k = f('SIGKILL');
  const t = f('terminate');
  const p = f('postgresql');
  out.push(
    row([
      r.profile.propositions,
      r.profile.run,
      k ? `${k.heldJobs} → ${k.heldJobsFreedSec ?? 'n/a'}` : '—',
      t ? `${t.dbBackSec} / ${t.probeJobDoneSec} / ${t.allWorkersHeartbeatingSec}` : '—',
      p ? `${p.restartSec} / ${p.probeJobDoneSec} / ${p.allWorkersHeartbeatingSec}` : '—',
      Object.entries(r.api.status)
        .filter(([s]) => Number(s) >= 500)
        .reduce((a, [, v]) => a + v, 0),
    ]),
  );
}
out.push('', '### Job kinds at the largest stage (last run)');
const last = runs.at(-1);
if (last) {
  out.push(row(['Kind', 'Completed', 'Queue wait p50 / p95 ms', 'Run time p95 / max ms']));
  out.push(row(Array(4).fill('---')));
  for (const k of last.byKind)
    out.push(row([k.kind, k.n, `${k.p50} / ${k.p95}`, `${k.run_p95} / ${k.run_max}`]));
  out.push('', '### Hot-query plans at the largest stage');
  for (const [name, p] of Object.entries(last.plans))
    out.push(`- \`${name}\`: ${p.ms} ms — ${p.nodes.join(' → ')}`);
  out.push(
    `- Active statements over 250 ms sampled: ${last.slowQueries.over250ms}; worst: ${
      last.slowQueries.worst
        .slice(0, 3)
        .map((w) => `${w.ms} ms \`${w.query.slice(0, 60)}\``)
        .join('; ') || 'none'
    }`,
  );
}
process.stdout.write(`${out.join('\n')}\n`);
