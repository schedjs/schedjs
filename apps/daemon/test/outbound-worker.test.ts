import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDaemon } from '../src/daemon.js';
import { outboundEventId } from '@schedjs/core';
import type { OutboundSubscriptionRecord, RunOutcome, Runner } from '@schedjs/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/tasks.json', import.meta.url));
const NOW = new Date('2026-08-16T12:00:00Z');
const HOUR = 3600 * 1000;

function makeRunner(): Runner {
  return {
    async run(): Promise<RunOutcome> {
      return { status: 'succeeded' };
    },
  };
}

function makeSubscription(url: string, over: Partial<OutboundSubscriptionRecord> = {}): OutboundSubscriptionRecord {
  return {
    id: 'sub-1',
    url,
    secret: `whsec_${Buffer.alloc(32, 9).toString('base64')}`,
    previousSecret: null,
    previousSecretExpiresAt: null,
    types: ['run.started', 'run.succeeded', 'run.failed'],
    taskNames: null,
    externalIds: null,
    headers: null,
    allowPrivate: true,
    timeoutMs: 5000,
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

function verify(secret: string, id: string, ts: number, body: string): string {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  return createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
}

describe('daemon outbound layer wiring (task:6073)', () => {
  let server: Server;
  let port: number;
  let requests: Array<{ headers: IncomingMessage['headers']; body: string }> = [];

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        requests.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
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

  it('emitter → fanout → nudge → worker: a schedule run delivers to a localhost subscription', async () => {
    requests = [];
    const url = `http://127.0.0.1:${port}/hook`;
    const sub = makeSubscription(url);
    const daemon = createDaemon({
      tasksPath: FIXTURE,
      dbPath: ':memory:',
      runners: { test: makeRunner() },
      now: () => NOW,
      outbound: { enabled: true, concurrency: 8, perSubscriptionConcurrency: 2 },
    });
    await daemon.storage.upsertOutboundSubscription(sub);
    await daemon.start();

    await daemon.engine.runOnce(new Date('2026-08-16T12:02:00Z'));

    await vi.waitFor(async () => {
      const deliveries = (await daemon.storage.listOutboundDeliveries({ limit: 50 })).items;
      expect(deliveries.length).toBeGreaterThanOrEqual(1);
      expect(deliveries.every((d) => d.status === 'delivered')).toBe(true);
    });

    const events = (await daemon.storage.listOutboundEvents({ limit: 50 })).items;
    expect(events.map((e) => e.type).sort()).toEqual(['run.started', 'run.succeeded']);
    expect(requests).toHaveLength(2);
    const succeededEvent = events.find((e) => e.type === 'run.succeeded')!;
    const req = requests.find((r) => r.headers['webhook-id'] === succeededEvent.id)!;
    expect(req).toBeDefined();
    expect(req.body).toBe(JSON.stringify(succeededEvent.payload));
    const ts = Number(req.headers['webhook-timestamp']);
    expect(Number.isFinite(ts)).toBe(true);
    expect(String(req.headers['webhook-signature'])).toBe(
      `v1,${verify(sub.secret, succeededEvent.id, ts, req.body)}`,
    );
    expect(String(req.headers['user-agent'])).toMatch(/^sched\//);

    // fanout closed the events and stamped lastDeliveredAt
    expect(events.every((e) => e.fanoutDone)).toBe(true);
    expect((await daemon.storage.getOutboundSubscription('sub-1'))!.lastDeliveredAt).not.toBeNull();

    daemon.stop();
  });

  it('start() runs the reconcile backstop: a pre-existing run without events is backfilled', async () => {
    requests = [];
    const url = `http://127.0.0.1:${port}/reconcile`;
    const sub = makeSubscription(url);
    const daemon = createDaemon({
      tasksPath: FIXTURE,
      dbPath: ':memory:',
      runners: { test: makeRunner() },
      now: () => NOW,
      outbound: { enabled: true },
    });
    await daemon.storage.upsertOutboundSubscription(sub);
    // a terminal run finished 10 minutes ago with no outbound events (crash simulation)
    await daemon.storage.createRun({
      id: 'run-pre',
      taskName: 'every-minute',
      runner: 'test',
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
      scheduleId: 'every-minute',
      temporary: false,
      retryOf: null,
      startedAt: new Date(NOW.getTime() - 10 * 60_000),
      finishedAt: new Date(NOW.getTime() - 9 * 60_000),
    });
    await daemon.start();

    await vi.waitFor(async () => {
      const events = (await daemon.storage.listOutboundEvents({ limit: 50 })).items;
      expect(events.map((e) => e.type).sort()).toEqual(['run.started', 'run.succeeded']);
    });
    const events = (await daemon.storage.listOutboundEvents({ limit: 50 })).items;
    expect(events.find((e) => e.type === 'run.succeeded')!.id).toBe(outboundEventId('run.succeeded:run-pre:1'));

    // the reconciled events are fanned out and delivered
    await vi.waitFor(async () => {
      const deliveries = (await daemon.storage.listOutboundDeliveries({ limit: 50 })).items;
      expect(deliveries).toHaveLength(2);
      expect(deliveries.every((d) => d.status === 'delivered')).toBe(true);
    });

    daemon.stop();
  });

  it('outbound.enabled=false: no events, no fanout, no worker POST', async () => {
    requests = [];
    const daemon = createDaemon({
      tasksPath: FIXTURE,
      dbPath: ':memory:',
      runners: { test: makeRunner() },
      now: () => NOW,
      outbound: { enabled: false },
    });
    await daemon.storage.upsertOutboundSubscription(makeSubscription(`http://127.0.0.1:${port}/off`));
    await daemon.start();
    await daemon.engine.runOnce(new Date('2026-08-16T12:02:00Z'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await daemon.storage.listOutboundEvents({ limit: 50 })).items).toEqual([]);
    expect(requests).toHaveLength(0);
    daemon.stop();
  });

  it('stop() stops the worker loop', async () => {
    requests = [];
    const url = `http://127.0.0.1:${port}/after-stop`;
    const sub = makeSubscription(url);
    const daemon = createDaemon({
      tasksPath: FIXTURE,
      dbPath: ':memory:',
      runners: { test: makeRunner() },
      now: () => NOW,
      outbound: { enabled: true },
    });
    await daemon.storage.upsertOutboundSubscription(sub);
    const event = {
      id: outboundEventId('run.failed:post-stop:1'),
      type: 'run.failed',
      contractVersion: 1,
      occurredAt: NOW,
      taskName: 'every-minute',
      scheduleId: null,
      externalId: null,
      runId: 'post-stop',
      payload: { version: 1, event: 'run.failed', type: 'run.failed', timestamp: NOW.toISOString() },
      fanoutDone: true,
      fanoutAttempts: 1,
      createdAt: NOW,
    };
    await daemon.storage.appendOutboundEvent(event);
    // not due at start (immediate tick finds nothing), due 500 ms later — after stop
    await daemon.storage.createOutboundDelivery({
      id: 'dlv_post_stop',
      eventId: event.id,
      subscriptionId: sub.id,
      status: 'pending',
      reason: null,
      attempts: 0,
      attemptLogSeq: 0,
      nextAttemptAt: new Date(NOW.getTime() + 500),
      leaseToken: null,
      leaseUntil: null,
      lastStatusCode: null,
      lastError: null,
      attemptLog: [],
      createdAt: NOW,
      resubmittedAt: null,
      resubmitCount: 0,
      finishedAt: null,
    });
    await daemon.start();
    await daemon.stop();
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(requests).toHaveLength(0);
  }, 10_000);
});
