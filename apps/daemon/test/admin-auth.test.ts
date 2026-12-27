import { createHmac, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createDaemon, resolveAdminAuth } from '../src/daemon.js';

/**
 * task:5831 (requirements:212): daemon auth wiring — SCHED_ADMIN_KEY → mode
 * 'both', else SCHED_AUTH_MODE (explicit for users/keys/both/trusted-proxy),
 * unset → 'none' with a warning; empty string = unset; bootstrap through CLI.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/tasks.json', import.meta.url));
const NOW = new Date('2026-08-16T12:00:00Z');

describe('resolveAdminAuth (env → AdminAuthConfig)', () => {
  it('SCHED_ADMIN_KEY set → mode both with that key', () => {
    expect(resolveAdminAuth({}, { SCHED_ADMIN_KEY: 'k1' })).toEqual({ mode: 'both', apiKey: 'k1' });
    // SCHED_ADMIN_KEY wins over SCHED_AUTH_MODE (spec: key set → both)
    expect(resolveAdminAuth({}, { SCHED_ADMIN_KEY: 'k1', SCHED_AUTH_MODE: 'users' })).toEqual({
      mode: 'both',
      apiKey: 'k1',
    });
  });

  it('SCHED_ADMIN_PROXY_TLS=1 → proxyTls: true (TLS terminated by the reverse proxy)', () => {
    expect(resolveAdminAuth({}, { SCHED_ADMIN_KEY: 'k1', SCHED_ADMIN_PROXY_TLS: '1' })).toEqual({
      mode: 'both',
      apiKey: 'k1',
      proxyTls: true,
    });
    expect(resolveAdminAuth({}, { SCHED_ADMIN_KEY: 'k1', SCHED_ADMIN_PROXY_TLS: '0' })).toEqual({
      mode: 'both',
      apiKey: 'k1',
    });
    expect(resolveAdminAuth({}, { SCHED_ADMIN_KEY: 'k1' })).toEqual({ mode: 'both', apiKey: 'k1' });
  });

  it('empty SCHED_ADMIN_KEY = unset → falls through to SCHED_AUTH_MODE', () => {
    expect(resolveAdminAuth({}, { SCHED_ADMIN_KEY: '', SCHED_AUTH_MODE: 'users' })).toEqual({ mode: 'users' });
    expect(resolveAdminAuth({}, { SCHED_ADMIN_KEY: '' })).toEqual({ mode: 'none' });
  });

  it('no key and no mode → explicit none (the API warns on construction)', () => {
    expect(resolveAdminAuth({}, {})).toEqual({ mode: 'none' });
  });

  it('invalid SCHED_AUTH_MODE throws', () => {
    expect(() => resolveAdminAuth({}, { SCHED_AUTH_MODE: 'open' })).toThrow(/SCHED_AUTH_MODE/);
  });

  it('whitespace-only / blank SCHED_ADMIN_KEY counts as unset; invalid programmatic mode throws', () => {
    expect(resolveAdminAuth({}, { SCHED_ADMIN_KEY: '   ' })).toEqual({ mode: 'none' });
    expect(resolveAdminAuth({ apiKey: '  ' }, {})).toEqual({ mode: 'none' });
    expect(() => resolveAdminAuth({ mode: 'bogus' as never }, {})).toThrow(/admin\.mode/);
  });

  it('trusted-proxy env: secret/cidrs/header are read (header default x-sched-proxy)', () => {
    const cfg = resolveAdminAuth(
      {},
      {
        SCHED_AUTH_MODE: 'trusted-proxy',
        SCHED_TRUSTED_PROXY_SECRET: 'shh',
        SCHED_TRUSTED_PROXY_CIDRS: '10.0.0.0/8, 127.0.0.1/32',
      },
    );
    expect(cfg).toEqual({
      mode: 'trusted-proxy',
      trustedProxy: {
        header: 'x-sched-proxy',
        secret: 'shh',
        cidrs: ['10.0.0.0/8', '127.0.0.1/32'],
      },
    });
    const custom = resolveAdminAuth(
      {},
      {
        SCHED_AUTH_MODE: 'trusted-proxy',
        SCHED_TRUSTED_PROXY_SECRET: 'shh',
        SCHED_TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
        SCHED_TRUSTED_PROXY_HEADER: 'x-book-user',
      },
    );
    expect(custom.trustedProxy?.header).toBe('x-book-user');
  });
});

describe('daemon admin auth wiring (createDaemon + env)', () => {
  const daemons: ReturnType<typeof createDaemon>[] = [];
  afterEach(() => {
    for (const d of daemons.splice(0)) d.stop();
  });

  async function start(env: NodeJS.ProcessEnv, extra: { now?: () => Date } = {}) {
    const daemon = createDaemon({
      tasksPath: FIXTURE,
      dbPath: ':memory:',
      runners: { test: { async run() { return { status: 'succeeded' as const }; } } },
      now: extra.now ?? (() => NOW),
      admin: { port: 0 },
      env,
    });
    await daemon.start();
    daemons.push(daemon);
    const port = (daemon.getAdminServer()!.address() as AddressInfo).port;
    return { daemon, base: `http://127.0.0.1:${port}` };
  }

  it('SCHED_ADMIN_KEY → mode both: unauthenticated 401, bearer 200', async () => {
    const { base } = await start({ SCHED_ADMIN_KEY: 'k1' });
    expect((await fetch(`${base}/api/runs`)).status).toBe(401);
    expect((await fetch(`${base}/api/runs`, { headers: { authorization: 'Bearer k1' } })).status).toBe(200);
    // /auth/* exists in both
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: 'nobody', password: 'correct-horse-battery' }),
    });
    expect(login.status).toBe(401);
  });

  it("no env → mode 'none' (open) + warning; empty string key counts as unset", async () => {
    const { base } = await start({ SCHED_ADMIN_KEY: '' });
    expect((await fetch(`${base}/api/runs`)).status).toBe(200);
    expect((await fetch(`${base}/api/auth/login`, { method: 'POST' })).status).toBe(404);
  });

  it('SCHED_AUTH_MODE=users: protected 401, login form exists (empty users → 401)', async () => {
    const { base } = await start({ SCHED_AUTH_MODE: 'users' });
    expect((await fetch(`${base}/api/runs`)).status).toBe(401);
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: 'alice', password: 'correct-horse-battery' }),
    });
    // empty users table → 401 (bootstrap via `sched users add`)
    expect(login.status).toBe(401);
  });

  it('SCHED_AUTH_MODE=keys without SCHED_ADMIN_KEY fails fast (mode without creds)', async () => {
    await expect(start({ SCHED_AUTH_MODE: 'keys' })).rejects.toThrow(/apiKey/i);
  });

  it('SCHED_AUTH_MODE=trusted-proxy without secret fails fast; with secret+cidrs it accepts a signed header', async () => {
    await expect(
      start({ SCHED_AUTH_MODE: 'trusted-proxy', SCHED_TRUSTED_PROXY_CIDRS: '127.0.0.1/32' }),
    ).rejects.toThrow(/trustedProxy|secret/i);

    const { base } = await start(
      {
        SCHED_AUTH_MODE: 'trusted-proxy',
        SCHED_TRUSTED_PROXY_SECRET: 'shh',
        SCHED_TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
      },
      { now: () => new Date() },
    );
    const nonce = randomBytes(8).toString('hex');
    const canonical = `5:alice|admin|${Date.now()}|${nonce}`;
    const signature = createHmac('sha256', 'shh').update(canonical, 'utf8').digest('hex');
    const res = await fetch(`${base}/api/runs`, {
      headers: { 'x-sched-proxy': canonical, 'x-sched-proxy-signature': signature },
    });
    expect(res.status).toBe(200);
  });
});
