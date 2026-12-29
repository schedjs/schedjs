import { describe, expect, it, vi } from 'vitest';
import { createEngine } from '../src/engine.js';
import type { EngineEvent, PollResult, RunOutcome, Runner } from '../src/engine.js';
import { createOutboundEmitter } from '../src/outbound/emit.js';
import { outboundEventId } from '../src/outbound/events.js';
import { makeTask } from '../src/storage-contract.js';
import type { Storage } from '../src/storage.js';
import type { OutboundEventRecord, ScheduleRecord, TaskRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');

async function seed(storage: Storage, task: TaskRecord, patch: Partial<ScheduleRecord> = {}): Promise<void> {
  await storage.upsertTask(task);
  if (task.schedule) {
    await storage.createSchedule(
      Object.assign(
        {
          id: task.name,
          taskName: task.name,
          schedule: task.schedule,
          tz: task.tz,
          data: null,
          externalId: null,
          dedupKey: null,
          nextRunAt: task.nextRunAt,
          lastRunAt: task.lastRunAt,
          lockedAt: task.lockedAt,
          failCount: task.failCount,
          priority: task.priority,
          retry: task.retry,
          onOverlap: task.onOverlap ?? null,
          retryCount: task.retryCount,
          lastRunId: task.lastRunId,
          paused: task.paused,
          disabled: task.disabled,
          fileManaged: true,
        },
        patch,
      ) as ScheduleRecord,
    );
  }
}

function makeRunner(impl?: Runner['run'], pollImpl?: (runId: string, statusUrl: string) => Promise<PollResult>) {
  const calls: Array<{ taskName: string; runId: string }> = [];
  const runner: Runner = {
    async run(task, runId, _startedAt, hooks) {
      calls.push({ taskName: task.name, runId });
      return impl ? impl(task, runId, _startedAt, hooks) : { status: 'succeeded' as const };
    },
    async poll(runId, statusUrl) {
      return pollImpl ? pollImpl(runId, statusUrl) : { status: 'succeeded' as const };
    },
  };
  return { runner, calls };
}

function makeEmitter(storage: Storage, opts: { enabled?: boolean; retryDelaysMs?: number[] } = {}) {
  const fanout: OutboundEventRecord[] = [];
  const nudges: number[] = [];
  const logs: string[] = [];
  const emitter = createOutboundEmitter({
    storage,
    now: () => NOW,
    fanout: (e) => {
      fanout.push(e);
    },
    nudge: () => {
      nudges.push(1);
    },
    log: (m) => {
      logs.push(m);
    },
    ...(opts.enabled !== undefined ? { enabled: opts.enabled } : {}),
    ...(opts.retryDelaysMs !== undefined ? { retryDelaysMs: opts.retryDelaysMs } : {}),
  });
  return { emitter, fanout, nudges, logs };
}

async function events(storage: Storage): Promise<OutboundEventRecord[]> {
  return (await storage.listOutboundEvents({ limit: 200 })).items;
}

describe('outbound emitter (task:6071)', () => {
  const startedFields = {
    task: { name: 'task-a', runner: 'http' },
    run: {
      id: 'run-1',
      attempt: 1,
      trigger: 'schedule' as const,
      scheduleId: 'sched-1',
      startedAt: NOW,
      triggeredBy: null,
    },
  };

  it('appends FIFO: an un-awaited emit still lands before a later awaited one', async () => {
    const storage = new MemoryStorage();
    const order: string[] = [];
    const emitter = createOutboundEmitter({
      storage,
      now: () => NOW,
      fanout: (e) => {
        order.push(e.type);
      },
    });

    const first = emitter.emit('queue.paused', { pausedAt: NOW, startPaused: true });
    const second = emitter.emit('queue.resumed', {
      pausedMs: 1000,
      skippedSchedules: 0,
      deferredRuns: 0,
      occurredAt: NOW,
    });
    await Promise.all([first, second]);

    expect(order).toEqual(['queue.paused', 'queue.resumed']);
  });

  it('appends the event, runs the fanout hook and nudges the worker', async () => {
    const storage = new MemoryStorage();
    const { emitter, fanout, nudges, logs } = makeEmitter(storage);

    await emitter.emit('run.started', startedFields);

    const list = await events(storage);
    expect(list).toHaveLength(1);
    const ev = list[0]!;
    expect(ev.id).toBe(outboundEventId('run.started:run-1:1'));
    expect(ev.type).toBe('run.started');
    expect(ev.contractVersion).toBe(1);
    expect(ev.occurredAt).toEqual(NOW);
    expect(ev.createdAt).toEqual(NOW);
    expect(ev.taskName).toBe('task-a');
    expect(ev.scheduleId).toBe('sched-1');
    expect(ev.runId).toBe('run-1');
    expect(ev.fanoutDone).toBe(false);
    expect(ev.fanoutAttempts).toBe(0);
    expect(ev.payload).toMatchObject({ version: 1, event: 'run.started', type: 'run.started' });
    expect(fanout).toHaveLength(1);
    expect(fanout[0]!.id).toBe(ev.id);
    expect(nudges).toHaveLength(1);
    expect(logs).toEqual([]);
  });

  it('enabled=false turns the whole layer off: no append, no fanout, no nudge', async () => {
    const storage = new MemoryStorage();
    const { emitter, fanout, nudges } = makeEmitter(storage, { enabled: false });
    expect(emitter.enabled).toBe(false);

    await emitter.emit('run.started', startedFields);

    expect(await events(storage)).toHaveLength(0);
    expect(fanout).toHaveLength(0);
    expect(nudges).toHaveLength(0);
  });

  it('retries a failing append 3 attempts with backoff, then logs and resolves (never throws)', async () => {
    const appendOutboundEvent = vi.fn().mockRejectedValue(new Error('storage down'));
    const fanout = vi.fn();
    const nudge = vi.fn();
    const logs: string[] = [];
    const emitter = createOutboundEmitter({
      storage: { appendOutboundEvent } as unknown as Storage,
      now: () => NOW,
      fanout,
      nudge,
      retryDelaysMs: [1, 2],
      log: (m) => logs.push(m),
    });

    await expect(emitter.emit('run.started', startedFields)).resolves.toBeUndefined();

    expect(appendOutboundEvent).toHaveBeenCalledTimes(3);
    expect(fanout).not.toHaveBeenCalled();
    expect(nudge).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes('storage down'))).toBe(true);
  });

  it('recovers when a later append attempt succeeds', async () => {
    const storage = new MemoryStorage();
    const real = storage.appendOutboundEvent.bind(storage);
    const appendOutboundEvent = vi
      .fn()
      .mockRejectedValueOnce(new Error('blip'))
      .mockImplementationOnce((ev: OutboundEventRecord) => real(ev));
    const fanout: OutboundEventRecord[] = [];
    const emitter = createOutboundEmitter({
      storage: { appendOutboundEvent } as unknown as Storage,
      now: () => NOW,
      fanout: (e) => {
        fanout.push(e);
      },
      retryDelaysMs: [1, 1],
    });

    await emitter.emit('run.started', startedFields);

    expect(appendOutboundEvent).toHaveBeenCalledTimes(2);
    expect(fanout).toHaveLength(1);
    expect(await events(storage)).toHaveLength(1);
  });

  it('a duplicate reconcilable emit (created:false) still fans out — the hook is idempotent repair', async () => {
    const storage = new MemoryStorage();
    const { emitter, fanout, nudges } = makeEmitter(storage);

    await emitter.emit('run.started', startedFields);
    await emitter.emit('run.started', startedFields);

    expect(await events(storage)).toHaveLength(1);
    expect(fanout).toHaveLength(2);
    expect(nudges).toHaveLength(2);
  });

  it('a throwing fanout hook is swallowed and logged; the emit still resolves', async () => {
    const storage = new MemoryStorage();
    const logs: string[] = [];
    const emitter = createOutboundEmitter({
      storage,
      now: () => NOW,
      fanout: () => {
        throw new Error('fanout boom');
      },
      nudge: () => {},
      log: (m) => logs.push(m),
    });

    await expect(emitter.emit('run.started', startedFields)).resolves.toBeUndefined();
    expect(await events(storage)).toHaveLength(1);
    expect(logs.some((l) => l.includes('fanout boom'))).toBe(true);
  });
});

