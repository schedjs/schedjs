import { describe, expect, it, vi } from 'vitest';
import { createEngine } from '../src/engine.js';
import type { Runner } from '../src/engine.js';
import { createOutboundEmitter } from '../src/outbound/emit.js';
import { ORPHANED_RUN_ERROR, outboundEventId } from '../src/outbound/events.js';
import {
  OutboundGlobError,
  createOutboundReconciler,
  fanoutEvent,
  isFanoutCandidate,
  isValidGlob,
  matchGlob,
  selectFanoutSubscriptions,
  validateGlob,
} from '../src/outbound/fanout.js';
import type { OutboundPresetMatcher } from '../src/outbound/fanout.js';
import { makeSchedule } from '../src/storage-contract.js';
import type { Storage } from '../src/storage.js';
import type {
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
  RunRecord,
} from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function makeSubscription(over: Partial<OutboundSubscriptionRecord> = {}): OutboundSubscriptionRecord {
  return {
    id: 'sub-1',
    url: 'https://example.test/hook',
    secret: `whsec_${Buffer.alloc(32, 1).toString('base64')}`,
    previousSecret: null,
    previousSecretExpiresAt: null,
    types: ['run.failed', 'run.succeeded'],
    taskNames: null,
    externalIds: null,
    headers: null,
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
    fileManaged: true,
    dedupKey: null,
    createdAt: new Date(NOW.getTime() - DAY),
    updatedAt: NOW,
    ...over,
  };
}

function makeEvent(over: Partial<OutboundEventRecord> = {}): OutboundEventRecord {
  const occurredAt = over.occurredAt ?? NOW;
  return {
    id: outboundEventId('run.failed:run-1:1'),
    type: 'run.failed',
    contractVersion: 1,
    occurredAt,
    taskName: 'task-a',
    scheduleId: 'sched-1',
    externalId: null,
    runId: 'run-1',
    payload: {
      version: 1,
      event: 'run.failed',
      type: 'run.failed',
      timestamp: occurredAt.toISOString(),
      task: { name: 'task-a', runner: 'http' },
      run: { id: 'run-1', status: 'failed', attempt: 1, error: 'boom' },
      consecutiveFailures: 1,
    },
    fanoutDone: false,
    fanoutAttempts: 0,
    createdAt: occurredAt,
    ...over,
  };
}

function makeRun(over: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1',
    taskName: 'task-a',
    runner: 'http',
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
    scheduleId: 'sched-1',
    temporary: false,
    retryOf: null,
    startedAt: new Date(NOW.getTime() - 1000),
    finishedAt: NOW,
    ...over,
  };
}

function makeReconciler(storage: Storage, extra: { presetMatchers?: Record<string, OutboundPresetMatcher> } = {}) {
  const logs: string[] = [];
  const emitter = createOutboundEmitter({
    storage,
    now: () => NOW,
    log: (m) => logs.push(m),
  });
  const reconciler = createOutboundReconciler({
    storage,
    emit: emitter,
    now: () => NOW,
    log: (m) => logs.push(m),
    ...extra,
  });
  return { emitter, reconciler, logs };
}

async function listEvents(storage: Storage): Promise<OutboundEventRecord[]> {
  return (await storage.listOutboundEvents({ limit: 200 })).items;
}

async function listDeliveries(storage: Storage): Promise<OutboundDeliveryRecord[]> {
  return (await storage.listOutboundDeliveries({ limit: 200 })).items;
}

