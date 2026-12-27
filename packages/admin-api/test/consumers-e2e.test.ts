import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createAdminApi } from '../src/admin-api.js';
import {
  MANIFEST_SCHEMA,
  createEngine,
  createInternalRunner,
  createManifestFetcher,
  createSqliteStorage,
  resolveScope,
  type Engine,
  type InternalHandlers,
  type Storage,
} from '@schedjs/core';
import { MemoryStorage } from '../../../packages/core/test/helpers/memory-storage.js';

const START = new Date('2026-12-23T12:00:00Z');
const NEXT_DAY_9 = new Date('2026-12-24T09:00:00Z');

const manifest = (tasks: unknown[]) => ({ schema: MANIFEST_SCHEMA, tasks });

interface EmbeddedHost {
  storage: Storage;
  engine: Engine;
  api: ReturnType<typeof createAdminApi>;
  base: string;
  clock: { now: Date };
}

describe('consumers integration e2e — embedded hosts (AC9)', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });

  /**
   * No-restart witness: a restarted host process would reset process.uptime()
   * (health.uptimeMs) to ~0, so the counter must keep growing and grow only by
   * the test's own wall time (< 60 s). Plus the process id must be unchanged.
   */
  const expectNoRestart = (before: { uptimeMs: number }, after: { uptimeMs: number }, pid: number) => {
    expect(process.pid).toBe(pid);
    expect(after.uptimeMs).toBeGreaterThanOrEqual(before.uptimeMs);
    expect(after.uptimeMs - before.uptimeMs).toBeLessThan(60_000);
  };

  async function startHost(opts: {
    storage: Storage;
    providers: Record<string, (source: { id: string; data: Record<string, unknown> }) => unknown>;
    handlers: InternalHandlers;
    clock?: { now: Date };
  }): Promise<EmbeddedHost> {
    const clock = opts.clock ?? { now: new Date(START) };
    const engine = createEngine({
      storage: opts.storage,
      runner: createInternalRunner({ handlers: opts.handlers }),
      now: () => clock.now,
    });
    const fetcher = createManifestFetcher({
      internal: { providers: opts.providers },
    });
    const api = createAdminApi({
      engine,
      storage: opts.storage,
      now: () => clock.now,
      sourceFetcher: fetcher,
      auth: { mode: 'none' },
    });
    const port = await api.listen(0);
    closers.push(() => api.close());
    return { storage: opts.storage, engine, api, base: `http://127.0.0.1:${port}`, clock };
  }

  const req = (base: string, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  it('catalog (embedded, RLS seam): in-process catalog source, schedule edit without restart, task runs', async () => {
    const storage = new MemoryStorage();
    const handlerCalls: Array<{ task: string; data: unknown }> = [];
    const clock = { now: new Date(START) };
    // host catalog/rules → sched.manifest/v1 through the in-process provider
    const catalog = manifest([
      {
        id: 'graph-pass',
        config: { handler: 'catalog_graph_pass', data: { pass: 'registry' } },
        schedules: [{ cron: '0 9 * * *', timezone: 'UTC' }],
      },
    ]);
    const host = await startHost({
      storage,
      providers: { catalog: () => catalog },
      clock,
      handlers: {
        catalog_graph_pass: (data, ctx) => {
          handlerCalls.push({ task: ctx.taskName, data });
          return { ok: true };
        },
      },
    });

    // tenant seam is not touched: OSS scope resolver still returns 'default'
    expect(resolveScope()).toBe('default');

    const healthBefore = (await (await fetch(`${host.base}/health`)).json()) as { uptimeMs: number };
    const pid = process.pid;
    const apiIdentity = host.api;
    const engineIdentity = host.engine;

    // register the in-process source through the same service layer admin API uses
    let r = await req(host.base, 'POST', '/sources', {
      id: 'catalog',
      type: 'internal',
      data: { provider: 'catalog' },
    });
    expect(r.status).toBe(201);

    r = await req(host.base, 'POST', '/sources/catalog/refresh');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ outcome: 'applied', applied: { created: ['catalog:graph-pass'] } });

    const imported = await storage.getTask('catalog:graph-pass');
    expect(imported).toMatchObject({ runner: 'internal', origin: 'source:catalog' });

    // not due yet → nothing runs
    clock.now = new Date('2026-12-23T12:01:00Z');
    await host.engine.runOnce();
    expect(handlerCalls).toHaveLength(0);

    // due at 09:00 UTC the next day → the in-process handler runs
    clock.now = new Date(NEXT_DAY_9);
    await host.engine.runOnce();
    expect(handlerCalls).toEqual([{ task: 'catalog:graph-pass', data: { pass: 'registry' } }]);

    // host core edits the schedule through the API (no restart): operator owns the rule now
    r = await req(host.base, 'PATCH', `/schedules/${encodeURIComponent('catalog:graph-pass')}`, {
      schedule: { cron: '*/5 * * * *' },
    });
    expect(r.status).toBe(200);
    const patched = ((await r.json()) as { schedule: { owner: string; schedule: { cron: string }; nextRunAt: string } }).schedule;
    expect(patched.owner).toBe('operator');
    expect(patched.schedule).toEqual({ kind: 'cron', cron: '*/5 * * * *' });
    // recomputed from the host clock: NEXT_DAY_9 (09:00 UTC) + 5 min
    expect(new Date(patched.nextRunAt).toISOString()).toBe('2026-12-24T09:05:00.000Z');

    // a later manifest refresh never overwrites the operator-owned rule
    await req(host.base, 'POST', '/sources/catalog/refresh');
    const afterRefresh = await storage.getSchedule('catalog:graph-pass');
    expect(afterRefresh!.schedule).toEqual({ kind: 'cron', cron: '*/5 * * * *' });
    expect(afterRefresh!.owner).toBe('operator');

    // new rule fires without a process restart (same api/engine/pid, uptime never reset)
    const nextTick = new Date(afterRefresh!.nextRunAt!);
    clock.now = nextTick;
    await host.engine.runOnce();
    expect(handlerCalls).toHaveLength(2);

    const healthAfter = (await (await fetch(`${host.base}/health`)).json()) as { uptimeMs: number };
    expectNoRestart(healthBefore, healthAfter, pid);
    expect(host.api).toBe(apiIdentity);
    expect(host.engine).toBe(engineIdentity);

    const audit = (await storage.listAudit()).map((a) => a.action);
    expect(audit).toContain('source.task.schedule_operator');
  });

  it('snolla (internal): pack manifests → sources, plugin schedule edited from the core, new pack without restart', async () => {
    const storage = new MemoryStorage();
    const calls: string[] = [];
    const clock = { now: new Date(START) };
    const packs: Record<string, unknown> = {
      'pack-consent': manifest([
        {
          id: 'consent-sweep',
          config: { handler: 'snolla_consent_sweep' },
          schedules: [{ cron: '0 3 * * *', timezone: 'UTC' }],
        },
      ]),
    };
    const host = await startHost({
      storage,
      providers: {
        // snolla's pack-manifest registry: one in-process provider per pack
        'pack-consent': () => packs['pack-consent'],
        'pack-uploads': () => packs['pack-uploads'],
      },
      clock,
      handlers: {
        snolla_consent_sweep: () => {
          calls.push('consent');
          return { swept: 1 };
        },
        snolla_upload_gc: () => {
          calls.push('upload-gc');
          return { swept: 2 };
        },
      },
    });
    const base2 = host.base;

    let r = await req(base2, 'POST', '/sources', {
      id: 'snolla-consent',
      type: 'internal',
      data: { provider: 'pack-consent' },
    });
    expect(r.status).toBe(201);
    r = await req(base2, 'POST', '/sources/snolla-consent/refresh');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ outcome: 'applied', applied: { created: ['snolla-consent:consent-sweep'] } });

    // snolla core edits the plugin schedule through the API layer (owner flips to operator)
    r = await req(base2, 'PATCH', `/schedules/${encodeURIComponent('snolla-consent:consent-sweep')}`, {
      schedule: { cron: '*/10 * * * *' },
    });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { schedule: { owner: string } }).schedule.owner).toBe('operator');

    // refresh with the same pack recommendation does not clobber the plugin rule
    await req(base2, 'POST', '/sources/snolla-consent/refresh');
    const sched = await storage.getSchedule('snolla-consent:consent-sweep');
    expect(sched!.schedule).toEqual({ kind: 'cron', cron: '*/10 * * * *' });

    // new pack appears while the process runs → new source registered + synced, nothing restarted
    packs['pack-uploads'] = manifest([
      {
        id: 'upload-gc',
        config: { handler: 'snolla_upload_gc' },
        schedules: [{ cron: '0 5 * * *', timezone: 'UTC' }],
      },
    ]);
    r = await req(base2, 'POST', '/sources', {
      id: 'snolla-uploads',
      type: 'internal',
      data: { provider: 'pack-uploads' },
    });
    expect(r.status).toBe(201);
    r = await req(base2, 'POST', '/sources/snolla-uploads/refresh');
    expect(await r.json()).toMatchObject({ outcome: 'applied', applied: { created: ['snolla-uploads:upload-gc'] } });

    // both plugin schedules fire at their due slots
    clock.now = new Date(new Date(sched!.nextRunAt!).getTime());
    await host.engine.runOnce();
    expect(calls).toEqual(['consent']);

    const uploadsSched = await storage.getSchedule('snolla-uploads:upload-gc');
    clock.now = new Date(uploadsSched!.nextRunAt!);
    await host.engine.runOnce();
    expect(calls).toContain('upload-gc');
  });

  it('agensyn (internal, sqlite): in-process source, operator schedule edit, task runs', async () => {
    const db = new DatabaseSync(':memory:');
    const storage = createSqliteStorage(db);
    closers.push(async () => db.close());
    const ticks: unknown[] = [];
    const clock = { now: new Date(START) };
    const host = await startHost({
      storage,
      providers: {
        agensyn: () =>
          manifest([
            {
              id: 'runner-tick',
              config: { handler: 'agensyn_runner_tick', data: { every: '15s' } },
              schedules: [{ cron: '*/15 * * * *', timezone: 'UTC' }],
            },
          ]),
      },
      clock,
      handlers: {
        agensyn_runner_tick: (data) => {
          ticks.push(data);
          return { ticked: true };
        },
      },
    });

    let r = await req(host.base, 'POST', '/sources', {
      id: 'agensyn',
      type: 'internal',
      data: { provider: 'agensyn' },
    });
    expect(r.status).toBe(201);
    r = await req(host.base, 'POST', '/sources/agensyn/refresh');
    expect(await r.json()).toMatchObject({ outcome: 'applied', applied: { created: ['agensyn:runner-tick'] } });

    // any operator edit (here data-only) claims the schedule: owner flips, rule stays
    r = await req(host.base, 'PATCH', `/schedules/${encodeURIComponent('agensyn:runner-tick')}`, {
      schedule: { cron: '*/15 * * * *', data: { note: 'edited by core' } },
    });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { schedule: { owner: string; schedule: { cron: string } } }).schedule).toMatchObject({
      owner: 'operator',
      schedule: { kind: 'cron', cron: '*/15 * * * *' },
    });

    // operator edits the firing rule from the host app (API/MCP share this route)
    r = await req(host.base, 'PATCH', `/schedules/${encodeURIComponent('agensyn:runner-tick')}`, {
      schedule: { cron: '* * * * *' },
    });
    expect(r.status).toBe(200);
    const sched = await storage.getSchedule('agensyn:runner-tick');
    expect(sched!.owner).toBe('operator');
    expect(sched!.schedule).toEqual({ kind: 'cron', cron: '* * * * *' });

    // an imperative schedule created via POST /schedules on a source task is operator-owned too
    r = await req(host.base, 'POST', '/schedules', {
      taskName: 'agensyn:runner-tick',
      schedule: { cron: '0 4 * * *', dedupKey: 'agensyn-nightly' },
    });
    expect(r.status).toBe(201);
    const imperative = ((await r.json()) as { schedule: { id: string; owner: string } }).schedule;
    expect(imperative.owner).toBe('operator');

    // refresh does not revert the operator rule nor drop the operator schedule
    await req(host.base, 'POST', '/sources/agensyn/refresh');
    expect((await storage.getSchedule('agensyn:runner-tick'))!.schedule).toEqual({ kind: 'cron', cron: '* * * * *' });
    expect(await storage.getSchedule(imperative.id)).toMatchObject({ owner: 'operator' });

    clock.now = new Date(sched!.nextRunAt!);
    await host.engine.runOnce();
    expect(ticks).toEqual([{ note: 'edited by core' }]);
  });
});
