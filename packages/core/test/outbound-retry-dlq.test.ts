import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createOutboundEmitter } from '../src/outbound/emit.js';
import { outboundEventId } from '../src/outbound/events.js';
import { OutboundError } from '../src/outbound/ssrf.js';
import {
  discardOutboundDelivery,
  parseRetryAfterMs,
  resubmitOutboundDelivery,
} from '../src/outbound/worker.js';
import { createOutboundWorker } from '../src/outbound/worker.js';
import type { Storage } from '../src/storage.js';
import type {
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
} from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function makeSubscription(over: Partial<OutboundSubscriptionRecord> = {}): OutboundSubscriptionRecord {
  return {
    id: 'sub-1',
    url: 'http://127.0.0.1:1/hook',
    secret: `whsec_${Buffer.alloc(32, 3).toString('base64')}`,
    previousSecret: null,
    previousSecretExpiresAt: null,
    types: ['run.failed'],
    taskNames: null,
    externalIds: null,
    headers: null,
    allowPrivate: true,
    timeoutMs: null,
    paused: false,
    disabled: false,
    disabledBy: null,
    disabledAt: null,
    enabledAt: new Date(NOW.getTime() - 2 * DAY),
    lastDeliveredAt: null,
    preset: null,
    presetConfig: null,
    fileManaged: false,
    dedupKey: null,
    createdAt: new Date(NOW.getTime() - 10 * DAY),
    updatedAt: new Date(NOW.getTime() - 10 * DAY),
    ...over,
  };
}

function makeEvent(id = 'run.failed:run-1:1', occurredAt = NOW): OutboundEventRecord {
  return {
    id: outboundEventId(id),
    type: 'run.failed',
    contractVersion: 1,
    occurredAt,
    taskName: 'task-a',
    scheduleId: 'sched-1',
    externalId: null,
    runId: 'run-1',
    payload: { version: 1, event: 'run.failed', type: 'run.failed', timestamp: NOW.toISOString() },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: occurredAt,
  };
}

function makeDelivery(over: Partial<OutboundDeliveryRecord> = {}): OutboundDeliveryRecord {
  return {
    id: 'dlv_1',
    eventId: outboundEventId('run.failed:run-1:1'),
    subscriptionId: 'sub-1',
    status: 'pending',
    reason: null,
    attempts: 0,
    attemptLogSeq: 0,
    nextAttemptAt: NOW,
    leaseToken: null,
    leaseUntil: null,
    lastStatusCode: null,
    lastError: null,
    attemptLog: [],
    createdAt: NOW,
    resubmittedAt: null,
    resubmitCount: 0,
    finishedAt: null,
    ...over,
  };
}

function errorCodeOf(err: unknown): string | undefined {
  return err instanceof OutboundError ? err.code : undefined;
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(OutboundError);
  expect(errorCodeOf(caught)).toBe(code);
}

describe('Retry-After parsing (canon §23 C5)', () => {
  it('accepts seconds and a future HTTP-date, rejects past/garbage/zero/negative', () => {
    expect(parseRetryAfterMs('120', NOW)).toBe(120 * SEC);
    expect(parseRetryAfterMs(' 30 ', NOW)).toBe(30 * SEC);
    const future = new Date(NOW.getTime() + 90 * SEC).toUTCString();
    expect(parseRetryAfterMs(future, NOW)).toBeGreaterThanOrEqual(88 * SEC);
    expect(parseRetryAfterMs(future, NOW)).toBeLessThanOrEqual(92 * SEC);
    expect(parseRetryAfterMs(new Date(NOW.getTime() - 60 * SEC).toUTCString(), NOW)).toBeNull();
    expect(parseRetryAfterMs('0', NOW)).toBeNull();
    expect(parseRetryAfterMs('-10', NOW)).toBeNull();
    expect(parseRetryAfterMs('soon', NOW)).toBeNull();
    expect(parseRetryAfterMs('', NOW)).toBeNull();
    expect(parseRetryAfterMs(undefined, NOW)).toBeNull();
    expect(parseRetryAfterMs(['45'], NOW)).toBe(45 * SEC);
  });
});

