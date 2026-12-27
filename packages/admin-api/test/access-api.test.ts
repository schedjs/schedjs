import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createSqliteStorage, createSecretStore } from '@schedjs/core';
import type { Storage, UserRole } from '@schedjs/core';
import { makeApiKey, makeTask, makeUser, makeWebhook } from '@schedjs/core/storage-contract';
import { createAdminApi } from '../src/admin-api.js';
import type { AdminAuthConfig } from '../src/admin-api.js';
import { createSession, hashPassword, SESSION_COOKIE, sha256Hex } from '../src/access/index.js';

/**
 * task:5829 (requirements:209/210/211, AC4/AC5/AC9): access matrix on ALL
 * admin-API routes, new /auth /users /keys /tokens-alias /sessions /audit
 * routes, CSRF for cookie-auth mutations, key issuance rules, secret hygiene.
 */

const NOW = new Date('2026-08-16T12:00:00.000Z');
const servers: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

interface World {
  base: string;
  storage: Storage;
  cookies: Record<UserRole, string>;
  keys: Record<UserRole | 'trigger' | 'trigger-other', string>;
  ids: Record<UserRole, string>;
}

interface StartOptions {
  auth?: AdminAuthConfig;
  world?: Omit<World, 'base'>;
  now?: () => Date;
}

const stubQueue = () => ({
  getPauseInfo: () => ({ paused: false, pausedAt: null, startPaused: false }),
  pause: () => {},
  resume: async () => {},
});

async function makeWorld(storage: Storage, now: () => Date): Promise<Omit<World, 'base'>> {
  const ids: Record<UserRole, string> = { admin: 'u-admin', operator: 'u-operator', viewer: 'u-viewer' };
  const cookies = {} as Record<UserRole, string>;
  for (const role of ['admin', 'operator', 'viewer'] as UserRole[]) {
    await storage.createUser(
      makeUser({ id: ids[role], login: `${role}-user`, role, passwordHash: 'x' }),
    );
    const s = await createSession(storage, {
      userId: ids[role],
      now: now(),
      ip: null,
      userAgent: null,
    });
    cookies[role] = `${SESSION_COOKIE}=${s.token}`;
  }
  const keys = {} as Record<UserRole | 'trigger' | 'trigger-other', string>;
  for (const role of ['admin', 'operator', 'viewer'] as UserRole[]) {
    keys[role] = `key-${role}-secret`;
    await storage.createApiKey(
      makeApiKey({
        id: `k-${role}`,
        label: `${role} key`,
        keyHash: sha256Hex(keys[role]),
        prefix: 'sched_ak',
        scope: role,
        taskName: null,
        createdAt: now(),
      }),
    );
  }
  keys.trigger = 'key-trigger-secret';
  keys['trigger-other'] = 'key-trigger-other-secret';
  await storage.createApiKey(
    makeApiKey({
      id: 'k-trigger',
      label: 'trigger key',
      keyHash: sha256Hex(keys.trigger),
      prefix: 'sched_tk',
      scope: 'trigger',
      taskName: 'task-a',
      createdAt: now(),
    }),
  );
  await storage.createApiKey(
    makeApiKey({
      id: 'k-trigger-other',
      label: 'trigger other',
      keyHash: sha256Hex(keys['trigger-other']),
      prefix: 'sched_tk',
      scope: 'trigger',
      taskName: 'task-b',
      createdAt: now(),
    }),
  );
  await storage.createApiKey(
    makeApiKey({
      id: 'k-trigger-ghost',
      label: 'trigger ghost',
      keyHash: sha256Hex('key-trigger-ghost-secret'),
      prefix: 'sched_tk',
      scope: 'trigger',
      taskName: 'ghost',
      createdAt: now(),
    }),
  );
  // fixtures for the matrix probes
  await storage.upsertTask(makeTask({ name: 'task-a' }));
  await storage.upsertTask(makeTask({ name: 'task-b' }));
  await storage.upsertTask(makeTask({ name: 'paused-task', paused: true }));
  await storage.createWebhook(makeWebhook({ id: 'wh-1', taskName: 'task-a', fileManaged: true }));
  await storage.createWebhook(makeWebhook({ id: 'wh-rt', taskName: 'task-a', fileManaged: false }));
  await storage.putSource({
    id: 'src-1',
    type: 'http',
    state: 'ok',
    lastError: null,
    data: {},
    createdAt: now(),
    updatedAt: now(),
  });
  return { storage, cookies, keys, ids };
}

async function start(opts: StartOptions = {}): Promise<World> {
  const now = opts.now ?? (() => NOW);
  const storage = opts.world?.storage ?? createSqliteStorage(new DatabaseSync(':memory:'));
  const world = opts.world ?? (await makeWorld(storage, now));
  const api = createAdminApi({
    engine: {
      triggerTask: async (name: string) => ({ id: 'run-1', taskName: name, status: 'queued' }),
      retryRun: async () => null,
      cancelRun: async () => null,
    } as never,
    storage,
    now,
    queue: stubQueue() as never,
    secretStore: createSecretStore(storage, { masterKey: 'test-master-key' }),
    auth: opts.auth ?? { mode: 'none' },
  });
  const port = await api.listen(0);
  servers.push({ close: () => api.close() });
  return { ...world, base: `http://127.0.0.1:${port}` };
}