describe('engine outbound seams (task:6071)', () => {
  it('successful schedule run emits run.started then run.succeeded with canonical ids', async () => {
    const storage = new MemoryStorage();
    await seed(storage, makeTask({ nextRunAt: NOW }));
    const { emitter } = makeEmitter(storage);
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, outbound: emitter });

    await engine.runOnce(NOW);

    const list = await events(storage);
    const started = list.find((e) => e.type === 'run.started')!;
    const succeeded = list.find((e) => e.type === 'run.succeeded')!;
    expect(started).toBeDefined();
    expect(succeeded).toBeDefined();
    expect(list).toHaveLength(2);
    expect(calls).toHaveLength(1);

    expect(started.id).toBe(outboundEventId(`run.started:${calls[0]!.runId}:1`));
    expect(started.taskName).toBe('task-a');
    expect(started.scheduleId).toBe('task-a');
    expect(started.runId).toBe(calls[0]!.runId);
    expect(started.occurredAt).toEqual(NOW);
    expect(started.payload).toEqual({
      version: 1,
      event: 'run.started',
      type: 'run.started',
      timestamp: NOW.toISOString(),
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: calls[0]!.runId,
        status: 'running',
        attempt: 1,
        trigger: 'schedule',
        scheduleId: 'task-a',
        startedAt: NOW.toISOString(),
        triggeredBy: null,
      },
    });

    expect(succeeded.id).toBe(outboundEventId(`run.succeeded:${calls[0]!.runId}:1`));
    expect(succeeded.runId).toBe(calls[0]!.runId);
    expect(succeeded.payload).toMatchObject({
      version: 1,
      event: 'run.succeeded',
      type: 'run.succeeded',
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: calls[0]!.runId,
        status: 'succeeded',
        attempt: 1,
        error: null,
        scheduleId: 'task-a',
      },
    });
    expect('previousFailures' in (succeeded.payload as Record<string, unknown>)).toBe(false);
  });

  it('manual trigger emits run.started with trigger=manual and triggeredBy', async () => {
    const storage = new MemoryStorage();
    await seed(storage, makeTask({ nextRunAt: NOW }));
    const { emitter } = makeEmitter(storage);
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, outbound: emitter });

    await engine.triggerTask('task-a', { triggeredBy: 'operator:vitya' });

    const started = (await events(storage)).find((e) => e.type === 'run.started')!;
    expect(started.payload).toMatchObject({
      task: { name: 'task-a', runner: 'http' },
      run: {
        id: calls[0]!.runId,
        status: 'running',
        attempt: 1,
        trigger: 'manual',
        scheduleId: null,
        triggeredBy: 'operator:vitya',
      },
    });
    expect(started.scheduleId).toBeNull();
  });

  it('a terminal failure emits run.failed with with the incremented consecutiveFailures streak', async () => {
    const storage = new MemoryStorage();
    await seed(storage, makeTask({ nextRunAt: NOW }));
    const { emitter } = makeEmitter(storage);
    const { runner } = makeRunner(async () => ({ status: 'failed', error: 'boom' }));
    const engine = createEngine({ storage, runner, now: () => NOW, outbound: emitter });

    await engine.runOnce(NOW);
    await engine.runOnce(new Date(NOW.getTime() + 24 * 3600 * 1000));

    const failed = (await events(storage)).filter((e) => e.type === 'run.failed');
    expect(failed).toHaveLength(2);
    expect(failed.map((e) => (e.payload as Record<string, unknown>).consecutiveFailures).sort()).toEqual([1, 2]);
    for (const ev of failed) {
      expect(ev.payload).toMatchObject({
        task: { name: 'task-a', runner: 'http' },
        run: { status: 'failed', attempt: 1, error: 'boom', scheduleId: 'task-a' },
      });
    }
  });

  it('a retry-pending failure emits run.retry.scheduled instead of run.failed', async () => {
    const storage = new MemoryStorage();
    await seed(storage, makeTask({ nextRunAt: NOW, retry: { maxAttempts: 2, backoffMs: 1000 } }));
    const { emitter } = makeEmitter(storage);
    const { runner } = makeRunner(async () => ({ status: 'failed', error: 'boom' }));
    const engine = createEngine({ storage, runner, now: () => NOW, outbound: emitter });

    await engine.runOnce(NOW);

    const list = await events(storage);
    expect(list.map((e) => e.type).sort()).toEqual(['run.retry.scheduled', 'run.started']);
    const retry = list.find((e) => e.type === 'run.retry.scheduled')!;
    expect(retry.id).toMatch(/^evt_[0-9a-f]{12}$/);
    expect(retry.payload).toEqual({
      version: 1,
      event: 'run.retry.scheduled',
      type: 'run.retry.scheduled',
      timestamp: NOW.toISOString(),
      task: { name: 'task-a', runner: 'http' },
      run: { id: expect.any(String), attempt: 1, error: 'boom' },
      nextRunAt: new Date(NOW.getTime() + 1000).toISOString(),
      backoffMs: 1000,
    });
  });

  it('a cancelled run emits run.cancelled', async () => {
    const storage = new MemoryStorage();
    await seed(storage, makeTask({ nextRunAt: NOW }));
    const { emitter } = makeEmitter(storage);
    const { runner } = makeRunner(async () => ({ status: 'cancelled', error: 'cancelled by operator' }));
    const engine = createEngine({ storage, runner, now: () => NOW, outbound: emitter });

    await engine.runOnce(NOW);

    const cancelled = (await events(storage)).find((e) => e.type === 'run.cancelled')!;
    expect(cancelled.payload).toMatchObject({
      run: { status: 'cancelled', attempt: 1, error: 'cancelled by operator', scheduleId: 'task-a' },
    });
  });

  it('a late dispatch emits schedule.missed with scheduledAt and delayMs', async () => {
    const storage = new MemoryStorage();
    const scheduledAt = new Date('2026-08-16T09:00:00Z');
    await seed(
      storage,
      makeTask({
        schedule: { kind: 'cron', cron: '0 9 * * *' },
        nextRunAt: scheduledAt,
        lastRunAt: new Date('2026-08-15T09:00:00Z'),
      }),
    );
    const { emitter } = makeEmitter(storage);
    const { runner } = makeRunner();
    const fiveMinutesLate = new Date(scheduledAt.getTime() + 5 * 60 * 1000);
    const engine = createEngine({ storage, runner, now: () => fiveMinutesLate, outbound: emitter });

    await engine.runOnce(fiveMinutesLate);

    const missed = (await events(storage)).find((e) => e.type === 'schedule.missed')!;
    expect(missed.taskName).toBe('task-a');
    expect(missed.scheduleId).toBe('task-a');
    expect(missed.payload).toEqual({
      version: 1,
      event: 'schedule.missed',
      type: 'schedule.missed',
      timestamp: scheduledAt.toISOString(),
      task: { name: 'task-a', runner: 'http' },
      schedule: { id: 'task-a', scheduledAt: scheduledAt.toISOString(), delayMs: 5 * 60 * 1000 },
    });
  });

  it('an overlap-skipped slot emits schedule.overlap-skipped with the live run id', async () => {
    const storage = new MemoryStorage();
    await seed(storage, makeTask({ onOverlap: 'skip', nextRunAt: new Date(NOW.getTime() - 60_000) }));
    const { emitter } = makeEmitter(storage);
    const accepted: RunOutcome = {
      status: 'accepted',
      statusUrl: 'http://worker:3000/status/r1',
      pollIntervalMs: 1000,
    };
    const { runner } = makeRunner(
      async () => accepted,
      async () => ({ status: 'running' }) as PollResult,
    );
    const engine = createEngine({ storage, runner, now: () => NOW, outbound: emitter });

    await engine.triggerTask('task-a');
    await engine.runOnce(NOW);

    const skipped = (await events(storage)).find((e) => e.type === 'schedule.overlap-skipped')!;
    expect(skipped).toBeDefined();
    expect(skipped.scheduleId).toBe('task-a');
    expect(skipped.payload).toMatchObject({
      task: { name: 'task-a', runner: 'http' },
      schedule: { id: 'task-a', slotAt: new Date(NOW.getTime() - 60_000).toISOString() },
      run: { id: expect.any(String) },
    });
  });

  it('pause/resume emit queue.paused and queue.resumed system events', async () => {
    const storage = new MemoryStorage();
    const { emitter } = makeEmitter(storage);
    const { runner } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, outbound: emitter });

    engine.pause(NOW, { startPaused: true });
    const resumedAt = new Date(NOW.getTime() + 60_000);
    await engine.resume(resumedAt); // awaits the FIFO queue — pause lands first

    const list = await events(storage);
    const paused = list.find((e) => e.type === 'queue.paused')!;
    const resumed = list.find((e) => e.type === 'queue.resumed')!;
    expect(paused.taskName).toBeNull();
    expect(paused.payload).toEqual({
      version: 1,
      event: 'queue.paused',
      type: 'queue.paused',
      timestamp: NOW.toISOString(),
      pausedAt: NOW.toISOString(),
      startPaused: true,
    });
    expect(resumed.payload).toEqual({
      version: 1,
      event: 'queue.resumed',
      type: 'queue.resumed',
      timestamp: resumedAt.toISOString(),
      pausedMs: 60_000,
      skippedSchedules: 0,
      deferredRuns: 0,
    });
  });

  it('enabled=false on the engine emitter writes no events at all', async () => {
    const storage = new MemoryStorage();
    await seed(storage, makeTask({ nextRunAt: NOW }));
    const { emitter } = makeEmitter(storage, { enabled: false });
    const { runner } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, outbound: emitter });

    await engine.runOnce(NOW);

    expect(await events(storage)).toHaveLength(0);
    expect((await storage.listRuns()).map((r) => r.status)).toEqual(['succeeded']);
  });

  it('a broken outbound append never breaks the run', async () => {
    const storage = new MemoryStorage();
    await seed(storage, makeTask({ nextRunAt: NOW }));
    const logs: string[] = [];
    const emitter = createOutboundEmitter({
      storage: {
        appendOutboundEvent: async () => {
          throw new Error('outbound storage exploded');
        },
      } as unknown as Storage,
      now: () => NOW,
      retryDelaysMs: [1, 1],
      log: (m) => logs.push(m),
    });
    const { runner } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, outbound: emitter });

    await expect(engine.runOnce(NOW)).resolves.toBeUndefined();

    expect((await storage.listRuns()).map((r) => r.status)).toEqual(['succeeded']);
    expect(logs.some((l) => l.includes('outbound storage exploded'))).toBe(true);
  });

  it('a non-outbound engine emits nothing (no emitter configured)', async () => {
    const storage = new MemoryStorage();
    await seed(storage, makeTask({ nextRunAt: NOW }));
    const { runner } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    const seen: EngineEvent[] = [];
    await engine.runOnce(NOW);
    expect(await events(storage)).toHaveLength(0);
    expect(seen).toHaveLength(0);
  });
});
