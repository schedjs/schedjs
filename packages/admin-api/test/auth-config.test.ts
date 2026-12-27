import { createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSqliteStorage } from '@schedjs/core';
import type { Storage, UserRole } from '@schedjs/core';
import { makeUser } from '@schedjs/core/storage-contract';
import { createAdminApi, type AdminApi, type AdminAuthConfig } from '../src/admin-api.js';
import { hashPassword } from '../src/access/index.js';
import { createTrustedProxyVerifier } from '../src/access/index.js';

/**
 * task:5831 (requirements:212 AC5/AC8): explicit auth config — required auth,
 * per-mode credential validation, SCHED_ADMIN_KEY semantics, trusted-proxy
 * (cidrs + HMAC + ts + one-shot nonce), cookie attributes (Path/Secure).
 */

const NOW = new Date('2026-08-16T12:00:00.000Z');
const SECRET = 'proxy-shared-secret';
const PROXY_HEADER = 'x-sched-proxy';

const servers: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  vi.restoreAllMocks();
});

const stubEngine = () =>
  ({
    triggerTask: async (name: string) => ({ id: 'run-1', taskName: name, status: 'queued' }),
    retryRun: async () => null,
    cancelRun: async () => null,
  }) as never;

const stubQueue = () =>
  ({
    getPauseInfo: () => ({ paused: false, pausedAt: null, startPaused: false }),
    pause: () => {},
    resume: async () => {},
  }) as never;

async function startApi(opts: {
  auth?: AdminAuthConfig;
  storage?: Storage;
  apiPrefix?: string;
  now?: () => Date;
}) {
  const storage = opts.storage ?? createSqliteStorage(new DatabaseSync(':memory:'));
  const api = createAdminApi({
    engine: stubEngine(),
    storage,
    queue: stubQueue(),
    now: opts.now ?? (() => NOW),
    auth: opts.auth ?? { mode: 'none' },
    ...(opts.apiPrefix !== undefined ? { apiPrefix: opts.apiPrefix } : {}),
  });
  const port = await api.listen(0);
  servers.push({ close: () => api.close() });
  return { api, storage, base: `http://127.0.0.1:${port}` };
}

const call = (
  base: string,
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: unknown } = {},
) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts.headers ?? {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });

function signProxy(fields: { login: string; role: string; ts: number; nonce: string }, secret = SECRET) {
  const canonical = `${fields.login.length}:${fields.login}|${fields.role}|${fields.ts}|${fields.nonce}`;
  return {
    canonical,
    signature: createHmac('sha256', secret).update(canonical, 'utf8').digest('hex'),
  };
}

const nonce = () => randomBytes(8).toString('hex');

function proxyHeaders(
  overrides: Partial<{ login: string; role: string; ts: number; nonce: string; secret: string }> = {},
): Record<string, string> {
  const fields = {
    login: overrides.login ?? 'alice',
    role: overrides.role ?? 'admin',
    ts: overrides.ts ?? NOW.getTime(),
    nonce: overrides.nonce ?? nonce(),
  };
  const { canonical, signature } = signProxy(fields, overrides.secret ?? SECRET);
  return { [PROXY_HEADER]: canonical, [`${PROXY_HEADER}-signature`]: signature };
}

/** Raw handleRequest probe — lets us fake socket.encrypted (direct https). */
async function rawProbe(
  api: AdminApi,
  opts: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
    encrypted?: boolean;
  },
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  const req = Readable.from(opts.body === undefined ? [] : [opts.body]);
  const r = req as unknown as Record<string, unknown>;
  r.method = opts.method;
  r.url = opts.url;
  r.headers = Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  r.socket = { encrypted: opts.encrypted ?? false, remoteAddress: '127.0.0.1' };
  const headers: Record<string, unknown> = {};
  let status = 0;
  let body = '';
  const res = {
    writeHead(s: number, h?: Record<string, unknown>) {
      status = s;
      if (h) Object.assign(headers, h);
      return this;
    },
    setHeader(k: string, v: unknown) {
      headers[k.toLowerCase()] = v;
    },
    end(b?: unknown) {
      if (b !== undefined) body += String(b);
    },
  } as unknown as ServerResponse;
  await api.handleRequest(r as unknown as IncomingMessage, res);
  return { status, headers, body };
}

async function seedUser(storage: Storage, login: string, role: UserRole, password = 'correct-horse-battery') {
  await storage.createUser(makeUser({ id: `u-${login}`, login, role, passwordHash: await hashPassword(password) }));
  return { login, password };
}

