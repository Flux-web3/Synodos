// Deployment-configuration validation for the single Vercel project (no deployment is made).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SCHEDULED_TRIGGER_PATH } from '../src/lib/stagingGate.ts';

const cfg = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

test('the cron targets the bearer-authenticated reconcile trigger', () => {
  assert.equal(cfg.crons.length, 1);
  assert.equal(cfg.crons[0].path, SCHEDULED_TRIGGER_PATH);
});

test('the cron runs at most once a day (Hobby rejects more frequent schedules at deploy time)', () => {
  const [minute, hour, dom, month, dow] = cfg.crons[0].schedule.split(' ');
  for (const field of [minute, hour]) assert.match(field, /^\d+$/, 'fixed minute and hour');
  assert.deepEqual([dom, month, dow], ['*', '*', '*']);
});

test('the build produces the API bundle before the web app (embedded mode loads it at runtime)', () => {
  const api = cfg.buildCommand.indexOf('@synodos/api build');
  const web = cfg.buildCommand.indexOf('@synodos/web build');
  assert.ok(api >= 0 && web > api);
  assert.equal(cfg.installCommand, 'pnpm install --frozen-lockfile');
});

test('the API route has a bounded duration within the Hobby limit', () => {
  const d = cfg.functions['src/app/api/[...path]/route.ts'].maxDuration;
  assert.ok(d > 0 && d <= 60);
});
