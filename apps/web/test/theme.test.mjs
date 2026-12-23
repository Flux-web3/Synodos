import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8');

/** Declarations of the first rule whose selector is exactly `selector`. */
function tokens(selector) {
  const at = css.indexOf(`${selector} {`);
  assert.notEqual(at, -1, `${selector} not found`);
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  return Object.fromEntries(
    body
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d.startsWith('--') || d.startsWith('color-scheme'))
      .map((d) => [d.slice(0, d.indexOf(':')), d.slice(d.indexOf(':') + 1).trim()]),
  );
}

test('the two copies of the dark theme are identical', () => {
  const system = tokens(":root:not([data-theme='light'])");
  assert.ok(Object.keys(system).length > 20);
  assert.deepEqual(tokens(":root[data-theme='dark']"), system);
});

test('every colour token used exists, and dark overrides only tokens light defines', () => {
  const defined = new Set([...css.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
  assert.deepEqual(
    [...used].filter((t) => !defined.has(t)),
    [],
  );
  const light = tokens(':root');
  for (const t of Object.keys(tokens(":root[data-theme='dark']")))
    assert.ok(t in light, `${t} has no light value`);
});
