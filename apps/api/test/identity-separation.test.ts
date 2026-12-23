import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { inspect } from 'node:util';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { audit } from '../src/audit';
import { loadConfig } from '../src/config';
import { loggerOptions } from '../src/logger';
import { CredentialVault, RedactedSecret } from '../src/security/secrets';
import { Client, count, makeApp, PASSWORD, registeredClient, type TestContext } from './helpers';

/**
 * Founder-confirmed model (docs/venue-account-authorization.md): the SYNODOS application account is the
 * only login; venue authorization is a separate, future, disabled grant. These tests pin the current
 * Observe + Paper release to that model.
 */
let t: TestContext;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

describe('SYNODOS login is not a venue login', () => {
  it('registers and signs in with only a SYNODOS email and password; venue fields are ignored and never stored', async () => {
    const venuePassword = `venue-pw-${randomUUID()}`;
    const email = `sep-${randomUUID()}@example.com`;
    const reg = await new Client(t.app).post('/auth/register', {
      email,
      password: PASSWORD,
      venue: 'polymarket',
      venueUsername: 'someone@venue.example',
      venuePassword,
      seedPhrase: 'abandon abandon abandon',
      privateKey: '0xdeadbeef',
    });
    expect(reg.statusCode).toBe(201);
    expect(Object.keys(reg.json().user).sort()).toEqual([
      'displayName',
      'email',
      'emailVerified',
      'id',
    ]);
    const login = await new Client(t.app).post('/auth/login', {
      email,
      password: PASSWORD,
      venuePassword,
    });
    expect(login.statusCode).toBe(200);
    // The venue secret appears nowhere in the database (users, sessions, audit, settings…).
    for (const table of ['users', 'sessions', 'audit_events', 'user_settings', 'risk_policies']) {
      expect(
        await count(t.db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${table}::text LIKE $1`, [
          `%${venuePassword}%`,
        ]),
      ).toBe(0);
    }
  });

  it('exposes no venue connection, credential, wallet, signer or fund-movement route', () => {
    const routes = t.app.printRoutes({ commonPrefix: false });
    expect(routes).toMatch(/auth\/login/);
    expect(routes).not.toMatch(
      // `sign` is forbidden in every form except the product noun `signals` (research signals, not signing).
      /connect|oauth|wallet|credential|api-?key|signer|sign(?!als\b)|withdraw|deposit|transfer|venue-?account/i,
    );
    // The exemption is exact: signer/signature/signing paths still fail the check above.
    for (const bad of ['/signer', '/signature', '/signing', '/sign', '/signals-signer'])
      expect(bad).toMatch(/signer|sign(?!als\b)/i);
  });

  it('the schema has no venue credential, wallet, key or grant storage', async () => {
    const { rows: cols } = await t.db.query<{ t: string; c: string }>(
      `SELECT table_name AS t, column_name AS c FROM information_schema.columns
        WHERE table_schema = 'public'
          AND column_name ~* '(venue_?(user|pass|login|cred|token|key)|api_?key|api_?secret|access_?token|refresh_?token|private_?key|seed|mnemonic|wallet|signer|withdraw)'`,
    );
    expect(cols).toEqual([]);
    const { rows: tables } = await t.db.query<{ t: string }>(
      `SELECT table_name AS t FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name ~* '(connection|credential|grant|wallet|oauth|signer)'`,
    );
    expect(tables).toEqual([]);
  });

  it('the current release reports no live trading and has no venue execution eligibility', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/health' })).json().liveTrading).toBe(false);
    const { client } = await registeredClient(t.app);
    expect((await client.get('/settings')).json().executionMode.liveTradingAvailable).toBe(false);
    expect(await count(t.db, `SELECT COUNT(*) AS n FROM venues WHERE execution_eligible`)).toBe(0);
  });
});

describe('secret handling primitives (for future venue-issued credentials)', () => {
  it('a RedactedSecret never leaks through String, JSON, template literals or inspect', () => {
    const s = new RedactedSecret('sk_live_should_never_appear');
    const payload = { apiKey: s, nested: { token: s } };
    for (const out of [String(s), `${s}`, JSON.stringify(payload), inspect(payload, { depth: 5 })])
      expect(out).not.toContain('should_never_appear');
    expect(s.reveal()).toBe('sk_live_should_never_appear');
  });

  it('seals at rest, binds to its owner, detects tampering and supports rotation', () => {
    const k1 = randomBytes(32);
    const k2 = randomBytes(32);
    const v1 = new CredentialVault(new Map([['k1', k1]]), 'k1');
    const aad = 'user:A|connection:1';
    const sealed = v1.seal(new RedactedSecret('venue-token-123'), aad);
    expect(JSON.stringify(sealed)).not.toContain('venue-token-123');
    expect(v1.open(sealed, aad).reveal()).toBe('venue-token-123');
    expect(() => v1.open(sealed, 'user:B|connection:1')).toThrow(); // copied onto another user's row
    expect(() =>
      v1.open({ ...sealed, ciphertext: Buffer.from('tampered').toString('base64') }, aad),
    ).toThrow();
    const v2 = new CredentialVault(
      new Map([
        ['k1', k1],
        ['k2', k2],
      ]),
      'k2',
    );
    const rotated = v2.rotate(sealed, aad);
    expect(rotated.keyId).toBe('k2');
    const retired = new CredentialVault(new Map([['k2', k2]]), 'k2');
    expect(retired.open(rotated, aad).reveal()).toBe('venue-token-123');
    expect(() => retired.open(sealed, aad)).toThrow(/unknown key id/); // revoked/retired key
  });

  it('audit metadata redacts sensitive keys at any depth', async () => {
    const id = randomUUID();
    await audit(t.db, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: null,
      action: 'test.redaction',
      entityId: id,
      metadata: {
        apiKey: 'AK-1',
        nested: { private_key: 'PK-1', list: [{ refreshToken: 'RT-1' }] },
        venue: 'kalshi',
      },
    });
    const { rows } = await t.db.query<{ m: string }>(
      `SELECT metadata::text AS m FROM audit_events WHERE entity_id = $1`,
      [id],
    );
    expect(rows[0]!.m).not.toMatch(/AK-1|PK-1|RT-1/);
    expect(rows[0]!.m).toContain('kalshi');
  });

  it('structured logs redact credential-shaped fields and the proxy secret header', async () => {
    let out = '';
    const sink = new Writable({
      write(chunk, _enc, cb) {
        out += chunk.toString();
        cb();
      },
    });
    const config = loadConfig({
      APP_ENV: 'test',
      DATABASE_URL: 'postgres://x:y@localhost/z_test',
      WEB_ORIGIN: 'http://localhost:3000',
      PUBLIC_WEB_URL: 'http://localhost:3000',
      LOG_LEVEL: 'info',
    });
    const opts = loggerOptions(config) as Record<string, unknown>;
    const app = Fastify({ logger: { ...opts, stream: sink } });
    app.log.info(
      {
        apiKey: 'AK-2',
        accessToken: 'AT-2',
        ctx: { privateKey: 'PK-2', seedPhrase: 'SP-2' },
        req: { headers: { 'x-synodos-proxy-auth': 'PX-2' } },
      },
      'connector event',
    );
    await app.close();
    expect(out).toContain('connector event');
    expect(out).not.toMatch(/AK-2|AT-2|PK-2|SP-2|PX-2/);
  });
});