const call = (
  base: string,
  method: string,
  path: string,
  opts: { cookie?: string; bearer?: string; body?: unknown; origin?: string; headers?: Record<string, string> } = {},
) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
      ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
      ...(opts.headers ?? {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });

async function jsonOf<T = Record<string, unknown>>(res: Response): Promise<T> {
  if (res.status === 204) return {} as T;
  const text = await res.text();
  return (text.length > 0 ? JSON.parse(text) : {}) as T;
}

// Every (method, path) in the admin-API router with the MINIMUM role required
// by requirements:209. Probe bodies are deliberately empty/invalid or point at
// missing entities so an allowed probe never destroys shared fixtures.
const MATRIX: Array<{ method: string; path: string; min: UserRole }> = [
  // viewer+
  { method: 'GET', path: '/me', min: 'viewer' },
  { method: 'GET', path: '/queue', min: 'viewer' },
  { method: 'GET', path: '/runs', min: 'viewer' },
  { method: 'GET', path: '/runs/nope', min: 'viewer' },
  { method: 'GET', path: '/runs/nope/artifacts/0', min: 'viewer' },
  { method: 'GET', path: '/schedules', min: 'viewer' },
  { method: 'GET', path: '/schedules/nope', min: 'viewer' },
  { method: 'GET', path: '/tasks', min: 'viewer' },
  { method: 'GET', path: '/tasks/task-a', min: 'viewer' },
  { method: 'GET', path: '/sources', min: 'viewer' },
  { method: 'GET', path: '/sources/src-1', min: 'viewer' },
  { method: 'GET', path: '/sources/src-1/manifest', min: 'viewer' },
  { method: 'GET', path: '/sources/src-1/tasks', min: 'viewer' },
  { method: 'GET', path: '/sources/src-1/drift', min: 'viewer' },
  { method: 'GET', path: '/deliveries', min: 'viewer' },
  { method: 'GET', path: '/webhooks', min: 'viewer' },
  { method: 'GET', path: '/webhooks/wh-1', min: 'viewer' },
  { method: 'GET', path: '/policy', min: 'viewer' },
  // operator+
  { method: 'POST', path: '/queue/pause', min: 'operator' },
  { method: 'POST', path: '/queue/resume', min: 'operator' },
  { method: 'POST', path: '/runs/nope/retry', min: 'operator' },
  { method: 'POST', path: '/runs/nope/cancel', min: 'operator' },
  { method: 'POST', path: '/runs/bulk/retry', min: 'operator' },
  { method: 'POST', path: '/runs/bulk/cancel', min: 'operator' },
  { method: 'DELETE', path: '/runs/nope', min: 'operator' },
  { method: 'POST', path: '/schedules', min: 'operator' },
  { method: 'PATCH', path: '/schedules/nope', min: 'operator' },
  { method: 'PUT', path: '/schedules/nope', min: 'operator' },
  { method: 'DELETE', path: '/schedules/nope', min: 'operator' },
  { method: 'POST', path: '/schedules/nope/pause', min: 'operator' },
  { method: 'POST', path: '/schedules/nope/resume', min: 'operator' },
  { method: 'POST', path: '/tasks', min: 'operator' },
  { method: 'DELETE', path: '/tasks/nope', min: 'operator' },
  { method: 'POST', path: '/tasks/task-a/run', min: 'operator' },
  { method: 'POST', path: '/tasks/nope/pause', min: 'operator' },
  { method: 'POST', path: '/tasks/nope/resume', min: 'operator' },
  { method: 'POST', path: '/tasks/nope/schedule', min: 'operator' },
  { method: 'POST', path: '/sources', min: 'operator' },
  { method: 'PATCH', path: '/sources/nope', min: 'operator' },
  { method: 'PUT', path: '/sources/nope', min: 'operator' },
  { method: 'DELETE', path: '/sources/nope', min: 'operator' },
  { method: 'POST', path: '/sources/nope/refresh', min: 'operator' },
  { method: 'POST', path: '/sources/nope/tasks/t/accept', min: 'operator' },
  { method: 'POST', path: '/sources/nope/tasks/t/reject', min: 'operator' },
  { method: 'POST', path: '/sources/nope/tasks/t/pin', min: 'operator' },
  { method: 'DELETE', path: '/sources/nope/tasks/t/pin', min: 'operator' },
  // admin only
  { method: 'GET', path: '/secrets', min: 'admin' },
  { method: 'PUT', path: '/secrets/nope', min: 'admin' },
  { method: 'DELETE', path: '/secrets/nope', min: 'admin' },
  { method: 'PUT', path: '/policy', min: 'admin' },
  { method: 'DELETE', path: '/sources/src-1/purge', min: 'admin' },
  { method: 'GET', path: '/sources/src-1/tokens', min: 'admin' },
  { method: 'POST', path: '/sources/src-1/tokens', min: 'admin' },
  { method: 'DELETE', path: '/sources/src-1/tokens?tokenId=nope', min: 'admin' },
  { method: 'GET', path: '/tokens', min: 'admin' },
  { method: 'POST', path: '/tokens', min: 'admin' },
  { method: 'POST', path: '/tokens/nope/revoke', min: 'admin' },
  { method: 'GET', path: '/keys', min: 'admin' },
  { method: 'POST', path: '/keys', min: 'admin' },
  { method: 'POST', path: '/keys/nope/revoke', min: 'admin' },
  { method: 'GET', path: '/users', min: 'admin' },
  { method: 'POST', path: '/users', min: 'admin' },
  { method: 'GET', path: '/users/u-viewer', min: 'admin' },
  { method: 'PUT', path: '/users/u-viewer', min: 'admin' },
  { method: 'POST', path: '/users/u-viewer/password', min: 'admin' },
  { method: 'POST', path: '/users/nope/sessions/revoke', min: 'admin' },
  { method: 'DELETE', path: '/sessions/nope', min: 'admin' },
  { method: 'GET', path: '/audit', min: 'admin' },
  { method: 'POST', path: '/webhooks', min: 'admin' },
  { method: 'PATCH', path: '/webhooks/nope', min: 'admin' },
  { method: 'PUT', path: '/webhooks/nope', min: 'admin' },
  { method: 'DELETE', path: '/webhooks/nope', min: 'admin' },
  { method: 'POST', path: '/webhooks/wh-1/pause', min: 'admin' },
  { method: 'POST', path: '/webhooks/wh-1/resume', min: 'admin' },
  { method: 'POST', path: '/webhooks/wh-1/disable', min: 'admin' },
  { method: 'POST', path: '/webhooks/wh-1/enable', min: 'admin' },
  { method: 'POST', path: '/webhooks/wh-1/rotate', min: 'admin' },
];

