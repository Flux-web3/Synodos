// pnpm test:scripts — unit tests for the single-service launcher's fail-closed planning.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planChildren } from './start-single-service.mjs';

const BASE = {
  PATH: '/usr/bin',
  PORT: '10000',
  APP_ENV: 'staging',
  DATABASE_URL: 'postgres://synodos_app:x@db.example/neondb',
  INTERNAL_PROXY_SECRET: 'a'.repeat(64),
  TRUSTED_CLIENT_IP_HEADER: 'x-forwarded-for',
};

test('the API binds loopback on an internal port; the web tier gets the loopback origin', () => {
  const { api, web, publicPort } = planChildren(BASE);
  assert.equal(api.HOST, '127.0.0.1');
  assert.equal(api.PORT, '4000');
  assert.equal(publicPort, '10000');
  assert.equal(web.PORT, '10000');
  assert.equal(web.API_ORIGIN, 'http://127.0.0.1:4000');
});

test('the web process never receives database credentials or other API-only values', () => {
  const { web } = planChildren({ ...BASE, SOME_API_ONLY_VALUE: 'v', DATABASE_SSL: 'verify-full' });
  for (const k of Object.keys(web)) assert.ok(!k.startsWith('DATABASE_'), k);
  assert.equal(web.SOME_API_ONLY_VALUE, undefined);
  assert.equal(web.INTERNAL_PROXY_SECRET, BASE.INTERNAL_PROXY_SECRET);
  assert.equal(web.TRUSTED_CLIENT_IP_HEADER, 'x-forwarded-for');
});

test('refuses to start with the schema-owner credential on the runtime host', () => {
  assert.throws(
    () => planChildren({ ...BASE, DATABASE_MIGRATION_URL: 'postgres://owner:x@db.example/neondb' }),
    /owner credential must not be present/,
  );
});

test('refuses a port collision, a missing proxy secret, or an API_ORIGIN pointing elsewhere', () => {
  assert.throws(() => planChildren({ ...BASE, API_INTERNAL_PORT: '10000' }), /must differ/);
  assert.throws(() => planChildren({ ...BASE, INTERNAL_PROXY_SECRET: '' }), /PROXY_SECRET/);
  assert.throws(
    () => planChildren({ ...BASE, API_ORIGIN: 'https://elsewhere.example' }),
    /loopback/,
  );
});
