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

  it('source task is also checked against its source ceiling at run start (narrowed after import → failed(ceiling), no retry)', async () => {
    const storage = new MemoryStorage();
    const task = makeTask({
      name: 'src:worker',
      runner: 'process',
      origin: 'source:src',
      schedule: { kind: 'interval', ms: 600_000 },
      nextRunAt: NOW,
      config: { command: ['bash', 'sync.sh'] },
    });
    await seed(storage, task);
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node', 'bash'] } } });
    const baseSource = {
      id: 'src',
      type: 'process' as const,
      state: 'ok' as const,
      lastError: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    await storage.putSource({ ...baseSource, data: { ceiling: { runners: { process: ['node'] } } } });
    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);
    expect(calls).toEqual([]);
    const runs = await storage.listRuns();
    expect(runs[0]!.status).toBe('failed');
    expect(runs[0]!.error).toMatch(/^ceiling: .*process/);
    expect((await storage.getSchedule('src:worker'))!.retryCount).toBe(0);

    // operator widens the source ceiling in storage (no restart, same engine) → run goes through
    await storage.putSource({ ...baseSource, data: { ceiling: { runners: { process: ['node', 'bash'] } } } });
    const run = await engine.triggerTask('src:worker', {});
    expect(run!.status).toBe('succeeded');
    expect(calls).toEqual(['src:worker']);
  });

  it('source maxParallelRuns caps in-flight runs of the source: excess run fails with ceiling:, no retry; freed slot runs', async () => {
    const storage = new MemoryStorage();
    const mk = (name: string) =>
      makeTask({
        name,
        runner: 'process',
        origin: 'source:src',
        schedule: { kind: 'interval', ms: 600_000 },
        nextRunAt: NOW,
        config: { command: ['node', `${name}.mjs`] },
        retry: { maxAttempts: 3, backoffMs: 1000 },
      });
    await seed(storage, mk('src:a'));
    await seed(storage, mk('src:b'));
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    await storage.putSource({
      id: 'src',
      type: 'process',
      state: 'ok',
      lastError: null,
      data: { ceiling: { runners: { process: ['node'] }, maxParallelRuns: 1 } },
      createdAt: NOW,
      updatedAt: NOW,
    });
    // one run of the source is still in flight → the cap is reached
    await storage.createRun({
      id: 'in-flight',
      taskName: 'src:a',
      runner: 'process',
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
      scheduleId: 'src:a',
      temporary: false,
      retryOf: null,
    });
    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    await engine.runOnce(NOW);
    expect(calls).toEqual([]);
    const blocked = (await storage.listRuns()).find((r) => r.taskName === 'src:b')!;
    expect(blocked.status).toBe('failed');
    expect(blocked.error).toMatch(/^ceiling: .*maxParallelRuns 1/);
    expect((await storage.getSchedule('src:b'))!.retryCount).toBe(0);
    // no retry planned: the schedule slot moved past the 600s interval, not the 1s backoff
    const schedAfter = (await storage.getSchedule('src:b'))!;
    expect(schedAfter.nextRunAt!.getTime()).toBeGreaterThanOrEqual(NOW.getTime() + 600_000 - 1000);

    // the in-flight run finishes → the slot is free → the task runs
    await storage.finishRun('in-flight', { status: 'succeeded' });
    const ok = await engine.triggerTask('src:b', {});
    expect(ok!.status).toBe('succeeded');
    expect(calls).toEqual(['src:b']);
  });

  it('maxParallelRuns: cap=2 lets two in-flight runs through, queued runs count as in-flight, no source record means no cap', async () => {
    const storage = new MemoryStorage();
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    await storage.putSource({
      id: 'src',
      type: 'process',
      state: 'ok',
      lastError: null,
      data: { ceiling: { runners: { process: ['node'] }, maxParallelRuns: 2 } },
      createdAt: NOW,
      updatedAt: NOW,
    });
    const mk = (name: string) =>
      makeTask({
        name,
        runner: 'process',
        origin: name.split(':')[0] === 'src' ? 'source:src' : 'source:other',
        schedule: null,
        nextRunAt: null,
        config: { command: ['node', `${name.replace(':', '-')}.mjs`] },
      });
    await storage.upsertTask(mk('src:a'));
    await storage.upsertTask(mk('src:b'));
    await storage.upsertTask(mk('src:c'));
    await storage.upsertTask(mk('other:zzz'));

    const inFlightRow = (id: string, taskName: string, status: 'running' | 'queued') => ({
      id,
      taskName,
      runner: 'process',
      startedAt: NOW,
      finishedAt: null,
      status,
      data: null,
      result: null,
      error: null,
      progress: null,
      log: null,
      artifacts: null,
      workerRef: null,
      attempt: 1,
      trigger: 'schedule' as const,
      triggeredBy: null,
      scheduleId: taskName,
      temporary: false,
      retryOf: null,
    });
    // one running + one queued (async) run of the source → the cap of 2 is reached
    await storage.createRun(inFlightRow('r1', 'src:a', 'running'));
    await storage.createRun(inFlightRow('r2', 'src:b', 'queued'));

    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    const blocked = await engine.triggerTask('src:c', {});
    expect(blocked!.status).toBe('failed');
    expect(blocked!.error).toMatch(/^ceiling: .*maxParallelRuns 2/);
    expect(calls).toEqual([]);

    // a source without a ceiling record is not capped at all
    const other = await engine.triggerTask('other:zzz', {});
    expect(other!.status).toBe('succeeded');
    expect(calls).toEqual(['other:zzz']);

    // one in-flight finishes → below the cap → src:c runs
    await storage.finishRun('r1', { status: 'succeeded' });
    const ok = await engine.triggerTask('src:c', {});
    expect(ok!.status).toBe('succeeded');
  });

  it('maxParallelRuns race: concurrent dispatches of one source never exceed the cap (exactly one of two wins)', async () => {
    const storage = new MemoryStorage();
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    await storage.putSource({
      id: 'src',
      type: 'process',
      state: 'ok',
      lastError: null,
      data: { ceiling: { runners: { process: ['node'] }, maxParallelRuns: 1 } },
      createdAt: NOW,
      updatedAt: NOW,
    });
    const mk = (name: string) =>
      makeTask({
        name,
        runner: 'process',
        origin: 'source:src',
        schedule: null,
        nextRunAt: null,
        config: { command: ['node', `${name.replace(':', '-')}.mjs`] },
      });
    await storage.upsertTask(mk('src:a'));
    await storage.upsertTask(mk('src:b'));

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls: string[] = [];
    const runner: Runner = {
      async run(task) {
        calls.push(task.name);
        await gate;
        return { status: 'succeeded' };
      },
    };
    const engine = createEngine({ storage, runner, now: () => NOW });

    // both triggers pass the pre-check before either run row exists, then both create a row
    const p1 = engine.triggerTask('src:a', {});
    const p2 = engine.triggerTask('src:b', {});
    await new Promise((resolve) => setTimeout(resolve, 25));
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    const results = [r1!, r2!];
    expect(results.filter((r) => r.status === 'succeeded')).toHaveLength(1);
    const failed = results.filter((r) => r.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.error).toMatch(/^ceiling: .*maxParallelRuns 1/);
    expect(calls).toHaveLength(1);
  });

  it('maxParallelRuns late competitor: a dispatch arriving while a same-source run is already inside the runner is rejected', async () => {
    const storage = new MemoryStorage();
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    await storage.putSource({
      id: 'src',
      type: 'process',
      state: 'ok',
      lastError: null,
      data: { ceiling: { runners: { process: ['node'] }, maxParallelRuns: 1 } },
      createdAt: NOW,
      updatedAt: NOW,
    });
    const mk = (name: string) =>
      makeTask({
        name,
        runner: 'process',
        origin: 'source:src',
        schedule: null,
        nextRunAt: null,
        config: { command: ['node', `${name.replace(':', '-')}.mjs`] },
      });
    await storage.upsertTask(mk('src:a'));
    await storage.upsertTask(mk('src:b'));

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls: string[] = [];
    const runner: Runner = {
      async run(task) {
        calls.push(task.name);
        await gate;
        return { status: 'succeeded' };
      },
    };
    const engine = createEngine({ storage, runner, now: () => NOW });

    const first = engine.triggerTask('src:a', {});
    // wait until src:a is inside the runner (its run row exists, lock released)
    await new Promise((resolve) => setTimeout(resolve, 20));
    const late = await engine.triggerTask('src:b', {});
    expect(late!.status).toBe('failed');
    expect(late!.error).toMatch(/^ceiling: .*maxParallelRuns 1/);
    expect(calls).toEqual(['src:a']);
    release();
    expect((await first)!.status).toBe('succeeded');
  });

  it('maxParallelRuns: a slow createRun for one task does not let a concurrent dispatch slip past the cap (mutex)', async () => {
    const storage = new MemoryStorage();
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    await storage.putSource({
      id: 'src',
      type: 'process',
      state: 'ok',
      lastError: null,
      data: { ceiling: { runners: { process: ['node'] }, maxParallelRuns: 1 } },
      createdAt: NOW,
      updatedAt: NOW,
    });
    const mk = (name: string) =>
      makeTask({
        name,
        runner: 'process',
        origin: 'source:src',
        schedule: null,
        nextRunAt: null,
        config: { command: ['node', `${name.replace(':', '-')}.mjs`] },
      });
    await storage.upsertTask(mk('src:a'));
    await storage.upsertTask(mk('src:b'));

    // widen the check-then-act window: the first dispatch's createRun is slow, so a
    // second dispatch runs its pre-check while no run row exists yet
    const origCreateRun = storage.createRun.bind(storage);
    storage.createRun = async (run) => {
      if (run.taskName === 'src:a') await new Promise((resolve) => setTimeout(resolve, 80));
      return origCreateRun(run);
    };

    let active = 0;
    let maxActive = 0;
    const calls: string[] = [];
    const runner: Runner = {
      async run(task) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        calls.push(task.name);
        await new Promise((resolve) => setTimeout(resolve, 150));
        active -= 1;
        return { status: 'succeeded' };
      },
    };
    const engine = createEngine({ storage, runner, now: () => NOW });

    // explicit, strictly later `now` for the second dispatch — a tie on startedAt
    // would let a random-UUID rank sort mask the race
    const p1 = engine.triggerTask('src:a', {}, NOW);
    await new Promise((resolve) => setTimeout(resolve, 1));
    const p2 = engine.triggerTask('src:b', {}, new Date(NOW.getTime() + 1000));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(maxActive).toBe(1);
    const results = [r1!, r2!];
    expect(results.filter((r) => r.status === 'failed' && /^ceiling: .*maxParallelRuns 1/.test(r.error ?? ''))).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('maxParallelRuns: a run rejected by the ceiling does not hold a slot (its failed row is terminal immediately)', async () => {
    const storage = new MemoryStorage();
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    await storage.putSource({
      id: 'src',
      type: 'process',
      state: 'ok',
      lastError: null,
      data: { ceiling: { runners: { process: ['node'] }, maxParallelRuns: 2 } },
      createdAt: NOW,
      updatedAt: NOW,
    });
    const mk = (name: string, command: string[]) =>
      makeTask({ name, runner: 'process', origin: 'source:src', schedule: null, nextRunAt: null, config: { command } });
    await storage.upsertTask(mk('src:a', ['node', 'a.mjs']));
    await storage.upsertTask(mk('src:bad', ['bash', 'evil.sh'])); // fails the runner ceiling
    await storage.upsertTask(mk('src:c', ['node', 'c.mjs']));

    // slow terminal write (network DB): the window where a rejected run's row
    // would still look in-flight if it were created as `running`
    const origFinishRun = storage.finishRun.bind(storage);
    storage.finishRun = async (id, finish) => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return origFinishRun(id, finish);
    };
    await storage.createRun({
      id: 'inflight-a',
      taskName: 'src:a',
      runner: 'process',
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
      scheduleId: 'src:a',
      temporary: false,
      retryOf: null,
    });

    const { runner, calls } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW });

    const bad = engine.triggerTask('src:bad', {});
    await new Promise((resolve) => setTimeout(resolve, 20)); // src:bad rejected, finishRun still sleeping
    const c = await engine.triggerTask('src:c', {});
    expect(c!.status).toBe('succeeded');
    expect(calls).toEqual(['src:c']);
    expect((await bad)!.error).toMatch(/^ceiling: .*process/);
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
