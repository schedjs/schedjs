/**
 * Acceptance e2e (task:6086, requirements:272 AC2, canon §23 C17):
 * the whole outgoing-webhooks contour against a live fake receiver —
 * admin API subscription → run.failed event → signed Standard Webhooks
 * delivery (verified with the reference test vector secret) → 500 → retry
 * ladder → 410 → gone + pending cancelled + subscription.disabled event →
 * resubmit/discard via API → retention prune.
 *
 * Second scenario (alerts parity): incoming webhook POST (signed, generic
 * provider) → ingestion → derived slot run → run.failed → the file-managed
 * `alerts` preset subscription delivers the flat alerts payload with the
 * Standard Webhooks signature plus the legacy X-Sched-Signature-256 header.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDaemon } from '../src/daemon.js';
import { outboundEventId } from '@schedjs/core';
import { makeWebhook } from '@schedjs/core/storage-contract';
import type {
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
  RunOutcome,
  Runner,
} from '@schedjs/core';

const DAY = 24 * 3600 * 1000;
/** Standard Webhooks reference-vector secret (docs snippet test vector — 24-byte key, not a valid sched subscription secret). */
const REF_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
/** A valid 32-byte whsec_ key for the runtime subscription (validateOutboundSecret). */
const SUB_SECRET = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
const ALERT_SECRET = 'legacy-alert-secret';
const INGEST_SECRET = 'incoming-hook-secret';

const failingRunner: Runner = {
  async run(): Promise<RunOutcome> {
    return { status: 'failed', error: 'boom' };
  },
};

interface Received {
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
}

function signStandard(secret: string, id: string, ts: number, body: string): string {
  const key = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice('whsec_'.length), 'base64')
    : Buffer.from(secret, 'utf8');
  return `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}`;
}

/** Independent receiver-side verifier (the docs snippet shape). */
function verifyStandard(secret: string, headers: IncomingMessage['headers'], body: string): boolean {
  const id = headers['webhook-id'];
  const ts = Number(headers['webhook-timestamp']);
  if (typeof id !== 'string' || !Number.isFinite(ts)) return false;
  const key = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice('whsec_'.length), 'base64')
    : Buffer.from(secret, 'utf8');
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
  return String(headers['webhook-signature'] ?? '')
    .split(' ')
    .some((part) => part === `v1,${expected}`);
}

function makeEvent(id: string, occurredAt: Date, over: Partial<OutboundEventRecord> = {}): OutboundEventRecord {
  return {
    id,
    type: 'run.failed',
    contractVersion: 1,
    occurredAt,
    taskName: 'e2e-task',
    scheduleId: null,
    externalId: null,
    runId: 'run-seed',
    payload: { version: 1, event: 'run.failed', type: 'run.failed', timestamp: occurredAt.toISOString() },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: occurredAt,
    ...over,
  };
}

function makeDelivery(
  id: string,
  eventId: string,
  subscriptionId: string,
  over: Partial<OutboundDeliveryRecord> = {},
): OutboundDeliveryRecord {
  return {
    id,
    eventId,
    subscriptionId,
    status: 'delivered',
    reason: null,
    attempts: 1,
    attemptLogSeq: 1,
    nextAttemptAt: new Date('2026-08-16T12:00:00Z'),
    leaseToken: null,
    leaseUntil: null,
    lastStatusCode: 200,
    lastError: null,
    attemptLog: [],
    createdAt: new Date('2026-08-16T12:00:00Z'),
    resubmittedAt: null,
    resubmitCount: 0,
    finishedAt: new Date('2026-08-16T12:00:00Z'),
    ...over,
  };
}

