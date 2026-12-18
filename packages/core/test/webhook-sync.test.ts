import { describe, expect, it } from 'vitest';
import { syncTasks, toWebhooks, webhookIdFor } from '../src/tasks-json.js';
import type { TaskDefinition } from '../src/tasks-json.js';
import type { DeliveryRecord, ScheduleRecord, WebhookRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-12-17T12:00:00Z');
const asDef = (d: unknown) => d as TaskDefinition;

const taskWithWebhook = (webhooks?: unknown): TaskDefinition =>
  asDef({
    name: 'deploy',
    schedules: [{ interval: 'every 5 minutes' }],
    config: { url: 'http://worker:3000/tasks/deploy' },
    ...(webhooks !== undefined ? { webhooks } : {}),
  });

const decl = (over: Record<string, unknown> = {}) => ({
  provider: 'github',
  dedupKey: 'repo-push',
  secret: 'plain-secret',
  template: { repo: '$.repository.name' },
  filter: [{ path: '$.headers.x-github-event', op: 'equals', value: 'push' }],
  ...over,
});

function delivery(id: string, webhookId: string, over: Partial<DeliveryRecord> = {}): DeliveryRecord {
  const deliveryId = over.deliveryId ?? 'd1';
  return {
    id,
    webhookId,
    deliveryId,
    receivedAt: NOW,
    status: 'scheduled',
    reason: null,
    reasonCode: null,
    payloadDigest: 'x',
    payloadSize: 2,
    payload: '{}',
    scheduleId: `wh:${webhookId}:${deliveryId}`,
    data: null,
    ...over,
  };
}

function slot(webhookId: string, deliveryId: string, over: Partial<ScheduleRecord> = {}): ScheduleRecord {
  return {
    id: `wh:${webhookId}:${deliveryId}`,
    taskName: 'deploy',
    schedule: { kind: 'once', at: NOW },
    tz: 'UTC',
    data: null,
    externalId: null,
    dedupKey: null,
    nextRunAt: NOW,
    lastRunAt: null,
    lockedAt: null,
    failCount: 0,
    priority: 0,
    retry: null,
    retryCount: 0,
    lastRunId: null,
    paused: false,
    disabled: false,
    disabledBy: null,
    fileManaged: false,
    ...over,
  };
}

describe('syncTasks webhooks (task:5553)', () => {
  it('upserts file webhooks and resolves env secrets', async () => {
    const storage = new MemoryStorage();
    const defs = [taskWithWebhook([decl({ secret: '${HOOK_SECRET}' })])];
    await syncTasks(storage, defs, NOW, { HOOK_SECRET: 'from-env' } as NodeJS.ProcessEnv);
    const id = webhookIdFor('deploy', 'repo-push');
    const w = (await storage.getWebhook(id))!;
    expect(w.secret).toBe('from-env');
    expect(w.fileManaged).toBe(true);
    expect(w.disabled).toBe(false);
    expect(w.provider).toBe('github');
  });

  it('removal → disabled:true disabledBy:sync; return → sync flag cleared', async () => {
    const storage = new MemoryStorage();
    const id = webhookIdFor('deploy', 'repo-push');
    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    expect((await storage.getWebhook(id))!.disabled).toBe(false);

    await syncTasks(storage, [taskWithWebhook()], NOW, {});
    const gone = (await storage.getWebhook(id))!;
    expect(gone.disabled).toBe(true);
    expect(gone.disabledBy).toBe('sync');

    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    const back = (await storage.getWebhook(id))!;
    expect(back.disabled).toBe(false);
    expect(back.disabledBy).toBeNull();
  });

  it('operator disable is never cleared by sync', async () => {
    const storage = new MemoryStorage();
    const id = webhookIdFor('deploy', 'repo-push');
    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    await storage.updateWebhook(id, { disabled: true, disabledBy: 'operator' });
    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    const w = (await storage.getWebhook(id))!;
    expect(w.disabled).toBe(true);
    expect(w.disabledBy).toBe('operator');
  });

  it('removal mirrors skip + slot delete; derived slots survive sync', async () => {
    const storage = new MemoryStorage();
    const id = webhookIdFor('deploy', 'repo-push');
    const keepId = webhookIdFor('deploy', 'keep');
    await syncTasks(storage, [taskWithWebhook([decl(), decl({ dedupKey: 'keep' })])], NOW, {});
    await storage.recordDelivery(delivery('drow', id));
    await storage.createDerivedSlot(slot(id, 'd1'));
    await storage.recordDelivery(delivery('drow2', keepId, { deliveryId: 'd2' }));
    await storage.createDerivedSlot(slot(keepId, 'd2', { fileManaged: false }));

    await syncTasks(storage, [taskWithWebhook([decl({ dedupKey: 'keep' })])], NOW, {});

    expect((await storage.getDeliveryByKey(id, 'd1'))!.status).toBe('skipped');
    expect((await storage.getDeliveryByKey(id, 'd1'))!.reasonCode).toBe('webhook-disabled');
    expect(await storage.getSchedule(`wh:${id}:d1`)).toBeNull();
    // derived slot (fileManaged:false) is not disabled/paused by sync's schedule pass
    const derived = (await storage.getSchedule(`wh:${keepId}:d2`))!;
    expect(derived.disabled).toBe(false);
    expect(derived.paused).toBe(false);
  });

  it('runtime webhooks (fileManaged:false) are untouched by sync', async () => {
    const storage = new MemoryStorage();
    const runtime: WebhookRecord = {
      id: 'uuid-runtime',
      taskName: 'deploy',
      provider: 'generic',
      providerConfig: {},
      secret: 'runtime-secret',
      previousSecret: null,
      previousSecretExpiresAt: null,
      filter: null,
      template: null,
      priority: 0,
      retry: null,
      dedupKey: null,
      paused: true,
      disabled: false,
      disabledBy: null,
      fileManaged: false,
      createdAt: NOW,
      updatedAt: NOW,
    };
    await storage.createWebhook(runtime);
    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    const after = (await storage.getWebhook('uuid-runtime'))!;
    expect(after).toEqual(runtime);
  });

  it('order: removed webhook with unset env does not fail sync', async () => {
    const storage = new MemoryStorage();
    const id = webhookIdFor('deploy', 'repo-push');
    await syncTasks(storage, [taskWithWebhook([decl({ secret: '${GONE_VAR}' })])], NOW, {
      GONE_VAR: 'v',
    } as NodeJS.ProcessEnv);
    // removed from file; env var no longer set
    await expect(syncTasks(storage, [taskWithWebhook()], NOW, {} as NodeJS.ProcessEnv)).resolves.toBeUndefined();
    expect((await storage.getWebhook(id))!.disabled).toBe(true);
    expect((await storage.getWebhook(id))!.disabledBy).toBe('sync');
  });

  it('an empty env var fails fast naming the variable (empty HMAC key is never accepted)', async () => {
    await expect(
      syncTasks(new MemoryStorage(), [taskWithWebhook([decl({ secret: '${EMPTY_VAR}' })])], NOW, {
        EMPTY_VAR: '',
      } as NodeJS.ProcessEnv),
    ).rejects.toThrow(/EMPTY_VAR/);
  });

  it('sync rotates a changed file secret: old value becomes previousSecret with a 24h expiry', async () => {
    const storage = new MemoryStorage();
    const id = webhookIdFor('deploy', 'repo-push');
    await syncTasks(storage, [taskWithWebhook([decl({ secret: 'old-secret' })])], NOW, {});
    await syncTasks(storage, [taskWithWebhook([decl({ secret: 'new-secret' })])], NOW, {});
    const w = (await storage.getWebhook(id))!;
    expect(w.secret).toBe('new-secret');
    expect(w.previousSecret).toBe('old-secret');
    expect(w.previousSecretExpiresAt).toEqual(new Date(NOW.getTime() + 24 * 60 * 60 * 1000));
  });

  it('env failure on a present webhook: rejects naming var, present state unchanged', async () => {
    const storage = new MemoryStorage();
    const id = webhookIdFor('deploy', 'repo-push');
    const id2 = webhookIdFor('deploy', 'second');
    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    await storage.recordDelivery(delivery('drow', id));
    await storage.createDerivedSlot(slot(id, 'd1'));

    const bad = [
      taskWithWebhook([
        decl({ secret: '${MISSING_SECRET}' }),
        decl({ dedupKey: 'second', secret: 's' }),
      ]),
    ];
    await expect(syncTasks(storage, bad, NOW, {} as NodeJS.ProcessEnv)).rejects.toThrow(/MISSING_SECRET/);

    const w = (await storage.getWebhook(id))!;
    expect(w.secret).toBe('plain-secret');
    expect(w.disabled).toBe(false);
    expect(await storage.getSchedule(`wh:${id}:d1`)).not.toBeNull();
    expect(await storage.getWebhook(id2)).toBeNull();
  });

  it('upsert updates declarative fields and preserves runtime state (paused, createdAt)', async () => {
    const storage = new MemoryStorage();
    const id = webhookIdFor('deploy', 'repo-push');
    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    const first = (await storage.getWebhook(id))!;
    await storage.updateWebhook(id, { paused: true });
    const later = new Date(NOW.getTime() + 60_000);
    await syncTasks(
      storage,
      [taskWithWebhook([decl({ provider: 'stripe', priority: 3, filter: [{ path: '$.body.x', op: 'exists' }] })])],
      later,
      {},
    );
    const w = (await storage.getWebhook(id))!;
    expect(w.provider).toBe('stripe');
    expect(w.priority).toBe(3);
    expect(w.filter).toEqual([{ path: '$.body.x', op: 'exists' }]);
    expect(w.paused).toBe(true);
    expect(w.createdAt).toEqual(first.createdAt);
    expect(w.updatedAt).toEqual(later);
  });

  it('sync mirrors pause/resume onto slots', async () => {
    const storage = new MemoryStorage();
    const id = webhookIdFor('deploy', 'repo-push');
    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    await storage.updateWebhook(id, { paused: true });
    await storage.recordDelivery(delivery('drow', id));
    await storage.createDerivedSlot(slot(id, 'd1'));

    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    expect((await storage.getSchedule(`wh:${id}:d1`))!.paused).toBe(true);

    await storage.updateWebhook(id, { paused: false });
    await syncTasks(storage, [taskWithWebhook([decl()])], NOW, {});
    expect((await storage.getSchedule(`wh:${id}:d1`))!.paused).toBe(false);
  });

  it('toWebhooks and sync agree on ids', async () => {
    const storage = new MemoryStorage();
    const defs = [taskWithWebhook([decl()])];
    const wh = toWebhooks(defs, NOW, {})[0]!;
    await syncTasks(storage, defs, NOW, {});
    expect((await storage.getWebhook(wh.id))!.id).toBe(wh.id);
  });
});
