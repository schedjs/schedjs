import { describe, expect, it } from 'vitest';
import { buildDerivedSlot, createEngine } from '../src/engine.js';
import type { Runner } from '../src/engine.js';
import { makeDerivedSlot, makeSchedule, makeTask, makeWebhook } from '../src/storage-contract.js';
import type { DeliveryRecord, TaskRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-12-17T12:00:00Z');
const WH_ID = 'wh_abc';
const SLOT_ID = `wh:${WH_ID}:d1`;

function makeRunner() {
  const calls: string[] = [];
  const runner: Runner = {
    async run(task: TaskRecord, runId: string) {
      calls.push(runId);
      return { status: 'succeeded' };
    },
  };
  return { runner, calls };
}

function delivery(over: Partial<DeliveryRecord> = {}): DeliveryRecord {
  return {
    id: 'drow-1',
    webhookId: WH_ID,
    deliveryId: 'd1',
    receivedAt: new Date(NOW.getTime() - 120_000),
    status: 'scheduled',
    reason: null,
    reasonCode: null,
    payloadDigest: 'x',
    payloadSize: 2,
    payload: '{}',
    scheduleId: SLOT_ID,
    data: { idSeller: 1 },
    ...over,
  };
}

describe('buildDerivedSlot (task:5558)', () => {
  it('builds a full K6 slot from the webhook record', () => {
    const at = new Date('2026-12-17T12:00:05Z');
    const webhook = makeWebhook({
      id: WH_ID,
      taskName: 'deploy',
      priority: 4,
      retry: { maxAttempts: 2, backoffMs: 1000 },
      paused: true,
      disabled: true,
      disabledBy: 'sync',
    });
    const built = buildDerivedSlot(webhook, 'd1', { idSeller: 7 }, at);
    expect(built).toEqual(
      makeDerivedSlot({
        id: `wh:${WH_ID}:d1`,
        taskName: 'deploy',
        schedule: { kind: 'once', at },
        nextRunAt: at,
        data: { idSeller: 7 },
        priority: 4,
        retry: { maxAttempts: 2, backoffMs: 1000 },
        paused: true,
        disabled: true,
        disabledBy: 'sync',
      }),
    );
    expect(built.fileManaged).toBe(false);
    expect(built.dedupKey).toBeNull();
    expect(built.externalId).toBeNull();
    expect(built.retryCount).toBe(0);
    expect(built.failCount).toBe(0);
    expect(built.lockedAt).toBeNull();
    expect(built.lastRunAt).toBeNull();
    expect(built.lastRunId).toBeNull();
  });
});

describe('engine webhook reaper (task:5558)', () => {
  it('recovers a scheduled delivery older than 60s without a slot (tick)', async () => {
    const storage = new MemoryStorage();
    await storage.upsertTask(makeTask({ name: 'deploy', schedule: { kind: 'once', at: NOW }, nextRunAt: NOW }));
    await storage.createWebhook(makeWebhook({ id: WH_ID, taskName: 'deploy', priority: 2 }));
    await storage.recordDelivery(delivery());
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);
    expect(calls).toHaveLength(1);
    const d = (await storage.getDeliveryByKey(WH_ID, 'd1'))!;
    expect(d.status).toBe('dispatched');

    // idempotent: nothing left to recover
    await engine.runOnce(NOW);
    expect(calls).toHaveLength(1);
  });

  it('does not touch a scheduled delivery younger than 60s', async () => {
    const storage = new MemoryStorage();
    await storage.upsertTask(makeTask({ name: 'deploy', schedule: { kind: 'once', at: NOW }, nextRunAt: NOW }));
    await storage.createWebhook(makeWebhook({ id: WH_ID, taskName: 'deploy' }));
    await storage.recordDelivery(delivery({ receivedAt: new Date(NOW.getTime() - 30_000) }));
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);
    expect(calls).toHaveLength(0);
    expect((await storage.getDeliveryByKey(WH_ID, 'd1'))!.status).toBe('scheduled');
    expect(await storage.getSchedule(SLOT_ID)).toBeNull();
  });

  it('retention: expirePreviousSecrets + pruneDerivedSlots + pruneDeliveries (TTL 7d)', async () => {
    const storage = new MemoryStorage();
    const old = new Date(NOW.getTime() - 8 * 24 * 60 * 60 * 1000);
    await storage.upsertTask(makeTask({ name: 'deploy' }));
    await storage.createWebhook(
      makeWebhook({
        id: WH_ID,
        taskName: 'deploy',
        previousSecret: 'old',
        previousSecretExpiresAt: new Date(NOW.getTime() - 1000),
      }),
    );
    // old terminal delivery, no slot → pruned
    await storage.recordDelivery(delivery({ id: 'old-terminal', deliveryId: 'oldt', status: 'dispatched', receivedAt: old, scheduleId: null }));
    // fresh terminal delivery, no slot → kept
    await storage.recordDelivery(delivery({ id: 'fresh-terminal', deliveryId: 'fresh', status: 'failed', receivedAt: NOW, scheduleId: null }));
    // old scheduled delivery → never pruned
    await storage.recordDelivery(delivery({ id: 'old-sched', deliveryId: 'olds', status: 'scheduled', receivedAt: old, scheduleId: 'wh:wh_abc:olds' }));
    await storage.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh_abc:olds' }));
    // terminal-delivery slot (fresh) → pruneDerivedSlots removes the slot
    await storage.recordDelivery(delivery({ id: 'term-with-slot', deliveryId: 'tw', status: 'skipped', receivedAt: NOW, scheduleId: 'wh:wh_abc:tw' }));
    await storage.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh_abc:tw' }));
    // locked slot → untouched
    await storage.recordDelivery(delivery({ id: 'locked', deliveryId: 'lk', status: 'dispatched', receivedAt: NOW, scheduleId: 'wh:wh_abc:lk' }));
    await storage.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh_abc:lk', lockedAt: NOW }));

    const { runner } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runRetentionOnce(NOW);

    expect(await storage.getWebhook(WH_ID)).toMatchObject({ previousSecret: null, previousSecretExpiresAt: null });
    expect(await storage.getDelivery('old-terminal')).toBeNull();
    expect(await storage.getDelivery('fresh-terminal')).not.toBeNull();
    expect(await storage.getDelivery('old-sched')).not.toBeNull();
    expect(await storage.getSchedule('wh:wh_abc:olds')).not.toBeNull();
    expect(await storage.getSchedule('wh:wh_abc:tw')).toBeNull();
    expect(await storage.getSchedule('wh:wh_abc:lk')).not.toBeNull();
  });

  it('deliveryRetentionMs config overrides the 7d default', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(makeWebhook({ id: WH_ID, taskName: 'deploy' }));
    await storage.recordDelivery(
      delivery({ id: 'ten-min', deliveryId: 'tm', status: 'failed', receivedAt: new Date(NOW.getTime() - 10 * 60_000), scheduleId: null }),
    );
    const { runner } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, deliveryRetentionMs: 5 * 60_000 });
    await engine.runRetentionOnce(NOW);
    expect(await storage.getDelivery('ten-min')).toBeNull();
  });
});
