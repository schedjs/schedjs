import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createDaemon, type DaemonOptions } from '../src/daemon.js';
import { MANIFEST_SCHEMA, type Runner } from '@schedjs/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/tasks.json', import.meta.url));

/**
 * VDS scenario (task:5794, requirements:197 §9): standalone daemon (the
 * composition sched-custom reuses: embedded engine + admin API) adds an http
 * source while it runs — no process restart (same api/engine, pid, uptime
 * never reset) — and the old tasks.json tasks keep working.
 */
describe('VDS daemon — add http source without restart (task:5794)', () => {
  const daemons: ReturnType<typeof createDaemon>[] = [];
  const servers: Array<{ close(): Promise<void> }> = [];
  afterEach(async () => {
    for (const d of daemons.splice(0)) await d.stop();
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });

  it('registers an http source at runtime (no restart), imports its task, old tasks.json tasks still run', async () => {
    const manifest = {
      schema: MANIFEST_SCHEMA,
      tasks: [
        {
          id: 'sync-yaml',
          config: { url: 'https://worker.example/tasks/sync-yaml' },
          schedules: [{ cron: '* * * * *', timezone: 'UTC' }],
        },
      ],
    };
    const manifestServer = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(manifest));
    });
    await new Promise<void>((resolve) => manifestServer.listen(0, '127.0.0.1', resolve));
    const manifestPort = (manifestServer.address() as AddressInfo).port;
    servers.push({ close: () => new Promise<void>((resolve) => manifestServer.close(() => resolve())) });

    const clock = { now: new Date('2026-12-23T12:00:00Z') };
    const runs: Array<{ runner: string; taskName: string }> = [];
    const makeRunner = (name: string): Runner => ({
      async run(task) {
        runs.push({ runner: name, taskName: task.name });
        return { status: 'succeeded' };
      },
    });
    const options: DaemonOptions = {
      tasksPath: FIXTURE,
      dbPath: ':memory:',
      runners: { test: makeRunner('test'), http: makeRunner('http') },
      now: () => clock.now,
      sourcePullTickMs: 0, // 0 = pull loop disabled (manual refresh only) — deterministic clock
      admin: { port: 0, apiKey: 'k1' },
    };
    const daemon = createDaemon(options);
    await daemon.start();
    daemons.push(daemon);
    const base = `http://127.0.0.1:${(daemon.getAdminServer()!.address() as AddressInfo).port}`;
    const auth = { Authorization: 'Bearer k1', 'content-type': 'application/json' };
    const api = daemon.getAdminApi();
    const engine = daemon.engine;
    const adminServer = daemon.getAdminServer();
    const pid = process.pid;

    const healthBefore = (await (await fetch(`${base}/api/health`)).json()) as { uptimeMs: number };
    const oldTasks = ((await (await fetch(`${base}/api/tasks`, { headers: auth })).json()) as {
      tasks: Array<{ name: string; origin: string | null }>;
    }).tasks;
    expect(oldTasks.map((t) => t.name).sort()).toEqual(['daily', 'every-minute']);

    // add the source through the admin API while the daemon runs
    let r = await fetch(`${base}/api/sources`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        id: 'vds-custom',
        type: 'http',
        data: { url: `http://127.0.0.1:${manifestPort}/manifest.json` },
      }),
    });
    expect(r.status).toBe(201);

    r = await fetch(`${base}/api/sources/vds-custom/refresh`, { method: 'POST', headers: auth });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ outcome: 'applied', applied: { created: ['vds-custom:sync-yaml'] } });

    // old tasks untouched (regression), new task imported with origin + http runner
    const tasks = ((await (await fetch(`${base}/api/tasks`, { headers: auth })).json()) as {
      tasks: Array<{ name: string; runner: string; origin: string | null }>;
    }).tasks;
    expect(tasks.map((t) => t.name).sort()).toEqual(['daily', 'every-minute', 'vds-custom:sync-yaml']);
    expect(tasks.find((t) => t.name === 'vds-custom:sync-yaml')).toMatchObject({
      runner: 'http',
      origin: 'source:vds-custom',
    });

    // the imported task is editable through the daemon's admin API (owner=operator)
    r = await fetch(`${base}/api/schedules/${encodeURIComponent('vds-custom:sync-yaml')}`, {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify({ schedule: { cron: '* * * * *' } }),
    });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { schedule: { owner: string } }).schedule.owner).toBe('operator');

    // the new task fires on its schedule; the old every-minute task (due 12:01) still fires too
    clock.now = new Date('2026-12-23T12:01:00Z');
    await engine.runOnce();
    expect(runs.filter((x) => x.runner === 'http').map((x) => x.taskName)).toEqual(['vds-custom:sync-yaml']);
    expect(runs.filter((x) => x.runner === 'test').map((x) => x.taskName)).toContain('every-minute');

    // no restart: same process/server/api/engine instances, uptime keeps growing, small delta
    const healthAfter = (await (await fetch(`${base}/api/health`)).json()) as { uptimeMs: number };
    expect(healthAfter.uptimeMs).toBeGreaterThanOrEqual(healthBefore.uptimeMs);
    expect(healthAfter.uptimeMs - healthBefore.uptimeMs).toBeLessThan(60_000);
    expect(process.pid).toBe(pid);
    expect(daemon.getAdminServer()).toBe(adminServer);
    expect(daemon.getAdminApi()).toBe(api);
    expect(daemon.engine).toBe(engine);
  });
});