describe('outbound glob matcher (AC5, canon §23 C4)', () => {
  it('* matches any substring, everything else is literal, whole string', () => {
    expect(matchGlob('*', 'anything')).toBe(true);
    expect(matchGlob('*', '')).toBe(true);
    expect(matchGlob('task-a', 'task-a')).toBe(true);
    expect(matchGlob('task-a', 'task-ab')).toBe(false);
    expect(matchGlob('task-a', 'x-task-a')).toBe(false);
    expect(matchGlob('task-*', 'task-a')).toBe(true);
    expect(matchGlob('task-*', 'x-task-a')).toBe(false);
    expect(matchGlob('*.prod.*', 'api.prod.eu')).toBe(true);
    expect(matchGlob('*.prod.*', 'api.dev.eu')).toBe(false);
    expect(matchGlob('a*b*c', 'abc')).toBe(true);
    expect(matchGlob('a*b*c', 'a-x-b-y-c')).toBe(true);
    expect(matchGlob('a*b*c', 'a-x-b-y')).toBe(false);
  });

  it('is case-sensitive', () => {
    expect(matchGlob('Task-*', 'Task-A')).toBe(true);
    expect(matchGlob('Task-*', 'task-A')).toBe(false);
    expect(matchGlob('task-a', 'TASK-A')).toBe(false);
  });

  it('rejects characters outside [A-Za-z0-9_.*:-] with invalid-glob', () => {
    for (const bad of ['task a', 'task+', 'task?', 'task!', 'a/b', 'a\\b', 'a,b', 'a$b', 'a[b]']) {
      expect(isValidGlob(bad)).toBe(false);
      let err: unknown;
      try {
        validateGlob(bad);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(OutboundGlobError);
      expect((err as OutboundGlobError).code).toBe('invalid-glob');
      expect(() => matchGlob(bad, 'x')).toThrow(OutboundGlobError);
    }
    expect(isValidGlob('Task_1.*:ok-2')).toBe(true);
  });
});

describe('fanout candidate selection (AC4/AC5, canon §23 C4)', () => {
  it('non-preset: type ∈ types and empty filters pass', () => {
    const sub = makeSubscription();
    const event = makeEvent();
    expect(isFanoutCandidate(sub, event)).toBe(true);
    expect(isFanoutCandidate(makeSubscription({ types: ['run.started'] }), event)).toBe(false);
  });

  it('skips disabled and paused subscriptions', () => {
    const event = makeEvent();
    expect(isFanoutCandidate(makeSubscription({ disabled: true, disabledBy: 'operator', disabledAt: NOW }), event)).toBe(false);
    expect(isFanoutCandidate(makeSubscription({ paused: true }), event)).toBe(false);
  });

  it('respects createdAt <= occurredAt (a later subscription gets nothing)', () => {
    const event = makeEvent();
    expect(isFanoutCandidate(makeSubscription({ createdAt: new Date(NOW.getTime() + 1) }), event)).toBe(false);
    expect(isFanoutCandidate(makeSubscription({ createdAt: NOW }), event)).toBe(true);
  });

  it('taskNames: globs, and an event with taskName=null never matches a non-empty taskNames', () => {
    const sub = makeSubscription({ taskNames: ['task-*'] });
    expect(isFanoutCandidate(sub, makeEvent({ taskName: 'task-a' }))).toBe(true);
    expect(isFanoutCandidate(sub, makeEvent({ taskName: 'other' }))).toBe(false);
    expect(isFanoutCandidate(sub, makeEvent({ taskName: null }))).toBe(false);
    expect(isFanoutCandidate(makeSubscription({ taskNames: ['*'] }), makeEvent({ taskName: null }))).toBe(false);
    // empty / null taskNames passes (including null taskName)
    expect(isFanoutCandidate(makeSubscription({ taskNames: [] }), makeEvent({ taskName: null }))).toBe(true);
    expect(isFanoutCandidate(makeSubscription({ taskNames: null }), makeEvent({ taskName: null }))).toBe(true);
  });

  it('externalIds: globs, empty passes, null externalId never matches a non-empty list', () => {
    const sub = makeSubscription({ externalIds: ['ext-*'] });
    expect(isFanoutCandidate(sub, makeEvent({ externalId: 'ext-9' }))).toBe(true);
    expect(isFanoutCandidate(sub, makeEvent({ externalId: 'nope' }))).toBe(false);
    expect(isFanoutCandidate(sub, makeEvent({ externalId: null }))).toBe(false);
    expect(isFanoutCandidate(makeSubscription({ externalIds: null }), makeEvent({ externalId: null }))).toBe(true);
    expect(isFanoutCandidate(makeSubscription({ externalIds: [] }), makeEvent({ externalId: 'x' }))).toBe(true);
  });

  it('preset: taskNames filter first, then the predicate interface (null taskName passes a root preset)', () => {
    const calls: Array<{ taskName: string | null; subId: string }> = [];
    const matcher: OutboundPresetMatcher = (event, sub) => {
      calls.push({ taskName: event.taskName, subId: sub.id });
      return true;
    };
    const matchers = { alerts: matcher };

    const root = makeSubscription({ id: 'alerts', preset: 'alerts', taskNames: null, types: [] });
    const perTask = makeSubscription({ id: 'alerts:t', preset: 'alerts', taskNames: ['task-a'], types: [] });

    expect(isFanoutCandidate(root, makeEvent({ taskName: null }), { presetMatchers: matchers })).toBe(true);
    expect(isFanoutCandidate(root, makeEvent({ taskName: 'task-a' }), { presetMatchers: matchers })).toBe(true);
    expect(isFanoutCandidate(perTask, makeEvent({ taskName: null }), { presetMatchers: matchers })).toBe(false);
    expect(calls.map((c) => c.subId)).toEqual(['alerts', 'alerts']); // the filtered-out event never reached the predicate

    expect(isFanoutCandidate(perTask, makeEvent({ taskName: 'task-a' }), { presetMatchers: matchers })).toBe(true);
    expect(calls[calls.length - 1]).toEqual({ taskName: 'task-a', subId: 'alerts:t' });

    // preset predicate can veto
    const veto = { alerts: () => false };
    expect(isFanoutCandidate(root, makeEvent(), { presetMatchers: veto })).toBe(false);
    // no registered predicate for a preset → no match
    expect(isFanoutCandidate(root, makeEvent())).toBe(false);
  });

  it('selects all candidates with no subscription cap', () => {
    const subs = Array.from({ length: 30 }, (_, i) => makeSubscription({ id: `sub-${i}` }));
    expect(selectFanoutSubscriptions(makeEvent(), subs)).toHaveLength(30);
  });
});

describe('fanout delivery creation + fanoutDone CAS (AC4, canon §23 C4)', () => {
  it('creates one pending delivery per candidate and marks fanoutDone (attempts+1)', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription({ id: 'sub-a' }));
    await storage.upsertOutboundSubscription(makeSubscription({ id: 'sub-b', types: ['run.started'] }));
    const event = makeEvent();
    await storage.appendOutboundEvent(event);

    const first = await fanoutEvent(event, { storage, now: () => NOW });
    expect(first).toMatchObject({ candidates: 1, created: 1, done: true });

    const deliveries = await listDeliveries(storage);
    expect(deliveries).toHaveLength(1);
    const d = deliveries[0]!;
    expect(d.subscriptionId).toBe('sub-a');
    expect(d.eventId).toBe(event.id);
    expect(d.id).toMatch(/^dlv_/);
    expect(d.status).toBe('pending');
    expect(d.reason).toBeNull();
    expect(d.attempts).toBe(0);
    expect(d.attemptLogSeq).toBe(0);
    expect(d.attemptLog).toEqual([]);
    expect(d.nextAttemptAt).toEqual(NOW);
    expect(d.createdAt).toEqual(NOW);
    expect(d.leaseToken).toBeNull();
    expect(d.leaseUntil).toBeNull();
    expect(d.lastStatusCode).toBeNull();
    expect(d.lastError).toBeNull();
    expect(d.finishedAt).toBeNull();
    expect(d.resubmittedAt).toBeNull();
    expect(d.resubmitCount).toBe(0);

    const stored = (await storage.getOutboundEvent(event.id))!;
    expect(stored.fanoutDone).toBe(true);
    expect(stored.fanoutAttempts).toBe(1);

    // second round: idempotent (create:false), no duplicate delivery
    const second = await fanoutEvent(event, { storage, now: () => NOW });
    expect(second).toMatchObject({ created: 0, done: true });
    expect(await listDeliveries(storage)).toHaveLength(1);
    expect((await storage.getOutboundEvent(event.id))!.fanoutAttempts).toBe(1);
  });

  it('late subscription (createdAt > occurredAt) receives nothing; paused/disabled skipped', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription({ id: 'late', createdAt: new Date(NOW.getTime() + 1000) }));
    await storage.upsertOutboundSubscription(makeSubscription({ id: 'paused', paused: true }));
    await storage.upsertOutboundSubscription(
      makeSubscription({ id: 'off', disabled: true, disabledBy: 'operator', disabledAt: NOW }),
    );
    const event = makeEvent();
    await storage.appendOutboundEvent(event);

    const res = await fanoutEvent(event, { storage, now: () => NOW });
    expect(res).toMatchObject({ candidates: 0, created: 0, done: true });
    expect(await listDeliveries(storage)).toHaveLength(0);
    expect((await storage.getOutboundEvent(event.id))!.fanoutDone).toBe(true);
  });

  it('an event with only a late subscription is still marked fanoutDone (never retried for past)', async () => {
    const storage = new MemoryStorage();
    const event = makeEvent({ occurredAt: new Date(NOW.getTime() - DAY) });
    await storage.appendOutboundEvent(event);
    await storage.upsertOutboundSubscription(makeSubscription({ createdAt: NOW }));

    await fanoutEvent(event, { storage, now: () => NOW });
    expect((await storage.getOutboundEvent(event.id))!.fanoutDone).toBe(true);
    expect(await listDeliveries(storage)).toHaveLength(0);
  });
});

