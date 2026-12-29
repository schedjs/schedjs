import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createAdminApi } from '../src/admin-api.js';
import { sha256Hex } from '../src/access/index.js';
import { makeApiKey } from '@schedjs/core/storage-contract';
import type {
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
} from '@schedjs/core';
import { outboundEventId } from '@schedjs/core';
import { MemoryStorage } from '../../../packages/core/test/helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const SECRET = `whsec_${Buffer.alloc(32, 4).toString('base64')}`;

const servers: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function startApi(storage: MemoryStorage, opts: { auth?: Record<string, unknown> } = {}) {
  const api = createAdminApi({
    engine: { triggerTask: async () => null, retryRun: async () => null, cancelRun: async () => null } as never,
    storage: storage as never,
    now: () => NOW,
    auth: (opts.auth ?? { mode: 'none' }) as never,
  });
  const port = await api.listen(0);
  const s = { base: `http://127.0.0.1:${port}`, close: () => api.close() };
  servers.push(s);
  return s;
}

async function call(
  base: string,
  method: string,
  path: string,
  extra: { body?: unknown; bearer?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (extra.body !== undefined) headers['content-type'] = 'application/json';
  if (extra.bearer !== undefined) headers.authorization = `Bearer ${extra.bearer}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(extra.body !== undefined ? { body: JSON.stringify(extra.body) } : {}),
  });
  const text = await res.text();
  let body: Record<string, any> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, any>) : {};
  } catch {
    body = {};
  }
  return { status: res.status, text, body };
}

function makeSub(over: Partial<OutboundSubscriptionRecord> = {}): OutboundSubscriptionRecord {
  return {
    id: 'sub_1',
    url: 'https://example.test/hook',
    secret: SECRET,
    previousSecret: null,
    previousSecretExpiresAt: null,
    types: ['run.failed'],
    taskNames: null,
    externalIds: null,
    headers: { 'X-Custom': 'value' },
    allowPrivate: false,
    timeoutMs: null,
    paused: false,
    disabled: false,
    disabledBy: null,
    disabledAt: null,
    enabledAt: NOW,
    lastDeliveredAt: null,
    preset: null,
    presetConfig: null,
    fileManaged: false,
    dedupKey: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function makeEvent(n: number, over: Partial<OutboundEventRecord> = {}): OutboundEventRecord {
  return {
    id: outboundEventId(`run.failed:run-${n}:1`),
    type: 'run.failed',
    contractVersion: 1,
    occurredAt: new Date(NOW.getTime() + n * 1000),
    taskName: 'task-a',
    scheduleId: null,
    externalId: null,
    runId: `run-${n}`,
    payload: { version: 1, event: 'run.failed', type: 'run.failed', n },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: NOW,
    ...over,
  };
}

function makeDelivery(id: string, eventId: string, over: Partial<OutboundDeliveryRecord> = {}): OutboundDeliveryRecord {
  return {
    id,
    eventId,
    subscriptionId: 'sub_1',
    status: 'pending',
    reason: null,
    attempts: 0,
    attemptLogSeq: 0,
    nextAttemptAt: NOW,
    leaseToken: 'lease-secret',
    leaseUntil: new Date(NOW.getTime() + 60000),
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

describe('admin api — outbound subscriptions (C13, task:6080)', () => {
  it('POST creates a runtime subscription: 201 {subscription, secret}, plaintext only once', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);
    const res = await call(base, 'POST', '/outbound/subscriptions', {
      body: {
        url: 'https://example.test/hook',
        types: ['run.failed', 'run.succeeded'],
        taskNames: ['task-*'],
        headers: { 'X-Custom': 'v' },
        timeoutMs: 5000,
        paused: false,
      },
    });
    expect(res.status).toBe(201);
    const sub = res.body.subscription as Record<string, any>;
    expect(sub.id).toMatch(/^sub_[0-9a-f-]{36}$/);
    expect(sub.fileManaged).toBe(false);
    expect(sub.dedupKey).toBeNull();
    expect(sub.preset).toBeNull();
    expect(sub.headers).toEqual(['X-Custom']);
    expect(sub.hasSecret).toBe(true);
    expect(sub.previousSecretExpiresAt).toBeNull();
    expect(sub.taskNames).toEqual(['task-*']);
    expect(sub.timeoutMs).toBe(5000);
    expect(sub.enabledAt).toBe(NOW.toISOString());
    expect(sub.lastDeliveredAt).toBeNull();
    expect('secret' in sub).toBe(false);
    expect('previousSecret' in sub).toBe(false);
    expect('presetConfig' in sub).toBe(false);
    expect(res.body.secret).toMatch(/^whsec_[A-Za-z0-9+/]+=*$/);
    expect(Buffer.from(String(res.body.secret).slice(6), 'base64')).toHaveLength(32);
    // exact view keys
    expect(Object.keys(sub).sort()).toEqual(
      [
        'id', 'url', 'types', 'taskNames', 'externalIds', 'headers', 'allowPrivate', 'timeoutMs',
        'paused', 'disabled', 'disabledBy', 'disabledAt', 'enabledAt', 'lastDeliveredAt', 'preset',
        'fileManaged', 'dedupKey', 'hasSecret', 'previousSecretExpiresAt', 'createdAt', 'updatedAt',
      ].sort(),
    );
    const stored = (await storage.getOutboundSubscription(sub.id as string))!;
    expect(stored.fileManaged).toBe(false);
    expect(stored.secret).toBe(res.body.secret);
    expect(stored.enabledAt).toEqual(NOW);
  });

  it('POST accepts a caller-provided legacy secret as-is and returns it once', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);
    const res = await call(base, 'POST', '/outbound/subscriptions', {
      body: { url: 'https://example.test/hook', types: ['run.failed'], secret: 'legacy-secret' },
    });
    expect(res.status).toBe(201);
    expect(res.body.secret).toBe('legacy-secret');
    expect(res.body.subscription.hasSecret).toBe(true);
  });

  it('POST validation maps canon codes: 422 invalid-* / 400 bad-request', async () => {
    const storage = new MemoryStorage();
    const { base } = await startApi(storage);
    const bad = async (body: Record<string, unknown>) =>
      await call(base, 'POST', '/outbound/subscriptions', { body });
    expect((await bad({ url: 'http://127.0.0.1/h', types: ['run.failed'] })).body.error).toBe('invalid-url');
    expect((await bad({ url: 'https://a.test/h', types: ['run.failed'], timeoutMs: 500 })).body.error).toBe(
      'invalid-timeout',
    );
    expect((await bad({ url: 'https://a.test/h', types: [] })).body.error).toBe('invalid-type');
    expect((await bad({ url: 'https://a.test/h', types: ['run.nope'] })).body.error).toBe('invalid-type');
    expect((await bad({ url: 'https://a.test/h', types: ['run.failed'], taskNames: ['bad glob'] })).body.error).toBe(
      'invalid-glob',
    );
    expect(
      (await bad({ url: 'https://a.test/h', types: ['run.failed'], headers: { Host: 'evil' } })).body.error,
    ).toBe('invalid-header');
    expect(
      (await bad({ url: 'https://a.test/h', types: ['run.failed'], secret: 'whsec_short' })).body.error,
    ).toBe('invalid-secret');
    const unknown = await bad({ url: 'https://a.test/h', types: ['run.failed'], dedupKey: 'nope' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('bad-request');
    // strict booleans in POST (same as PATCH): no silent coercion
    for (const name of ['paused', 'allowPrivate']) {
      const res = await bad({ url: 'https://a.test/h', types: ['run.failed'], [name]: 'yes' });
      expect(res.status, name).toBe(400);
      expect(res.body.error, name).toBe('bad-request');
    }
    // missing types is a 422 invalid-type, never a 500 from the array spread
    const missingTypes = await bad({ url: 'https://a.test/h' });
    expect(missingTypes.status).toBe(422);
    expect(missingTypes.body.error).toBe('invalid-type');
    // PUT is not a route (default-deny 404) — PATCH is the only edit verb
    const put = await call(base, 'PUT', '/outbound/subscriptions/sub_x', { body: { paused: true } });
    expect(put.status).toBe(404);
  });

  it('GET list/:id are sanitized; unknown id → 404 not-found; invalid id → 422 invalid-id', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(
      makeSub({ previousSecret: 'old', previousSecretExpiresAt: new Date(NOW.getTime() + 1000), presetConfig: { on: ['failed'] } }),
    );
    const { base } = await startApi(storage);
    const list = await call(base, 'GET', '/outbound/subscriptions');
    expect(list.status).toBe(200);
    expect(list.text).not.toContain(SECRET);
    expect(list.text).not.toContain('old');
    expect(list.text).not.toContain('presetConfig');
    const subs = list.body.subscriptions as Array<Record<string, any>>;
    expect(subs).toHaveLength(1);
    expect(subs[0]!.hasSecret).toBe(true);
    expect(subs[0]!.headers).toEqual(['X-Custom']);
    expect(subs[0]!.previousSecretExpiresAt).toBe(new Date(NOW.getTime() + 1000).toISOString());

    const one = await call(base, 'GET', '/outbound/subscriptions/sub_1');
    expect(one.status).toBe(200);
    expect(one.body.subscription.id).toBe('sub_1');
    expect((await call(base, 'GET', '/outbound/subscriptions/nope')).body.error).toBe('not-found');
    const badId = await call(base, 'GET', '/outbound/subscriptions/bad%20id');
    expect(badId.status).toBe(422);
    expect(badId.body.error).toBe('invalid-id');
  });

  it('PATCH merges fields, validates fully, rejects immutable/unknown and fileManaged → 409', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSub());
    await storage.upsertOutboundSubscription(
      makeSub({ id: 'sub_file', dedupKey: 'k', fileManaged: true, preset: 'alerts' }),
    );
    const { base } = await startApi(storage);
    const ok = await call(base, 'PATCH', '/outbound/subscriptions/sub_1', {
      body: { url: 'https://example.test/v2', timeoutMs: 8000, paused: true, headers: { 'X-New': '1' } },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.subscription.url).toBe('https://example.test/v2');
    expect(ok.body.subscription.timeoutMs).toBe(8000);
    expect(ok.body.subscription.paused).toBe(true);
    expect(ok.body.subscription.headers).toEqual(['X-New']);
    expect(ok.body.subscription.hasSecret).toBe(true);
    expect('secret' in ok.body.subscription).toBe(false);

    const badUrl = await call(base, 'PATCH', '/outbound/subscriptions/sub_1', {
      body: { url: 'http://127.0.0.1/h' },
    });
    expect(badUrl.status).toBe(422);
    expect(badUrl.body.error).toBe('invalid-url');
    const badTimeout = await call(base, 'PATCH', '/outbound/subscriptions/sub_1', { body: { timeoutMs: 10 } });
    expect(badTimeout.body.error).toBe('invalid-timeout');
    const immutable = await call(base, 'PATCH', '/outbound/subscriptions/sub_1', { body: { id: 'x' } });
    expect(immutable.status).toBe(400);
    expect(immutable.body.error).toBe('bad-request');
    const unknown = await call(base, 'PATCH', '/outbound/subscriptions/sub_1', { body: { nope: 1 } });
    expect(unknown.status).toBe(400);
    const fm = await call(base, 'PATCH', '/outbound/subscriptions/sub_file', { body: { paused: true } });
    expect(fm.status).toBe(409);
    expect(fm.body.error).toBe('file-managed');
    // null clears nullable fields
    const cleared = await call(base, 'PATCH', '/outbound/subscriptions/sub_1', {
      body: { taskNames: null, headers: null, timeoutMs: null },
    });
    expect(cleared.body.subscription.taskNames).toBeNull();
    expect(cleared.body.subscription.headers).toEqual([]);
    expect(cleared.body.subscription.timeoutMs).toBeNull();
  });

  it('lifecycle routes: pause/resume/disable/enable/delete/rotate + fileManaged guards', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSub());
    await storage.upsertOutboundSubscription(makeSub({ id: 'sub_file', dedupKey: 'k', fileManaged: true }));
    const { base } = await startApi(storage);

    expect((await call(base, 'POST', '/outbound/subscriptions/sub_1/pause')).body.subscription.paused).toBe(true);
    expect((await call(base, 'POST', '/outbound/subscriptions/sub_1/resume')).body.subscription.paused).toBe(false);
    const disabled = await call(base, 'POST', '/outbound/subscriptions/sub_1/disable');
    expect(disabled.body.subscription.disabled).toBe(true);
    expect(disabled.body.subscription.disabledBy).toBe('operator');
    const enabled = await call(base, 'POST', '/outbound/subscriptions/sub_1/enable');
    expect(enabled.body.subscription.disabled).toBe(false);
    expect((await storage.getOutboundSubscription('sub_1'))!.enabledAt).toEqual(NOW);

    const rotated = await call(base, 'POST', '/outbound/subscriptions/sub_1/rotate');
    expect(rotated.status).toBe(200);
    expect(rotated.body.id).toBe('sub_1');
    expect(rotated.body.secret).toMatch(/^whsec_/);
    expect(rotated.body.previousSecretExpiresAt).toBe(new Date(NOW.getTime() + 24 * 3600 * 1000).toISOString());
    expect(rotated.body.secret).not.toBe(SECRET);
    const afterRotate = await call(base, 'GET', '/outbound/subscriptions/sub_1');
    expect(afterRotate.text).not.toContain(rotated.body.secret);

    const del = await call(base, 'DELETE', '/outbound/subscriptions/sub_1');
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ deleted: true, cancelledDeliveries: 0 });
    expect((await call(base, 'GET', '/outbound/subscriptions/sub_1')).status).toBe(404);

    for (const [method, path] of [
      ['PATCH', '/outbound/subscriptions/sub_file'],
      ['DELETE', '/outbound/subscriptions/sub_file'],
      ['POST', '/outbound/subscriptions/sub_file/pause'],
      ['POST', '/outbound/subscriptions/sub_file/rotate'],
    ] as Array<[string, string]>) {
      const res = await call(base, method, path, method === 'PATCH' ? { body: { paused: true } } : {});
      expect(res.status, `${method} ${path}`).toBe(409);
      expect(res.body.error).toBe('file-managed');
    }
    expect((await call(base, 'POST', '/outbound/subscriptions/nope/pause')).body.error).toBe('not-found');
  });
});

describe('admin api — outbound events / deliveries / stats / types (C13)', () => {
  it('GET /outbound/event-types lists the 12 canon types', async () => {
    const { base } = await startApi(new MemoryStorage());
    const res = await call(base, 'GET', '/outbound/event-types');
    expect(res.status).toBe(200);
    const types = res.body.types as Array<{ type: string; contractVersion: number; description: string }>;
    expect(types).toHaveLength(12);
    expect(types.find((t) => t.type === 'run.failed')).toMatchObject({ contractVersion: 1 });
    expect(typeof types[0]!.description).toBe('string');
  });

  it('events list: filters, keyset pagination without gaps/dupes, endpoint-specific cursor, limit>200 → 400', async () => {
    const storage = new MemoryStorage();
    for (let i = 1; i <= 5; i++) await storage.appendOutboundEvent(makeEvent(i, { taskName: i % 2 === 0 ? 'task-b' : 'task-a' }));
    const { base } = await startApi(storage);

    const all = await call(base, 'GET', '/outbound/events?limit=2');
    expect(all.status).toBe(200);
    expect((all.body.events as any[]).map((e) => e.runId)).toEqual(['run-5', 'run-4']);
    expect(all.body.nextCursor).toBeTruthy();
    const ev0 = all.body.events[0] as Record<string, any>;
    expect(ev0).toMatchObject({ id: expect.any(String), type: 'run.failed', contractVersion: 1, runId: 'run-5' });
    expect(ev0.payload).toEqual({ version: 1, event: 'run.failed', type: 'run.failed', n: 5 });
    expect(typeof ev0.fanoutDone).toBe('boolean');
    expect(typeof ev0.fanoutAttempts).toBe('number');
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await call(base, 'GET', `/outbound/events?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      seen.push(...(page.body.events as any[]).map((e) => e.id as string));
      cursor = page.body.nextCursor as string | null;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);

    const filtered = await call(base, 'GET', '/outbound/events?type=run.failed&taskName=task-b&limit=50');
    expect((filtered.body.events as any[]).map((e) => e.runId)).toEqual(['run-4', 'run-2']);
    const since = await call(base, 'GET', `/outbound/events?since=${encodeURIComponent(new Date(NOW.getTime() + 3500).toISOString())}`);
    expect((since.body.events as any[]).map((e) => e.runId)).toEqual(['run-5', 'run-4']);
    const badDate = await call(base, 'GET', '/outbound/events?since=nope');
    expect(badDate.status).toBe(400);
    expect(badDate.body.error).toBe('bad-request');

    expect((await call(base, 'GET', '/outbound/events?limit=201')).body.error).toBe('bad-request');
    expect((await call(base, 'GET', '/outbound/events?limit=0')).body.error).toBe('bad-request');
    expect((await call(base, 'GET', '/outbound/events?cursor=garbage')).body.error).toBe('invalid-cursor');

    // cross-endpoint cursor: encode a deliveries cursor {c,i} and present it to events
    const deliveriesCursor = Buffer.from(JSON.stringify({ c: NOW.toISOString(), i: 'evt_x' })).toString('base64url');
    const foreign = await call(base, 'GET', `/outbound/events?cursor=${deliveriesCursor}`);
    expect(foreign.status).toBe(422);
    expect(foreign.body.error).toBe('invalid-cursor');
  });

  it('GET /outbound/events/:id returns {event}; unknown → 404 event-not-found; bad id → 422 invalid-id', async () => {
    const storage = new MemoryStorage();
    const ev = makeEvent(1);
    await storage.appendOutboundEvent(ev);
    const { base } = await startApi(storage);
    const ok = await call(base, 'GET', `/outbound/events/${ev.id}`);
    expect(ok.status).toBe(200);
    expect(ok.body.event.id).toBe(ev.id);
    expect(ok.body.event.payload).toEqual(ev.payload);
    expect((await call(base, 'GET', '/outbound/events/evt_missing')).body.error).toBe('event-not-found');
    const bad = await call(base, 'GET', '/outbound/events/bad%24id');
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe('invalid-id');
  });

  it('deliveries list (summaries without attemptLog/lease) + detail (attemptLog + event snapshot)', async () => {
    const storage = new MemoryStorage();
    const ev = makeEvent(1);
    await storage.appendOutboundEvent(ev);
    await storage.createOutboundDelivery(
      makeDelivery('dlv_1', ev.id, {
        attemptLog: [{ n: 1, at: NOW, statusCode: 500, durationMs: 5, error: 'http-500', responseBody: 'boom' }],
        attempts: 1,
        attemptLogSeq: 1,
        lastStatusCode: 500,
        lastError: 'http-500',
      }),
    );
    await storage.createOutboundDelivery(makeDelivery('dlv_2', outboundEventId('run.failed:run-2:1'), { status: 'dead', finishedAt: NOW }));
    const { base } = await startApi(storage);

    const list = await call(base, 'GET', '/outbound/deliveries?status=pending');
    expect(list.status).toBe(200);
    const rows = list.body.deliveries as Array<Record<string, any>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe('dlv_1');
    expect(rows[0]!.resubmitCount).toBe(0);
    expect('attemptLog' in rows[0]!).toBe(false);
    expect('leaseToken' in rows[0]!).toBe(false);
    expect('payload' in rows[0]!).toBe(false);
    expect(Object.keys(rows[0]!).sort()).toEqual(
      [
        'id', 'eventId', 'subscriptionId', 'status', 'reason', 'attempts', 'resubmitCount',
        'nextAttemptAt', 'lastStatusCode', 'lastError', 'createdAt', 'resubmittedAt', 'finishedAt',
      ].sort(),
    );
    expect((await call(base, 'GET', '/outbound/deliveries?status=bogus')).body.error).toBe('bad-request');
    expect((await call(base, 'GET', '/outbound/deliveries?limit=500')).body.error).toBe('bad-request');
    const evCursor = Buffer.from(JSON.stringify({ a: NOW.toISOString(), i: 'evt_x' })).toString('base64url');
    expect((await call(base, 'GET', `/outbound/deliveries?cursor=${evCursor}`)).body.error).toBe('invalid-cursor');

    const detail = await call(base, 'GET', '/outbound/deliveries/dlv_1');
    expect(detail.status).toBe(200);
    const d = detail.body.delivery as Record<string, any>;
    expect(d.attemptLog).toHaveLength(1);
    expect(d.attemptLog[0]).toMatchObject({ n: 1, statusCode: 500, error: 'http-500' });
    expect(d.event).toEqual({ id: ev.id, type: ev.type, occurredAt: ev.occurredAt.toISOString(), payload: ev.payload });
    // dead delivery with no event row (pruned/unseed) → event:null
    const orphan = await call(base, 'GET', '/outbound/deliveries/dlv_2');
    expect(orphan.body.delivery.event).toBeNull();
    expect((await call(base, 'GET', '/outbound/deliveries/nope')).body.error).toBe('delivery-not-found');
    expect((await call(base, 'GET', '/outbound/deliveries/bad%20id')).body.error).toBe('invalid-id');
  });

  it('resubmit / discard routes: responses and canon error codes', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSub());
    const ev = makeEvent(1);
    await storage.appendOutboundEvent(ev);
    await storage.createOutboundDelivery(
      makeDelivery('dlv_dead', ev.id, { status: 'dead', attempts: 10, finishedAt: NOW, leaseToken: null, leaseUntil: null }),
    );
    await storage.createOutboundDelivery(makeDelivery('dlv_pending', outboundEventId('run.failed:run-2:1')));
    const { base } = await startApi(storage);

    const resub = await call(base, 'POST', '/outbound/deliveries/dlv_dead/resubmit');
    expect(resub.status).toBe(200);
    expect(resub.body.delivery.status).toBe('pending');
    expect(resub.body.delivery.attempts).toBe(0);
    expect(resub.body.delivery.resubmittedAt).toBe(NOW.toISOString());
    expect((await storage.getOutboundDelivery('dlv_dead'))!.resubmitCount).toBe(1);
    expect(resub.body.delivery.event.id).toBe(ev.id);

    const pendingResub = await call(base, 'POST', '/outbound/deliveries/dlv_pending/resubmit');
    expect(pendingResub.status).toBe(409);
    expect(pendingResub.body.error).toBe('delivery-not-resubmittable');
    const missing = await call(base, 'POST', '/outbound/deliveries/nope/resubmit');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('delivery-not-found');

    const discardDelivered = await call(base, 'POST', '/outbound/deliveries/dlv_pending/discard');
    expect(discardDelivered.status).toBe(409);
    expect(discardDelivered.body.error).toBe('not-dead');
    await storage.updateOutboundDelivery('dlv_pending', { expect: { status: 'pending' }, patch: { status: 'dead', finishedAt: NOW } });
    const discard = await call(base, 'POST', '/outbound/deliveries/dlv_pending/discard');
    expect(discard.status).toBe(200);
    expect(discard.body.delivery.status).toBe('discarded');

    // subscription errors surface: missing sub → 404 subscription-not-found, disabled → 409 subscription-inactive
    const ev2 = makeEvent(2);
    await storage.appendOutboundEvent(ev2);
    await storage.createOutboundDelivery(
      makeDelivery('dlv_ghost', ev2.id, { subscriptionId: 'ghost', status: 'dead', finishedAt: NOW }),
    );
    const ghost = await call(base, 'POST', '/outbound/deliveries/dlv_ghost/resubmit');
    expect(ghost.status).toBe(404);
    expect(ghost.body.error).toBe('subscription-not-found');
    await storage.updateOutboundSubscription('sub_1', {
      expect: { disabled: false },
      patch: { disabled: true, disabledBy: 'operator', disabledAt: NOW },
    });
    const ev3 = makeEvent(3);
    await storage.appendOutboundEvent(ev3);
    await storage.createOutboundDelivery(
      makeDelivery('dlv_off', ev3.id, { subscriptionId: 'sub_1', status: 'dead', finishedAt: NOW }),
    );
    const off = await call(base, 'POST', '/outbound/deliveries/dlv_off/resubmit');
    expect(off.status).toBe(409);
    expect(off.body.error).toBe('subscription-inactive');
  });

  it('GET /outbound/stats mirrors outboundStats with ISO dates and deadBySubscription', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSub());
    const ev = makeEvent(1);
    await storage.appendOutboundEvent(ev);
    await storage.createOutboundDelivery(makeDelivery('dlv_1', ev.id));
    await storage.createOutboundDelivery(
      makeDelivery('dlv_dead', outboundEventId('run.failed:run-9:1'), {
        status: 'dead',
        subscriptionId: 'ghost',
        finishedAt: new Date(NOW.getTime() - 5000),
      }),
    );
    const { base } = await startApi(storage);
    const res = await call(base, 'GET', '/outbound/stats');
    expect(res.status).toBe(200);
    const s = await storage.outboundStats();
    expect(res.body.pending).toBe(s.pending);
    expect(res.body.inflight).toBe(s.inflight);
    expect(res.body.dead).toBe(s.dead);
    expect(res.body.subscriptions).toBe(s.subscriptions);
    expect(res.body.oldestPendingAt).toBe(s.oldestPendingAt!.toISOString());
    expect(res.body.oldestDeadAt).toBe(s.oldestDeadAt!.toISOString());
    expect(res.body.deadBySubscription).toEqual(s.deadBySubscription);
    expect(res.body.deadBySubscription.ghost).toBe(1);
  });
});

