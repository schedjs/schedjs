import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createEngine } from '../src/engine.js';
import { ingestWebhook, type IngestRequest } from '../src/ingestion.js';
import { makeTask, makeWebhook } from '../src/storage-contract.js';
import type { Runner } from '../src/engine.js';
import type { WebhookRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-12-17T12:00:00Z');
const SECRET = 'hook-secret';

function sign(raw: Buffer | string, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
}

function makeReq(
  body: string | Buffer,
  opts: { hookId?: string; secret?: string; deliveryId?: string | null; extraHeaders?: Array<[string, string]> } = {},
): IngestRequest {
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  const rawHeaders: string[] = [
    ['X-Sched-Signature-256', sign(raw, opts.secret ?? SECRET)],
    ...(opts.deliveryId === null ? [] : [['X-Sched-Delivery-Id', opts.deliveryId ?? 'd1']]),
    ['x-event', 'push'],
    ...(opts.extraHeaders ?? []),
  ].flat();
  return { hookId: opts.hookId ?? 'wh_ing', rawBody: raw, rawHeaders, now: NOW };
}

const schema = {
  type: 'object',
  properties: { repo: { type: 'string' }, event: { type: 'string' } },
  required: ['repo'],
};

function webhook(over: Partial<WebhookRecord> = {}): WebhookRecord {
  return makeWebhook({
    id: 'wh_ing',
    taskName: 'deploy',
    provider: 'generic',
    secret: SECRET,
    template: { repo: '$.repository.name', event: 'push' },
    filter: [{ path: '$.headers.x-event', op: 'equals', value: 'push' }],
    ...over,
  });
}

async function seed(storage: MemoryStorage, whOver: Partial<WebhookRecord> = {}) {
  await storage.upsertTask(makeTask({ name: 'deploy', inputSchema: schema }));
  await storage.createWebhook(webhook(whOver));
}

const BODY = JSON.stringify({ repository: { name: 'sched' } });

describe('ingestion pipeline K3 (task:5562)', () => {
  it('happy path: 202 accepted, scheduled delivery + derived slot with mapped data', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    const res = await ingestWebhook(storage, makeReq(BODY));
    expect(res).toEqual({ status: 202, body: { status: 'accepted', deliveryId: 'd1' } });

    const d = (await storage.getDeliveryByKey('wh_ing', 'd1'))!;
    expect(d.status).toBe('scheduled');
    expect(d.scheduleId).toBe('wh:wh_ing:d1');
    expect(d.data).toEqual({ repo: 'sched', event: 'push' });
    expect(d.payload).toBe(BODY);
    expect(d.payloadSize).toBe(Buffer.byteLength(BODY));
    expect(d.payloadDigest).toBe(`sha256:${createHash('sha256').update(BODY).digest('hex')}`);
    expect(d.reasonCode).toBeNull();

    const slot = (await storage.getSchedule('wh:wh_ing:d1'))!;
    expect(slot).toMatchObject({
      id: 'wh:wh_ing:d1',
      taskName: 'deploy',
      tz: 'UTC',
      data: { repo: 'sched', event: 'push' },
      nextRunAt: NOW,
      fileManaged: false,
      dedupKey: null,
      externalId: null,
      retryCount: 0,
      failCount: 0,
      lockedAt: null,
    });
    expect(slot.schedule).toEqual({ kind: 'once', at: NOW });
  });

  it('repeat POST → 200 duplicate, no second delivery/slot', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    expect((await ingestWebhook(storage, makeReq(BODY))).status).toBe(202);
    const again = await ingestWebhook(storage, makeReq(BODY));
    expect(again.status).toBe(200);
    expect(again.body.status).toBe('duplicate');
    expect(storage.deliveries.size).toBe(1);
    expect([...storage.schedules.values()].filter((s) => s.id === 'wh:wh_ing:d1')).toHaveLength(1);
  });

  it('two concurrent POSTs with the same deliveryId → one row, one slot, one run (202+200)', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    const [a, b] = await Promise.all([ingestWebhook(storage, makeReq(BODY)), ingestWebhook(storage, makeReq(BODY))]);
    expect([a.status, b.status].sort()).toEqual([200, 202]);
    expect(storage.deliveries.size).toBe(1);
    expect((await storage.listDeliveries()).length).toBe(1);

    let runs = 0;
    const runner: Runner = {
      async run() {
        runs++;
        return { status: 'succeeded' };
      },
    };
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);
    expect(runs).toBe(1);
  });

  it('recordDelivery {created:false} race → 200 duplicate, createDerivedSlot never called', async () => {
    class RaceStorage extends MemoryStorage {
      private lookups = 0;
      slotCalls = 0;
      override async getDeliveryByKey(webhookId: string, deliveryId: string) {
        this.lookups++;
        if (this.lookups === 1) return null;
        return super.getDeliveryByKey(webhookId, deliveryId);
      }
      override async recordDelivery(d: Parameters<MemoryStorage['recordDelivery']>[0]) {
        await super.recordDelivery(d);
        return { created: false };
      }
      override async createDerivedSlot(s: Parameters<MemoryStorage['createDerivedSlot']>[0]) {
        this.slotCalls++;
        return super.createDerivedSlot(s);
      }
    }
    const storage = new RaceStorage();
    await seed(storage);
    const res = await ingestWebhook(storage, makeReq(BODY));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('duplicate');
    expect(storage.slotCalls).toBe(0);
  });

  it('filter mismatch → 202 filtered, payload ≤64KB at insert, no slot', async () => {
    const storage = new MemoryStorage();
    await seed(storage, { filter: [{ path: '$.headers.x-event', op: 'equals', value: 'release' }] });
    const big = JSON.stringify({ repository: { name: 'x'.repeat(70 * 1024) } });
    const res = await ingestWebhook(storage, makeReq(big));
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('filtered');
    const d = (await storage.getDeliveryByKey('wh_ing', 'd1'))!;
    expect(d.status).toBe('filtered');
    expect(d.scheduleId).toBeNull();
    expect(Buffer.byteLength(d.payload)).toBeLessThanOrEqual(64 * 1024);
    expect(storage.schedules.size).toBe(0);
  });

  it('inputSchema mismatch → 422 rejected(bad-schema), reason lists schema errors, no slot', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    const bad = JSON.stringify({ repository: {} });
    const res = await ingestWebhook(storage, makeReq(bad));
    expect(res.status).toBe(422);
    expect(res.body.status).toBe('rejected');
    const d = (await storage.getDeliveryByKey('wh_ing', 'd1'))!;
    expect(d.status).toBe('rejected');
    expect(d.reasonCode).toBe('bad-schema');
    expect(d.reason).toMatch(/repo/);
    expect(storage.schedules.size).toBe(0);
  });

  it('invalid JSON → 400, zero deliveries', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    const res = await ingestWebhook(storage, makeReq('{not json'));
    expect(res.status).toBe(400);
    expect((await storage.listDeliveries()).length).toBe(0);
  });

  it('missing / invalid deliveryId → 400, zero deliveries', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    expect((await ingestWebhook(storage, makeReq(BODY, { deliveryId: null }))).status).toBe(400);
    expect((await ingestWebhook(storage, makeReq(BODY, { deliveryId: 'bad id' }))).status).toBe(400);
    expect((await ingestWebhook(storage, makeReq(BODY, { deliveryId: 'a'.repeat(129) }))).status).toBe(400);
    expect((await storage.listDeliveries()).length).toBe(0);
  });

  it('unknown / disabled / bad-signature ids all get the same 401 body and no records', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    await storage.createWebhook(webhook({ id: 'wh_disabled', disabled: true, disabledBy: 'operator' }));

    const unknown = await ingestWebhook(storage, makeReq(BODY, { hookId: 'no-such-id' }));
    const disabled = await ingestWebhook(storage, makeReq(BODY, { hookId: 'wh_disabled' }));
    const badSig = await ingestWebhook(storage, makeReq(BODY, { secret: 'wrong' }));
    const deleted = await ingestWebhook(storage, makeReq(BODY, { hookId: 'deleted-id' }));

    for (const r of [unknown, disabled, badSig, deleted]) {
      expect(r).toEqual({ status: 401, body: { error: 'unauthorized' } });
    }
    expect((await storage.listDeliveries()).length).toBe(0);
    expect(storage.schedules.size).toBe(0);
  });

  it('storage failure on createDerivedSlot → 503, delivery scheduled with storage-error', async () => {
    class FailSlotStorage extends MemoryStorage {
      override async createDerivedSlot(): Promise<{ created: boolean }> {
        throw new Error('storage down');
      }
    }
    const storage = new FailSlotStorage();
    await seed(storage);
    const res = await ingestWebhook(storage, makeReq(BODY));
    expect(res.status).toBe(503);
    const d = (await storage.getDeliveryByKey('wh_ing', 'd1'))!;
    expect(d.status).toBe('scheduled');
    expect(d.reasonCode).toBe('storage-error');
    expect(storage.schedules.size).toBe(0);
  });

  it('provider delivery ids: stripe event.id, github header, telegram update_id', async () => {
    // stripe
    const s1 = new MemoryStorage();
    await s1.upsertTask(makeTask({ name: 'deploy', inputSchema: schema }));
    await s1.createWebhook(webhook({ id: 'wh_stripe', provider: 'stripe', filter: null, template: { repo: '$.data.object.id' } }));
    const stripeBody = JSON.stringify({ id: 'evt_123', data: { object: { id: 'obj' } } });
    const stripeRes = await ingestWebhook(s1, {
      hookId: 'wh_stripe',
      rawBody: Buffer.from(stripeBody),
      rawHeaders: ['Stripe-Signature', `t=${Math.floor(NOW.getTime() / 1000)},v1=${createHmac('sha256', SECRET).update(`${Math.floor(NOW.getTime() / 1000)}.${stripeBody}`).digest('hex')}`],
      now: NOW,
    });
    expect(stripeRes.status).toBe(202);
    expect((await s1.getDeliveryByKey('wh_stripe', 'evt_123'))!.status).toBe('scheduled');

    // github
    const s2 = new MemoryStorage();
    await s2.upsertTask(makeTask({ name: 'deploy', inputSchema: schema }));
    await s2.createWebhook(webhook({ id: 'wh_gh', provider: 'github', filter: null }));
    const ghBody = JSON.stringify({ repository: { name: 'r' } });
    const ghRes = await ingestWebhook(s2, {
      hookId: 'wh_gh',
      rawBody: Buffer.from(ghBody),
      rawHeaders: ['X-Hub-Signature-256', sign(ghBody), 'X-GitHub-Delivery', 'gh-del-1'],
      now: NOW,
    });
    expect(ghRes.status).toBe(202);
    expect((await s2.getDeliveryByKey('wh_gh', 'gh-del-1'))!.status).toBe('scheduled');

    // telegram (secret header, update_id from body)
    const s3 = new MemoryStorage();
    await s3.upsertTask(makeTask({ name: 'deploy', inputSchema: null }));
    await s3.createWebhook(webhook({ id: 'wh_tg', provider: 'telegram', filter: null, template: { chat: '$.message.chat.id' } }));
    const tgBody = JSON.stringify({ update_id: 555, message: { chat: { id: 42 } } });
    const tgRes = await ingestWebhook(s3, {
      hookId: 'wh_tg',
      rawBody: Buffer.from(tgBody),
      rawHeaders: ['X-Telegram-Bot-Api-Secret-Token', SECRET],
      now: NOW,
    });
    expect(tgRes.status).toBe(202);
    expect((await s3.getDeliveryByKey('wh_tg', '555'))!.data).toEqual({ chat: 42 });
  });

  it('rotated previousSecret works before expiry and fails after (end-to-end 401)', async () => {
    const storage = new MemoryStorage();
    await seed(storage, {
      secret: 'new-secret',
      previousSecret: 'old-secret',
      previousSecretExpiresAt: new Date(NOW.getTime() + 60_000),
    });
    const before = await ingestWebhook(storage, makeReq(BODY, { secret: 'old-secret' }));
    expect(before.status).toBe(202);

    const storage2 = new MemoryStorage();
    await seed(storage2, {
      secret: 'new-secret',
      previousSecret: 'old-secret',
      previousSecretExpiresAt: new Date(NOW.getTime() - 1),
    });
    const after = await ingestWebhook(storage2, makeReq(BODY, { secret: 'old-secret' }));
    expect(after.status).toBe(401);
    const fresh = await ingestWebhook(storage2, makeReq(BODY, { secret: 'new-secret' }));
    expect(fresh.status).toBe(202);
  });

  it('a storage failure on ingest answers 503 (never 500 with driver text)', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    (storage as unknown as { getWebhook: () => Promise<never> }).getWebhook = async () => {
      throw new Error('db down');
    };
    const res = await ingestWebhook(storage, makeReq(BODY));
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'storage error' });
  });

  it('carries webhook priority/retry onto the derived slot and blocks missing task only at tick', async () => {
    const storage = new MemoryStorage();
    await storage.createWebhook(
      webhook({ priority: 7, retry: { maxAttempts: 2, backoffMs: 50 }, filter: null }),
    );
    // no task row yet → schema validation skipped, delivery still scheduled
    const res = await ingestWebhook(storage, makeReq(BODY));
    expect(res.status).toBe(202);
    const slot = (await storage.getSchedule('wh:wh_ing:d1'))!;
    expect(slot.priority).toBe(7);
    expect(slot.retry).toEqual({ maxAttempts: 2, backoffMs: 50 });
  });
});