describe('reconcile — runs repair (AC2/AC3 partly, canon §23 C4)', () => {
  it('a terminal run recorded without events is backfilled exactly once (idempotent)', async () => {
    const storage = new MemoryStorage();
    await storage.createRun(makeRun({ id: 'run-a', status: 'succeeded' }));
    const { reconciler } = makeReconciler(storage);

    const first = await reconciler.runOnce(NOW);
    expect(first.runs).toBe(1);
    expect(first.events).toBe(2);

    const events = await listEvents(storage);
    expect(events.map((e) => e.type).sort()).toEqual(['run.started', 'run.succeeded']);
    const started = events.find((e) => e.type === 'run.started')!;
    expect(started.id).toBe(outboundEventId('run.started:run-a:1'));
    expect(started.taskName).toBe('task-a');
    expect(started.scheduleId).toBe('sched-1');
    expect(started.occurredAt).toEqual(new Date(NOW.getTime() - 1000));
    expect(started.payload).toMatchObject({
      version: 1,
      event: 'run.started',
      type: 'run.started',
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: 'run-a',
        status: 'running',
        attempt: 1,
        scheduleId: 'sched-1',
        trigger: 'schedule',
        startedAt: new Date(NOW.getTime() - 1000).toISOString(),
      },
    });
    const succeeded = events.find((e) => e.type === 'run.succeeded')!;
    expect(succeeded.id).toBe(outboundEventId('run.succeeded:run-a:1'));

    // second pass: nothing new
    const second = await reconciler.runOnce(NOW);
    expect(second.events).toBe(0);
    expect(await listEvents(storage)).toHaveLength(2);
  });

  it('a running run in the window gets run.started only', async () => {
    const storage = new MemoryStorage();
    await storage.createRun(makeRun({ id: 'run-r', status: 'running', finishedAt: null }));
    const { reconciler } = makeReconciler(storage);

    await reconciler.runOnce(NOW);
    expect((await listEvents(storage)).map((e) => e.type)).toEqual(['run.started']);
  });

  it('a cancelled run gets run.cancelled with its error', async () => {
    const storage = new MemoryStorage();
    await storage.createRun(makeRun({ id: 'run-c', status: 'cancelled', error: 'cancelled by operator' }));
    const { reconciler } = makeReconciler(storage);

    await reconciler.runOnce(NOW);
    const cancelled = (await listEvents(storage)).find((e) => e.type === 'run.cancelled')!;
    expect(cancelled.id).toBe(outboundEventId('run.cancelled:run-c:1'));
    expect(cancelled.payload).toMatchObject({
      run: { id: 'run-c', status: 'cancelled', error: 'cancelled by operator' },
    });
  });

  it('an orphaned run emits only run.orphaned — never run.failed — even with a retry child', async () => {
    const storage = new MemoryStorage();
    await storage.createRun(
      makeRun({ id: 'run-o', status: 'failed', error: ORPHANED_RUN_ERROR, scheduleId: 'sched-1' }),
    );
    // combined case: orphaned AND a retry child exists → still only run.orphaned
    await storage.createRun(makeRun({ id: 'run-child', retryOf: 'run-o', status: 'running', finishedAt: null }));
    const { reconciler } = makeReconciler(storage);

    await reconciler.runOnce(NOW);
    const events = await listEvents(storage);
    expect(events.filter((e) => e.type === 'run.failed')).toHaveLength(0);
    const orphaned = events.filter((e) => e.type === 'run.orphaned');
    expect(orphaned).toHaveLength(1);
    expect(orphaned[0]!.id).toBe(outboundEventId('run.orphaned:run-o'));
    expect(orphaned[0]!.payload).toMatchObject({
      run: { id: 'run-o', status: 'failed', error: ORPHANED_RUN_ERROR, scheduleId: 'sched-1' },
    });
  });

  it('a failed run with a retryOf child does not emit run.failed', async () => {
    const storage = new MemoryStorage();
    await storage.createRun(makeRun({ id: 'run-f', status: 'failed', error: 'boom' }));
    await storage.createRun(makeRun({ id: 'run-f2', status: 'running', finishedAt: null, retryOf: 'run-f' }));
    const { reconciler } = makeReconciler(storage);

    await reconciler.runOnce(NOW);
    const events = await listEvents(storage);
    expect(events.filter((e) => e.type === 'run.failed')).toHaveLength(0);
    expect(events.filter((e) => e.type === 'run.started')).toHaveLength(2);
  });

  it('failed run without a retry child emits run.failed with the consecutiveFailures streak (1/2/3)', async () => {
    const storage = new MemoryStorage();
    const base = NOW.getTime();
    await storage.createRun(
      makeRun({
        id: 'run-1',
        status: 'failed',
        error: 'boom-1',
        attempt: 1,
        startedAt: new Date(base - 30_000),
        finishedAt: new Date(base - 25_000),
      }),
    );
    await storage.createRun(
      makeRun({
        id: 'run-2',
        status: 'failed',
        error: 'boom-2',
        attempt: 1,
        startedAt: new Date(base - 20_000),
        finishedAt: new Date(base - 15_000),
      }),
    );
    await storage.createRun(
      makeRun({
        id: 'run-3',
        status: 'failed',
        error: 'boom-3',
        attempt: 2,
        startedAt: new Date(base - 10_000),
        finishedAt: new Date(base - 5_000),
      }),
    );
    const { reconciler } = makeReconciler(storage);

    await reconciler.runOnce(NOW);
    const failed = (await listEvents(storage)).filter((e) => e.type === 'run.failed');
    const streakByRun = new Map(
      failed.map((e) => [e.runId, (e.payload as { consecutiveFailures: number }).consecutiveFailures]),
    );
    expect(streakByRun.get('run-1')).toBe(1);
    expect(streakByRun.get('run-2')).toBe(2);
    expect(streakByRun.get('run-3')).toBe(3);
  });

  it('a non-failed terminal run breaks the streak', async () => {
    const storage = new MemoryStorage();
    const base = NOW.getTime();
    await storage.createRun(
      makeRun({ id: 'old-fail', status: 'failed', error: 'boom', startedAt: new Date(base - 60_000), finishedAt: new Date(base - 50_000) }),
    );
    await storage.createRun(
      makeRun({ id: 'ok', status: 'succeeded', startedAt: new Date(base - 40_000), finishedAt: new Date(base - 30_000) }),
    );
    await storage.createRun(
      makeRun({ id: 'new-fail', status: 'failed', error: 'boom', startedAt: new Date(base - 20_000), finishedAt: new Date(base - 10_000) }),
    );
    const { reconciler } = makeReconciler(storage);

    await reconciler.runOnce(NOW);
    const failed = (await listEvents(storage)).filter((e) => e.type === 'run.failed');
    const newFail = failed.find((e) => e.runId === 'new-fail')!;
    expect((newFail.payload as { consecutiveFailures: number }).consecutiveFailures).toBe(1);
  });

  it('ignores runs that started outside the 24h window', async () => {
    const storage = new MemoryStorage();
    await storage.createRun(
      makeRun({
        id: 'old',
        status: 'succeeded',
        startedAt: new Date(NOW.getTime() - 25 * HOUR),
        finishedAt: new Date(NOW.getTime() - 24.5 * HOUR),
      }),
    );
    const { reconciler } = makeReconciler(storage);

    const res = await reconciler.runOnce(NOW);
    expect(res.runs).toBe(0);
    expect(await listEvents(storage)).toHaveLength(0);
  });
});