describe('admin api — outbound role matrix (AC2)', () => {
  it('viewer reads, operator mutates, trigger key → 403 on outbound routes', async () => {
    const storage = new MemoryStorage();
    const viewerKey = 'out-viewer-secret';
    const operatorKey = 'out-operator-secret';
    const triggerKey = 'out-trigger-secret';
    const mk = (id: string, scope: 'viewer' | 'operator' | 'trigger', key: string, taskName: string | null = null) =>
      makeApiKey({
        id,
        label: id,
        keyHash: sha256Hex(key),
        prefix: 'sched_ak',
        scope,
        taskName,
        createdAt: NOW,
      });
    await storage.createApiKey(mk('k-viewer', 'viewer', viewerKey));
    await storage.createApiKey(mk('k-operator', 'operator', operatorKey));
    await storage.createApiKey(mk('k-trigger', 'trigger', triggerKey, 'task-a'));
    const { base } = await startApi(storage, { auth: { mode: 'keys', apiKey: 'sys-secret' } });

    // viewer: GET 200, mutation 403
    expect((await call(base, 'GET', '/outbound/subscriptions', { bearer: viewerKey })).status).toBe(200);
    expect((await call(base, 'GET', '/outbound/events', { bearer: viewerKey })).status).toBe(200);
    expect((await call(base, 'GET', '/outbound/deliveries', { bearer: viewerKey })).status).toBe(200);
    expect((await call(base, 'GET', '/outbound/stats', { bearer: viewerKey })).status).toBe(200);
    expect((await call(base, 'GET', '/outbound/event-types', { bearer: viewerKey })).status).toBe(200);
    const viewerCreate = await call(base, 'POST', '/outbound/subscriptions', {
      bearer: viewerKey,
      body: { url: 'https://a.test/h', types: ['run.failed'] },
    });
    expect(viewerCreate.status).toBe(403);

    // operator: mutation allowed
    const operatorCreate = await call(base, 'POST', '/outbound/subscriptions', {
      bearer: operatorKey,
      body: { url: 'https://a.test/h', types: ['run.failed'] },
    });
    expect(operatorCreate.status).toBe(201);

    // trigger key: 403 everywhere outbound
    for (const path of [
      '/outbound/subscriptions',
      '/outbound/events',
      '/outbound/deliveries',
      '/outbound/stats',
      '/outbound/event-types',
    ]) {
      expect((await call(base, 'GET', path, { bearer: triggerKey })).status, path).toBe(403);
    }
    expect(
      (await call(base, 'POST', '/outbound/subscriptions', {
        bearer: triggerKey,
        body: { url: 'https://a.test/h', types: ['run.failed'] },
      })).status,
    ).toBe(403);

    // anonymous → 401
    expect((await call(base, 'GET', '/outbound/stats')).status).toBe(401);
  });
});

// keep randomBytes referenced (unused-import guard for future secret fixtures)
void randomBytes;