describe('auth config — explicit, no silent open (AC8)', () => {
  it('throws without auth, without mode, or on an unknown mode', () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    const base = { engine: stubEngine(), storage };
    expect(() => createAdminApi(base as never)).toThrow(/auth/i);
    expect(() => createAdminApi({ ...base, auth: {} } as never)).toThrow(/mode/i);
    expect(() => createAdminApi({ ...base, auth: { mode: 'bogus' as never } })).toThrow(/mode/i);
  });

  it('throws when keys/both lack a non-empty apiKey', () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    const base = { engine: stubEngine(), storage };
    for (const mode of ['keys', 'both'] as const) {
      expect(() => createAdminApi({ ...base, auth: { mode } }), mode).toThrow(/apiKey/i);
      expect(() => createAdminApi({ ...base, auth: { mode, apiKey: '' } }), `${mode} empty`).toThrow(/apiKey/i);
    }
  });

  it('throws when trusted-proxy lacks cidrs/secret/header or has an invalid cidr', () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    const base = { engine: stubEngine(), storage };
    expect(() => createAdminApi({ ...base, auth: { mode: 'trusted-proxy' } })).toThrow(/trustedProxy/i);
    for (const tp of [
      { header: PROXY_HEADER, secret: SECRET, cidrs: [] },
      { header: PROXY_HEADER, secret: '', cidrs: ['127.0.0.1/32'] },
      { header: '', secret: SECRET, cidrs: ['127.0.0.1/32'] },
      { header: PROXY_HEADER, secret: SECRET, cidrs: ['not-a-cidr'] },
      { header: PROXY_HEADER, secret: SECRET, cidrs: ['127.0.0.1/99'] },
    ]) {
      expect(() => createAdminApi({ ...base, auth: { mode: 'trusted-proxy', trustedProxy: tp } })).toThrow();
    }
  });

  it("mode:'none' is explicit, warns, and leaves the API open", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { base } = await startApi({ auth: { mode: 'none' } });
    expect(warn).toHaveBeenCalled();
    expect((await call(base, 'GET', '/tasks')).status).toBe(200);
  });

  it('/auth/* → 404 in keys/none/trusted-proxy, exists in users/both', async () => {
    for (const auth of [
      { mode: 'keys', apiKey: 'k' },
      { mode: 'none' },
      {
        mode: 'trusted-proxy',
        trustedProxy: { header: PROXY_HEADER, secret: SECRET, cidrs: ['127.0.0.1/32'] },
      },
    ] as AdminAuthConfig[]) {
      const { base } = await startApi({ auth });
      expect((await call(base, 'POST', '/auth/login', { body: { login: 'a', password: 'b' } })).status, auth.mode).toBe(404);
      expect((await call(base, 'POST', '/auth/logout')).status, auth.mode).toBe(404);
    }
  });

  it('users mode: SCHED_ADMIN_KEY ignored (401) + warning; empty users → 401 everywhere but /health', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const empty = await startApi({ auth: { mode: 'users', apiKey: 'sys-secret' } });
    expect(warn).toHaveBeenCalled();
    // bearer with the configured key is NOT accepted in users mode
    expect((await call(empty.base, 'GET', '/tasks', { headers: { authorization: 'Bearer sys-secret' } })).status).toBe(
      401,
    );
    // empty users table: login fails, protected routes 401, health open
    expect(
      (await call(empty.base, 'POST', '/auth/login', { body: { login: 'alice', password: 'correct-horse-battery' } }))
        .status,
    ).toBe(401);
    expect((await call(empty.base, 'GET', '/tasks')).status).toBe(401);
    expect((await call(empty.base, 'GET', '/health')).status).toBe(200);
  });
});