describe('reconcile — subscription.disabled backstop (AC6, canon §23 C4/D4)', () => {
  it('emits subscription.disabled once per disabledAt from stored rows (idempotent)', async () => {
    const storage = new MemoryStorage();
    const disabledAt = new Date(NOW.getTime() - HOUR);
    await storage.upsertOutboundSubscription(
      makeSubscription({ id: 'sub-gone', disabled: true, disabledBy: 'gone', disabledAt }),
    );
    const { reconciler } = makeReconciler(storage);

    const first = await reconciler.runOnce(NOW);
    expect(first.subscriptions).toBe(1);
    const events = await listEvents(storage);
    expect(events).toHaveLength(1);
    const ev = events[0]!;
    expect(ev.type).toBe('subscription.disabled');
    expect(ev.id).toBe(outboundEventId(`subscription.disabled:sub-gone:${disabledAt.toISOString()}`));
    expect(ev.taskName).toBeNull();
    expect(ev.payload).toEqual({
      version: 1,
      event: 'subscription.disabled',
      type: 'subscription.disabled',
      timestamp: disabledAt.toISOString(),
      subscription: { id: 'sub-gone' },
      reason: 'gone',
    });

    // a second pass (and a re-emit of the same key) leaves exactly one event
    await reconciler.runOnce(NOW);
    expect((await listEvents(storage)).filter((e) => e.type === 'subscription.disabled')).toHaveLength(1);
  });

  it('skips operator/sync-disabled rows and rows disabled outside the window', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(
      makeSubscription({ id: 'operator', disabled: true, disabledBy: 'operator', disabledAt: NOW }),
    );
    await storage.upsertOutboundSubscription(
      makeSubscription({ id: 'sync', disabled: true, disabledBy: 'sync', disabledAt: NOW }),
    );
    await storage.upsertOutboundSubscription(
      makeSubscription({ id: 'old-auto', disabled: true, disabledBy: 'auto', disabledAt: new Date(NOW.getTime() - 25 * HOUR) }),
    );
    await storage.upsertOutboundSubscription(
      makeSubscription({ id: 'auto-ok', disabled: true, disabledBy: 'auto', disabledAt: new Date(NOW.getTime() - HOUR) }),
    );
    const { reconciler } = makeReconciler(storage);

    const res = await reconciler.runOnce(NOW);
    expect(res.subscriptions).toBe(1);
    const events = await listEvents(storage);
    expect(events.map((e) => (e.payload as { subscription: { id: string } }).subscription.id)).toEqual(['auto-ok']);
    expect((events[0]!.payload as { reason: string }).reason).toBe('auto');
  });
});

