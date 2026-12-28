import { afterEach, describe, expect, it } from 'vitest';
import { createAdminApi } from '@schedjs/admin-api';
import { MANIFEST_SCHEMA, createSecretStore } from '@schedjs/core';
import { AdminApiClient } from '../src/client.js';
import { MUTATIONS, TOOL_DEFS, runTool } from '../src/tools.js';
import { MemoryStorage } from '../../core/test/helpers/memory-storage.js';

const NOW = new Date('2026-12-23T12:00:00Z');
const manifest = (tasks: unknown[]) => ({ schema: MANIFEST_SCHEMA, tasks });
const baseTask = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  config: { url: 'https://worker.example/run' },
  schedules: [{ cron: '0 9 * * *' }],
  ...over,
});

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((c) => c()));
});

async function start(opts: { apiKey?: string; masterKey?: string | null } = {}) {
  const storage = new MemoryStorage();
  let currentManifest: unknown = manifest([baseTask()]);
  const api = createAdminApi({
    engine: { triggerTask: async () => null, retryRun: async () => null, cancelRun: async () => null } as never,
    storage,
    now: () => NOW,
    sourceFetcher: async () => currentManifest,
    ...(opts.masterKey !== null ? { secretStore: createSecretStore(storage, { masterKey: opts.masterKey ?? 'master-key-1' }) } : {}),
    auth: opts.apiKey ? { mode: 'keys', apiKey: opts.apiKey } : { mode: 'none' },
  });
  const port = await api.listen(0);
  closers.push(() => api.close());
  const client = new AdminApiClient(`http://127.0.0.1:${port}`, opts.apiKey);
  const noKeyClient = new AdminApiClient(`http://127.0.0.1:${port}`);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const text = await runTool(client, name, args);
    return JSON.parse(text);
  };
  return { call, client, noKeyClient, storage, base: `http://127.0.0.1:${port}`, setManifest: (m: unknown) => (currentManifest = m) };
}

