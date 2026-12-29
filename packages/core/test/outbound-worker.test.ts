import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { outboundEventId } from '../src/outbound/events.js';
import { OutboundError } from '../src/outbound/ssrf.js';
import {
  buildWebhookSignatureHeader,
  createOutboundWorker,
  deriveWebhookKey,
  outboundLeaseMs,
  signWebhookV1,
  truncateResponseBody,
} from '../src/outbound/worker.js';
import type { Storage } from '../src/storage.js';
import type {
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
} from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const HOUR = 3600 * 1000;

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
    enabledAt: new Date(NOW.getTime() - HOUR),
    lastDeliveredAt: null,
    preset: null,
    presetConfig: null,
    fileManaged: false,
    dedupKey: null,
    createdAt: new Date(NOW.getTime() - HOUR),
    updatedAt: new Date(NOW.getTime() - HOUR),
    ...over,
  };
}

function makeEvent(over: Partial<OutboundEventRecord> = {}): OutboundEventRecord {
  return {
    id: outboundEventId('run.failed:run-1:1'),
    type: 'run.failed',
    contractVersion: 1,
    occurredAt: NOW,
    taskName: 'task-a',
    scheduleId: 'sched-1',
    externalId: null,
    runId: 'run-1',
    payload: { version: 1, event: 'run.failed', type: 'run.failed', timestamp: NOW.toISOString(), hello: 'world' },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: NOW,
    ...over,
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

function verifyV1(secret: string, id: string, ts: number, body: string): string {
  const key = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice('whsec_'.length), 'base64')
    : Buffer.from(secret, 'utf8');
  return createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
}

describe('Standard Webhooks signing (AC1, canon §23 C5/C7)', () => {
  it('derives whsec_ keys from base64 and legacy keys from utf8', () => {
    const raw = Buffer.alloc(32, 7);
    const key = deriveWebhookKey(`whsec_${raw.toString('base64')}`);
    expect(key).toHaveLength(32);
    expect(key.equals(raw)).toBe(true);
    expect(deriveWebhookKey('legacy-secret').equals(Buffer.from('legacy-secret', 'utf8'))).toBe(true);
  });

  it('matches the Standard Webhooks reference vector', () => {
    const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
    const id = 'msg_p5jXN8AQM9LWM0D4loKWxJek';
    const timestamp = 1614265330;
    const body = '{"test": 2432232314}';
    const expected = 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=';
    expect(signWebhookV1(deriveWebhookKey(secret), id, timestamp, body)).toBe(expected);
    expect(signWebhookV1(deriveWebhookKey(secret), id, timestamp, body, 'v1')).toBe(expected);
    expect(buildWebhookSignatureHeader([secret], id, timestamp, body)).toBe(expected);
  });

  it('multi-signature during rotation: new first, old second; expired/absent previous is dropped', () => {
    const current = `whsec_${Buffer.alloc(32, 1).toString('base64')}`;
    const previous = `whsec_${Buffer.alloc(32, 2).toString('base64')}`;
    const header = buildWebhookSignatureHeader([current, previous], 'evt_1', 1000, '{"a":1}');
    const parts = header.split(' ');
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(`v1,${verifyV1(current, 'evt_1', 1000, '{"a":1}')}`);
    expect(parts[1]).toBe(`v1,${verifyV1(previous, 'evt_1', 1000, '{"a":1}')}`);
    expect(buildWebhookSignatureHeader([current], 'evt_1', 1000, '{"a":1}')).toBe(parts[0]);
  });

  it('truncates the response body to 2048 UTF-8 bytes on a character boundary', () => {
    expect(truncateResponseBody('short')).toBe('short');
    const ascii = 'x'.repeat(3000);
    expect(truncateResponseBody(ascii)).toHaveLength(2048);
    expect(Buffer.byteLength(truncateResponseBody(ascii), 'utf8')).toBe(2048);
    // 'é' is 2 bytes: 2047 a's + é (2049 bytes) must drop the é, not split it
    const boundary = `${'a'.repeat(2047)}é`;
    const cut = truncateResponseBody(boundary);
    expect(cut).toBe('a'.repeat(2047));
    expect(cut).not.toContain('\uFFFD');
    // exactly 2048 bytes of multibyte fits whole
    const exact = `${'a'.repeat(2046)}é`;
    expect(truncateResponseBody(exact)).toBe(exact);
  });

  it('outboundLeaseMs = max(30_000, resolvedTimeoutMs + 15_000)', () => {
    expect(outboundLeaseMs(5000)).toBe(30_000);
    expect(outboundLeaseMs(15000)).toBe(30_000);
    expect(outboundLeaseMs(60_000)).toBe(75_000);
  });
});

describe('outbound worker delivery loop (AC1/AC3 partly/AC6, canon §23 C5)', () => {
  let server: Server;
  let port: number;
  const received: Array<{
    method: string | undefined;
    url: string | undefined;
    headers: IncomingMessage['headers'];
    body: string;
  }> = [];
  let mode: 'ok' | 'redirect' | 'big' | 'error500' = 'ok';

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        if (mode === 'redirect') {
          res.writeHead(302, { location: 'http://127.0.0.1:1/other' });
          res.end('moved');
          return;
        }
        if (mode === 'big') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('y'.repeat(20000));
          return;
        }
        if (mode === 'error500') {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end('boom');
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok');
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

  async function seed(
    storage: MemoryStorage,
    op: {
      subscription?: Partial<OutboundSubscriptionRecord>;
      event?: Partial<OutboundEventRecord>;
      delivery?: Partial<OutboundDeliveryRecord>;
    } = {},
  ) {
    const subscription = makeSubscription({ url: hookUrl(), ...op.subscription });
    const event = makeEvent(op.event);
    const delivery = makeDelivery({ eventId: event.id, subscriptionId: subscription.id, ...op.delivery });
    await storage.upsertOutboundSubscription(subscription);
    await storage.appendOutboundEvent(event);
    await storage.createOutboundDelivery(delivery);
    return { subscription, event, delivery };
  }

  it('delivers a pending row: signed POST, attemptLog n=1, delivered + lastDeliveredAt', async () => {
    mode = 'ok';
    received.length = 0;
    const storage = new MemoryStorage();
    const { subscription, event } = await seed(storage, { subscription: { timeoutMs: 5000 } });
    const worker = createOutboundWorker({ storage, now: () => NOW, version: '1.5.0' });

    await worker.tickOnce(NOW);

    expect(received).toHaveLength(1);
    const req = received[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/hook');
    expect(req.body).toBe(JSON.stringify(event.payload));
    const ts = Math.floor(NOW.getTime() / 1000);
    expect(req.headers['webhook-id']).toBe(event.id);
    expect(req.headers['webhook-timestamp']).toBe(String(ts));
    expect(req.headers['content-type']).toBe('application/json');
    expect(req.headers['user-agent']).toBe('sched/1.5.0');
    const sigHeader = String(req.headers['webhook-signature']);
    expect(sigHeader.split(' ')).toHaveLength(1);
    expect(sigHeader.split(' ')[0]).toBe(`v1,${verifyV1(subscription.secret, event.id, ts, req.body)}`);

    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('delivered');
    expect(delivery.finishedAt).toEqual(NOW);
    expect(delivery.lastStatusCode).toBe(200);
    expect(delivery.lastError).toBeNull();
    expect(delivery.attempts).toBe(1);
    expect(delivery.leaseToken).toBeNull();
    expect(delivery.leaseUntil).toBeNull();
    expect(delivery.attemptLogSeq).toBe(1);
    expect(delivery.attemptLog).toHaveLength(1);
    expect(delivery.attemptLog[0]).toMatchObject({
      n: 1,
      at: NOW,
      statusCode: 200,
      error: null,
      responseBody: 'ok',
    });
    expect(typeof delivery.attemptLog[0]!.durationMs).toBe('number');

    const sub = (await storage.getOutboundSubscription('sub-1'))!;
    expect(sub.lastDeliveredAt).toEqual(NOW);
  });

  it('sends two signatures while previousSecret is active and one after it expires', async () => {
    mode = 'ok';
    const current = `whsec_${Buffer.alloc(32, 4).toString('base64')}`;
    const previous = `whsec_${Buffer.alloc(32, 5).toString('base64')}`;

    received.length = 0;
    const storage = new MemoryStorage();
    const { event } = await seed(storage, {
      subscription: {
        secret: current,
        previousSecret: previous,
        previousSecretExpiresAt: new Date(NOW.getTime() + HOUR),
      },
    });
    const worker = createOutboundWorker({ storage, now: () => NOW });
    await worker.tickOnce(NOW);
    const ts = Math.floor(NOW.getTime() / 1000);
    const parts = String(received[0]!.headers['webhook-signature']).split(' ');
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(`v1,${verifyV1(current, event.id, ts, received[0]!.body)}`);
    expect(parts[1]).toBe(`v1,${verifyV1(previous, event.id, ts, received[0]!.body)}`);

    received.length = 0;
    const storage2 = new MemoryStorage();
    await seed(storage2, {
      subscription: {
        secret: current,
        previousSecret: previous,
        previousSecretExpiresAt: new Date(NOW.getTime() - 1),
      },
    });
    const worker2 = createOutboundWorker({ storage: storage2, now: () => NOW });
    await worker2.tickOnce(NOW);
    expect(String(received[0]!.headers['webhook-signature']).split(' ')).toHaveLength(1);
  });

  it('previousSecret equal to the current secret does not duplicate the signature', async () => {
    mode = 'ok';
    const secret = `whsec_${Buffer.alloc(32, 6).toString('base64')}`;
    received.length = 0;
    const storage = new MemoryStorage();
    const { event } = await seed(storage, {
      subscription: { secret, previousSecret: secret, previousSecretExpiresAt: new Date(NOW.getTime() + HOUR) },
    });
    const worker = createOutboundWorker({ storage, now: () => NOW });
    await worker.tickOnce(NOW);
    const ts = Math.floor(NOW.getTime() / 1000);
    expect(String(received[0]!.headers['webhook-signature'])).toBe(
      `v1,${verifyV1(secret, event.id, ts, received[0]!.body)}`,
    );
  });

  it('3xx is not followed: it is recorded as http-302 and the row goes back to pending', async () => {
    mode = 'redirect';
    received.length = 0;
    const storage = new MemoryStorage();
    await seed(storage);
    const worker = createOutboundWorker({ storage, now: () => NOW });

    await worker.tickOnce(NOW);

    expect(received).toHaveLength(1); // no follow-up request
    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('pending');
    expect(delivery.lastStatusCode).toBe(302);
    expect(delivery.lastError).toBe('http-302');
    expect(delivery.finishedAt).toBeNull();
    expect(delivery.leaseToken).toBeNull();
    expect(delivery.leaseUntil).toBeNull();
    expect(delivery.attemptLog[0]).toMatchObject({ n: 1, statusCode: 302, error: 'http-302', responseBody: 'moved' });
    expect(delivery.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(NOW.getTime() + 4500);
    expect(delivery.nextAttemptAt.getTime()).toBeLessThanOrEqual(NOW.getTime() + 5500);
    expect((await storage.getOutboundSubscription('sub-1'))!.lastDeliveredAt).toBeNull();
  });

  it('losing the result CAS writes nothing and does not stamp lastDeliveredAt', async () => {
    mode = 'ok';
    received.length = 0;
    const storage = new MemoryStorage();
    await seed(storage);
    const worker = createOutboundWorker({ storage, now: () => NOW });
    vi.spyOn(storage, 'updateOutboundDelivery').mockResolvedValue(false);

    await worker.tickOnce(NOW);

    expect(received).toHaveLength(1); // the HTTP attempt happened
    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('inflight'); // claim state untouched by the lost CAS
    expect(delivery.attemptLog).toEqual([]);
    expect(delivery.attemptLogSeq).toBe(0);
    expect((await storage.getOutboundSubscription('sub-1'))!.lastDeliveredAt).toBeNull();
  });

  it('missing subscription → cancelled (subscription-deleted) without HTTP', async () => {
    mode = 'ok';
    received.length = 0;
    const storage = new MemoryStorage();
    const event = makeEvent();
    await storage.appendOutboundEvent(event);
    await storage.createOutboundDelivery(
      makeDelivery({ eventId: event.id, subscriptionId: 'ghost-sub', nextAttemptAt: NOW }),
    );
    const worker = createOutboundWorker({ storage, now: () => NOW });

    await worker.tickOnce(NOW);

    expect(received).toHaveLength(0);
    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('cancelled');
    expect(delivery.reason).toBe('subscription-deleted');
    expect(delivery.finishedAt).toEqual(NOW);
    expect(delivery.leaseToken).toBeNull();
    expect(delivery.leaseUntil).toBeNull();
  });

  it('disabled subscription → cancelled (subscription-disabled) without HTTP', async () => {
    mode = 'ok';
    received.length = 0;
    const storage = new MemoryStorage();
    await seed(storage, {
      subscription: { disabled: true, disabledBy: 'operator', disabledAt: new Date(NOW.getTime() - 1000) },
    });
    const worker = createOutboundWorker({ storage, now: () => NOW });

    await worker.tickOnce(NOW);

    expect(received).toHaveLength(0);
    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('cancelled');
    expect(delivery.reason).toBe('subscription-disabled');
    expect(delivery.finishedAt).toEqual(NOW);
  });

  it('attemptLog: n = attemptLogSeq+1, trims to 40 and keeps responseBody only on the 3 newest n', async () => {
    mode = 'big';
    received.length = 0;
    const storage = new MemoryStorage();
    const prior = Array.from({ length: 40 }, (_, i) => ({
      n: i + 1,
      at: new Date(NOW.getTime() - (40 - i) * 1000),
      statusCode: 500,
      durationMs: 10,
      error: 'http-500',
      responseBody: `old-${i + 1}`,
    }));
    await seed(storage, {
      delivery: { attempts: 0, attemptLogSeq: 40, attemptLog: prior, nextAttemptAt: NOW },
    });
    const worker = createOutboundWorker({ storage, now: () => NOW });

    await worker.tickOnce(NOW);

    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.attemptLog).toHaveLength(40);
    expect(delivery.attemptLogSeq).toBe(41);
    expect(delivery.attemptLog[0]!.n).toBe(2); // n=1 dropped
    expect(delivery.attemptLog[delivery.attemptLog.length - 1]!.n).toBe(41);
    expect(Buffer.byteLength(delivery.attemptLog[delivery.attemptLog.length - 1]!.responseBody!, 'utf8')).toBe(2048);
    // only n=39,40,41 keep the body; the rest are scrubbed
    const withBody = delivery.attemptLog.filter((e) => e.responseBody !== null).map((e) => e.n);
    expect(withBody).toEqual([39, 40, 41]);
    expect(delivery.attemptLog.find((e) => e.n === 38)!.responseBody).toBeNull();
  });

  it('non-2xx failure: last_error dictionary, pending ladder retry; attempts>=10 → dead', async () => {
    mode = 'error500';
    const storage = new MemoryStorage();
    await seed(storage);
    const worker = createOutboundWorker({ storage, now: () => NOW });
    await worker.tickOnce(NOW);
    const first = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(first.status).toBe('pending');
    expect(first.lastStatusCode).toBe(500);
    expect(first.lastError).toBe('http-500');
    expect(first.attemptLog[0]).toMatchObject({ n: 1, statusCode: 500, error: 'http-500', responseBody: 'boom' });

    // attempts>=10 on claim → dead
    const storage2 = new MemoryStorage();
    await seed(storage2, { delivery: { attempts: 9, nextAttemptAt: NOW } });
    const worker2 = createOutboundWorker({ storage: storage2, now: () => NOW });
    await worker2.tickOnce(NOW);
    const dead = (await storage2.getOutboundDelivery('dlv_1'))!;
    expect(dead.attempts).toBe(10);
    expect(dead.status).toBe('dead');
    expect(dead.finishedAt).toEqual(NOW);
    expect(dead.lastError).toBe('http-500');
  });

  it('deadline already passed (createdAt+96h) → dead on the failing attempt', async () => {
    mode = 'error500';
    const storage = new MemoryStorage();
    await seed(storage, { delivery: { createdAt: new Date(NOW.getTime() - 97 * HOUR), nextAttemptAt: NOW } });
    const worker = createOutboundWorker({ storage, now: () => NOW });
    await worker.tickOnce(NOW);
    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('dead');
    expect(delivery.finishedAt).toEqual(NOW);
  });

  it('send errors map into the last_error dictionary (connect-refused / timeout) with no status code', async () => {
    for (const code of ['connect-refused', 'timeout'] as const) {
      const storage = new MemoryStorage();
      await seed(storage);
      const worker = createOutboundWorker({
        storage,
        now: () => NOW,
        post: async () => {
          throw new OutboundError(code);
        },
      });
      await worker.tickOnce(NOW);
      const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
      expect(delivery.status).toBe('pending');
      expect(delivery.lastStatusCode).toBeNull();
      expect(delivery.lastError).toBe(code);
      expect(delivery.attemptLog[0]).toMatchObject({ error: code, statusCode: null });
    }
  });

  it('claims with lease ceiling, concurrency and perSubscriptionConcurrency defaults', async () => {
    mode = 'ok';
    const storage = new MemoryStorage();
    await seed(storage, { subscription: { timeoutMs: 60000 } });
    const claimSpy = vi.spyOn(storage, 'claimOutboundDeliveries');
    const worker = createOutboundWorker({ storage, now: () => NOW });

    await worker.tickOnce(NOW);

    expect(claimSpy).toHaveBeenCalledTimes(1);
    const req = claimSpy.mock.calls[0]![0];
    expect(req.limit).toBe(8);
    expect(req.perSubscriptionLimit).toBe(2);
    expect(req.leaseMs).toBe(75_000); // canon ceiling: 60000 + 15000
    expect(req.leaseToken).toMatch(/^lease_/);
  });

  it('respects the per-subscription cap: 3 pending on one sub, perSubscriptionConcurrency=2 → third waits', async () => {
    mode = 'ok';
    const storage = new MemoryStorage();
    const sub = makeSubscription({ url: hookUrl() });
    await storage.upsertOutboundSubscription(sub);
    for (const [id, idx] of [
      ['dlv_a', 1],
      ['dlv_b', 2],
      ['dlv_c', 3],
    ] as const) {
      const event = makeEvent({
        id: outboundEventId(`run.failed:cap-${idx}:1`),
        runId: `cap-${idx}`,
      });
      await storage.appendOutboundEvent(event);
      await storage.createOutboundDelivery(
        makeDelivery({ id, eventId: event.id, subscriptionId: sub.id, createdAt: NOW }),
      );
    }
    const worker = createOutboundWorker({
      storage,
      now: () => NOW,
      concurrency: 8,
      perSubscriptionConcurrency: 2,
    });
    await worker.tickOnce(NOW);
    const statuses = (await storage.listOutboundDeliveries({ limit: 200 })).items.map((d) => d.status).sort();
    expect(statuses).toEqual(['delivered', 'delivered', 'pending']);
  });

  it('enabled=false: tickOnce/start/nudge do nothing (no claim, no HTTP)', async () => {
    mode = 'ok';
    received.length = 0;
    const storage = new MemoryStorage();
    await seed(storage);
    const worker = createOutboundWorker({ storage, enabled: false, now: () => NOW });
    expect(worker.enabled).toBe(false);
    await worker.tickOnce(NOW);
    worker.nudge();
    worker.start();
    worker.stop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toHaveLength(0);
    const delivery = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(delivery.status).toBe('pending');
    expect(delivery.attempts).toBe(0);
  });

  it('start ticks on the interval and nudge wakes the worker; stop clears the timer', async () => {
    mode = 'ok';
    received.length = 0;
    const storage = new MemoryStorage();
    await seed(storage);
    const worker = createOutboundWorker({ storage, now: () => NOW, tickIntervalMs: 10 });
    worker.start();
    await vi.waitFor(async () => {
      expect((await storage.getOutboundDelivery('dlv_1'))!.status).toBe('delivered');
    });
    worker.stop();

    // nudge wakes a worker whose interval is far away
    received.length = 0;
    const storage2 = new MemoryStorage();
    await seed(storage2);
    const worker2 = createOutboundWorker({ storage: storage2, now: () => NOW, tickIntervalMs: 3_600_000 });
    worker2.start();
    await worker2.tickOnce(NOW); // drain the immediate tick (the row may already be delivered)
    const pendingDelivery = makeDelivery({
      id: 'dlv_2',
      eventId: outboundEventId('run.failed:run-2:1'),
      subscriptionId: 'sub-1',
      nextAttemptAt: NOW,
    });
    await storage2.appendOutboundEvent(makeEvent({ id: pendingDelivery.eventId, runId: 'run-2' }));
    await storage2.createOutboundDelivery(pendingDelivery);
    worker2.nudge();
    await vi.waitFor(async () => {
      expect((await storage2.getOutboundDelivery('dlv_2'))!.status).toBe('delivered');
    });
    worker2.stop();

    const before = received.length;
    await storage2.createOutboundDelivery(
      makeDelivery({
        id: 'dlv_3',
        eventId: outboundEventId('run.failed:run-3:1'),
        subscriptionId: 'sub-1',
        nextAttemptAt: NOW,
      }),
    );
    await storage2.appendOutboundEvent(makeEvent({ id: outboundEventId('run.failed:run-3:1'), runId: 'run-3' }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(received.length).toBe(before); // stopped: no more ticks
    expect((await storage2.getOutboundDelivery('dlv_3'))!.status).toBe('pending');
  });
});