describe('reconcile — fanout repair (AC4, canon §23 C4)', () => {
  it('picks up an event with fanoutDone=false, creates deliveries and finishes it', async () => {
    const storage = new MemoryStorage();
    const event = makeEvent({ fanoutAttempts: 0 });
    await storage.appendOutboundEvent(event);
    await storage.upsertOutboundSubscription(makeSubscription({ id: 'sub-a' }));
    const { reconciler } = makeReconciler(storage);

    const res = await reconciler.runOnce(NOW);
    expect(res.fanout).toBe(1);
    const stored = (await storage.getOutboundEvent(event.id))!;
    expect(stored.fanoutDone).toBe(true);
    expect(stored.fanoutAttempts).toBe(1);
    expect(await listDeliveries(storage)).toHaveLength(1);

    // second pass doesn't touch a done event
    const again = await reconciler.runOnce(NOW);
    expect(again.fanout).toBe(0);
    expect(await listDeliveries(storage)).toHaveLength(1);
  });

  it('created:false stays idempotent when repair runs twice on an unfinished event', async () => {
    const storage = new MemoryStorage();
    const event = makeEvent();
    await storage.appendOutboundEvent(event);
    await storage.upsertOutboundSubscription(makeSubscription({ id: 'sub-a' }));
    // simulate an unfinished round that already created the delivery
    await fanoutEvent(event, { storage, now: () => NOW });
    // force it back to unfinished with attempts=1
    await storage.updateOutboundEvent(event.id, {
      expect: { fanoutDone: true },
      patch: { fanoutDone: false, fanoutAttempts: 1 },
    });
    const { reconciler } = makeReconciler(storage);

    await reconciler.runOnce(NOW);
    expect(await listDeliveries(storage)).toHaveLength(1);
    expect((await storage.getOutboundEvent(event.id))!.fanoutDone).toBe(true);
  });

  it('stops after 10 attempts: a failing 10th attempt sets fanoutDone and logs', async () => {
    const storage = new MemoryStorage();
    const event = makeEvent({ fanoutAttempts: 9 });
    await storage.appendOutboundEvent(event);
    await storage.upsertOutboundSubscription(makeSubscription({ id: 'sub-a' }));
    const realCreate = storage.createOutboundDelivery.bind(storage);
    vi.spyOn(storage, 'createOutboundDelivery').mockRejectedValueOnce(new Error('storage blip'));
    const { reconciler, logs } = makeReconciler(storage);

    await reconciler.runOnce(NOW);
    const stored = (await storage.getOutboundEvent(event.id))!;
    expect(stored.fanoutAttempts).toBe(10);
    expect(stored.fanoutDone).toBe(true);
    expect(logs.some((l) => l.includes('fanout'))).toBe(true);
    // restore and prove no further attempts touch it
    vi.restoreAllMocks();
    void realCreate;
    await reconciler.runOnce(NOW);
    expect((await storage.getOutboundEvent(event.id))!.fanoutAttempts).toBe(10);
  });

  it('fanoutEvent closes an event already at the attempt cap without creating deliveries', async () => {
    const storage = new MemoryStorage();
    const event = makeEvent({ fanoutAttempts: 10, fanoutDone: false });
    await storage.appendOutboundEvent(event);
    await storage.upsertOutboundSubscription(makeSubscription({ id: 'sub-a' }));
    const res = await fanoutEvent(event, { storage, now: () => NOW });
    expect(res).toMatchObject({ candidates: 0, created: 0, attempts: 10, done: true });
    expect(await listDeliveries(storage)).toHaveLength(0);
    expect((await storage.getOutboundEvent(event.id))!.fanoutDone).toBe(true);
  });

  it('fanoutEvent never throws on a storage failure of the closing CAS: counter is bumped and logged', async () => {
    const storage = new MemoryStorage();
    const event = makeEvent({ fanoutAttempts: 0 });
    await storage.appendOutboundEvent(event);
    const realUpdate = storage.updateOutboundEvent.bind(storage);
    let calls = 0;
    vi.spyOn(storage, 'updateOutboundEvent').mockImplementation(async (id, req) => {
      calls++;
      if (calls === 1) throw new Error('storage blip on close');
      return realUpdate(id, req);
    });
    const logs: string[] = [];
    const res = await fanoutEvent(event, { storage, now: () => NOW, log: (m) => logs.push(m) });
    expect(res).toMatchObject({ attempts: 1, done: false });
    expect(logs.some((l) => l.includes('fanout'))).toBe(true);
    const stored = (await storage.getOutboundEvent(event.id))!;
    expect(stored.fanoutAttempts).toBe(1);
    expect(stored.fanoutDone).toBe(false);
  });

  it('an event already at 10 attempts but not done is closed with fanoutDone and a log', async () => {
    const storage = new MemoryStorage();
    const event = makeEvent({ fanoutAttempts: 10, fanoutDone: false });
    await storage.appendOutboundEvent(event);
    const { reconciler, logs } = makeReconciler(storage);

    await reconciler.runOnce(NOW);
    const stored = (await storage.getOutboundEvent(event.id))!;
    expect(stored.fanoutDone).toBe(true);
    expect(stored.fanoutAttempts).toBe(10);
    expect(logs.some((l) => l.includes('fanout'))).toBe(true);
  });
});