/** A paused+disabled subscription for seeded fixtures: the dispatcher never claims its rows. */
function makeQuietSubscription(id: string): OutboundSubscriptionRecord {
  const at = new Date('2026-08-16T09:00:00Z');
  return {
    id,
    url: 'https://quiet.example.test/hook',
    secret: SUB_SECRET,
    previousSecret: null,
    previousSecretExpiresAt: null,
    types: ['run.failed'],
    taskNames: null,
    externalIds: null,
    headers: null,
    allowPrivate: true,
    timeoutMs: 5000,
    paused: true,
    disabled: true,
    disabledBy: 'operator',
    disabledAt: at,
    enabledAt: at,
    lastDeliveredAt: null,
    preset: null,
    presetConfig: null,
    fileManaged: false,
    dedupKey: null,
    createdAt: at,
    updatedAt: at,
  };
}

describe('outgoing webhooks acceptance e2e (task:6086, requirements:272 AC2)', () => {
  const closers: Array<() => Promise<void>> = [];
  const dirs: string[] = [];

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tasksFile(): string {
    const dir = mkdtempSync(join(tmpdir(), 'sched-e2e-'));
    dirs.push(dir);
    // No schedules: runs are triggered explicitly (manual trigger / webhook slot)
    const path = join(dir, 'tasks.json');
    writeFileSync(
      path,
      JSON.stringify({ tasks: [{ name: 'e2e-task', runner: 'test', config: { url: 'http://worker:3000/e2e' } }] }),
    );
    return path;
  }

  async function startReceiver() {
    const requests: Received[] = [];
    const responders = new Map<string, (req: Received, n: number) => number>();
    const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const received: Received = {
          path: (req.url ?? '/').split('?')[0]!,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        requests.push(received);
        const n = requests.filter((r) => r.path === received.path).length;
        const status = responders.get(received.path)?.(received, n) ?? 200;
        res.writeHead(status, { 'content-type': 'text/plain' });
        res.end(status === 200 ? 'ok' : 'nope');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    closers.push(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as AddressInfo).port;
    return { base: `http://127.0.0.1:${port}`, requests, responders };
  }

  const api = (base: string, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  it(
    'API subscription → signed run.failed → 500 retry ladder (5s → 5m) → 410 gone → resubmit/discard → retention',
    { timeout: 90_000 },
    async () => {
      // real-wall-clock base: the daemon's admin API stamps runtime rows with its own clock,
      // the test clock is then moved past that instant so events fan out to the new subscription
      let clock = new Date();
      // the receiver-side verifier is pinned to the Standard Webhooks reference vector
      expect(signStandard(REF_SECRET, 'msg_p5jXN8AQM9LWM0D4loKWxJek', 1614265330, '{"test": 2432232314}')).toBe(
        'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
      );
      const receiver = await startReceiver();
      // deterministic per-event answers: the first event's attempts answer 500 (retry ladder),
      // any later event answers 410 (gone); the responder is switched to 200 after re-enable
      const seenByEvent = new Map<string, number>();
      let firstEventId = '';
      receiver.responders.set('/gone', (req) => {
        const id = String(req.headers['webhook-id'] ?? '');
        const n = (seenByEvent.get(id) ?? 0) + 1;
        seenByEvent.set(id, n);
        if (firstEventId !== '' && id !== firstEventId) return 410;
        return 500;
      });

      const daemon = createDaemon({
        tasksPath: tasksFile(),
        dbPath: ':memory:',
        runners: { test: failingRunner },
        now: () => clock,
        env: {},
        admin: { port: 0, host: '127.0.0.1', mode: 'none' },
        outbound: { enabled: true, concurrency: 8, perSubscriptionConcurrency: 2 },
      });
      closers.push(() => daemon.stop());
      await daemon.start();
      const adminPort = (daemon.getAdminServer()!.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${adminPort}/api`;

      // 1. subscription via admin API
      const created = await api(base, 'POST', '/outbound/subscriptions', {
        url: `${receiver.base}/gone`,
        types: ['run.failed'],
        allowPrivate: true,
        secret: SUB_SECRET,
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as { subscription: OutboundSubscriptionRecord; secret: string };
      expect(createdBody.secret).toBe(SUB_SECRET);
      const subId = createdBody.subscription.id;
      clock = new Date(Date.now() + 1000);

      // 2. a failing run → run.failed event → signed delivery
      const run1 = await daemon.engine.triggerTask('e2e-task', undefined, clock);
      expect(run1?.status).toBe('failed');
      await vi.waitFor(
        async () => {
          expect(receiver.requests).toHaveLength(1);
          const list = await daemon.storage.listOutboundDeliveries({ subscriptionId: subId, limit: 10 });
          expect(list.items).toHaveLength(1);
          expect(list.items[0]!.status).toBe('pending');
          expect(list.items[0]!.attempts).toBe(1);
        },
        { timeout: 15_000, interval: 100 },
      );

      // receiver attempt 1: 500 → signature verified with the subscription secret
      const first = receiver.requests[0]!;
      const events = (await daemon.storage.listOutboundEvents({ type: 'run.failed', limit: 10 })).items;
      const runFailed1 = events.find((e) => e.runId === run1!.id)!;
      expect(runFailed1).toBeDefined();
      firstEventId = runFailed1.id;
      expect(first.headers['webhook-id']).toBe(runFailed1.id);
      expect(Number(first.headers['webhook-timestamp'])).toBe(Math.floor(clock.getTime() / 1000));
      expect(String(first.headers['webhook-signature'])).toBe(
        signStandard(SUB_SECRET, runFailed1.id, Number(first.headers['webhook-timestamp']), first.body),
      );
      expect(verifyStandard(SUB_SECRET, first.headers, first.body)).toBe(true);
      expect(String(first.headers['user-agent'])).toMatch(/^sched\//);
      expect(first.body).toBe(JSON.stringify(runFailed1.payload));
      const payload = JSON.parse(first.body) as Record<string, any>;
      expect(payload).toMatchObject({
        version: 1,
        event: 'run.failed',
        type: 'run.failed',
        task: { name: 'e2e-task' },
        run: { status: 'failed', error: 'boom' },
      });

      // 500 → pending retry on the ladder: first rung 5 s ±10 %
      const pendingId = (await daemon.storage.listOutboundDeliveries({ subscriptionId: subId, limit: 10 })).items[0]!
        .id;
      const pending = (await daemon.storage.getOutboundDelivery(pendingId))!;
      expect(pending.status).toBe('pending');
      expect(pending.lastStatusCode).toBe(500);
      expect(pending.attemptLog).toHaveLength(1);
      const ladderDelay = pending.nextAttemptAt.getTime() - clock.getTime();
      expect(ladderDelay).toBeGreaterThanOrEqual(4499);
      expect(ladderDelay).toBeLessThanOrEqual(5501);

      // 3. clock past the rung → attempt 2 also answers 500 → the ladder grows to 5 min ±10 %
      clock = new Date(pending.nextAttemptAt.getTime() + 100);
      await vi.waitFor(
        async () => {
          const d = await daemon.storage.getOutboundDelivery(pending.id);
          expect(d!.attempts).toBe(2);
          expect(d!.status).toBe('pending');
        },
        { timeout: 15_000, interval: 100 },
      );
      const retried = (await daemon.storage.getOutboundDelivery(pending.id))!;
      expect(retried.attemptLog).toHaveLength(2);
      expect(retried.lastStatusCode).toBe(500);
      const secondRung = retried.nextAttemptAt.getTime() - clock.getTime();
      expect(secondRung).toBeGreaterThanOrEqual(269_999);
      expect(secondRung).toBeLessThanOrEqual(330_001);
      expect(receiver.requests.filter((r) => r.headers['webhook-id'] === firstEventId)).toHaveLength(2);

      // 4. a second failing run fans out a fresh delivery (due now); its attempt answers 410
      clock = new Date(clock.getTime() + 1000);
      const run2 = await daemon.engine.triggerTask('e2e-task', undefined, clock);
      expect(run2?.status).toBe('failed');
      await vi.waitFor(
        async () => {
          const sub = await daemon.storage.getOutboundSubscription(subId);
          expect(sub!.disabled).toBe(true);
          expect(sub!.disabledBy).toBe('gone');
        },
        { timeout: 15_000, interval: 100 },
      );
      const subAfter410 = (await daemon.storage.getOutboundSubscription(subId))!;
      const listAfter410 = (await daemon.storage.listOutboundDeliveries({ subscriptionId: subId, limit: 10 })).items;
      const dead = listAfter410.find((d) => d.status === 'dead')!;
      expect(dead).toBeDefined();
      expect(dead.id).not.toBe(pending.id);
      expect(dead.attempts).toBe(1);
      expect(dead.lastStatusCode).toBe(410);
      // the retrying delivery (2 attempts, last 500) was cancelled by the 410 disable
      const cancelled = listAfter410.filter((d) => d.status === 'cancelled');
      expect(cancelled).toHaveLength(1);
      expect(cancelled[0]!.id).toBe(pending.id);
      expect(cancelled[0]!.reason).toBe('subscription-disabled');
      expect(cancelled[0]!.attempts).toBe(2);
      expect(cancelled[0]!.lastStatusCode).toBe(500);
      // subscription.disabled emitted exactly once with the canon payload
      const disabledEvents = (
        await daemon.storage.listOutboundEvents({ type: 'subscription.disabled', limit: 10 })
      ).items;
      expect(disabledEvents).toHaveLength(1);
      const disabledEvent = disabledEvents[0]!;
      expect(disabledEvent.id).toBe(
        outboundEventId(`subscription.disabled:${subId}:${subAfter410.disabledAt!.toISOString()}`),
      );
      expect(disabledEvent.payload).toMatchObject({
        version: 1,
        event: 'subscription.disabled',
        type: 'subscription.disabled',
        subscription: { id: subId },
        reason: 'gone',
      });

      // 5. resubmit while disabled → 409 subscription-inactive (API contract)
      const resubmitDisabled = await api(base, 'POST', `/outbound/deliveries/${dead.id}/resubmit`);
      expect(resubmitDisabled.status).toBe(409);
      expect(((await resubmitDisabled.json()) as { error: string }).error).toBe('subscription-inactive');

      // 6. enable the subscription, then resubmit → pending → delivered (receiver now 200)
      receiver.responders.set('/gone', () => 200);
      const enabled = await api(base, 'POST', `/outbound/subscriptions/${subId}/enable`);
      expect(enabled.status).toBe(200);
      const requestsBeforeResubmit = receiver.requests.length;
      const resubmitted = await api(base, 'POST', `/outbound/deliveries/${dead.id}/resubmit`);
      expect(resubmitted.status).toBe(200);
      const resubmittedBody = (await resubmitted.json()) as { delivery: OutboundDeliveryRecord };
      // the response proves the requeue stamp; the live dispatcher may already be delivering it
      expect(resubmittedBody.delivery.resubmittedAt).not.toBeNull();
      await vi.waitFor(
        async () => {
          const d = await daemon.storage.getOutboundDelivery(dead.id);
          expect(d!.status).toBe('delivered');
          expect(d!.resubmitCount).toBe(1);
        },
        { timeout: 15_000, interval: 100 },
      );
      // the resubmit sent exactly one more signed request, under the same webhook-id (no duplicates)
      expect(receiver.requests).toHaveLength(requestsBeforeResubmit + 1);
      const redelivered = receiver.requests.at(-1)!;
      expect(redelivered.headers['webhook-id']).toBe(dead.eventId);
      expect(verifyStandard(SUB_SECRET, redelivered.headers, redelivered.body)).toBe(true);
      // and the wire body is the original event payload
      const deadEvent = (await daemon.storage.getOutboundEvent(dead.eventId))!;
      expect(redelivered.body).toBe(JSON.stringify(deadEvent.payload));

      // fixture subscription: paused+disabled, so the live dispatcher never claims its rows
      const quiet = makeQuietSubscription('sub_quiet_fixtures');
      await daemon.storage.upsertOutboundSubscription(quiet);

      // 7. discard: a dead delivery goes terminal discarded via the API
      const discardEvent = makeEvent('evt_e2e_discard_seed', clock);
      await daemon.storage.appendOutboundEvent(discardEvent);
      await daemon.storage.createOutboundDelivery(
        makeDelivery('dlv_e2e_discard_seed', discardEvent.id, quiet.id, {
          status: 'dead',
          attempts: 10,
          lastStatusCode: 500,
          nextAttemptAt: clock,
          finishedAt: clock,
          createdAt: clock,
        }),
      );
      const discarded = await api(base, 'POST', '/outbound/deliveries/dlv_e2e_discard_seed/discard');
      expect(discarded.status).toBe(200);
      expect(((await discarded.json()) as { delivery: OutboundDeliveryRecord }).delivery.status).toBe('discarded');

      // 8. retention: 30-day pass prunes old terminal rows + their completed events,
      //    keeps dead and pending rows and their events
      const old = new Date(clock.getTime() - 40 * DAY);
      const oldDeliveredEvent = makeEvent('evt_e2e_old_delivered', old, { createdAt: old, occurredAt: old });
      await daemon.storage.appendOutboundEvent(oldDeliveredEvent);
      await daemon.storage.createOutboundDelivery(
        makeDelivery('dlv_e2e_old_delivered', oldDeliveredEvent.id, quiet.id, {
          status: 'delivered',
          nextAttemptAt: old,
          finishedAt: old,
          createdAt: old,
        }),
      );
      const oldDeadEvent = makeEvent('evt_e2e_old_dead', old, { createdAt: old, occurredAt: old });
      await daemon.storage.appendOutboundEvent(oldDeadEvent);
      await daemon.storage.createOutboundDelivery(
        makeDelivery('dlv_e2e_old_dead', oldDeadEvent.id, quiet.id, {
          status: 'dead',
          attempts: 10,
          nextAttemptAt: old,
          finishedAt: old,
          createdAt: old,
        }),
      );
      const oldPendingEvent = makeEvent('evt_e2e_old_pending', old, { createdAt: old, occurredAt: old });
      await daemon.storage.appendOutboundEvent(oldPendingEvent);
      await daemon.storage.createOutboundDelivery(
        makeDelivery('dlv_e2e_old_pending', oldPendingEvent.id, quiet.id, {
          status: 'pending',
          attempts: 0,
          nextAttemptAt: old,
          finishedAt: null,
          createdAt: old,
        }),
      );

      await daemon.engine.runRetentionOnce(clock);

      expect(await daemon.storage.getOutboundDelivery('dlv_e2e_old_delivered')).toBeNull();
      expect(await daemon.storage.getOutboundEvent(oldDeliveredEvent.id)).toBeNull();
      expect(await daemon.storage.getOutboundDelivery('dlv_e2e_old_dead')).not.toBeNull();
      expect(await daemon.storage.getOutboundEvent(oldDeadEvent.id)).not.toBeNull();
      expect(await daemon.storage.getOutboundDelivery('dlv_e2e_old_pending')).not.toBeNull();
      expect(await daemon.storage.getOutboundEvent(oldPendingEvent.id)).not.toBeNull();
    },
  );

  it(
    'incoming webhook → alerts preset parity: flat payload, Standard Webhooks + legacy header',
    { timeout: 60_000 },
    async () => {
      const clock = new Date('2026-08-16T12:00:00Z');
      const receiver = await startReceiver();

      const daemon = createDaemon({
        tasksPath: tasksFile(),
        dbPath: ':memory:',
        runners: { test: failingRunner },
        now: () => clock,
        env: {},
        admin: { port: 0, host: '127.0.0.1', mode: 'none' },
        alerts: { on: ['failed'], webhook: { url: `${receiver.base}/alerts`, secret: ALERT_SECRET, timeoutMs: 5000 } },
        ingress: { port: 0, host: '127.0.0.1' },
        outbound: { enabled: true },
      });
      closers.push(() => daemon.stop());
      await daemon.start();

      // the alerts block became the file-managed root preset subscription
      const presets = (await daemon.storage.listOutboundSubscriptions()).filter((s) => s.preset === 'alerts');
      expect(presets.map((s) => s.id)).toEqual(['alerts']);
      expect(presets[0]!.fileManaged).toBe(true);
      expect(presets[0]!.taskNames).toBeNull();

      // an incoming webhook (generic provider, legacy sha256 signature)
      await daemon.storage.createWebhook(
        makeWebhook({
          id: 'wh_in',
          taskName: 'e2e-task',
          provider: 'generic',
          secret: INGEST_SECRET,
          template: { repo: '$.repository.name' },
          filter: null,
        }),
      );
      const ingressPort = (daemon.getIngressServer()!.address() as AddressInfo).port;
      const hookBody = JSON.stringify({ repository: { name: 'sched' } });
      const hookSign = `sha256=${createHmac('sha256', INGEST_SECRET).update(hookBody).digest('hex')}`;
      const accepted = await fetch(`http://127.0.0.1:${ingressPort}/hooks/wh_in`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-sched-signature-256': hookSign,
          'x-sched-delivery-id': 'e2e-delivery-1',
        },
        body: hookBody,
      });
      expect(accepted.status).toBe(202);

      // the derived slot is due now → run fails → run.failed → alerts preset delivery
      await daemon.engine.runOnce(clock);

      await vi.waitFor(
        async () => {
          const alertsRequests = receiver.requests.filter((r) => r.path === '/alerts');
          expect(alertsRequests).toHaveLength(1);
          const delivery = (
            await daemon.storage.listOutboundDeliveries({ subscriptionId: 'alerts', limit: 10 })
          ).items.find((d) => d.eventId === alertsRequests[0]!.headers['webhook-id']);
          expect(delivery?.status).toBe('delivered');
        },
        { timeout: 15_000, interval: 100 },
      );
      const req = receiver.requests.find((r) => r.path === '/alerts')!;
      const alertsDelivery = (
        await daemon.storage.listOutboundDeliveries({ subscriptionId: 'alerts', limit: 10 })
      ).items.find((d) => d.eventId === req.headers['webhook-id'])!;
      expect(alertsDelivery.subscriptionId).toBe('alerts');
      expect(alertsDelivery.eventId).toBe(req.headers['webhook-id']);

      // Standard Webhooks signature (legacy secret = raw utf8 key) + legacy header
      expect(verifyStandard(ALERT_SECRET, req.headers, req.body)).toBe(true);
      expect(req.headers['webhook-signature']).toBe(
        signStandard(
          ALERT_SECRET,
          String(req.headers['webhook-id']),
          Number(req.headers['webhook-timestamp']),
          req.body,
        ),
      );
      expect(req.headers['x-sched-signature-256']).toBe(
        `sha256=${createHmac('sha256', ALERT_SECRET).update(req.body).digest('hex')}`,
      );
      expect(String(req.headers['user-agent'])).toMatch(/^sched\//);

      // flat alerts payload, parity with the legacy alerts shape plus type/timestamp
      const payload = JSON.parse(req.body) as Record<string, any>;
      expect(payload).toMatchObject({
        version: 1,
        event: 'run.failed',
        type: 'run.failed',
        task: { name: 'e2e-task' },
        run: { status: 'failed', error: 'boom' },
        consecutiveFailures: 1,
      });
      expect(typeof payload.timestamp).toBe('string');
      expect(payload.timestamp).toBe(new Date(clock).toISOString());
      const storedFailed = (await daemon.storage.listOutboundEvents({ type: 'run.failed', limit: 10 })).items.find(
        (e) => e.runId === payload.run.id,
      )!;
      expect(storedFailed).toBeDefined();
      expect(req.headers['webhook-id']).toBe(storedFailed.id);
    },
  );
});
