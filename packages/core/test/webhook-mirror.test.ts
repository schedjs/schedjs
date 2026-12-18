import { describe, expect, it } from 'vitest';
import { mirrorWebhookState, parseDerivedSlotId, truncatePayload } from '../src/engine.js';
import type { DeliveryRecord, ScheduleRecord, WebhookRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-12-17T12:00:00Z');

function wh(over: Partial<WebhookRecord> = {}): WebhookRecord {
  return {
    id: 'wh_abc',
    taskName: 'deploy',
    provider: 'generic',
    providerConfig: {},
    secret: 's',
    previousSecret: null,
    previousSecretExpiresAt: null,
    filter: null,
    template: null,
    priority: 0,
    retry: null,
    dedupKey: 'k',
    paused: false,
    disabled: false,
    disabledBy: null,
    fileManaged: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function delivery(webhookId: string, deliveryId: string, over: Partial<DeliveryRecord> = {}): DeliveryRecord {
  const scheduleId = over.scheduleId ?? `wh:${webhookId}:${deliveryId}`;
  return {
    id: `d_${webhookId}_${deliveryId}`,
    webhookId,
    deliveryId,
    receivedAt: NOW,
    status: 'scheduled',
    reason: null,
    reasonCode: null,
    payloadDigest: 'x',
    payloadSize: 1,
    payload: '{}',
    scheduleId,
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

describe('parseDerivedSlotId / truncatePayload (task:5557)', () => {
  it('parses wh:<webhookId>:<deliveryId> including colons in deliveryId', () => {
    expect(parseDerivedSlotId('wh:wh_abc:deliv:with:colons')).toEqual({
      webhookId: 'wh_abc',
      deliveryId: 'deliv:with:colons',
    });
    expect(parseDerivedSlotId('deploy#0')).toBeNull();
    expect(parseDerivedSlotId('wh:nosep')).toBeNull();
  });

  it('truncates payload to <= 64 KB bytes without breaking utf-8', () => {
    expect(truncatePayload('short')).toBe('short');
    const big = 'x'.repeat(70 * 1024);
    const cut = truncatePayload(big);
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(64 * 1024);
    expect(cut.length).toBe(64 * 1024);
    const multi = '😀'.repeat(40 * 1024);
    const cut2 = truncatePayload(multi);
    expect(Buffer.byteLength(cut2)).toBeLessThanOrEqual(64 * 1024);
    expect(cut2).not.toContain('\uFFFD');
  });
});

describe('mirrorWebhookState (task:5557)', () => {
  it('pause → slot.paused=true, resume → false', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(wh());
    await storage.recordDelivery(delivery('wh_abc', 'd1'));
    await storage.createDerivedSlot(slot('wh_abc', 'd1'));

    await mirrorWebhookState(storage, wh({ paused: true }));
    expect((await storage.getSchedule('wh:wh_abc:d1'))!.paused).toBe(true);

    await mirrorWebhookState(storage, wh({ paused: false }));
    expect((await storage.getSchedule('wh:wh_abc:d1'))!.paused).toBe(false);
  });

  it('disable → CAS scheduled→skipped(webhook-disabled) with payload trimmed + slot deleted', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(wh({ disabled: true, disabledBy: 'sync' }));
    const big = 'y'.repeat(70 * 1024);
    await storage.recordDelivery(delivery('wh_abc', 'd1', { payload: big, payloadSize: big.length }));
    await storage.createDerivedSlot(slot('wh_abc', 'd1'));
    const d2 = delivery('wh_abc', 'd2', { status: 'dispatched', payload: big });
    await storage.recordDelivery(d2);
    await storage.createDerivedSlot(slot('wh_abc', 'd2'));

    await mirrorWebhookState(storage, wh({ disabled: true, disabledBy: 'sync' }));

    const after = (await storage.getDeliveryByKey('wh_abc', 'd1'))!;
    expect(after.status).toBe('skipped');
    expect(after.reasonCode).toBe('webhook-disabled');
    expect(Buffer.byteLength(after.payload)).toBeLessThanOrEqual(64 * 1024);
    expect(await storage.getSchedule('wh:wh_abc:d1')).toBeNull();
    // already-dispatched delivery is not rewritten, slot still retired
    expect((await storage.getDeliveryByKey('wh_abc', 'd2'))!.status).toBe('dispatched');
    expect(await storage.getSchedule('wh:wh_abc:d2')).toBeNull();
  });

  it('delete (slot-deleted) → skipped(slot-deleted) + slots deleted', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(wh());
    await storage.recordDelivery(delivery('wh_abc', 'd1'));
    await storage.createDerivedSlot(slot('wh_abc', 'd1'));

    await mirrorWebhookState(storage, wh(), 'slot-deleted');

    const after = (await storage.getDeliveryByKey('wh_abc', 'd1'))!;
    expect(after.status).toBe('skipped');
    expect(after.reasonCode).toBe('slot-deleted');
    expect(await storage.getSchedule('wh:wh_abc:d1')).toBeNull();
  });

  it('enable (not disabled, not paused) does not resurrect deleted slots', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(wh());
    await storage.recordDelivery(delivery('wh_abc', 'd1', { status: 'skipped', reasonCode: 'webhook-disabled' }));

    await mirrorWebhookState(storage, wh({ disabled: false }));

    expect((await storage.getDeliveryByKey('wh_abc', 'd1'))!.status).toBe('skipped');
    expect(await storage.getSchedule('wh:wh_abc:d1')).toBeNull();
  });

  it('paginates >100 deliveries when mirroring disable', async () => {
    const storage = new MemoryStorage();
    const w = wh();
    await storage.createWebhook(w);
    const N = 105;
    for (let i = 0; i < N; i++) {
      const id = `d${i}`;
      await storage.recordDelivery(delivery('wh_abc', id));
      await storage.createDerivedSlot(slot('wh_abc', id));
    }
    await mirrorWebhookState(storage, wh({ disabled: true }));
    let skipped = 0;
    for (let offset = 0; ; offset += 100) {
      const page = await storage.listDeliveries({ webhookId: 'wh_abc', limit: 100, offset });
      skipped += page.filter((d) => d.status === 'skipped').length;
      if (page.length < 100) break;
    }
    expect(skipped).toBe(N);
    expect(storage.schedules.size).toBe(0);
  });
});
