import { describe, expect, it } from 'vitest';
import { createEngine } from '../src/engine.js';
import type { Runner, RunOutcome } from '../src/engine.js';
import type { Storage } from '../src/storage.js';
import type { TaskRecord } from '../src/types.js';
import { GLOBAL_POLICY_ID } from '../src/policy.js';
import { makeTask } from '../src/storage-contract.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');

async function seed(storage: Storage, task: TaskRecord): Promise<void> {
  await storage.upsertTask(task);
  if (task.schedule) {
    await storage.createSchedule({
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
    });
  }
}

function fakeRunner(): { runner: Runner; calls: string[] } {
  const calls: string[] = [];
  const runner: Runner = {
    async run(task): Promise<RunOutcome> {
      calls.push(task.name);
      return { status: 'succeeded' };
    },
  };
  return { runner, calls };
}

const evilTask = makeTask({
  name: 'evil',
  runner: 'process',
  schedule: { kind: 'interval', ms: 600_000 },
  nextRunAt: NOW,
  config: { command: ['bash', 'evil.sh'] },
  retry: { maxAttempts: 3, backoffMs: 1000 },
});

const okTask = makeTask({
  name: 'ok',
  runner: 'process',
  schedule: { kind: 'interval', ms: 600_000 },
  nextRunAt: NOW,
  config: { command: ['node', 'worker.mjs'] },
});

describe('engine — runtime policy ceiling at run start (task:5785, AC6)', () => {
  it('fails a run outside the global ceiling with error "ceiling: ...", no retry, runner not called', async () => {
    const storage = new MemoryStorage();
    await seed(storage, evilTask);
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);

    const runs = await storage.listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe('failed');
    expect(runs[0]!.error?.startsWith('ceiling:')).toBe(true);
    expect(runs[0]!.error).toMatch(/process/);
    expect(calls).toEqual([]);

    // no retry planned: retryCount reset, next slot is the regular schedule advance
    const sched = (await storage.getSchedule('evil'))!;
    expect(sched.retryCount).toBe(0);
    expect(sched.nextRunAt!.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it('runs a task inside the ceiling normally', async () => {
    const storage = new MemoryStorage();
    await seed(storage, okTask);
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);

    expect(calls).toEqual(['ok']);
    const runs = await storage.listRuns();
    expect(runs[0]!.status).toBe('succeeded');
  });

  it('enforces the ceiling on manual triggers too', async () => {
    const storage = new MemoryStorage();
    await seed(storage, evilTask);
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    const run = await engine.triggerTask('evil', {}, NOW);
    expect(run!.status).toBe('failed');
    expect(run!.error?.startsWith('ceiling:')).toBe(true);
    expect(calls).toEqual([]);
  });

  it('policy edits in storage take effect on the next dispatch without a restart', async () => {
    const storage = new MemoryStorage();
    await seed(storage, evilTask);
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);
    expect(calls).toEqual([]);

    // operator widens the ceiling in storage (no restart, same engine)
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node', 'bash'] } } });
    const run = await engine.triggerTask('evil', {}, NOW);
    expect(run!.status).toBe('succeeded');
    expect(calls).toEqual(['evil']);
  });

  it('a malformed stored policy fails closed with a ceiling: error', async () => {
    const storage = new MemoryStorage();
    await seed(storage, okTask);
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: ['not', 'an', 'object'] });
    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);
    expect(calls).toEqual([]);
    const runs = await storage.listRuns();
    expect(runs[0]!.status).toBe('failed');
    expect(runs[0]!.error).toMatch(/^ceiling: .*malformed/);
  });

  it('legacy tasks.json/api tasks are checked against the global ceiling only (no source ceiling lookup)', async () => {
    const storage = new MemoryStorage();
    const legacy = makeTask({
      name: 'legacy',
      runner: 'process',
      origin: 'tasks.json',
      schedule: { kind: 'interval', ms: 600_000 },
      nextRunAt: NOW,
      config: { command: ['node', 'worker.mjs'] },
    });
    const manual = makeTask({
      name: 'manual',
      runner: 'process',
      origin: 'api',
      schedule: null,
      nextRunAt: null,
      config: { command: ['node', 'worker.mjs'] },
    });
    await seed(storage, legacy);
    await storage.upsertTask(manual);
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    // rows under ids that collide with a legacy origin must NOT act as a source ceiling
    await storage.putPolicy({ id: 'legacy', data: { runners: { process: ['deno'] } } });
    await storage.putPolicy({ id: 'api', data: { runners: { process: ['deno'] } } });
    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);
    expect(calls).toEqual(['legacy']);
    const run = await engine.triggerTask('manual');
    expect(run!.status).toBe('succeeded');
    expect(calls).toEqual(['legacy', 'manual']);

    // control: the same global policy denying the command still fails legacy tasks
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['deno'] } } });
    const denied = await engine.triggerTask('manual');
    expect(denied!.status).toBe('failed');
    expect(denied!.error).toMatch(/^ceiling: /);
  });

  it('without a policy row legacy tasks run unrestricted', async () => {
    const storage = new MemoryStorage();
    await seed(storage, evilTask);
    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });
    await engine.runOnce(NOW);
    expect(calls).toEqual(['evil']);
  });
});