describe('trusted-proxy (AC8)', () => {
  const tp = { header: PROXY_HEADER, secret: SECRET, cidrs: ['127.0.0.1/32'] };
  let clock = NOW;
  const now = () => clock;
  const startTrusted = (over: Partial<AdminAuthConfig> = {}) => {
    clock = NOW;
    return startApi({
      auth: { mode: 'trusted-proxy', trustedProxy: tp, ...over },
      now,
    });
  };

  it('accepts a valid signed request: role comes from the header', async () => {
    const { base } = await startTrusted();
    // viewer: read ok, mutation forbidden
    const viewer = await call(base, 'GET', '/tasks', { headers: proxyHeaders({ login: 'v.View', role: 'viewer' }) });
    expect(viewer.status).toBe(401); // bad login charset (uppercase) → fail-closed
    const ok = await call(base, 'GET', '/tasks', { headers: proxyHeaders({ login: 'viewer.one', role: 'viewer' }) });
    expect(ok.status).toBe(200);
    const denied = await call(base, 'POST', '/tasks/t/run', {
      headers: proxyHeaders({ login: 'viewer.one', role: 'viewer' }),
    });
    expect(denied.status).toBe(403);
    const admin = await call(base, 'GET', '/users', { headers: proxyHeaders({ login: 'root.one', role: 'admin' }) });
    expect(admin.status).toBe(200);
  });

  it('fail-closed → 401: missing/bad signature, wrong ts skew, foreign source, malformed payload', async () => {
    const { base } = await startTrusted();
    // no header at all
    expect((await call(base, 'GET', '/tasks')).status).toBe(401);
    // missing signature header
    const signed = proxyHeaders();
    const { [`${PROXY_HEADER}-signature`]: _sig, ...noSig } = signed;
    expect((await call(base, 'GET', '/tasks', { headers: noSig })).status).toBe(401);
    // bad signature
    expect((await call(base, 'GET', '/tasks', { headers: proxyHeaders({ secret: 'other-secret' }) })).status).toBe(401);
    // ts outside ±60s (both directions)
    expect(
      (await call(base, 'GET', '/tasks', { headers: proxyHeaders({ ts: NOW.getTime() - 61_000 }) })).status,
    ).toBe(401);
    expect(
      (await call(base, 'GET', '/tasks', { headers: proxyHeaders({ ts: NOW.getTime() + 61_000 }) })).status,
    ).toBe(401);
    // inside the skew window (±59s) is accepted
    expect((await call(base, 'GET', '/tasks', { headers: proxyHeaders({ ts: NOW.getTime() - 59_000 }) })).status).toBe(
      200,
    );
    // malformed payloads
    const good = signProxy({ login: 'alice', role: 'admin', ts: NOW.getTime(), nonce: nonce() });
    for (const [payload, sigOverride] of [
      [`${good.canonical}|extra`, undefined],
      ['5:alice|admin|1', undefined],
      [good.canonical.replace('5:alice', '99:alice'), undefined],
      [good.canonical.replace('|admin|', '|root|'), undefined],
      [good.canonical.replace(/\|[0-9a-f]{16}$/, '|ZZZZ'), undefined],
      [good.canonical.replace(/\|[0-9a-f]{16}$/, '|abcd'), undefined],
      [good.canonical, 'deadbeef'],
    ] as Array<[string, string | undefined]>) {
      const fields = payload.split('|');
      const resign =
        sigOverride === undefined && fields.length === 4 && /^[0-9]+:/.test(fields[0]!)
          ? createHmac('sha256', SECRET).update(payload, 'utf8').digest('hex')
          : sigOverride;
      const headers: Record<string, string> = { [PROXY_HEADER]: payload };
      if (resign !== undefined) headers[`${PROXY_HEADER}-signature`] = resign;
      expect((await call(base, 'GET', '/tasks', { headers })).status, payload).toBe(401);
    }
    // foreign source IP (cidrs do not match 127.0.0.1)
    const foreign = await startTrusted({ trustedProxy: { ...tp, cidrs: ['10.0.0.0/8'] } });
    expect((await call(foreign.base, 'GET', '/tasks', { headers: proxyHeaders() })).status).toBe(401);
  });

  it('replay: a nonce is one-shot; expired nonce + new ts is accepted again', async () => {
    const { base } = await startTrusted();
    const n = nonce();
    const headers = proxyHeaders({ nonce: n });
    expect((await call(base, 'GET', '/tasks', { headers })).status).toBe(200);
    expect((await call(base, 'GET', '/tasks', { headers })).status).toBe(401);
    // still inside the ts skew? advance the clock 50s → ts now 50s old (ok),
    // nonce TTL is 120s → same nonce is still burned
    clock = new Date(NOW.getTime() + 50_000);
    const again = proxyHeaders({ nonce: n, ts: clock.getTime() });
    expect((await call(base, 'GET', '/tasks', { headers: again })).status).toBe(401);
    // after the nonce TTL (120s) the same nonce is accepted with a fresh ts
    clock = new Date(NOW.getTime() + 121_000);
    const renewed = proxyHeaders({ nonce: n, ts: clock.getTime() });
    expect((await call(base, 'GET', '/tasks', { headers: renewed })).status).toBe(200);
  });

  it('audit records proxy identity: actor=proxy:<login>, detail.kind=proxy', async () => {
    const { base } = await startTrusted();
    const created = await call(base, 'POST', '/users', {
      headers: proxyHeaders({ login: 'boss.one', role: 'admin' }),
      body: { login: 'new.user', password: 'correct-horse-battery', role: 'viewer' },
    });
    expect(created.status).toBe(201);
    const auditRes = await call(base, 'GET', '/audit?action=user.create', {
      headers: proxyHeaders({ login: 'boss.one', role: 'admin' }),
    });
    expect(auditRes.status).toBe(200);
    const body = (await auditRes.json()) as { events: Array<{ actor: string; detail: string }> };
    expect(body.events.length).toBe(1);
    expect(body.events[0]!.actor).toBe('proxy:boss.one');
    expect(body.events[0]!.detail).toContain('"kind":"proxy"');
  });

  it('verifier: expired nonces are pruned; overflowing the cap fails closed', () => {
    let clock = NOW.getTime();
    const verifier = createTrustedProxyVerifier({
      header: PROXY_HEADER,
      secret: SECRET,
      cidrs: ['127.0.0.1/32'],
      now: () => new Date(clock),
      maxNonceCache: 2,
      nonceTtlMs: 120_000,
    });
    const req = (fields: { login: string; role: string; ts: number; nonce: string }) => {
      const { canonical, signature } = signProxy(fields);
      return {
        headers: { [PROXY_HEADER]: canonical, [`${PROXY_HEADER}-signature`]: signature },
        socket: { remoteAddress: '127.0.0.1' },
      } as unknown as IncomingMessage;
    };
    const base = { login: 'alice', role: 'admin' };
    expect(verifier.verify(req({ ...base, ts: clock, nonce: 'a'.repeat(16) }))).not.toBeNull();
    expect(verifier.verify(req({ ...base, ts: clock, nonce: 'b'.repeat(16) }))).not.toBeNull();
    // cap reached → fail closed (no eviction of fresh nonces)
    expect(verifier.verify(req({ ...base, ts: clock, nonce: 'c'.repeat(16) }))).toBeNull();
    // once the TTL expires the old nonces are pruned and the cache accepts again
    clock += 121_000;
    expect(verifier.verify(req({ ...base, ts: clock, nonce: 'c'.repeat(16) }))).not.toBeNull();
  });
});