describe('outbound worker retire/ladder/410/auto-disable (AC3, canon §23 C5)', () => {
  let server: Server;
  let port: number;
  let respond: (res: ServerResponse, req: IncomingMessage) => void;
  let requests: Array<{ headers: IncomingMessage['headers']; body: string }> = [];

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        requests.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        respond(res, req);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function hookUrl(): string {
    return `http://127.0.0.1:${port}/hook`;
  }

  async function seed(storage: MemoryStorage, op: {
    subscription?: Partial<OutboundSubscriptionRecord>;
    delivery?: Partial<OutboundDeliveryRecord>;
    event?: Partial<OutboundEventRecord>;
  } = {}) {
    const subscription = makeSubscription({ url: hookUrl(), ...op.subscription });
    const event = { ...makeEvent(), ...op.event };
    const delivery = makeDelivery({ eventId: event.id, subscriptionId: subscription.id, ...op.delivery });
    await storage.upsertOutboundSubscription(subscription);
    await storage.appendOutboundEvent(event);
    await storage.createOutboundDelivery(delivery);
    return { subscription, event, delivery };
  }

  function makeWorker(storage: Storage, extra: Record<string, unknown> = {}) {
    const events: OutboundEventRecord[] = [];
    const emitter = createOutboundEmitter({
      storage,
      now: () => NOW,
      fanout: (e) => {
        events.push(e);
      },
    });
    const worker = createOutboundWorker({
      storage,
      now: () => NOW,
      emit: (type, fields) => emitter.emit(type, fields),
      ...extra,
    });
    return { worker, emitter, events };
  }

  it('honours Retry-After when it is larger than the jittered ladder delay', async () => {
    respond = (res) => {
      res.writeHead(503, { 'retry-after': '120' });
      res.end('busy');
    };
    requests = [];
    const storage = new MemoryStorage();
    await seed(storage);
    const { worker } = makeWorker(storage);

    await worker.tickOnce(NOW);

    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('pending');
    expect(delivery.lastStatusCode).toBe(503);
    expect(delivery.lastError).toBe('http-503');
    expect(delivery.nextAttemptAt).toEqual(new Date(NOW.getTime() + 120 * SEC));
  });

  it('ignores a garbage or past Retry-After and falls back to the jittered ladder (5s for attempt 1)', async () => {
    for (const header of ['soon', new Date(NOW.getTime() - 60 * SEC).toUTCString()]) {
      respond = (res) => {
        res.writeHead(500, { 'retry-after': header });
        res.end('boom');
      };
      const storage = new MemoryStorage();
      await seed(storage);
      const { worker } = makeWorker(storage);
      await worker.tickOnce(NOW);
      const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
      expect(delivery.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(NOW.getTime() + 4500);
      expect(delivery.nextAttemptAt.getTime()).toBeLessThanOrEqual(NOW.getTime() + 5500);
    }
  });

  it('caps Retry-After at 24h and caps the delay at the delivery deadline', async () => {
    respond = (res) => {
      res.writeHead(429, { 'retry-after': String(200_000) }); // ~55h → capped to 24h
      res.end('slow down');
    };
    const storage = new MemoryStorage();
    await seed(storage);
    const { worker } = makeWorker(storage);
    await worker.tickOnce(NOW);
    const first = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(first.lastError).toBe('http-429');
    expect(first.nextAttemptAt).toEqual(new Date(NOW.getTime() + 24 * HOUR));

    // deadline cap: createdAt 90h ago → deadline in 6h; Retry-After 24h capped to 6h
    const storage2 = new MemoryStorage();
    await seed(storage2, { delivery: { createdAt: new Date(NOW.getTime() - 90 * HOUR) } });
    const { worker: worker2 } = makeWorker(storage2);
    await worker2.tickOnce(NOW);
    const second = (await storage2.getOutboundDelivery('dlv_1'))!;
    expect(second.status).toBe('pending');
    expect(second.nextAttemptAt).toEqual(new Date(NOW.getTime() + 6 * HOUR));
  });

  it('410 → dead + subscription disabled(gone) + pending cancelled + subscription.disabled event', async () => {
    respond = (res) => {
      res.writeHead(410, { 'content-type': 'text/plain' });
      res.end('gone');
    };
    requests = [];
    const storage = new MemoryStorage();
    const { event } = await seed(storage);
    // a second pending delivery of the same subscription → cancelled
    const event2 = makeEvent('run.failed:run-2:1');
    await storage.appendOutboundEvent(event2);
    await storage.createOutboundDelivery(
      makeDelivery({ id: 'dlv_other', eventId: event2.id, subscriptionId: 'sub-1', nextAttemptAt: new Date(NOW.getTime() + HOUR) }),
    );
    const { worker } = makeWorker(storage);

    await worker.tickOnce(NOW);

    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('dead');
    expect(delivery.lastStatusCode).toBe(410);
    expect(delivery.lastError).toBeNull();
    expect(delivery.finishedAt).toEqual(NOW);
    expect(delivery.leaseToken).toBeNull();
    expect(delivery.attemptLog[0]).toMatchObject({ n: 1, statusCode: 410, error: null, responseBody: 'gone' });

    const sub = (await storage.getOutboundSubscription('sub-1'))!;
    expect(sub.disabled).toBe(true);
    expect(sub.disabledBy).toBe('gone');
    expect(sub.disabledAt).toEqual(NOW);

    const other = (await storage.getOutboundDelivery('dlv_other'))!;
    expect(other.status).toBe('cancelled');
    expect(other.reason).toBe('subscription-disabled');
    expect(other.finishedAt).toEqual(NOW);

    const events = (await storage.listOutboundEvents({ limit: 200 })).items;
    const disabledEvent = events.find((e) => e.type === 'subscription.disabled')!;
    expect(disabledEvent).toBeDefined();
    expect(disabledEvent.id).toBe(
      outboundEventId(`subscription.disabled:sub-1:${NOW.toISOString()}`),
    );
    expect(disabledEvent.payload).toMatchObject({
      event: 'subscription.disabled',
      subscription: { id: 'sub-1' },
      reason: 'gone',
    });
    expect(event.id).toBe(outboundEventId('run.failed:run-1:1'));
  });

  it('410 with a lost disable CAS still records dead but emits nothing and cancels nothing', async () => {
    respond = (res) => {
      res.writeHead(410);
      res.end('gone');
    };
    const storage = new MemoryStorage();
    const event2 = makeEvent('run.failed:run-2:1');
    await seed(storage);
    await storage.appendOutboundEvent(event2);
    await storage.createOutboundDelivery(
      makeDelivery({ id: 'dlv_other', eventId: event2.id, subscriptionId: 'sub-1', nextAttemptAt: new Date(NOW.getTime() + HOUR) }),
    );
    const { worker } = makeWorker(storage);
    vi.spyOn(storage, 'updateOutboundSubscription').mockResolvedValue(false);

    await worker.tickOnce(NOW);

    expect((await storage.getOutboundDelivery('dlv_1'))!.status).toBe('dead');
    const sub = (await storage.getOutboundSubscription('sub-1'))!;
    expect(sub.disabled).toBe(false);
    expect((await storage.getOutboundDelivery('dlv_other'))!.status).toBe('pending');
    const events = (await storage.listOutboundEvents({ limit: 200 })).items;
    expect(events.filter((e) => e.type === 'subscription.disabled')).toHaveLength(0);
  });

  it('auto-disable on dead: 24h/24h/7d thresholds, disabled(auto), pending cancelled, event emitted', async () => {
    respond = (res) => {
      res.writeHead(500);
      res.end('boom');
    };
    const storage = new MemoryStorage();
    // createdAt 10d ago, enabledAt 2d ago, no successful delivery 7d+ → thresholds met
    await seed(storage, {
      subscription: { createdAt: new Date(NOW.getTime() - 10 * DAY), enabledAt: new Date(NOW.getTime() - 2 * DAY) },
      delivery: { attempts: 9 },
    });
    const event2 = makeEvent('run.failed:run-2:1');
    await storage.appendOutboundEvent(event2);
    await storage.createOutboundDelivery(
      makeDelivery({ id: 'dlv_other', eventId: event2.id, subscriptionId: 'sub-1', nextAttemptAt: new Date(NOW.getTime() + HOUR) }),
    );
    const { worker } = makeWorker(storage);

    await worker.tickOnce(NOW);

    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('dead');
    expect(delivery.attempts).toBe(10);
    const sub = (await storage.getOutboundSubscription('sub-1'))!;
    expect(sub.disabled).toBe(true);
    expect(sub.disabledBy).toBe('auto');
    expect(sub.disabledAt).toEqual(NOW);
    const other = (await storage.getOutboundDelivery('dlv_other'))!;
    expect(other.status).toBe('cancelled');
    expect(other.reason).toBe('subscription-disabled');
    const disabledEvent = (await storage.listOutboundEvents({ limit: 200 })).items.find(
      (e) => e.type === 'subscription.disabled',
    )!;
    expect(disabledEvent.id).toBe(outboundEventId(`subscription.disabled:sub-1:${NOW.toISOString()}`));
    expect(disabledEvent.payload).toMatchObject({ subscription: { id: 'sub-1' }, reason: 'auto' });
  });

  it.each([
    ['enabledAt cooldown (enabled 1h ago)', { enabledAt: new Date(NOW.getTime() - HOUR) }],
    ['createdAt < 7d and no delivery', { createdAt: new Date(NOW.getTime() - 2 * DAY), enabledAt: new Date(NOW.getTime() - 2 * DAY) }],
    ['recent successful delivery (<7d)', { lastDeliveredAt: new Date(NOW.getTime() - 2 * DAY) }],
  ])('auto-disable not applied when %s', async (_label, subOver) => {
    respond = (res) => {
      res.writeHead(500);
      res.end('boom');
    };
    const storage = new MemoryStorage();
    await seed(storage, { subscription: subOver, delivery: { attempts: 9 } });
    const { worker } = makeWorker(storage);
    await worker.tickOnce(NOW);
    expect((await storage.getOutboundDelivery('dlv_1'))!.status).toBe('dead');
    const sub = (await storage.getOutboundSubscription('sub-1'))!;
    expect(sub.disabled).toBe(false);
    expect(
      (await storage.listOutboundEvents({ limit: 200 })).items.filter((e) => e.type === 'subscription.disabled'),
    ).toHaveLength(0);
  });

  it('auto-disable with a lost CAS does not cancel pending or emit', async () => {
    respond = (res) => {
      res.writeHead(500);
      res.end('boom');
    };
    const storage = new MemoryStorage();
    await seed(storage, { delivery: { attempts: 9 } });
    const { worker } = makeWorker(storage);
    vi.spyOn(storage, 'updateOutboundSubscription').mockResolvedValue(false);
    await worker.tickOnce(NOW);
    expect((await storage.getOutboundDelivery('dlv_1'))!.status).toBe('dead');
    expect((await storage.getOutboundSubscription('sub-1'))!.disabled).toBe(false);
    expect(
      (await storage.listOutboundEvents({ limit: 200 })).items.filter((e) => e.type === 'subscription.disabled'),
    ).toHaveLength(0);
  });

  it('n is continuous across real claims: attempt 1 fails, retry attempt gets n=2', async () => {
    respond = (res) => {
      res.writeHead(500);
      res.end('boom');
    };
    const storage = new MemoryStorage();
    await seed(storage);
    const { worker } = makeWorker(storage);
    await worker.tickOnce(NOW);
    const first = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(first.attemptLog).toHaveLength(1);
    expect(first.attemptLog[0]!.n).toBe(1);
    expect(first.attemptLogSeq).toBe(1);
    // make it due now, keeping the real storage row
    await storage.updateOutboundDelivery('dlv_1', {
      expect: { status: 'pending' },
      patch: { nextAttemptAt: NOW },
    });
    await worker.tickOnce(NOW);
    const second = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(second.attempts).toBe(2);
    expect(second.attemptLog.map((e) => e.n)).toEqual([1, 2]);
    expect(second.attemptLogSeq).toBe(2);
  });

  it('a paused subscription is not claimed and its row stays pending', async () => {
    respond = (res) => {
      res.writeHead(200);
      res.end('ok');
    };
    requests = [];
    const storage = new MemoryStorage();
    await seed(storage, { subscription: { paused: true } });
    const { worker } = makeWorker(storage);
    await worker.tickOnce(NOW);
    expect(requests).toHaveLength(0);
    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('pending');
    expect(delivery.attempts).toBe(0);
  });
});

describe('resubmit / discard (C9, canon §23)', () => {
  async function seedDead(storage: MemoryStorage, over: Partial<OutboundDeliveryRecord> = {}) {
    const sub = makeSubscription();
    const event = makeEvent();
    await storage.upsertOutboundSubscription(sub);
    await storage.appendOutboundEvent(event);
    const delivery = makeDelivery({
      eventId: event.id,
      subscriptionId: sub.id,
      status: 'dead',
      attempts: 10,
      attemptLogSeq: 2,
      attemptLog: [
        { n: 1, at: new Date(NOW.getTime() - 2 * HOUR), statusCode: 500, durationMs: 5, error: 'http-500', responseBody: null },
        { n: 2, at: new Date(NOW.getTime() - HOUR), statusCode: 500, durationMs: 5, error: 'http-500', responseBody: 'old' },
      ],
      lastStatusCode: 500,
      lastError: 'http-500',
      finishedAt: new Date(NOW.getTime() - HOUR),
      nextAttemptAt: new Date(NOW.getTime() - HOUR),
      ...over,
    });
    await storage.createOutboundDelivery(delivery);
    return { sub, event, delivery };
  }

  it('resubmit dead → pending: attempts=0, resubmittedAt, resubmitCount+1, attemptLog/seq preserved', async () => {
    const storage = new MemoryStorage();
    await seedDead(storage);
    const out = await resubmitOutboundDelivery(storage, 'dlv_1', { now: () => NOW });
    const stored = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(stored).toEqual(out);
    expect(stored.status).toBe('pending');
    expect(stored.reason).toBeNull();
    expect(stored.attempts).toBe(0);
    expect(stored.nextAttemptAt).toEqual(NOW);
    expect(stored.finishedAt).toBeNull();
    expect(stored.lastStatusCode).toBeNull();
    expect(stored.lastError).toBeNull();
    expect(stored.leaseToken).toBeNull();
    expect(stored.leaseUntil).toBeNull();
    expect(stored.resubmittedAt).toEqual(NOW);
    expect(stored.resubmitCount).toBe(1);
    expect(stored.attemptLogSeq).toBe(2);
    expect(stored.attemptLog.map((e) => e.n)).toEqual([1, 2]);
    expect(stored.attemptLog[1]!.responseBody).toBe('old');

    // a second resubmit of a pending row is rejected
    await expectCode(resubmitOutboundDelivery(storage, 'dlv_1', { now: () => NOW }), 'delivery-not-resubmittable');
  });

  it.each(['delivered', 'cancelled', 'discarded'] as const)('resubmit is allowed from %s', async (status) => {
    const storage = new MemoryStorage();
    await seedDead(storage, {
      status,
      ...(status === 'cancelled' ? { reason: 'subscription-disabled' as const } : {}),
    });
    const out = await resubmitOutboundDelivery(storage, 'dlv_1', { now: () => NOW });
    expect(out.status).toBe('pending');
    expect(out.reason).toBeNull();
    expect(out.resubmitCount).toBe(1);
  });

  it.each(['pending', 'inflight'] as const)('resubmit from %s → 409 delivery-not-resubmittable', async (status) => {
    const storage = new MemoryStorage();
    await seedDead(storage, { status });
    await expectCode(resubmitOutboundDelivery(storage, 'dlv_1', { now: () => NOW }), 'delivery-not-resubmittable');
  });

  it('resubmit errors: missing delivery/subscription, disabled subscription; paused is allowed', async () => {
    const storage = new MemoryStorage();
    await expectCode(resubmitOutboundDelivery(storage, 'nope', { now: () => NOW }), 'delivery-not-found');
    await seedDead(storage);
    await storage.deleteOutboundSubscription('sub-1');
    await expectCode(resubmitOutboundDelivery(storage, 'dlv_1', { now: () => NOW }), 'subscription-not-found');

    const storage2 = new MemoryStorage();
    await seedDead(storage2);
    await storage2.updateOutboundSubscription('sub-1', {
      expect: { disabled: false },
      patch: { disabled: true, disabledBy: 'operator', disabledAt: NOW },
    });
    await expectCode(resubmitOutboundDelivery(storage2, 'dlv_1', { now: () => NOW }), 'subscription-inactive');

    const storage3 = new MemoryStorage();
    await seedDead(storage3);
    await storage3.updateOutboundSubscription('sub-1', { patch: { paused: true } });
    const out = await resubmitOutboundDelivery(storage3, 'dlv_1', { now: () => NOW });
    expect(out.status).toBe('pending');
  });

  it('resubmit CAS loss → delivery-not-resubmittable', async () => {
    const storage = new MemoryStorage();
    await seedDead(storage);
    const spy = vi.spyOn(storage, 'updateOutboundDelivery').mockResolvedValue(false);
    await expectCode(resubmitOutboundDelivery(storage, 'dlv_1', { now: () => NOW }), 'delivery-not-resubmittable');
    spy.mockRestore();
  });

  it('resubmit restarts the deadline and budget: 200h-old dead row retries as attempt 1 with n=3', async () => {
    const storage = new MemoryStorage();
    const sub = makeSubscription({ url: 'http://127.0.0.1:1/x' });
    const event = makeEvent();
    await storage.upsertOutboundSubscription(sub);
    await storage.appendOutboundEvent(event);
    await storage.createOutboundDelivery(
      makeDelivery({
        id: 'dlv_1',
        eventId: event.id,
        subscriptionId: sub.id,
        status: 'dead',
        attempts: 10,
        attemptLogSeq: 2,
        attemptLog: [
          { n: 1, at: new Date(NOW.getTime() - 210 * HOUR), statusCode: 500, durationMs: 1, error: 'http-500', responseBody: null },
          { n: 2, at: new Date(NOW.getTime() - 200 * HOUR), statusCode: 500, durationMs: 1, error: 'http-500', responseBody: null },
        ],
        createdAt: new Date(NOW.getTime() - 220 * HOUR),
        finishedAt: new Date(NOW.getTime() - 200 * HOUR),
        nextAttemptAt: new Date(NOW.getTime() - 200 * HOUR),
        lastStatusCode: 500,
        lastError: 'http-500',
      }),
    );
    const out = await resubmitOutboundDelivery(storage, 'dlv_1', { now: () => NOW });
    expect(out.resubmittedAt).toEqual(NOW);

    const worker = createOutboundWorker({
      storage,
      now: () => NOW,
      post: async () => {
        throw new OutboundError('connect-refused');
      },
    });
    await worker.tickOnce(NOW);
    const stored = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(stored.attempts).toBe(1);
    // deadline restarted from resubmittedAt: still pending, not dead
    expect(stored.status).toBe('pending');
    expect(stored.attemptLogSeq).toBe(3);
    expect(stored.attemptLog.map((e) => e.n)).toEqual([1, 2, 3]);
    expect(stored.lastError).toBe('connect-refused');
  });

  it('discard: only dead → discarded with finishedAt; other statuses → not-dead', async () => {
    const storage = new MemoryStorage();
    await seedDead(storage);
    const out = await discardOutboundDelivery(storage, 'dlv_1', { now: () => NOW });
    expect(out.status).toBe('discarded');
    expect(out.finishedAt).toEqual(NOW);
    expect((await storage.getOutboundDelivery('dlv_1'))!.status).toBe('discarded');

    await expectCode(discardOutboundDelivery(storage, 'dlv_1', { now: () => NOW }), 'not-dead');

    const storage2 = new MemoryStorage();
    await seedDead(storage2, { status: 'delivered' });
    await expectCode(discardOutboundDelivery(storage2, 'dlv_1', { now: () => NOW }), 'not-dead');
    await expectCode(discardOutboundDelivery(storage2, 'nope', { now: () => NOW }), 'delivery-not-found');
  });

  it('discard CAS loss → not-dead', async () => {
    const storage = new MemoryStorage();
    await seedDead(storage);
    const spy = vi.spyOn(storage, 'updateOutboundDelivery').mockResolvedValue(false);
    await expectCode(discardOutboundDelivery(storage, 'dlv_1', { now: () => NOW }), 'not-dead');
    spy.mockRestore();
  });
});

// silence unused import warning (MIN used above for readability constants)
void MIN;
