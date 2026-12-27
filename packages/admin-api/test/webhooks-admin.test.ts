import { afterEach, describe, expect, it } from 'vitest';
import { createAdminApi } from '../src/admin-api.js';
import { makeDelivery, makeDerivedSlot, makeWebhook } from '@schedjs/core/storage-contract';
import type { RunRecord } from '@schedjs/core';
import { MemoryStorage } from '../../../packages/core/test/helpers/memory-storage.js';

const NOW = new Date('2026-12-17T12:00:00Z');

function makeRun(id: string, scheduleId: string | null): RunRecord {
  return {
    id,
    taskName: 'deploy',
    runner: 'http',
    startedAt: NOW,
    finishedAt: NOW,
    status: 'succeeded',
    data: null,
    result: null,
    error: null,
    progress: null,
    log: null,
    artifacts: null,
    workerRef: null,
    attempt: 1,
    trigger: 'schedule',
    triggeredBy: null,
    scheduleId,
    temporary: false,
    retryOf: null,
  };
}

describe('admin api — webhooks CRUD + deliveries (task:5563)', () => {
  const servers: Array<{ close(): Promise<void> }> = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });

  async function startApi(storage: MemoryStorage) {
    const api = createAdminApi({
      engine: { triggerTask: async () => null, retryRun: async () => null, cancelRun: async () => null } as never,
      storage,
      now: () => NOW,
      auth: { mode: 'none' },
    });
    const port = await api.listen(0);
    const s = { base: `http://127.0.0.1:${port}`, close: () => api.close() };
    servers.push(s);
    return s;
  }

  const post = (base: string, path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('POST /webhooks creates a runtime webhook: UUID id, fileManaged:false, secrets write-only', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);
    const res = await post(base, '/webhooks', {
      taskName: 'deploy',
      provider: 'github',
      secret: 'super-secret',
      template: { repo: '$.repository.name' },
      filter: [{ path: '$.headers.x-github-event', op: 'equals', value: 'push' }],
      dedupKey: 'k1',
      priority: 3,
      retry: { maxAttempts: 2, backoffMs: 100 },
    });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain('super-secret');
    const body = JSON.parse(text) as { webhook: Record<string, unknown> };
    const id = body.webhook.id as string;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(body.webhook.secret).toBeUndefined();
    expect(body.webhook.previousSecret).toBeUndefined();
    expect(body.webhook.hasSecret).toBe(true);
    expect(body.webhook.fileManaged).toBe(false);
    expect(body.webhook.priority).toBe(3);
    expect(body.webhook.dedupKey).toBe('k1');

    const stored = (await storage.getWebhook(id))!;
    expect(stored.secret).toBe('super-secret');
    expect(stored.createdAt).toEqual(NOW);
    expect(stored.fileManaged).toBe(false);
  });

  it('create validation: provider, template, filter, secret, unknown field, busy dedupKey → 400', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(makeWebhook({ id: 'existing', dedupKey: 'taken' }));
    const { base } = await startApi(storage);
    const bad = async (over: Record<string, unknown>) =>
      (await post(base, '/webhooks', { taskName: 'deploy', provider: 'generic', secret: 's', ...over })).status;

    expect(await bad({ provider: 'gitlab' })).toBe(400);
    expect(await bad({ template: { a: '$.x..y' } })).toBe(400);
    expect(await bad({ filter: [{ path: '$.body.a', op: 'bogus', value: 1 }] })).toBe(400);
    expect(await bad({ secret: '' })).toBe(400);
    expect(await bad({ secret: 42 })).toBe(400);
    expect(await bad({ bogus: 1 })).toBe(400);
    expect(await bad({ dedupKey: 'taken' })).toBe(400);
    expect(await bad({ priority: -1 })).toBe(400);
    expect(await bad({ providerConfig: { toleranceSeconds: 0 } })).toBe(400);
    // null dedupKey allowed multiple times (runtime webhooks)
    expect(await bad({ dedupKey: null })).toBe(201);
    expect(await bad({ dedupKey: null })).toBe(201);
  });

  it('GET /webhooks and GET /webhooks/:id are sanitized; unknown → 404', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(makeWebhook({ id: 'wh-1', secret: 'hide-me', fileManaged: false }));
    const { base } = await startApi(storage);
    const listText = await (await fetch(`${base}/webhooks`)).text();
    expect(listText).not.toContain('hide-me');
    const list = JSON.parse(listText) as { webhooks: Array<Record<string, unknown>> };
    expect(list.webhooks).toHaveLength(1);
    expect(list.webhooks[0]!.hasSecret).toBe(true);
    expect(list.webhooks[0]!.secret).toBeUndefined();

    const one = await fetch(`${base}/webhooks/wh-1`);
    expect(one.status).toBe(200);
    expect(await one.text()).not.toContain('hide-me');
    expect((await fetch(`${base}/webhooks/nope`)).status).toBe(404);
  });

  it('PATCH /webhooks/:id updates fields, validates, keeps secrets out of the response', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(makeWebhook({ id: 'wh-1', secret: 'old-secret', fileManaged: false }));
    await storage.createWebhook(makeWebhook({ id: 'wh-2', dedupKey: 'other', fileManaged: false }));
    const { base } = await startApi(storage);

    const patch = (body: unknown) =>
      fetch(`${base}/webhooks/wh-1`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const res = await patch({ provider: 'stripe', priority: 5, secret: 'new-secret', template: { x: '$.y' } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('new-secret');
    expect(text).not.toContain('old-secret');
    const webhook = (JSON.parse(text) as { webhook: Record<string, unknown> }).webhook;
    expect(webhook.provider).toBe('stripe');
    expect(webhook.priority).toBe(5);
    const stored = (await storage.getWebhook('wh-1'))!;
    expect(stored.secret).toBe('new-secret');
    expect(stored.previousSecret).toBe('old-secret'); // PATCH secret = K13 rotation
    expect(stored.previousSecretExpiresAt).toEqual(new Date(NOW.getTime() + 24 * 60 * 60 * 1000));
    expect(stored.template).toEqual({ x: '$.y' });

    expect((await patch({ provider: 'nope' })).status).toBe(400);
    expect((await patch({ template: { a: '$bad' } })).status).toBe(400);
    expect((await patch({ filter: 'nope' })).status).toBe(400);
    expect((await patch({ dedupKey: 'other' })).status).toBe(400);
    expect((await patch({ whatever: 1 })).status).toBe(400);
    expect((await fetch(`${base}/webhooks/unknown`, { method: 'PATCH', body: '{}' })).status).toBe(404);
  });

  it('pause/resume/disable/enable mirror slots and deliveries', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(makeWebhook({ id: 'wh-1', fileManaged: false }));
    await storage.recordDelivery(makeDelivery({ id: 'd1', webhookId: 'wh-1', deliveryId: 'del1', status: 'scheduled', scheduleId: 'wh:wh-1:del1' }));
    await storage.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh-1:del1', taskName: 'task-a' }));
    const { base } = await startApi(storage);

    const pause = await post(base, '/webhooks/wh-1/pause', {});
    expect(pause.status).toBe(200);
    expect((await pause.json() as { webhook: { paused: boolean } }).webhook.paused).toBe(true);
    expect((await storage.getSchedule('wh:wh-1:del1'))!.paused).toBe(true);

    const resume = await post(base, '/webhooks/wh-1/resume', {});
    expect(resume.status).toBe(200);
    expect((await storage.getSchedule('wh:wh-1:del1'))!.paused).toBe(false);

    const disable = await post(base, '/webhooks/wh-1/disable', {});
    expect(disable.status).toBe(200);
    const stored = (await storage.getWebhook('wh-1'))!;
    expect(stored.disabled).toBe(true);
    expect(stored.disabledBy).toBe('operator');
    const d = (await storage.getDeliveryByKey('wh-1', 'del1'))!;
    expect(d.status).toBe('skipped');
    expect(d.reasonCode).toBe('webhook-disabled');
    expect(await storage.getSchedule('wh:wh-1:del1')).toBeNull();

    const enable = await post(base, '/webhooks/wh-1/enable', {});
    expect(enable.status).toBe(200);
    expect((await storage.getWebhook('wh-1'))!.disabled).toBe(false);
    expect((await storage.getWebhook('wh-1'))!.disabledBy).toBeNull();
    // enable never resurrects deleted slots / skipped deliveries
    expect(await storage.getSchedule('wh:wh-1:del1')).toBeNull();
    expect((await storage.getDeliveryByKey('wh-1', 'del1'))!.status).toBe('skipped');

    expect((await post(base, '/webhooks/nope/pause', {})).status).toBe(404);
    expect((await fetch(`${base}/webhooks/wh-1/pause`)).status).toBe(404);
    const badId = await fetch(`${base}/webhooks/%E0%A4%A/pause`, { method: 'POST' });
    expect(badId.status).toBe(400);
  });

  it('DELETE /webhooks/:id removes the webhook and retires slots with slot-deleted', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(makeWebhook({ id: 'wh-1', fileManaged: false }));
    await storage.recordDelivery(makeDelivery({ id: 'd1', webhookId: 'wh-1', deliveryId: 'del1', status: 'scheduled', scheduleId: 'wh:wh-1:del1' }));
    await storage.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh-1:del1', taskName: 'task-a' }));
    const { base } = await startApi(storage);

    const res = await fetch(`${base}/webhooks/wh-1`, { method: 'DELETE' });
    expect(res.status).toBe(204);
    expect(await storage.getWebhook('wh-1')).toBeNull();
    const d = (await storage.getDeliveryByKey('wh-1', 'del1'))!;
    expect(d.status).toBe('skipped');
    expect(d.reasonCode).toBe('slot-deleted');
    expect(await storage.getSchedule('wh:wh-1:del1')).toBeNull();
    expect((await fetch(`${base}/webhooks/wh-1`, { method: 'DELETE' })).status).toBe(404);
  });

  it('GET /deliveries filters and projects runIds via listRuns({scheduleId})', async () => {
    const storage = new MemoryStorage();
    await storage.recordDelivery(makeDelivery({ id: 'd1', webhookId: 'wh-a', deliveryId: 'a1', status: 'scheduled', scheduleId: 'wh:wh-a:a1' }));
    await storage.recordDelivery(makeDelivery({ id: 'd2', webhookId: 'wh-b', deliveryId: 'b1', status: 'failed', scheduleId: 'wh:wh-b:b1' }));
    await storage.createRun(makeRun('run-1', 'wh:wh-a:a1'));
    await storage.createRun(makeRun('run-2', 'wh:wh-a:a1'));
    await storage.createRun(makeRun('run-manual', null));
    const { base } = await startApi(storage);

    const all = (await (await fetch(`${base}/deliveries`)).json()) as { deliveries: Array<Record<string, unknown>> };
    expect(all.deliveries).toHaveLength(2);
    const a = all.deliveries.find((d) => d.id === 'd1')!;
    expect((a.runIds as string[]).sort()).toEqual(['run-1', 'run-2']);

    const byWebhook = (await (await fetch(`${base}/deliveries?webhookId=wh-b`)).json()) as { deliveries: Array<Record<string, unknown>> };
    expect(byWebhook.deliveries.map((d) => d.id)).toEqual(['d2']);
    expect(byWebhook.deliveries[0]!.runIds).toEqual([]);

    const byStatus = (await (await fetch(`${base}/deliveries?status=failed`)).json()) as { deliveries: Array<Record<string, unknown>> };
    expect(byStatus.deliveries.map((d) => d.id)).toEqual(['d2']);

    expect((await fetch(`${base}/deliveries?status=bogus`)).status).toBe(400);
    expect((await fetch(`${base}/deliveries`, { method: 'POST' })).status).toBe(404);
  });

  it('GET /deliveries caps runIds at 10k and flags truncation instead of clipping silently', async () => {
    const storage = new MemoryStorage();
    await storage.recordDelivery(makeDelivery({ id: 'd1', webhookId: 'wh-a', deliveryId: 'a1', status: 'scheduled', scheduleId: 'wh:wh-a:a1' }));
    let total = 10_001;
    storage.listRuns = (async (filter?: { limit?: number; offset?: number }) => {
      const limit = filter?.limit ?? 100;
      const offset = filter?.offset ?? 0;
      const n = Math.max(0, Math.min(limit, total - offset));
      return Array.from({ length: n }, (_, i) => ({ id: `run-${offset + i}` })) as unknown as RunRecord[];
    }) as typeof storage.listRuns;
    const { base } = await startApi(storage);
    const res = (await (await fetch(`${base}/deliveries`)).json()) as {
      deliveries: Array<{ runIds: string[]; runIdsTruncated: boolean }>;
    };
    expect(res.deliveries[0]!.runIds).toHaveLength(10_000);
    expect(res.deliveries[0]!.runIdsTruncated).toBe(true);

    total = 3;
    const small = (await (await fetch(`${base}/deliveries`)).json()) as {
      deliveries: Array<{ runIds: string[]; runIdsTruncated: boolean }>;
    };
    expect(small.deliveries[0]!.runIds).toHaveLength(3);
    expect(small.deliveries[0]!.runIdsTruncated).toBe(false);
  });

  it('PATCH /webhooks/:id rejects secret fields for a file-managed webhook (400 file-managed)', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(makeWebhook({ id: 'wh-file', secret: 'file-secret', fileManaged: true }));
    const { base } = await startApi(storage);
    const res = await fetch(`${base}/webhooks/wh-file`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: 'hijack' }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('file-managed');
    expect((await storage.getWebhook('wh-file'))!.secret).toBe('file-secret');
  });

  it('POST /webhooks with previousSecret gives it the 24h expiry window', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);
    const res = await post(base, '/webhooks', {
      taskName: 'deploy',
      provider: 'generic',
      secret: 'new',
      previousSecret: 'old',
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { webhook: { previousSecretExpiresAt: string } };
    expect(body.webhook.previousSecretExpiresAt).toBe(
      new Date(NOW.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    );
  });

  it('admin API has no ingress route: POST /hooks/:id → 404', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);
    expect((await post(base, '/hooks/wh-1', {})).status).toBe(404);
  });
});
