// Unit tests for the offline paper-action policy used by api() (node --test; Node strips TS types).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPaperAction, offlineRefusal } from '../src/lib/offlineGuard.ts';

const PAPER = [
  ['POST', '/paper/entries'],
  ['POST', '/paper/reports/7a0c/exit'],
  ['POST', '/signals/1b2c/actions/3d4e/paper-entry'],
  ['POST', '/signals/1b2c/actions/3d4e/paper-entry?x=1'],
  ['post', '/paper/preview'],
];
const NOT_PAPER = [
  ['GET', '/paper/entries'],
  ['GET', '/signals/1b2c'],
  ['PUT', '/watchlist/prop-1'],
  ['PUT', '/alerts/preferences'],
  ['POST', '/alerts/9/read'],
  ['POST', '/auth/logout'],
];

test('every paper mutation is classified as a paper action; reads and non-paper writes are not', () => {
  for (const [m, p] of PAPER) assert.equal(isPaperAction(m, p), true, `${m} ${p}`);
  for (const [m, p] of NOT_PAPER) assert.equal(isPaperAction(m, p), false, `${m} ${p}`);
});

test('offline: paper actions are refused before sending; online: nothing is refused', () => {
  for (const [m, p] of PAPER) {
    assert.deepEqual(offlineRefusal(m, p, false)?.code, 'OFFLINE', `${m} ${p}`);
    assert.equal(offlineRefusal(m, p, true), null);
  }
  for (const [m, p] of NOT_PAPER) assert.equal(offlineRefusal(m, p, false), null, `${m} ${p}`);
});