const RANK: Record<UserRole, number> = { viewer: 0, operator: 1, admin: 2 };

describe('access matrix — role × route × method (AC4)', () => {
  it('enforces the requirements:209 matrix on every route for viewer/operator/admin', async () => {
    const world = await start({ auth: { mode: 'both', apiKey: 'sys-secret' } });
    const failures: string[] = [];
    for (const entry of MATRIX) {
      for (const role of ['viewer', 'operator', 'admin'] as UserRole[]) {
        const allowed = RANK[role] >= RANK[entry.min];
        const res = await call(world.base, entry.method, entry.path, {
          cookie: world.cookies[role],
          origin: world.base,
          body: entry.method === 'GET' ? undefined : {},
        });
        const body = await jsonOf(res);
        if (!allowed) {
          if (res.status !== 403) failures.push(`${role} ${entry.method} ${entry.path} -> ${res.status} (want 403)`);
        } else {
          // allowed: the middleware passed and the handler answered (400/404-entity/2xx ok)
          const generic404 = res.status === 404 && body.error === 'not found';
          if (res.status === 401 || res.status === 403 || generic404) {
            failures.push(`${role} ${entry.method} ${entry.path} -> ${res.status} ${String(body.error)}`);
          }
        }
      }
      // anonymous: protected → 401
      const anon = await call(world.base, entry.method, entry.path, {
        body: entry.method === 'GET' ? undefined : {},
      });
      if (anon.status !== 401) failures.push(`anon ${entry.method} ${entry.path} -> ${anon.status}`);
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it('unknown routes: 404 for authenticated roles, 401 for anon; mutating route via GET → 404', async () => {
    const world = await start({ auth: { mode: 'both', apiKey: 'sys-secret' } });
    expect((await call(world.base, 'GET', '/nope', { cookie: world.cookies.admin })).status).toBe(404);
    expect((await jsonOf(await call(world.base, 'GET', '/nope', { cookie: world.cookies.admin }))).error).toBe(
      'not found',
    );
    expect((await call(world.base, 'GET', '/nope')).status).toBe(401);
    // GET on a mutating route → 404
    for (const path of ['/queue/pause', '/runs/r1/cancel', '/sources/src-1/purge', '/users/u-viewer/password', '/sessions/ses-1']) {
      expect((await call(world.base, 'GET', path, { cookie: world.cookies.admin })).status, path).toBe(404);
    }
    expect((await call(world.base, 'PUT', '/runs/r1', { cookie: world.cookies.admin })).status).toBe(404);
    expect((await call(world.base, 'DELETE', '/tasks', { cookie: world.cookies.admin })).status).toBe(404);
  });

  it('trigger key: own POST /tasks/<name>/run only; everything else 403; cookie ignored', async () => {
    const world = await start({ auth: { mode: 'both', apiKey: 'sys-secret' } });
    const ok = await call(world.base, 'POST', '/tasks/task-a/run', { bearer: world.keys.trigger });
    expect(ok.status).toBe(200);
    for (const [method, path] of [
      ['POST', '/tasks/task-b/run'],
      ['GET', '/tasks'],
      ['GET', '/tasks/task-a'],
      ['POST', '/tasks/task-a/pause'],
      ['POST', '/tokens'],
      ['GET', '/nope'],
    ] as Array<[string, string]>) {
      const res = await call(world.base, method, path, { bearer: world.keys.trigger });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    // trigger Bearer + admin cookie → still trigger rules
    const mixed = await call(world.base, 'GET', '/tasks', {
      bearer: world.keys.trigger,
      cookie: world.cookies.admin,
    });
    expect(mixed.status).toBe(403);
    // paused own task → 403; missing task → 404
    expect((await call(world.base, 'POST', '/tasks/paused-task/run', { bearer: world.keys.trigger })).status).toBe(403);
    expect((await call(world.base, 'POST', '/tasks/ghost/run', { bearer: 'key-trigger-ghost-secret' })).status).toBe(404);
    // invalid bearer fails closed even with a valid admin cookie
    expect(
      (await call(world.base, 'GET', '/tasks', { bearer: 'garbage', cookie: world.cookies.admin })).status,
    ).toBe(401);
  });

  it('SCHED_ADMIN_KEY → admin (kind=system) in keys/both; ignored in users', async () => {
    const both = await start({ auth: { mode: 'both', apiKey: 'sys-secret' } });
    expect((await call(both.base, 'GET', '/users', { bearer: 'sys-secret' })).status).toBe(200);
    expect((await call(both.base, 'GET', '/tasks', { bearer: 'sys-secret' })).status).toBe(200);

    const users = await start({ auth: { mode: 'users', apiKey: 'sys-secret' } });
    expect((await call(users.base, 'GET', '/tasks', { bearer: 'sys-secret' })).status).toBe(401);
    // cookie still works in users mode
    expect((await call(users.base, 'GET', '/tasks', { cookie: users.cookies.viewer })).status).toBe(200);
    // role key Bearer is not accepted in users mode (fail-closed)
    expect((await call(users.base, 'GET', '/tasks', { bearer: users.keys.admin })).status).toBe(401);
  });

  it('mode keys: cookie sessions are not accepted; /auth/* → 404', async () => {
    const keys = await start({ auth: { mode: 'keys', apiKey: 'sys-secret' } });
    expect((await call(keys.base, 'GET', '/tasks', { cookie: keys.cookies.admin })).status).toBe(401);
    expect((await call(keys.base, 'GET', '/tasks', { bearer: keys.keys.viewer })).status).toBe(200);
    expect((await call(keys.base, 'GET', '/tasks', { bearer: keys.keys.operator })).status).toBe(200);
    expect((await call(keys.base, 'POST', '/auth/login', { body: { login: 'a', password: 'b' } })).status).toBe(404);
    expect((await call(keys.base, 'POST', '/auth/logout')).status).toBe(404);
  });

  it('mode none (open dev): open admin + warning; /auth/* → 404', async () => {
    const open = await start({ auth: { mode: 'none' } });
    expect((await call(open.base, 'GET', '/tasks')).status).toBe(200);
    expect((await call(open.base, 'GET', '/tasks', { bearer: 'garbage' })).status).toBe(200);
    expect((await call(open.base, 'POST', '/auth/login', { body: {} })).status).toBe(404);
  });
});

describe('auth login/logout over HTTP (AC5/AC3)', () => {
  it('login sets an HttpOnly SameSite=Lax cookie; cookie authenticates; logout revokes and clears', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    let clock = NOW;
    await storage.createUser(
      makeUser({
        id: 'u-1',
        login: 'alice',
        role: 'admin',
        passwordHash: await hashPassword('correct horse battery', { N: 1024, r: 8, p: 1, keylen: 64 }),
      }),
    );
    const world = await start({ auth: { mode: 'users' }, world: { storage, cookies: {} as never, keys: {} as never, ids: {} as never }, now: () => clock });

    const bad = await call(world.base, 'POST', '/auth/login', {
      body: { login: 'alice', password: 'wrong-password-123' },
      origin: world.base,
    });
    expect(bad.status).toBe(401);
    expect((await jsonOf(bad)).error).toBe('unauthorized');

    const res = await call(world.base, 'POST', '/auth/login', {
      body: { login: 'alice', password: 'correct horse battery' },
      origin: world.base,
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie')!;
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).not.toContain('Secure');
    const cookie = setCookie.split(';')[0]!;
    const me = await jsonOf<{ user: Record<string, unknown> }>(res);
    expect(me.user.login).toBe('alice');
    expect(me.user).not.toHaveProperty('passwordHash');

    expect((await call(world.base, 'GET', '/tasks', { cookie })).status).toBe(200);

    // logout: a cookie mutation needs the same-origin Origin (AC5)
    expect((await call(world.base, 'POST', '/auth/logout', { cookie })).status).toBe(403);
    expect((await call(world.base, 'POST', '/auth/logout', { cookie, origin: 'http://evil.example' })).status).toBe(403);
    const out = await call(world.base, 'POST', '/auth/logout', { cookie, origin: world.base });
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await call(world.base, 'GET', '/tasks', { cookie })).status).toBe(401);
    // logout without credentials is a 204 no-op
    expect((await call(world.base, 'POST', '/auth/logout')).status).toBe(204);
  });

  it('login rate-limit over HTTP: 6th failure → 429 + Retry-After header', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    await storage.createUser(
      makeUser({
        id: 'u-1',
        login: 'alice',
        role: 'admin',
        passwordHash: await hashPassword('correct horse battery', { N: 1024, r: 8, p: 1, keylen: 64 }),
      }),
    );
    const world = await start({ auth: { mode: 'users' }, world: { storage, cookies: {} as never, keys: {} as never, ids: {} as never } });
    for (let i = 0; i < 5; i++) {
      expect(
        (await call(world.base, 'POST', '/auth/login', { body: { login: 'alice', password: 'wrong-password-123' }, origin: world.base }))
          .status,
      ).toBe(401);
    }
    const blocked = await call(world.base, 'POST', '/auth/login', {
      body: { login: 'alice', password: 'correct horse battery' },
      origin: world.base,
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    const body = await jsonOf(blocked);
    expect(body.error).toBe('too-many-requests');
    expect(Number(body.retryAfter)).toBeGreaterThan(0);
  });
});

describe('CSRF for cookie-auth mutations (AC5)', () => {
  it('cookie mutation requires same-origin Origin; Bearer mutation needs none; GET unaffected', async () => {
    const world = await start({ auth: { mode: 'both', apiKey: 'sys-secret' } });
    const cookie = world.cookies.admin;
    expect((await call(world.base, 'POST', '/queue/pause', { cookie })).status).toBe(403);
    expect((await jsonOf(await call(world.base, 'POST', '/queue/pause', { cookie }))).error).toBe('csrf');
    expect(
      (await call(world.base, 'POST', '/queue/pause', { cookie, origin: 'https://evil.test' })).status,
    ).toBe(403);
    expect(
      (await call(world.base, 'POST', '/queue/pause', { cookie, origin: 'null' })).status,
    ).toBe(403);
    // PATCH is a mutation too
    expect((await call(world.base, 'PUT', '/users/u-viewer', { cookie, body: {} })).status).toBe(403);
    // same-origin → succeeds
    expect((await call(world.base, 'POST', '/queue/pause', { cookie, origin: world.base })).status).toBe(200);
    expect(
      (await call(world.base, 'POST', '/queue/resume', { cookie, origin: world.base })).status,
    ).toBe(200);
    // Bearer mutation needs no Origin at all
    expect((await call(world.base, 'POST', '/queue/pause', { bearer: 'sys-secret' })).status).toBe(200);
    // GET needs no Origin
    expect((await call(world.base, 'GET', '/tasks', { cookie })).status).toBe(200);
  });

  it('TLS-terminating proxy: proxyTls + x-forwarded-proto=https → https Origin passes, cookie gets Secure', async () => {
    const world = await start({ auth: { mode: 'both', apiKey: 'sys-secret', proxyTls: true } });
    const cookie = world.cookies.admin;
    const httpsOrigin = world.base.replace(/^http:/, 'https:');
    const xfp = { 'x-forwarded-proto': 'https' };
    // без proxyTls то же самое — 403 (scheme не доверяется)
    const plain = await start({ auth: { mode: 'both', apiKey: 'sys-secret' } });
    expect(
      (
        await call(plain.base, 'POST', '/queue/pause', {
          cookie: plain.cookies.admin,
          origin: plain.base.replace(/^http:/, 'https:'),
          headers: xfp,
        })
      ).status,
    ).toBe(403);
    // с proxyTls — https-Origin совпадает с ожидаемым
    expect((await call(world.base, 'POST', '/queue/pause', { cookie, origin: httpsOrigin, headers: xfp })).status).toBe(200);
    // чужой Origin по-прежнему 403
    expect((await call(world.base, 'POST', '/queue/pause', { cookie, origin: 'https://evil.test', headers: xfp })).status).toBe(403);
    // logout в этом режиме стирает cookie с Secure-флагом
    const out = await call(world.base, 'POST', '/auth/logout', { cookie, origin: httpsOrigin, headers: xfp });
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toContain('Secure');
  });
});

describe('users routes (AC3/AC4, requirements:210)', () => {
  const adminWorld = () => start({ auth: { mode: 'both', apiKey: 'sys-secret' } });

  it('email login is accepted (create + login + /me)', async () => {
    const world = await adminWorld();
    const cookie = world.cookies.admin;
    const created = await call(world.base, 'POST', '/users', {
      cookie,
      origin: world.base,
      body: { login: 'vitya.kuznetsov@example.com', password: 'long-enough-pass', role: 'admin' },
    });
    expect(created.status).toBe(201);
    expect((await jsonOf<{ user: Record<string, unknown> }>(created)).user.login).toBe('vitya.kuznetsov@example.com');
    const login = await call(world.base, 'POST', '/auth/login', {
      origin: world.base,
      body: { login: 'vitya.kuznetsov@example.com', password: 'long-enough-pass' },
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get('set-cookie') ?? '';
    const sessionCookie = setCookie.split(';')[0]!;
    const me = await call(world.base, 'GET', '/me', { cookie: sessionCookie });
    expect(me.status).toBe(200);
    expect(((await jsonOf(me)).subject as Record<string, unknown>).login).toBe('vitya.kuznetsov@example.com');
    // всё ещё не пропускаем мусор
    expect(
      (await call(world.base, 'POST', '/users', {
        cookie,
        origin: world.base,
        body: { login: 'not@an@email', password: 'long-enough-pass', role: 'viewer' },
      })).status,
    ).toBe(400);
  });

  it('CRUD: create/list/get, no passwordHash leaks, validation 400, duplicate 409', async () => {
    const world = await adminWorld();
    const cookie = world.cookies.admin;
    const created = await call(world.base, 'POST', '/users', {
      cookie,
      origin: world.base,
      body: { login: 'newbie', password: 'long-enough-pass', role: 'viewer' },
    });
    expect(created.status).toBe(201);
    const body = await jsonOf<{ user: Record<string, unknown> }>(created);
    expect(body.user).toMatchObject({ login: 'newbie', role: 'viewer' });
    expect(body.user).not.toHaveProperty('passwordHash');

    const id = body.user.id as string;
    const list = await call(world.base, 'GET', '/users', { cookie });
    expect(list.status).toBe(200);
    const listed = await jsonOf<{ users: Array<Record<string, unknown>> }>(list);
    expect(listed.users.map((u) => u.login)).toContain('newbie');
    expect(JSON.stringify(listed)).not.toContain('passwordHash');

    const one = await call(world.base, 'GET', `/users/${id}`, { cookie });
    expect(one.status).toBe(200);
    expect((await jsonOf(one)).id).toBe(id);
    expect((await call(world.base, 'GET', '/users/nope', { cookie })).status).toBe(404);

    // validation
    expect(
      (await call(world.base, 'POST', '/users', { cookie, origin: world.base, body: { login: 'bob', password: 'short', role: 'viewer' } }))
        .status,
    ).toBe(400);
    expect(
      (await call(world.base, 'POST', '/users', { cookie, origin: world.base, body: { login: 'Bad Login', password: 'long-enough-pass', role: 'viewer' } }))
        .status,
    ).toBe(400);
    expect(
      (await call(world.base, 'POST', '/users', { cookie, origin: world.base, body: { login: 'bob', password: 'long-enough-pass', role: 'root' } }))
        .status,
    ).toBe(400);
    expect(
      (await call(world.base, 'POST', '/users', { cookie, origin: world.base, body: { login: 'newbie', password: 'long-enough-pass', role: 'viewer' } }))
        .status,
    ).toBe(409);
  });

  it('PUT /users/:id role/disable invalidation; last-admin → 409; password reset; session revoke', async () => {
    const world = await adminWorld();
    const cookie = world.cookies.admin;
    // seed a second admin so demoting u-admin is allowed
    await world.storage.createUser(
      makeUser({ id: 'u-admin2', login: 'admin-two', role: 'admin', passwordHash: await hashPassword('admin-two-pass', { N: 1024, r: 8, p: 1, keylen: 64 }) }),
    );
    // disable last admin? there are two admins now; demote u-admin2 then disabling u-admin → 409
    expect(
      (await call(world.base, 'PUT', '/users/u-admin2', { cookie, origin: world.base, body: { role: 'viewer' } })).status,
    ).toBe(200);
    const last = await call(world.base, 'PUT', '/users/u-admin', {
      cookie,
      origin: world.base,
      body: { disabled: true },
    });
    expect(last.status).toBe(409);
    expect((await jsonOf(last)).error).toBe('last-admin');

    // change role of viewer → operator kills their session
    expect(
      (await call(world.base, 'PUT', '/users/u-viewer', { cookie, origin: world.base, body: { role: 'operator' } })).status,
    ).toBe(200);
    expect((await call(world.base, 'GET', '/tasks', { cookie: world.cookies.viewer })).status).toBe(401);

    // password reset: old password fails, new works
    const reset = await call(world.base, 'POST', '/users/u-operator/password', {
      cookie,
      origin: world.base,
      body: { password: 'another-long-pass' },
    });
    expect(reset.status).toBe(204);
    expect(
      (await call(world.base, 'POST', '/auth/login', { body: { login: 'operator-user', password: 'x' }, origin: world.base })).status,
    ).toBe(401);
    const login = await call(world.base, 'POST', '/auth/login', {
      body: { login: 'operator-user', password: 'another-long-pass' },
      origin: world.base,
    });
    expect(login.status).toBe(200);
    // admin revoke sessions of one user
    expect(
      (await call(world.base, 'POST', '/users/u-operator/sessions/revoke', { cookie, origin: world.base })).status,
    ).toBe(204);
    const newCookie = login.headers.get('set-cookie')!.split(';')[0]!;
    expect((await call(world.base, 'GET', '/tasks', { cookie: newCookie })).status).toBe(401);
    // unknown user revoke → 204 no-op
    expect(
      (await call(world.base, 'POST', '/users/nope/sessions/revoke', { cookie, origin: world.base })).status,
    ).toBe(204);
  });
});

describe('keys + /tokens alias (AC9, requirements:211)', () => {
  const keysWorld = () => start({ auth: { mode: 'both', apiKey: 'sys-secret' } });

  it('POST /keys issues role keys (90d default), explicit null admin-only, plaintext once', async () => {
    const world = await keysWorld();
    const bearer = 'sys-secret';
    const res = await call(world.base, 'POST', '/keys', {
      bearer,
      body: { label: 'ci', scope: 'viewer' },
    });
    expect(res.status).toBe(201);
    const body = await jsonOf<{ key: Record<string, unknown>; plaintext: string }>(res);
    expect(body.plaintext.startsWith('sched_')).toBe(true);
    expect(body.key).not.toHaveProperty('keyHash');
    expect(body.key.scope).toBe('viewer');
    expect(String(body.key.prefix)).toHaveLength(8);
    const expires = new Date(String(body.key.expiresAt)).getTime();
    expect(expires).toBe(NOW.getTime() + 90 * 86_400_000);
    // the new key works as viewer: read ok, mutation forbidden
    expect((await call(world.base, 'GET', '/tasks', { bearer: body.plaintext })).status).toBe(200);
    expect((await call(world.base, 'POST', '/queue/pause', { bearer: body.plaintext })).status).toBe(403);

    // explicit null — admin only, audit detail.noExpiry=true
    const noExp = await call(world.base, 'POST', '/keys', {
      bearer,
      body: { label: 'forever', scope: 'admin', expiresAt: null },
    });
    expect(noExp.status).toBe(201);
    const noExpBody = await jsonOf<{ key: Record<string, unknown> }>(noExp);
    expect(noExpBody.key.expiresAt).toBeNull();
    const audit = await world.storage.listAudit({ action: 'key.issue' });
    const noExpiryRow = audit.find((a) => JSON.parse(a.detail!).targetId === noExpBody.key.id)!;
    expect(JSON.parse(noExpiryRow.detail!).noExpiry).toBe(true);

    // list filters + never leaks hash/plaintext
    const list = await call(world.base, 'GET', '/keys?scope=viewer', { bearer });
    expect(list.status).toBe(200);
    const listed = await jsonOf<{ keys: Array<Record<string, unknown>> }>(list);
    expect(listed.keys.every((k) => k.scope === 'viewer')).toBe(true);
    expect(JSON.stringify(listed)).not.toContain(body.plaintext);
    expect(JSON.stringify(listed)).not.toContain('keyHash');
  });

  it('trigger key via /keys: scheme prefix, dual-write, validation 400; revoke 204 idempotent', async () => {
    const world = await keysWorld();
    const bearer = 'sys-secret';
    const res = await call(world.base, 'POST', '/keys', {
      bearer,
      body: { label: 'ci', scope: 'trigger', taskName: 'task-a' },
    });
    expect(res.status).toBe(201);
    const body = await jsonOf<{ key: Record<string, unknown>; plaintext: string }>(res);
    expect(body.plaintext.startsWith('sched_')).toBe(true);
    expect(body.key.expiresAt).toBeNull();
    expect(body.key.taskName).toBe('task-a');
    // dual-write: legacy trigger_tokens row mirrors api_keys
    const legacy = await world.storage.getTriggerTokenByHash(sha256Hex(body.plaintext));
    expect(legacy?.id).toBe(body.key.id);
    expect((await call(world.base, 'POST', '/tasks/task-a/run', { bearer: body.plaintext })).status).toBe(200);
    expect((await call(world.base, 'POST', '/tasks/task-b/run', { bearer: body.plaintext })).status).toBe(403);

    // validation
    expect((await call(world.base, 'POST', '/keys', { bearer, body: { label: 'x', scope: 'trigger' } })).status).toBe(400);
    expect(
      (await call(world.base, 'POST', '/keys', { bearer, body: { label: 'x', scope: 'admin', taskName: 'task-a' } })).status,
    ).toBe(400);
    expect((await call(world.base, 'POST', '/keys', { bearer, body: { label: 'x', scope: 'root' } })).status).toBe(400);
    expect(
      (await call(world.base, 'POST', '/keys', { bearer, body: { label: 'x', scope: 'viewer', expiresAt: 'not-a-date' } })).status,
    ).toBe(400);
    expect(
      (await call(world.base, 'POST', '/keys', { bearer, body: { label: 'x', scope: 'viewer', expiresAt: '2020-01-01T00:00:00Z' } })).status,
    ).toBe(400);

    // revoke: 204, key dead on next request, unknown id also 204
    const rev = await call(world.base, 'POST', `/keys/${String(body.key.id)}/revoke`, { bearer });
    expect(rev.status).toBe(204);
    expect((await call(world.base, 'GET', '/tasks', { bearer: body.plaintext })).status).toBe(401);
    expect((await call(world.base, 'POST', '/keys/nope/revoke', { bearer })).status).toBe(204);
    expect((await world.storage.listAudit({ action: 'key.revoke' })).length).toBeGreaterThanOrEqual(1);
  });

  it('/tokens is an alias of /keys fixed to scope=trigger (legacy shape kept)', async () => {
    const world = await keysWorld();
    const bearer = 'sys-secret';
    const created = await call(world.base, 'POST', '/tokens', {
      bearer,
      body: { taskName: 'task-a', label: 'ci' },
    });
    expect(created.status).toBe(201);
    const body = await jsonOf<{ token: Record<string, unknown>; plaintext: string }>(created);
    expect(body.plaintext.startsWith('sched_')).toBe(true);
    expect(body.token).toMatchObject({ taskName: 'task-a', label: 'ci' });
    expect(body.token).not.toHaveProperty('tokenHash');
    // listed under /tokens (scope=trigger only) and visible in /keys
    const list = await jsonOf<{ tokens: Array<Record<string, unknown>> }>(await call(world.base, 'GET', '/tokens', { bearer }));
    expect(list.tokens.map((t) => t.id)).toContain(body.token.id);
    const keys = await jsonOf<{ keys: Array<Record<string, unknown>> }>(await call(world.base, 'GET', '/keys?scope=trigger', { bearer }));
    expect(keys.keys.map((k) => k.id)).toContain(body.token.id);
    // revoke → 200 (legacy), immediate 401; unknown → 204 no-op
    expect((await call(world.base, 'POST', `/tokens/${String(body.token.id)}/revoke`, { bearer })).status).toBe(200);
    expect((await call(world.base, 'POST', '/tasks/task-a/run', { bearer: body.plaintext })).status).toBe(401);
    expect((await call(world.base, 'POST', '/tokens/nope/revoke', { bearer })).status).toBe(204);
  });
});

describe('audit endpoint + secret hygiene (AC10/AC-S)', () => {
  it('GET /audit is admin-only, filters actor/action/from/to, records access events', async () => {
    const world = await start({ auth: { mode: 'both', apiKey: 'sys-secret' } });
    // produce events through real routes
    await call(world.base, 'PUT', '/secrets/api-key', {
      bearer: 'sys-secret',
      body: { value: 'super-secret-value' },
    });
    await call(world.base, 'POST', '/keys', { bearer: 'sys-secret', body: { label: 'ci', scope: 'viewer' } });
    await call(world.base, 'PUT', '/policy', { bearer: 'sys-secret', body: { global: {} } });
    const rotated = await call(world.base, 'POST', '/webhooks/wh-rt/rotate', {
      bearer: 'sys-secret',
      body: { secret: 'new-webhook-secret' },
    });
    expect(rotated.status).toBe(200);

    expect((await call(world.base, 'GET', '/audit', { cookie: world.cookies.viewer })).status).toBe(403);
    expect((await call(world.base, 'GET', '/audit', { cookie: world.cookies.operator })).status).toBe(403);
    const res = await call(world.base, 'GET', '/audit', { bearer: 'sys-secret' });
    expect(res.status).toBe(200);
    const { events } = await jsonOf<{ events: Array<{ action: string; actor: string; detail: string }> }>(res);
    const actions = events.map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(['secret.set', 'key.issue', 'policy.update', 'webhook.rotate']),
    );
    // actor format: system admin key → 'system'
    expect(events.find((e) => e.action === 'key.issue')!.actor).toBe('system');

    // filters
    const byAction = await jsonOf<{ events: Array<{ action: string }> }>(
      await call(world.base, 'GET', '/audit?action=key.issue', { bearer: 'sys-secret' }),
    );
    expect(byAction.events.length).toBeGreaterThan(0);
    expect(byAction.events.every((e) => e.action === 'key.issue')).toBe(true);
    const byActor = await jsonOf<{ events: Array<{ actor: string | null }> }>(
      await call(world.base, 'GET', '/audit?actor=system', { bearer: 'sys-secret' }),
    );
    expect(byActor.events.length).toBeGreaterThan(0);
    const future = await jsonOf<{ events: unknown[] }>(
      await call(world.base, 'GET', '/audit?from=2030-01-01T00:00:00Z', { bearer: 'sys-secret' }),
    );
    expect(future.events).toEqual([]);
    expect((await call(world.base, 'GET', '/audit?from=not-a-date', { bearer: 'sys-secret' })).status).toBe(400);

    // secrets never leak into audit details
    const raw = JSON.stringify(events);
    expect(raw).not.toContain('super-secret-value');
    expect(raw).not.toContain('new-webhook-secret');
  });

  it('GET /me returns the current subject + role (task:5851)', async () => {
    // cookie session (users mode) — role/login come from the live session
    const users = await start({ auth: { mode: 'users' } });
    const admin = await call(users.base, 'GET', '/me', { cookie: users.cookies.admin });
    expect(admin.status).toBe(200);
    expect(await jsonOf(admin)).toEqual({
      subject: { kind: 'user', role: 'admin', login: 'admin-user', userId: 'u-admin' },
    });
    const viewer = await jsonOf<{ subject: { role: string; login: string } }>(
      await call(users.base, 'GET', '/me', { cookie: users.cookies.viewer }),
    );
    expect(viewer.subject).toMatchObject({ kind: 'user', role: 'viewer', login: 'viewer-user' });
    // no credentials → 401
    expect((await call(users.base, 'GET', '/me')).status).toBe(401);

    // system key (both mode)
    const both = await start({ auth: { mode: 'both', apiKey: 'sys-secret' } });
    const sys = await call(both.base, 'GET', '/me', { bearer: 'sys-secret' });
    expect(sys.status).toBe(200);
    expect(await jsonOf(sys)).toEqual({ subject: { kind: 'system', role: 'admin' } });

    // role key (keys mode) — no key material in the response
    const keys = await start({ auth: { mode: 'keys', apiKey: 'sys-secret' } });
    const keyRes = await call(keys.base, 'GET', '/me', { bearer: keys.keys.operator });
    expect(keyRes.status).toBe(200);
    const keyText = await keyRes.text();
    expect(JSON.parse(keyText)).toEqual({
      subject: { kind: 'key', role: 'operator', actor: 'k-operator', keyId: 'k-operator', label: 'operator key' },
    });
    expect(keyText).not.toContain(keys.keys.operator);

    // trigger keys cannot read /me (only their own task run)
    expect((await call(keys.base, 'GET', '/me', { bearer: keys.keys.trigger })).status).toBe(403);
  });

  it('secret values are absent from every response (GET /secrets names only, no hashes/passwords)', async () => {
    const world = await start({ auth: { mode: 'both', apiKey: 'sys-secret' } });
    const put = await call(world.base, 'PUT', '/secrets/db-pass', {
      bearer: 'sys-secret',
      body: { value: 'super-secret-value' },
    });
    expect(put.status).toBe(200);
    const listed = await call(world.base, 'GET', '/secrets', { bearer: 'sys-secret' });
    expect(listed.status).toBe(200);
    const text = await listed.text();
    expect(text).not.toContain('super-secret-value');
    const parsed = JSON.parse(text) as { secrets: Array<{ name: string }> };
    expect(parsed.secrets.map((s) => s.name)).toEqual(['db-pass']);

    const users = await (await call(world.base, 'GET', '/users', { bearer: 'sys-secret' })).text();
    expect(users).not.toContain('passwordHash');
    const keys = await (await call(world.base, 'GET', '/keys', { bearer: 'sys-secret' })).text();
    expect(keys).not.toContain('keyHash');
    expect(keys).not.toContain(world.keys.admin);
  });
});