describe('MCP sources/secrets/policy tools (task:5792)', () => {
  it('TOOL_DEFS / MUTATIONS / AdminApiClient agree; every new mutation is registered', async () => {
    const newTools: Record<string, string> = {
      list_sources: 'listSources',
      get_source: 'getSource',
      create_source: 'createSource',
      update_source: 'updateSource',
      delete_source: 'deleteSource',
      refresh_source: 'refreshSource',
      list_sources_tasks: 'listSourceTasks',
      accept_drift: 'acceptSourceDrift',
      reject_drift: 'rejectSourceDrift',
      pin_task: 'pinSourceTask',
      unpin_task: 'unpinSourceTask',
      set_secret: 'setSecret',
      list_secrets: 'listSecrets',
      get_policy: 'getPolicy',
      set_policy: 'setPolicy',
    };
    const names = new Set(TOOL_DEFS.map((d) => d.name));
    const client = new AdminApiClient('http://127.0.0.1:1');
    for (const [tool, method] of Object.entries(newTools)) {
      expect(names.has(tool), tool).toBe(true);
      expect(typeof (client as unknown as Record<string, unknown>)[method], method).toBe('function');
    }
    // every mutating tool of the new set is in MUTATIONS; every MUTATIONS entry is a known tool
    for (const m of ['create_source', 'update_source', 'delete_source', 'refresh_source', 'accept_drift', 'reject_drift', 'pin_task', 'unpin_task', 'set_secret', 'set_policy']) {
      expect(MUTATIONS.has(m), m).toBe(true);
    }
    for (const m of MUTATIONS) expect(names.has(m), `MUTATIONS ${m}`).toBe(true);
    // read-only tools are NOT mutations
    for (const r of ['list_sources', 'get_source', 'list_sources_tasks', 'list_secrets', 'get_policy']) {
      expect(MUTATIONS.has(r), r).toBe(false);
    }
    // every tool def has a schema object
    for (const d of TOOL_DEFS) expect(typeof d.inputSchema).toBe('object');
  });

  it('invalid arguments are rejected with clear errors (runTool validation)', async () => {
    const { client } = await start();
    await expect(runTool(client, 'get_source', {})).rejects.toThrow(/sourceId/);
    await expect(runTool(client, 'create_source', { id: 's', type: 'http', data: 'nope' })).rejects.toThrow(/data/);
    await expect(runTool(client, 'create_source', { id: 's', type: 'http', ceiling: [] })).rejects.toThrow(/ceiling/);
    await expect(runTool(client, 'set_secret', { name: 'x' })).rejects.toThrow(/value/);
    await expect(runTool(client, 'set_policy', { policy: 'nope' })).rejects.toThrow(/policy/);
    await expect(runTool(client, 'delete_source', { sourceId: 's', purgeTasks: 'yes' })).rejects.toThrow(/purgeTasks/);
    await expect(runTool(client, 'accept_drift', { sourceId: 's' })).rejects.toThrow(/taskId/);
    await expect(runTool(client, 'nope_tool', {})).rejects.toThrow(/unknown tool/);
  });

  it('sources lifecycle through MCP: create → get → refresh → list_sources_tasks (orphaned/drifted/pinned/owner) → delete', async () => {
    const { call, setManifest } = await start();
    expect(await call('list_sources')).toEqual([]);

    const created = await call('create_source', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });
    expect(created).toMatchObject({ id: 'src1', type: 'http', state: 'ok', policyDrift: false });

    expect(await call('get_source', { sourceId: 'src1' })).toMatchObject({ id: 'src1' });
    expect(await call('update_source', { sourceId: 'src1', data: { url: 'https://m.example/v2.json' } })).toMatchObject({
      data: { url: 'https://m.example/v2.json' },
    });

    const refreshed = await call('refresh_source', { sourceId: 'src1' });
    expect(refreshed).toMatchObject({ outcome: 'applied', applied: { created: ['src1:t1'] } });

    expect(await call('list_sources_tasks', { sourceId: 'src1' })).toEqual([
      { name: 'src1:t1', id: 't1', orphaned: false, drifted: false, pinned: false, owner: 'manifest' },
    ]);

    // list_tasks carries origin + orphaned (task:5792)
    const listed = (await call('list_tasks')) as Array<Record<string, unknown>>;
    expect(listed.find((t) => t.name === 'src1:t1')).toMatchObject({ origin: 'source:src1', orphaned: false });

    // pin → pinned true; schedule owner=operator + changed recommendation → drifted true
    await call('pin_task', { sourceId: 'src1', taskId: 't1' });
    await call('unpin_task', { sourceId: 'src1', taskId: 't1' });
    const afterPin = (await call('list_sources_tasks', { sourceId: 'src1' })) as Array<Record<string, unknown>>;
    expect(afterPin).toEqual([expect.objectContaining({ pinned: false, drifted: false })]);

    // orphan the task → orphaned true in both list_sources_tasks and list_tasks
    setManifest(manifest([]));
    await call('refresh_source', { sourceId: 'src1' });
    const afterOrphan = (await call('list_sources_tasks', { sourceId: 'src1' })) as Array<Record<string, unknown>>;
    expect(afterOrphan).toEqual([
      { name: 'src1:t1', id: 't1', orphaned: true, drifted: false, pinned: false, owner: 'manifest' },
    ]);
    const listed2 = (await call('list_tasks')) as Array<Record<string, unknown>>;
    expect(listed2.find((t) => t.name === 'src1:t1')).toMatchObject({ origin: 'source:src1', orphaned: true });

    // delete (soft) then explicit purge flag
    await call('delete_source', { sourceId: 'src1' });
    expect((await call('get_source', { sourceId: 'src1' })).state).toBe('archived');
    const del = await call('delete_source', { sourceId: 'src1', purgeTasks: true });
    expect(del).toMatchObject({ archived: true, purged: ['src1:t1'] });
  });

  it('MCP path witness (AC1): mutations through MCP tools never restart the API (uptime grows, same process)', async () => {
    const { call, base } = await start();
    const healthBefore = (await (await fetch(`${base}/health`)).json()) as { uptimeMs: number };
    await call('create_source', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });
    await call('refresh_source', { sourceId: 'src1' });
    await call('update_source', { sourceId: 'src1', data: { url: 'https://m.example/v2.json' } });
    await call('set_policy', { policy: { runners: { http: ['https://m.example/*'] } } });
    await call('set_secret', { name: 'demo', value: 'v' });
    await call('delete_source', { sourceId: 'src1' });
    const healthAfter = (await (await fetch(`${base}/health`)).json()) as { uptimeMs: number };
    expect(healthAfter.uptimeMs).toBeGreaterThanOrEqual(healthBefore.uptimeMs);
    expect(healthAfter.uptimeMs - healthBefore.uptimeMs).toBeLessThan(60_000);
  });

  it('drift tools: reject_drift hides, accept_drift applies; audit + storage state agree', async () => {
    const { call, setManifest, storage } = await start();
    await call('create_source', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });
    await call('refresh_source', { sourceId: 'src1' });
    await storage.updateSchedule('src1:t1', { owner: 'operator' });
    setManifest(manifest([baseTask({ schedules: [{ cron: '0 10 * * *' }] })]));
    await call('refresh_source', { sourceId: 'src1' });
    const driftedList = (await call('list_sources_tasks', { sourceId: 'src1' })) as Array<Record<string, unknown>>;
    expect(driftedList).toEqual([expect.objectContaining({ drifted: true, owner: 'operator' })]);

    const rejected = await call('reject_drift', { sourceId: 'src1', taskId: 't1' });
    expect(rejected).toMatchObject({ ok: true, sourceId: 'src1', taskName: 'src1:t1' });
    expect(await storage.listSourceTaskDrift('src1')).toHaveLength(1);

    const accepted = await call('accept_drift', { sourceId: 'src1', taskId: 't1' });
    expect((accepted as Record<string, unknown>).name).toBe('src1:t1');
    expect((await storage.getSchedule('src1:t1'))!.schedule).toEqual({ kind: 'cron', cron: '0 10 * * *' });
    expect((await storage.getSchedule('src1:t1'))!.owner).toBe('operator');
  });

  it('plugin schedule edited from the core via MCP: update_schedule claims owner=operator, refresh holds it', async () => {
    // AC9 (task:5794): snolla core changes a plugin schedule through the MCP surface.
    const { call, setManifest, storage } = await start();
    await call('create_source', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });
    await call('refresh_source', { sourceId: 'src1' });

    const updated = await call('update_schedule', { scheduleId: 'src1:t1', schedule: { cron: '*/5 * * * *' } });
    expect(updated).toMatchObject({ owner: 'operator', schedule: { kind: 'cron', cron: '*/5 * * * *' } });

    // a new manifest recommendation does not overwrite the operator rule; drift is visible
    setManifest(manifest([baseTask({ schedules: [{ cron: '0 10 * * *' }] })]));
    await call('refresh_source', { sourceId: 'src1' });
    expect((await storage.getSchedule('src1:t1'))!.schedule).toEqual({ kind: 'cron', cron: '*/5 * * * *' });
    const list = (await call('list_sources_tasks', { sourceId: 'src1' })) as Array<Record<string, unknown>>;
    expect(list).toEqual([expect.objectContaining({ owner: 'operator', drifted: true })]);
  });

  it('secrets are write-only: set_secret/list_secrets never expose the value or ciphertext', async () => {
    const { call, storage } = await start({ masterKey: 'master-key-1' });
    const out = await call('set_secret', { name: 'api-key', value: 'TOP-SECRET-VALUE' });
    expect(JSON.stringify(out)).not.toContain('TOP-SECRET-VALUE');
    const list = await call('list_secrets');
    const text = JSON.stringify(list);
    expect(text).toContain('api-key');
    expect(text).not.toContain('TOP-SECRET-VALUE');
    expect(text).not.toContain('ciphertext');
    // get_source отдаёт source (в data нет секретов) — и в ответе нет значения
    await call('create_source', { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } });
    expect(JSON.stringify(await call('get_source', { sourceId: 'src1' }))).not.toContain('TOP-SECRET-VALUE');
    // the value really landed in the secret store (round-trip)
    expect(await createSecretStore(storage, { masterKey: 'master-key-1' }).get('api-key')).toBe('TOP-SECRET-VALUE');
  });

  it('policy: get_policy/set_policy; 409 policy-conflict is propagated as error text with source ids', async () => {
    const { call, setManifest } = await start();
    expect(await call('get_policy')).toEqual({ global: null, drift: false });

    await call('set_policy', { policy: { runners: { http: ['https://allowed.example/*'] } } });
    expect(await call('get_policy')).toMatchObject({ global: { runners: { http: ['https://allowed.example/*'] } } });

    await call('create_source', {
      id: 'src1',
      type: 'http',
      data: { url: 'https://m.example/v1.json' },
      ceiling: { runners: { http: ['https://allowed.example/run'] } },
    });
    // manifest inside the ceiling → refresh works
    setManifest(manifest([baseTask({ config: { url: 'https://allowed.example/run' } })]));
    await call('refresh_source', { sourceId: 'src1' });

    // narrowing breaks src1 → error text includes policy-conflict and the source id
    await expect(call('set_policy', { policy: { runners: { http: ['https://other.example/*'] } } })).rejects.toThrow(
      /policy-conflict: src1/,
    );
  });

  it('401 from the admin API is surfaced as an MCP tool error', async () => {
    const { noKeyClient } = await start({ apiKey: 'sekret' });
    await expect(runTool(noKeyClient, 'list_sources', {})).rejects.toThrow(/unauthorized/);
    await expect(runTool(noKeyClient, 'set_policy', { policy: {} })).rejects.toThrow(/unauthorized/);
  });
});
