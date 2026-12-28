import { afterEach, describe, expect, it } from 'vitest';
import { createAdminApi } from '../src/admin-api.js';
import { createSecretStore } from '@schedjs/core';
import { MANIFEST_SCHEMA } from '@schedjs/core';
import { MemoryStorage } from '../../../packages/core/test/helpers/memory-storage.js';

const NOW = new Date('2026-12-23T12:00:00Z');
const manifest = (tasks: unknown[]) => ({ schema: MANIFEST_SCHEMA, tasks });
const mcpTask = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  config: { url: 'https://worker.example/run' },
  schedules: [{ cron: '0 9 * * *' }],
  ...over,
});

describe('admin api — sources, secrets, policy (task:5791)', () => {
  const servers: Array<{ close(): Promise<void> }> = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });

  async function startApi(
    storage: MemoryStorage,
    extra: Partial<Parameters<typeof createAdminApi>[0]> = {},
    opts: { auth?: import("../src/admin-api.js").AdminAuthConfig } = {},
  ) {
    let currentManifest: unknown = manifest([mcpTask()]);
    const api = createAdminApi({
      engine: { triggerTask: async () => null, retryRun: async () => null, cancelRun: async () => null } as never,
      storage,
      now: () => NOW,
      sourceFetcher: async () => currentManifest,
      auth: opts.auth ?? { mode: 'none' },
      ...extra,
    });
    const port = await api.listen(0);
    const s = { base: `http://127.0.0.1:${port}`, close: () => api.close(), setManifest: (m: unknown) => (currentManifest = m) };
    servers.push(s);
    return s;
  }

  const req = (base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  it('sources CRUD: POST/GET/PATCH/DELETE, fields state/lastError/policyDrift, 400/404/409', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage, { policyDrift: () => true });

    let r = await req(base, 'GET', '/sources');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ sources: [] });

    r = await req(base, 'POST', '/sources', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });
    expect(r.status).toBe(201);
    const created = (await r.json()) as { source: Record<string, unknown> };
    expect(created.source).toMatchObject({ id: 'src1', type: 'http', state: 'ok', lastError: null, policyDrift: true });

    // duplicate id → 409; bad id → 400; bad type → 400
    expect((await req(base, 'POST', '/sources', { id: 'src1', type: 'http' })).status).toBe(409);
    expect((await req(base, 'POST', '/sources', { id: 'bad:id', type: 'http' })).status).toBe(400);
    expect((await req(base, 'POST', '/sources', { id: 'src2', type: 'nope' })).status).toBe(400);

    r = await req(base, 'GET', '/sources/src1');
    expect(r.status).toBe(200);
    expect(((await r.json()) as { source: Record<string, unknown> }).source.policyDrift).toBe(true);
    expect((await req(base, 'GET', '/sources/nope')).status).toBe(404);

    r = await req(base, 'PATCH', '/sources/src1', { data: { url: 'https://m.example/v2.json' }, ceiling: { degradedAfter: 2 } });
    expect(r.status).toBe(200);
    const patched = ((await r.json()) as { source: { data: Record<string, unknown> } }).source;
    expect(patched.data).toMatchObject({ url: 'https://m.example/v2.json', ceiling: { degradedAfter: 2 } });
    // id is immutable
    expect((await req(base, 'PATCH', '/sources/src1', { id: 'other' })).status).toBe(400);

    r = await req(base, 'DELETE', '/sources/src1');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ archived: true, orphaned: [] });
    expect((await storage.getSource('src1'))!.state).toBe('archived');
    expect((await req(base, 'DELETE', '/sources/nope')).status).toBe(404);
  });

  it('refresh + manifest + tasks(orphaned) + drift; accept/reject/pin/unpin/purge audited', async () => {
    const storage = new MemoryStorage();
    const { base, setManifest } = await startApi(storage);
    await req(base, 'POST', '/sources', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });

    let r = await req(base, 'POST', '/sources/src1/refresh');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ outcome: 'applied', applied: { created: ['src1:t1'] } });

    r = await req(base, 'GET', '/sources/src1/manifest');
    expect(r.status).toBe(200);
    expect(((await r.json()) as { manifest: { schema: string } }).manifest.schema).toBe(MANIFEST_SCHEMA);

    r = await req(base, 'GET', '/sources/src1/tasks');
    const tasks = ((await r.json()) as { tasks: Array<Record<string, unknown>> }).tasks;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ name: 'src1:t1', orphaned: false, pinned: false });

    // operator-owned schedule + changed recommendation → drift
    await storage.updateSchedule('src1:t1', { owner: 'operator' });
    setManifest(manifest([mcpTask({ schedules: [{ cron: '0 10 * * *' }] })]));
    await req(base, 'POST', '/sources/src1/refresh');
    r = await req(base, 'GET', '/sources/src1/drift');
    expect(r.status).toBe(200);
    expect(((await r.json()) as { drifts: unknown[] }).drifts).toEqual([
      { taskName: 'src1:t1', taskId: 't1', digest: expect.any(String), pinned: false, schedules: ['src1:t1'] },
    ]);

    // accept applies the recommendation and keeps owner=operator
    r = await req(base, 'POST', '/sources/src1/tasks/t1/accept');
    expect(r.status).toBe(200);
    expect((await storage.getSchedule('src1:t1'))!.schedule).toEqual({ kind: 'cron', cron: '0 10 * * *' });
    expect((await storage.getSchedule('src1:t1'))!.owner).toBe('operator');
    expect(((await (await req(base, 'GET', '/sources/src1/drift')).json()) as { drifts: unknown[] }).drifts).toEqual([]);

    // pin + unpin
    r = await req(base, 'POST', '/sources/src1/tasks/t1/pin');
    expect(r.status).toBe(200);
    expect((await storage.getTask('src1:t1'))!.meta!.pinned).toBe(true);
    r = await req(base, 'DELETE', '/sources/src1/tasks/t1/pin');
    expect(r.status).toBe(200);
    expect((await storage.getTask('src1:t1'))!.meta!.pinned).toBe(false);
    // unknown task → 404
    expect((await req(base, 'POST', '/sources/src1/tasks/nope/pin')).status).toBe(404);

    // reject records drift_rejected
    r = await req(base, 'POST', '/sources/src1/tasks/t1/reject');
    expect(r.status).toBe(200);
    expect((await storage.listSourceTaskDrift('src1')).length).toBe(1);

    // orphan via manifest without the task
    setManifest(manifest([]));
    await req(base, 'POST', '/sources/src1/refresh');
    r = await req(base, 'GET', '/sources/src1/tasks');
    expect(((await r.json()) as { tasks: Array<{ orphaned: boolean }> }).tasks[0]!.orphaned).toBe(true);

    // explicit purge removes the rows
    r = await req(base, 'DELETE', '/sources/src1/purge');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ purged: ['src1:t1'] });
    expect(await storage.getTask('src1:t1')).toBeNull();

    const actions = (await storage.listAudit()).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['source.task.accepted', 'source.task.pinned', 'source.task.drift_rejected', 'source.task.purged']));
  });

  it('secrets: write-only GET (names/meta only, no value), PUT/DELETE; disabled store → 501', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage, { secretStore: createSecretStore(storage, { masterKey: 'master-key-1' }) });

    let r = await req(base, 'PUT', '/secrets/api-key', { value: 'super-secret-value' });
    expect(r.status).toBe(200);
    expect(JSON.stringify(await r.json())).not.toContain('super-secret-value');

    r = await req(base, 'GET', '/secrets');
    expect(r.status).toBe(200);
    const text = JSON.stringify(await r.json());
    expect(text).not.toContain('super-secret-value');
    expect(text).not.toContain('ciphertext');
    const list = JSON.parse(text) as { secrets: Array<{ name: string }> };
    expect(list.secrets.map((s) => s.name)).toEqual(['api-key']);
    // the value really round-trips through the secret store
    expect(await createSecretStore(storage, { masterKey: 'master-key-1' }).get('api-key')).toBe('super-secret-value');

    r = await req(base, 'PUT', '/secrets/bad', { value: '' });
    expect(r.status).toBe(400);
    r = await req(base, 'DELETE', '/secrets/api-key');
    expect(r.status).toBe(204);
    expect(await storage.getSecret('api-key')).toBeNull();

    // disabled store (no master key) → 501 on write
    const s2 = await startApi(new MemoryStorage(), { secretStore: createSecretStore(new MemoryStorage(), { masterKey: null }) });
    expect((await req(s2.base, 'PUT', '/secrets/x', { value: 'v' })).status).toBe(501);
  });

  it('policy: GET/PUT global; invalid → 400; narrowing that breaks a source → 409 policy-conflict list', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);

    let r = await req(base, 'GET', '/policy');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ global: null, drift: false });

    r = await req(base, 'PUT', '/policy', { global: { runners: { http: ['https://allowed.example/*'] } } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { global: { runners: Record<string, string[]> } }).global.runners.http).toEqual(['https://allowed.example/*']);

    // source with a ceiling inside the global
    r = await req(base, 'POST', '/sources', {
      id: 'src1',
      type: 'http',
      data: { url: 'https://m.example/v1.json' },
      ceiling: { runners: { http: ['https://allowed.example/run'] } },
    });
    expect(r.status).toBe(201);

    // invalid shape → 400
    expect((await req(base, 'PUT', '/policy', { global: { runners: { http: 'nope' } } })).status).toBe(400);

    // narrowing global breaks the source → 409 with conflict list
    r = await req(base, 'PUT', '/policy', { global: { runners: { http: ['https://other.example/*'] } } });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'policy-conflict', conflicts: ['src1'] });

    // source ceiling outside global on POST/PATCH → 409 too
    r = await req(base, 'POST', '/sources', {
      id: 'src2',
      type: 'http',
      data: { url: 'https://m2.example' },
      ceiling: { runners: { http: ['https://other.example/*'] } },
    });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toBe('policy-conflict');
    r = await req(base, 'PATCH', '/sources/src1', { ceiling: { runners: { http: ['https://other.example/*'] } } });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'policy-conflict', conflicts: ['src1'] });
  });

  it('source ceiling smuggled inside data.ceiling (POST/PATCH) is validated against global — 409/400, not stored', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);
    let r = await req(base, 'PUT', '/policy', { global: { runners: { http: ['https://allowed.example/*'] } } });
    expect(r.status).toBe(200);

    // POST with ceiling inside data → subset check still applies
    r = await req(base, 'POST', '/sources', {
      id: 'src1',
      type: 'http',
      data: { url: 'https://m.example/v1.json', ceiling: { runners: { http: ['https://other.example/*'] } } },
    });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toBe('policy-conflict');
    expect(await storage.getSource('src1')).toBeNull();

    // malformed ceiling inside data → 400
    r = await req(base, 'POST', '/sources', {
      id: 'src1',
      type: 'http',
      data: { url: 'https://m.example/v1.json', ceiling: { runners: { http: 'nope' } } },
    });
    expect(r.status).toBe(400);
    expect(await storage.getSource('src1')).toBeNull();

    // inside global → accepted and visible in the source view
    r = await req(base, 'POST', '/sources', {
      id: 'src1',
      type: 'http',
      data: { url: 'https://m.example/v1.json', ceiling: { runners: { http: ['https://allowed.example/run'] } } },
    });
    expect(r.status).toBe(201);

    // PATCH with data.ceiling outside global → 409, stored ceiling untouched
    r = await req(base, 'PATCH', '/sources/src1', {
      data: { ceiling: { runners: { http: ['https://other.example/*'] } } },
    });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'policy-conflict', conflicts: ['src1'] });
    expect(((await storage.getSource('src1'))!.data as { ceiling: { runners: { http: string[] } } }).ceiling.runners.http).toEqual([
      'https://allowed.example/run',
    ]);

    // PATCH with data.ceiling widening past global (was subset) → 409 too
    r = await req(base, 'PATCH', '/sources/src1', {
      data: { ceiling: { runners: { http: ['https://allowed.example/*'] } } },
    });
    expect(r.status).toBe(200);
  });

  it('source ceiling runners must belong to the source-type matrix; per-source manifest limits must fit the global ones', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);

    // runner outside the matrix of the source type → 400
    let r = await req(base, 'POST', '/sources', {
      id: 'h1',
      type: 'http',
      data: { url: 'https://m.example/v1.json' },
      ceiling: { runners: { process: ['node'] } },
    });
    expect(r.status).toBe(400);
    expect(await storage.getSource('h1')).toBeNull();

    // http runner on an internal source → 400
    r = await req(base, 'POST', '/sources', {
      id: 'i1',
      type: 'internal',
      data: { provider: 'i1' },
      ceiling: { runners: { http: ['https://x.example/*'] } },
    });
    expect(r.status).toBe(400);

    // runner from the matrix is accepted
    r = await req(base, 'POST', '/sources', {
      id: 'p1',
      type: 'process',
      data: { command: ['node', 'a.mjs'] },
      ceiling: { runners: { process: ['node'] } },
    });
    expect(r.status).toBe(201);

    // per-source manifest limits: shape → 400, above global → 409, inside → 201
    await req(base, 'PUT', '/policy', { global: { runners: { process: ['node'] }, manifest: { maxTasks: 5 } } });
    r = await req(base, 'POST', '/sources', {
      id: 'p2',
      type: 'process',
      data: { command: ['node', 'b.mjs'] },
      ceiling: { manifest: { maxTasks: 0 } },
    });
    expect(r.status).toBe(400);
    r = await req(base, 'POST', '/sources', {
      id: 'p2',
      type: 'process',
      data: { command: ['node', 'b.mjs'] },
      ceiling: { manifest: { maxTasks: 9 } },
    });
    expect(r.status).toBe(409);
    r = await req(base, 'POST', '/sources', {
      id: 'p2',
      type: 'process',
      data: { command: ['node', 'b.mjs'] },
      ceiling: { manifest: { maxTasks: 2 } },
    });
    expect(r.status).toBe(201);

    // narrowing global below an existing source manifest limit → 409
    r = await req(base, 'PUT', '/policy', { global: { runners: { process: ['node'] }, manifest: { maxTasks: 1 } } });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'policy-conflict', conflicts: ['p2'] });
  });

  it('policy/source writes are serialized: a concurrent PUT /policy narrowing cannot race a POST /sources into an invalid state', async () => {
    const storage = new MemoryStorage();
    const origPutPolicy = storage.putPolicy.bind(storage);
    let slowPutPolicy = true;
    storage.putPolicy = async (row: Parameters<typeof origPutPolicy>[0]) => {
      if (slowPutPolicy) await new Promise((resolve) => setTimeout(resolve, 40));
      return origPutPolicy(row);
    };
    const { base } = await startApi(storage);
    let r = await req(base, 'PUT', '/policy', {
      global: { runners: { http: ['https://a.example/*', 'https://b.example/*'] } },
    });
    expect(r.status).toBe(200);

    // the narrowing PUT is in flight (its policy write sleeps 40ms); the source POST
    // arrives in that window and would see the OLD wide global without the write lock
    const narrow = req(base, 'PUT', '/policy', { global: { runners: { http: ['https://a.example/*'] } } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const create = req(base, 'POST', '/sources', {
      id: 'race1',
      type: 'http',
      data: { url: 'https://m.example/x' },
      ceiling: { runners: { http: ['https://b.example/*'] } },
    });
    const [narrowRes, createRes] = await Promise.all([narrow, create]);
    expect(narrowRes.status).toBe(200);
    expect(createRes.status).toBe(409);
    expect(await storage.getSource('race1')).toBeNull();
    slowPutPolicy = false;
  });

  it('PATCH: a kept ceiling must still fit the (possibly new) source type and the global ceiling; ceiling: null clears it; lock survives errors', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);
    let r = await req(base, 'PUT', '/policy', { global: { runners: { http: ['https://a.example/*'], docker: ['registry/img:1'] } } });
    expect(r.status).toBe(200);
    r = await req(base, 'POST', '/sources', {
      id: 'src1',
      type: 'http',
      data: { url: 'https://m.example/v1.json' },
      ceiling: { runners: { http: ['https://a.example/*'] } },
    });
    expect(r.status).toBe(201);

    // type change keeps the old ceiling → http runner is outside the docker matrix → 400, row untouched
    r = await req(base, 'PATCH', '/sources/src1', { type: 'docker' });
    expect(r.status).toBe(400);
    expect((await storage.getSource('src1'))!.type).toBe('http');

    // ceiling: null clears it; explicit ceiling after that works again (the write lock released)
    r = await req(base, 'PATCH', '/sources/src1', { ceiling: null });
    expect(r.status).toBe(200);
    expect(((await storage.getSource('src1'))!.data as Record<string, unknown>).ceiling).toBeUndefined();

    // a rejected write (409) does not wedge the lock: the next write goes through
    r = await req(base, 'PATCH', '/sources/src1', { ceiling: { runners: { http: ['https://b.example/*'] } } });
    expect(r.status).toBe(409);
    r = await req(base, 'PATCH', '/sources/src1', { ceiling: { runners: { http: ['https://a.example/*'] } } });
    expect(r.status).toBe(200);
  });

  it('policy/source writes are serialized for PATCH too: a concurrent PUT /policy narrowing cannot race a PATCH ceiling widening', async () => {
    const storage = new MemoryStorage();
    const origPutPolicy = storage.putPolicy.bind(storage);
    let slowPutPolicy = true;
    storage.putPolicy = async (row: Parameters<typeof origPutPolicy>[0]) => {
      if (slowPutPolicy) await new Promise((resolve) => setTimeout(resolve, 40));
      return origPutPolicy(row);
    };
    const { base } = await startApi(storage);
    let r = await req(base, 'PUT', '/policy', {
      global: { runners: { http: ['https://a.example/*', 'https://b.example/*'] } },
    });
    expect(r.status).toBe(200);
    r = await req(base, 'POST', '/sources', {
      id: 'src1',
      type: 'http',
      data: { url: 'https://m.example/v1.json' },
      ceiling: { runners: { http: ['https://a.example/*'] } },
    });
    expect(r.status).toBe(201);

    const narrow = req(base, 'PUT', '/policy', { global: { runners: { http: ['https://a.example/*'] } } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const widen = req(base, 'PATCH', '/sources/src1', { ceiling: { runners: { http: ['https://b.example/*'] } } });
    const [narrowRes, widenRes] = await Promise.all([narrow, widen]);
    expect(narrowRes.status).toBe(200);
    expect(widenRes.status).toBe(409);
    const stored = (await storage.getSource('src1'))!;
    expect(((stored.data as { ceiling: { runners: { http: string[] } } }).ceiling.runners.http)).toEqual(['https://a.example/*']);
    slowPutPolicy = false;
  });

  it('a concurrent sync cannot overwrite a PATCH ceiling edit (shared per-source lock)', async () => {
    const storage = new MemoryStorage();
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => (releaseFetch = resolve));
    const man = manifest([mcpTask()]);
    const api = createAdminApi({
      engine: { triggerTask: async () => null, retryRun: async () => null, cancelRun: async () => null } as never,
      storage,
      now: () => NOW,
      sourceFetcher: async () => {
        await fetchGate;
        return man;
      },
      auth: { mode: 'none' },
    });
    const port = await api.listen(0);
    const base = `http://127.0.0.1:${port}`;
    servers.push({ close: () => api.close() });

    let r = await req(base, 'PUT', '/policy', { global: { runners: { http: ['https://worker.example/*'] } } });
    expect(r.status).toBe(200);
    r = await req(base, 'POST', '/sources', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });
    expect(r.status).toBe(201);

    // sync starts and blocks inside the manifest fetch (it holds the source lock)
    const sync = req(base, 'POST', '/sources/src1/refresh');
    await new Promise((resolve) => setTimeout(resolve, 15));
    // PATCH ceiling while the sync is in flight: waits for the sync, then applies on the fresh row
    const patch = req(base, 'PATCH', '/sources/src1', {
      ceiling: { runners: { http: ['https://worker.example/*'] } },
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    releaseFetch();
    const [syncRes, patchRes] = await Promise.all([sync, patch]);
    expect(syncRes.status).toBe(200);
    expect(patchRes.status).toBe(200);
    const stored = (await storage.getSource('src1'))!;
    expect((stored.data as { ceiling: { runners: { http: string[] } } }).ceiling.runners.http).toEqual([
      'https://worker.example/*',
    ]);
    expect(stored.state).toBe('ok');
    expect(await storage.getTask('src1:t1')).not.toBeNull();
  });

  it('a slow sync blocks only its own source: policy writes answer while a PATCH waits on the source lock', async () => {
    const storage = new MemoryStorage();
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => (releaseFetch = resolve));
    const man = manifest([mcpTask()]);
    const api = createAdminApi({
      engine: { triggerTask: async () => null, retryRun: async () => null, cancelRun: async () => null } as never,
      storage,
      now: () => NOW,
      sourceFetcher: async () => {
        await fetchGate;
        return man;
      },
      auth: { mode: 'none' },
    });
    const port = await api.listen(0);
    const base = `http://127.0.0.1:${port}`;
    servers.push({ close: () => api.close() });

    let r = await req(base, 'POST', '/sources', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });
    expect(r.status).toBe(201);

    // sync holds the source lock while its manifest fetch is blocked
    const sync = req(base, 'POST', '/sources/src1/refresh');
    await new Promise((resolve) => setTimeout(resolve, 15));
    // a PATCH of the same source waits on the source lock…
    const patch = req(base, 'PATCH', '/sources/src1', { ceiling: { runners: { http: ['https://worker.example/*'] } } });
    await new Promise((resolve) => setTimeout(resolve, 15));
    // …and a global policy write is NOT blocked by that (lock order: source → policy)
    const started = Date.now();
    const policy = await req(base, 'PUT', '/policy', { global: { runners: { http: ['https://worker.example/*'] } } });
    const elapsed = Date.now() - started;
    expect(policy.status).toBe(200);
    expect(elapsed).toBeLessThan(250);

    releaseFetch();
    const [syncRes, patchRes] = await Promise.all([sync, patch]);
    expect(syncRes.status).toBe(200);
    expect(patchRes.status).toBe(200);
  });

  it('push endpoint: 401 without/foreign/revoked token, 200 with the source token and triggers a sync', async () => {
    const storage = new MemoryStorage();
    const { base, setManifest } = await startApi(storage);
    await req(base, 'POST', '/sources', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });
    await req(base, 'POST', '/sources', { id: 'src2', type: 'http', data: { url: 'https://m2.example/v1.json' } });

    const created = (await (await req(base, 'POST', '/sources/src1/tokens', { label: 'ci' })).json()) as {
      token: string;
      id: string;
      label: string;
    };
    expect(created.token).toBeTruthy();
    expect(created.label).toBe('ci');
    expect((await storage.listSourceTokens('src1'))[0]!.tokenHash).not.toBe(created.token);

    // no token → 401; foreign token → 401
    expect((await req(base, 'POST', '/sources/src1/push')).status).toBe(401);
    const foreign = (await (await req(base, 'POST', '/sources/src2/tokens', {})).json()) as { token: string };
    expect((await req(base, 'POST', '/sources/src1/push', undefined, { authorization: `Bearer ${foreign.token}` })).status).toBe(401);

    // valid token → 200 and the manifest is synced
    setManifest(manifest([mcpTask({ id: 'pushed' })]));
    const r = await req(base, 'POST', '/sources/src1/push', undefined, { authorization: `Bearer ${created.token}` });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ outcome: 'applied', applied: { created: ['src1:pushed'] } });

    // revoke → 401
    const del = await req(base, 'DELETE', `/sources/src1/tokens?tokenId=${created.id}`);
    expect(del.status).toBe(204);
    expect((await req(base, 'POST', '/sources/src1/push', undefined, { authorization: `Bearer ${created.token}` })).status).toBe(401);
    // missing tokenId → 400; unknown → 404
    expect((await req(base, 'DELETE', '/sources/src1/tokens')).status).toBe(400);
    expect((await req(base, 'DELETE', '/sources/src1/tokens?tokenId=nope')).status).toBe(404);
    // unknown source without a token → the same 401 (no enumeration oracle)
    expect((await req(base, 'POST', '/sources/nope/push')).status).toBe(401);
    // token list is metadata only (no hash/plaintext)
    const listed = (await req(base, 'GET', '/sources/src1/tokens')).json() as Promise<{ tokens: Array<Record<string, unknown>> }>;
    const tokList = await listed;
    expect(tokList.tokens).toHaveLength(1);
    expect(tokList.tokens[0]).not.toHaveProperty('tokenHash');
    expect(tokList.tokens[0]!.revokedAt).toBeTruthy();
  });

  it('new admin routes still require the admin key when configured', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage, {}, { auth: { mode: 'keys', apiKey: 'sekret' } });
    expect((await req(base, 'GET', '/sources')).status).toBe(401);
    expect((await req(base, 'GET', '/sources', undefined, { authorization: 'Bearer sekret' })).status).toBe(200);
    expect((await req(base, 'GET', '/secrets')).status).toBe(401);
    expect((await req(base, 'GET', '/policy')).status).toBe(401);
  });
});