describe('reconcile — enabled gate and timer', () => {
  it('enabled=false is inert: no run repair, no subscription events, no fanout repair', async () => {
    const storage = new MemoryStorage();
    await storage.createRun(makeRun({ id: 'run-a', status: 'succeeded' }));
    await storage.appendOutboundEvent(makeEvent());
    await storage.upsertOutboundSubscription(
      makeSubscription({ id: 'sub-gone', disabled: true, disabledBy: 'gone', disabledAt: NOW }),
    );
    const logs: string[] = [];
    const emitter = createOutboundEmitter({ storage, enabled: false, now: () => NOW, log: (m) => logs.push(m) });
    const reconciler = createOutboundReconciler({
      storage,
      emit: emitter,
      enabled: false,
      now: () => NOW,
      log: (m) => logs.push(m),
    });

    const res = await reconciler.runOnce(NOW);
    expect(res).toEqual({ runs: 0, events: 0, subscriptions: 0, fanout: 0 });
    expect(await listEvents(storage)).toHaveLength(1); // only the seeded event
  });

  it('start() runs once immediately and then on the interval; stop() clears the timer', async () => {
    const storage = new MemoryStorage();
    await storage.createRun(makeRun({ id: 'run-a', status: 'succeeded' }));
    const { reconciler } = makeReconciler(storage);

    reconciler.start();
    // first pass is kicked off synchronously by start()
    await vi.waitFor(async () => {
      expect(await listEvents(storage)).toHaveLength(2);
    });
    reconciler.stop();
    expect(await listEvents(storage)).toHaveLength(2);
  });
});