describe('session cookie attributes (AC5 / requirements:212)', () => {
  it('Path = API mount prefix (default /), HttpOnly, SameSite=Lax; no Secure over plain http', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    await seedUser(storage, 'alice', 'admin');
    const def = await startApi({ auth: { mode: 'users' }, storage });
    const res = await call(def.base, 'POST', '/auth/login', {
      body: { login: 'alice', password: 'correct-horse-battery' },
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toContain('Path=/;');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('Secure');

    const prefixed = await startApi({ auth: { mode: 'users' }, storage, apiPrefix: '/sched/api' });
    const res2 = await call(prefixed.base, 'POST', '/auth/login', {
      body: { login: 'alice', password: 'correct-horse-battery' },
    });
    expect(res2.headers.get('set-cookie')).toContain('Path=/sched/api;');
  });

  it('Secure on direct https or X-Forwarded-Proto=https ONLY from a trusted proxy source', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    await seedUser(storage, 'alice', 'admin');
    const body = JSON.stringify({ login: 'alice', password: 'correct-horse-battery' });

    // direct https (socket encrypted) → Secure
    const https = await startApi({ auth: { mode: 'users' }, storage });
    const direct = await rawProbe(https.api, {
      method: 'POST',
      url: '/auth/login',
      headers: { 'content-type': 'application/json' },
      body,
      encrypted: true,
    });
    expect(direct.status).toBe(200);
    expect(String(direct.headers['set-cookie'])).toContain('Secure');

    // X-Forwarded-Proto from a trusted cidr → Secure
    const proxied = await startApi({
      auth: {
        mode: 'users',
        trustedProxy: { header: PROXY_HEADER, secret: SECRET, cidrs: ['127.0.0.1/32'] },
      },
      storage,
    });
    const viaProxy = await rawProbe(proxied.api, {
      method: 'POST',
      url: '/auth/login',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      body,
    });
    expect(viaProxy.status).toBe(200);
    expect(String(viaProxy.headers['set-cookie'])).toContain('Secure');

    // same header from a source outside the trusted cidrs → ignored (no Secure)
    const untrusted = await startApi({
      auth: {
        mode: 'users',
        trustedProxy: { header: PROXY_HEADER, secret: SECRET, cidrs: ['10.0.0.0/8'] },
      },
      storage,
    });
    const spoofed = await rawProbe(untrusted.api, {
      method: 'POST',
      url: '/auth/login',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      body,
    });
    expect(spoofed.status).toBe(200);
    expect(String(spoofed.headers['set-cookie'])).not.toContain('Secure');
  });
});
