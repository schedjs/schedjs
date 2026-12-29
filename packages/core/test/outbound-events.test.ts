import { describe, it, expect } from 'vitest';
import { OUTBOUND_EVENT_TYPES, OUTBOUND_EVENTS, outboundEventId } from '../src/outbound/events.js';
import { ORPHANED_RUN_ERROR } from '../src/engine.js';
import * as core from '../src/index.js';

const TASK = { name: 'task-a', runner: 'http' };
const iso = (s: string) => new Date(s);
const T0 = '2026-08-16T09:00:00.000Z';
const T1 = '2026-08-16T09:00:01.250Z';

describe('outbound event registry (canon §23 C3, task:6070)', () => {
  it('registers exactly the 12 canon types, contractVersion 1, descriptions, reconcilable flags', () => {
    expect([...OUTBOUND_EVENT_TYPES].sort()).toEqual(
      [
        'run.started',
        'run.succeeded',
        'run.failed',
        'run.cancelled',
        'run.orphaned',
        'run.retry.scheduled',
        'schedule.missed',
        'schedule.overlap-skipped',
        'sync.failed',
        'queue.paused',
        'queue.resumed',
        'subscription.disabled',
      ].sort(),
    );
    expect(Object.keys(OUTBOUND_EVENTS).sort()).toEqual([...OUTBOUND_EVENT_TYPES].sort());
    for (const type of OUTBOUND_EVENT_TYPES) {
      const def = OUTBOUND_EVENTS[type];
      expect(def.type).toBe(type);
      expect(def.contractVersion).toBe(1);
      expect(typeof def.description).toBe('string');
      expect(def.description.length).toBeGreaterThan(0);
      expect(typeof def.reconcilable).toBe('boolean');
    }
    const reconcilable = OUTBOUND_EVENT_TYPES.filter((t) => OUTBOUND_EVENTS[t].reconcilable).sort();
    expect(reconcilable).toEqual(
      ['run.started', 'run.succeeded', 'run.failed', 'run.cancelled', 'run.orphaned', 'subscription.disabled'].sort(),
    );
  });

  it('ORPHANED_RUN_ERROR is exported from engine and matches the canon literal', () => {
    expect(ORPHANED_RUN_ERROR).toBe('orphaned run — no live worker holds it');
    expect(core.ORPHANED_RUN_ERROR).toBe(ORPHANED_RUN_ERROR);
  });

  it('run.started builds the flat envelope with externalId', () => {
    const draft = OUTBOUND_EVENTS['run.started'].build({
      task: TASK,
      run: {
        id: 'run-1',
        attempt: 1,
        trigger: 'schedule',
        scheduleId: 'sched-1',
        startedAt: iso(T0),
        triggeredBy: 'operator:vitya',
      },
      externalId: 'ext-7',
    });
    expect(draft.type).toBe('run.started');
    expect(draft.contractVersion).toBe(1);
    expect(draft.occurredAt).toEqual(iso(T0));
    expect(draft.taskName).toBe('task-a');
    expect(draft.scheduleId).toBe('sched-1');
    expect(draft.externalId).toBe('ext-7');
    expect(draft.runId).toBe('run-1');
    expect(draft.id).toMatch(/^evt_[0-9a-f]{24}$/);
    expect(draft.payload).toEqual({
      version: 1,
      event: 'run.started',
      type: 'run.started',
      timestamp: T0,
      externalId: 'ext-7',
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: 'run-1',
        status: 'running',
        attempt: 1,
        trigger: 'schedule',
        scheduleId: 'sched-1',
        startedAt: T0,
        triggeredBy: 'operator:vitya',
      },
    });
  });

  it('run.succeeded includes previousFailures only when > 0', () => {
    const base = {
      task: TASK,
      run: {
        id: 'run-1',
        attempt: 2,
        startedAt: iso(T0),
        finishedAt: iso(T1),
        scheduleId: null,
      },
    };
    const recovered = OUTBOUND_EVENTS['run.succeeded'].build({ ...base, previousFailures: 2 });
    expect(recovered.payload).toEqual({
      version: 1,
      event: 'run.succeeded',
      type: 'run.succeeded',
      timestamp: T1,
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: 'run-1',
        status: 'succeeded',
        attempt: 2,
        error: null,
        startedAt: T0,
        finishedAt: T1,
        scheduleId: null,
      },
      previousFailures: 2,
    });
    expect(recovered.scheduleId).toBeNull();
    expect(recovered.externalId).toBeNull();

    const clean = OUTBOUND_EVENTS['run.succeeded'].build({ ...base, previousFailures: 0 });
    expect('previousFailures' in clean.payload).toBe(false);
    expect(clean.payload).toEqual({
      version: 1,
      event: 'run.succeeded',
      type: 'run.succeeded',
      timestamp: T1,
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: 'run-1',
        status: 'succeeded',
        attempt: 2,
        error: null,
        startedAt: T0,
        finishedAt: T1,
        scheduleId: null,
      },
    });
  });

  it('run.failed carries error and consecutiveFailures', () => {
    const draft = OUTBOUND_EVENTS['run.failed'].build({
      task: TASK,
      run: { id: 'run-2', attempt: 3, error: 'boom', startedAt: iso(T0), finishedAt: iso(T1), scheduleId: 'sched-2' },
      consecutiveFailures: 3,
    });
    expect(draft.payload).toEqual({
      version: 1,
      event: 'run.failed',
      type: 'run.failed',
      timestamp: T1,
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: 'run-2',
        status: 'failed',
        attempt: 3,
        error: 'boom',
        startedAt: T0,
        finishedAt: T1,
        scheduleId: 'sched-2',
      },
      consecutiveFailures: 3,
    });
    expect(draft.scheduleId).toBe('sched-2');
  });

  it('run.cancelled carries error (null allowed)', () => {
    const draft = OUTBOUND_EVENTS['run.cancelled'].build({
      task: TASK,
      run: { id: 'run-3', attempt: 1, error: null, startedAt: iso(T0), finishedAt: iso(T1), scheduleId: null },
    });
    expect(draft.payload).toEqual({
      version: 1,
      event: 'run.cancelled',
      type: 'run.cancelled',
      timestamp: T1,
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: 'run-3',
        status: 'cancelled',
        attempt: 1,
        error: null,
        startedAt: T0,
        finishedAt: T1,
        scheduleId: null,
      },
    });
  });

  it('run.orphaned pins the frozen ORPHANED_RUN_ERROR and keys on runId only', () => {
    const fields = {
      task: TASK,
      run: { id: 'run-4', attempt: 1, startedAt: iso(T0), finishedAt: iso(T1), scheduleId: 'sched-4' },
    };
    const draft = OUTBOUND_EVENTS['run.orphaned'].build(fields);
    expect(draft.payload).toEqual({
      version: 1,
      event: 'run.orphaned',
      type: 'run.orphaned',
      timestamp: T1,
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: 'run-4',
        status: 'failed',
        attempt: 1,
        error: ORPHANED_RUN_ERROR,
        startedAt: T0,
        finishedAt: T1,
        scheduleId: 'sched-4',
      },
    });
    // key is run.orphaned:<runId> — attempt does not change the id
    const again = OUTBOUND_EVENTS['run.orphaned'].build({
      task: TASK,
      run: { id: 'run-4', attempt: 9, startedAt: iso(T0), finishedAt: iso(T1), scheduleId: 'sched-4' },
    });
    expect(again.id).toBe(draft.id);
  });

  it('run.retry.scheduled is transient (random 12-hex id) with nextRunAt/backoffMs', () => {
    const fields = {
      task: TASK,
      run: { id: 'run-5', attempt: 1, error: 'boom' },
      nextRunAt: iso('2026-08-16T09:05:00.000Z'),
      backoffMs: 1500,
      occurredAt: iso(T0),
    };
    const draft = OUTBOUND_EVENTS['run.retry.scheduled'].build(fields);
    expect(draft.id).toMatch(/^evt_[0-9a-f]{12}$/);
    expect(draft.payload).toEqual({
      version: 1,
      event: 'run.retry.scheduled',
      type: 'run.retry.scheduled',
      timestamp: T0,
      task: { name: 'task-a', runner: 'http' },
      run: { id: 'run-5', attempt: 1, error: 'boom' },
      nextRunAt: '2026-08-16T09:05:00.000Z',
      backoffMs: 1500,
    });
    const other = OUTBOUND_EVENTS['run.retry.scheduled'].build(fields);
    expect(other.id).not.toBe(draft.id);
  });

  it('schedule.missed and schedule.overlap-skipped shapes', () => {
    const missed = OUTBOUND_EVENTS['schedule.missed'].build({
      task: TASK,
      schedule: { id: 'sched-1', scheduledAt: iso(T0), delayMs: 5000 },
    });
    expect(missed.payload).toEqual({
      version: 1,
      event: 'schedule.missed',
      type: 'schedule.missed',
      timestamp: T0,
      task: { name: 'task-a', runner: 'http' },
      schedule: { id: 'sched-1', scheduledAt: T0, delayMs: 5000 },
    });
    expect(missed.scheduleId).toBe('sched-1');
    expect(missed.taskName).toBe('task-a');

    const overlap = OUTBOUND_EVENTS['schedule.overlap-skipped'].build({
      task: TASK,
      schedule: { id: 'sched-1', slotAt: iso(T1) },
      run: { id: 'run-6' },
    });
    expect(overlap.payload).toEqual({
      version: 1,
      event: 'schedule.overlap-skipped',
      type: 'schedule.overlap-skipped',
      timestamp: T1,
      task: { name: 'task-a', runner: 'http' },
      schedule: { id: 'sched-1', slotAt: T1 },
      run: { id: 'run-6' },
    });
    expect(overlap.scheduleId).toBe('sched-1');
    expect(overlap.runId).toBe('run-6');
  });

  it('system events carry no task and taskName null', () => {
    const sync = OUTBOUND_EVENTS['sync.failed'].build({
      error: 'ECONNREFUSED',
      consecutiveFailures: 1,
      occurredAt: iso(T0),
    });
    expect(sync.taskName).toBeNull();
    expect(sync.scheduleId).toBeNull();
    expect(sync.runId).toBeNull();
    expect(sync.payload).toEqual({
      version: 1,
      event: 'sync.failed',
      type: 'sync.failed',
      timestamp: T0,
      error: 'ECONNREFUSED',
      consecutiveFailures: 1,
    });

    const paused = OUTBOUND_EVENTS['queue.paused'].build({ pausedAt: iso(T0), startPaused: true });
    expect(paused.taskName).toBeNull();
    expect(paused.payload).toEqual({
      version: 1,
      event: 'queue.paused',
      type: 'queue.paused',
      timestamp: T0,
      pausedAt: T0,
      startPaused: true,
    });

    const resumed = OUTBOUND_EVENTS['queue.resumed'].build({
      pausedMs: 60000,
      skippedSchedules: 4,
      deferredRuns: 2,
      occurredAt: iso(T1),
    });
    expect(resumed.payload).toEqual({
      version: 1,
      event: 'queue.resumed',
      type: 'queue.resumed',
      timestamp: T1,
      pausedMs: 60000,
      skippedSchedules: 4,
      deferredRuns: 2,
    });
  });

  it('subscription.disabled keys on subscriptionId + disabledAt and carries the canonical reason', () => {
    const a = OUTBOUND_EVENTS['subscription.disabled'].build({
      subscription: { id: 'sub-1' },
      reason: 'gone',
      disabledAt: iso(T0),
    });
    expect(a.id).toMatch(/^evt_[0-9a-f]{24}$/);
    expect(a.taskName).toBeNull();
    expect(a.payload).toEqual({
      version: 1,
      event: 'subscription.disabled',
      type: 'subscription.disabled',
      timestamp: T0,
      subscription: { id: 'sub-1' },
      reason: 'gone',
    });
    const again = OUTBOUND_EVENTS['subscription.disabled'].build({
      subscription: { id: 'sub-1' },
      reason: 'gone',
      disabledAt: iso(T0),
    });
    expect(again.id).toBe(a.id);
    const otherAt = OUTBOUND_EVENTS['subscription.disabled'].build({
      subscription: { id: 'sub-1' },
      reason: 'auto',
      disabledAt: iso(T1),
    });
    expect(otherAt.id).not.toBe(a.id);
  });

  it('reconcilable ids are deterministic evt_<sha256(key)[:24]> per canon key', async () => {
    const { createHash } = await import('node:crypto');
    const sha = (k: string) => `evt_${createHash('sha256').update(k).digest('hex').slice(0, 24)}`;

    const started = OUTBOUND_EVENTS['run.started'].build({
      task: TASK,
      run: { id: 'run-9', attempt: 2, trigger: 'manual', scheduleId: null, startedAt: iso(T0), triggeredBy: null },
    });
    expect(started.id).toBe(sha('run.started:run-9:2'));
    // stable across rebuilds with the same key
    const startedAgain = OUTBOUND_EVENTS['run.started'].build({
      task: TASK,
      run: { id: 'run-9', attempt: 2, trigger: 'manual', scheduleId: null, startedAt: iso(T0), triggeredBy: null },
    });
    expect(startedAgain.id).toBe(started.id);

    const succeeded = OUTBOUND_EVENTS['run.succeeded'].build({
      task: TASK,
      run: { id: 'run-9', attempt: 2, startedAt: iso(T0), finishedAt: iso(T1), scheduleId: null },
    });
    expect(succeeded.id).toBe(sha('run.succeeded:run-9:2'));

    const failed = OUTBOUND_EVENTS['run.failed'].build({
      task: TASK,
      run: { id: 'run-9', attempt: 2, error: 'boom', startedAt: iso(T0), finishedAt: iso(T1), scheduleId: null },
      consecutiveFailures: 1,
    });
    expect(failed.id).toBe(sha('run.failed:run-9:2'));

    const cancelled = OUTBOUND_EVENTS['run.cancelled'].build({
      task: TASK,
      run: { id: 'run-9', attempt: 1, error: null, startedAt: iso(T0), finishedAt: iso(T1), scheduleId: null },
    });
    expect(cancelled.id).toBe(sha('run.cancelled:run-9:1'));

    const orphaned = OUTBOUND_EVENTS['run.orphaned'].build({
      task: TASK,
      run: { id: 'run-9', attempt: 1, startedAt: iso(T0), finishedAt: iso(T1), scheduleId: null },
    });
    expect(orphaned.id).toBe(sha('run.orphaned:run-9'));

    const disabled = OUTBOUND_EVENTS['subscription.disabled'].build({
      subscription: { id: 'sub-1' },
      reason: 'auto',
      disabledAt: iso(T1),
    });
    expect(disabled.id).toBe(sha(`subscription.disabled:sub-1:${T1}`));

    expect(outboundEventId('x:y')).toBe(sha('x:y'));
  });

  it('re-exports the registry from @schedjs/core (index.ts)', () => {
    expect(core.OUTBOUND_EVENTS).toBe(OUTBOUND_EVENTS);
    expect(core.OUTBOUND_EVENT_TYPES).toBe(OUTBOUND_EVENT_TYPES);
    expect(typeof core.ORPHANED_RUN_ERROR).toBe('string');
  });
});
