import { describe, expect, it } from 'vitest';
import { createEngine } from '../src/engine.js';
import type { RunOutcome, Runner, RunnerRunHooks } from '../src/engine.js';
import { makeSchedule, makeTask, makeWebhook } from '../src/storage-contract.js';
import type { DeliveryRecord, ScheduleRecord, TaskRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-12-17T12:00:00Z');
const WH_ID = 'wh_abc';
const SLOT_ID = `wh:${WH_ID}:d1`;

function makeRunner(outcome: RunOutcome = { status: 'succeeded' }) {
  const calls: Array<{ task: TaskRecord; runId: string }> = [];
  const runner: Runner = {
    async run(task: TaskRecord, runId: string, _startedAt: Date, _hooks?: RunnerRunHooks) {
      calls.push({ task, runId });
      return outcome;
    },
  };
  return { runner, calls };
}

function task(over: Partial<TaskRecord> = {}): TaskRecord {
  return makeTask({
    name: 'deploy',
    schedule: { kind: 'once', at: NOW },
    nextRunAt: NOW,
    ...over,
  });
}

function slot(over: Partial<ScheduleRecord> = {}): ScheduleRecord {
  return makeSchedule({
    id: SLOT_ID,
    taskName: 'deploy',
    schedule: { kind: 'once', at: NOW },
    nextRunAt: NOW,
    fileManaged: false,
    ...over,
  });
}

function delivery(over: Partial<DeliveryRecord> = {}): DeliveryRecord {
  return {
    id: 'drow-d1',
    webhookId: WH_ID,
    deliveryId: 'd1',
    receivedAt: NOW,
    status: 'scheduled',
    reason: null,
    reasonCode: null,
    payloadDigest: 'x',
    payloadSize: 2,
    payload: '{}',
    scheduleId: SLOT_ID,
    data: null,
    ...over,
  };
}

async function seed(storage: MemoryStorage, opts: { task?: TaskRecord | null; delivery?: DeliveryRecord | null; slot?: ScheduleRecord | null; webhook?: boolean } = {}) {
  if (opts.webhook !== false) await storage.createWebhook(makeWebhook({ id: WH_ID, taskName: 'deploy' }));
  const t = opts.task === undefined ? task() : opts.task;
  if (t) await storage.upsertTask(t);
  const d = opts.delivery === undefined ? delivery() : opts.delivery;
  if (d) await storage.recordDelivery(d);
  const s = opts.slot === undefined ? slot() : opts.slot;
  if (s) await storage.createDerivedSlot(s);
}

describe('engine wh: dispatch (task:5554)', () => {
  it('CAS scheduled→dispatched and trims payload to <=64KB on dispatch', async () => {
    const storage = new MemoryStorage();
    const big = 'p'.repeat(70 * 1024);
    await seed(storage, { delivery: delivery({ payload: big, payloadSize: big.length }) });
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);

    expect(calls).toHaveLength(1);
    const d = (await storage.getDeliveryByKey(WH_ID, 'd1'))!;
    expect(d.status).toBe('dispatched');
    expect(Buffer.byteLength(d.payload)).toBeLessThanOrEqual(64 * 1024);
    // run is projected by scheduleId, no bindDeliveryRun field
    const runs = await storage.listRuns({ scheduleId: SLOT_ID });
    expect(runs).toHaveLength(1);
  });

  it('missing delivery is a no-op — the slot still dispatches', async () => {
    const storage = new MemoryStorage();
    await seed(storage, { delivery: null });
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);
    expect(calls).toHaveLength(1);
  });

  it('already dispatched delivery is not rolled back to scheduled', async () => {
    const storage = new MemoryStorage();
    await seed(storage, { delivery: delivery({ status: 'dispatched' }) });
    const { runner } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);
    expect((await storage.getDeliveryByKey(WH_ID, 'd1'))!.status).toBe('dispatched');
  });
});