describe('engine orphan sweep → run.orphaned (task:6072 clarification)', () => {
  const NOON = new Date('2026-08-16T12:00:00Z');

  it('sweeping an orphan emits run.orphaned with the canonical key and no run.failed', async () => {
    const storage = new MemoryStorage();
    await storage.createSchedule(makeSchedule({ id: 'sched-1', lockedAt: null }));
    await storage.createRun({
      id: 'stale',
      taskName: 'a',
      runner: 'http',
      status: 'running',
      data: null,
      result: null,
      error: null,
      progress: null,
      log: null,
      artifacts: null,
      workerRef: null,
      attempt: 2,
      trigger: 'schedule',
      triggeredBy: null,
      scheduleId: 'sched-1',
      temporary: false,
      retryOf: null,
      startedAt: new Date('2026-08-16T09:00:00Z'),
      finishedAt: null,
    });
    const emitter = createOutboundEmitter({ storage, now: () => NOON });
    const runner: Runner = { async run() { return { status: 'succeeded' }; } };
    const engine = createEngine({ storage, runner, now: () => NOON, outbound: emitter });

    expect(await engine.runOrphanSweep()).toBe(1);

    const events = await listEvents(storage);
    expect(events.filter((e) => e.type === 'run.failed')).toHaveLength(0);
    const orphaned = events.filter((e) => e.type === 'run.orphaned');
    expect(orphaned).toHaveLength(1);
    expect(orphaned[0]!.id).toBe(outboundEventId('run.orphaned:stale'));
    expect(orphaned[0]!.taskName).toBe('a');
    expect(orphaned[0]!.scheduleId).toBe('sched-1');
    expect(orphaned[0]!.runId).toBe('stale');
    expect(orphaned[0]!.payload).toMatchObject({
      version: 1,
      event: 'run.orphaned',
      type: 'run.orphaned',
      task: { name: 'a', runner: 'http' },
      run: { id: 'stale', status: 'failed', attempt: 2, error: ORPHANED_RUN_ERROR, scheduleId: 'sched-1' },
    });
  });
});