describe('engine wh: tick task checks (task:5555)', () => {
  it('task missing → failed(task-missing) + slot deleted, no run', async () => {
    const storage = new MemoryStorage();
    await seed(storage, { task: null });
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);

    expect(calls).toHaveLength(0);
    const d = (await storage.getDeliveryByKey(WH_ID, 'd1'))!;
    expect(d.status).toBe('failed');
    expect(d.reasonCode).toBe('task-missing');
    expect(await storage.getSchedule(SLOT_ID)).toBeNull();
  });

  it('task disabled → failed(task-disabled) + slot deleted', async () => {
    const storage = new MemoryStorage();
    await seed(storage, { task: task({ disabled: true }) });
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);

    expect(calls).toHaveLength(0);
    const d = (await storage.getDeliveryByKey(WH_ID, 'd1'))!;
    expect(d.status).toBe('failed');
    expect(d.reasonCode).toBe('task-disabled');
    expect(await storage.getSchedule(SLOT_ID)).toBeNull();
  });

  it('task paused → slot waits, delivery stays scheduled; after resume it fires', async () => {
    const storage = new MemoryStorage();
    await seed(storage, { task: task({ paused: true }) });
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);
    expect(calls).toHaveLength(0);
    expect((await storage.getDeliveryByKey(WH_ID, 'd1'))!.status).toBe('scheduled');
    expect(await storage.getSchedule(SLOT_ID)).not.toBeNull();

    await storage.upsertTask(task({ paused: false }));
    await engine.runOnce(NOW);
    expect(calls).toHaveLength(1);
    expect((await storage.getDeliveryByKey(WH_ID, 'd1'))!.status).toBe('dispatched');
  });

  it('regular schedule behaviour is unchanged (task.disabled does not fail/delete a non-wh slot)', async () => {
    const storage = new MemoryStorage();
    await storage.upsertTask(task({ name: 'plain', disabled: true }));
    await storage.createSchedule(makeSchedule({ id: 'plain', taskName: 'plain', schedule: { kind: 'once', at: NOW }, nextRunAt: NOW }));
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);
    expect(calls).toHaveLength(1);
    expect(await storage.getSchedule('plain')).not.toBeNull();
  });
});

describe('engine wh: retirement / at-least-once (task:5556)', () => {
  it('completeScheduleRun with retryPlan null deletes the derived slot', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    const { runner } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);
    expect(await storage.getSchedule(SLOT_ID)).toBeNull();
    expect((await storage.getDeliveryByKey(WH_ID, 'd1'))!.status).toBe('dispatched');
  });

  it('retry keeps the slot alive; final failure retires it and marks delivery failed', async () => {
    const storage = new MemoryStorage();
    const retry = { maxAttempts: 2, backoffMs: 1000, multiplier: 1 };
    await seed(storage, { task: task({ retry }) });
    const { runner, calls } = makeRunner({ status: 'failed', error: 'boom' });
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);
    expect(calls).toHaveLength(1);
    const waiting = (await storage.getSchedule(SLOT_ID))!;
    expect(waiting).not.toBeNull();
    expect(waiting.retryCount).toBe(1);
    expect(waiting.nextRunAt!.getTime()).toBeGreaterThan(NOW.getTime());

    // second attempt at nextRunAt → retries exhausted → terminal
    const later = waiting.nextRunAt!;
    await engine.runOnce(new Date(later.getTime() + 1));
    expect(calls).toHaveLength(2);
    expect(await storage.getSchedule(SLOT_ID)).toBeNull();
    const d = (await storage.getDeliveryByKey(WH_ID, 'd1'))!;
    expect(d.status).toBe('failed');
    expect(Buffer.byteLength(d.payload)).toBeLessThanOrEqual(64 * 1024);
  });

  it('orphan crash: slot survives recoverOrphanRuns and fires again; both runs projected', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    const { runner, calls } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    // simulate a crashed process: run left running, chunk locked in the past
    await storage.createRun({
      id: 'crashed-run',
      taskName: 'deploy',
      runner: 'http',
      startedAt: NOW,
      finishedAt: null,
      status: 'running',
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
      scheduleId: SLOT_ID,
      temporary: false,
      retryOf: null,
    });
    await storage.updateSchedule(SLOT_ID, { lockedAt: NOW });

    await engine.recoverOrphanRuns(NOW);
    expect(await storage.getSchedule(SLOT_ID)).not.toBeNull();

    await engine.runOnce(NOW);
    expect(calls).toHaveLength(1);
    const runs = await storage.listRuns({ scheduleId: SLOT_ID });
    expect(runs).toHaveLength(2);
  });

  it('manual retryRun (scheduleId null) does not enter the delivery projection', async () => {
    const storage = new MemoryStorage();
    await seed(storage);
    const { runner } = makeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);
    const [first] = await storage.listRuns({ scheduleId: SLOT_ID });
    const retried = await engine.retryRun(first!.id, {}, NOW);
    expect(retried!.scheduleId).toBeNull();
    const projected = await storage.listRuns({ scheduleId: SLOT_ID });
    expect(projected).toHaveLength(1);
  });
});
