import { describe, expect, it } from 'vitest';
import { createTaskOps } from '../src/task-ops.js';
import { MemoryStorage } from './helpers/memory-storage.js';
import { makeSchedule, makeTask } from '../src/storage-contract.js';

describe('task ops (queue-ops, books Phase 3)', () => {
  it('pause/resume toggles the paused flag', async () => {
    const storage = new MemoryStorage();
    const ops = createTaskOps(storage);
    await storage.upsertTask(makeTask());

    await ops.pauseTask('task-a');
    expect((await storage.getTask('task-a'))!.paused).toBe(true);
    expect((await ops.listTasks())[0]!.paused).toBe(true);

    await ops.resumeTask('task-a');
    expect((await storage.getTask('task-a'))!.paused).toBe(false);
  });

  it('pauseSchedule/resumeSchedule toggle only the schedule flag (AND semantics: levels are independent)', async () => {
    const storage = new MemoryStorage();
    const ops = createTaskOps(storage);
    await storage.createSchedule(makeSchedule());

    await ops.pauseSchedule('sched-1');
    expect((await ops.getSchedule('sched-1'))!.paused).toBe(true);
    expect((await storage.getTask('task-a'))).toBeNull(); // schedule-only — the task row is untouched

    await ops.resumeSchedule('sched-1');
    expect((await ops.getSchedule('sched-1'))!.paused).toBe(false);
    // an unknown schedule is an idempotent no-op (updateSchedule contract)
    await expect(ops.pauseSchedule('nope')).resolves.toBeUndefined();
  });

  it('disable/enable toggles the disabled flag', async () => {
    const storage = new MemoryStorage();
    const ops = createTaskOps(storage);
    await storage.upsertTask(makeTask());

    await ops.disableTask('task-a');
    expect((await storage.getTask('task-a'))!.disabled).toBe(true);

    await ops.enableTask('task-a');
    expect((await storage.getTask('task-a'))!.disabled).toBe(false);
  });

  it('marks a manual disable as operator intent (sync must never clear it — task:4218)', async () => {
    const storage = new MemoryStorage();
    const ops = createTaskOps(storage);
    await storage.upsertTask(makeTask());

    await ops.disableTask('task-a');
    expect((await storage.getTask('task-a'))!.disabledBy).toBe('operator');

    await ops.enableTask('task-a');
    expect((await storage.getTask('task-a'))!.disabledBy ?? null).toBeNull();
  });

  // issue:251 — the resume that left the task dead on prod: the flag flips back,
  // nextRunAt stays in the past (schedule lock held by an orphaned run / a
  // missed window), and nothing ever fires again.
  describe('resume reschedules an overdue slot (issue:251)', () => {
    const NOON = new Date('2026-08-16T12:00:00Z');
    const opsAt = (storage: MemoryStorage) => createTaskOps(storage, { now: () => NOON });
    const recurring = () =>
      makeSchedule({ schedule: { kind: 'interval', ms: 60_000 }, nextRunAt: new Date('2026-08-16T11:00:00Z') });

    it('resumeTask moves an overdue recurring schedule to the next FUTURE slot', async () => {
      const storage = new MemoryStorage();
      const ops = opsAt(storage);
      await storage.upsertTask(makeTask({ paused: true }));
      await storage.createSchedule(recurring());

      await ops.resumeTask('task-a');

      const s = (await ops.getSchedule('sched-1'))!;
      expect(s.paused).toBe(false);
      expect(s.nextRunAt!.getTime()).toBe(Date.parse('2026-08-16T12:01:00Z')); // now + 60s
      // the task row the operator reads moves with its schedules
      expect((await ops.getTask('task-a'))!.nextRunAt!.getTime()).toBe(Date.parse('2026-08-16T12:01:00Z'));
    });

    it('resumeSchedule reschedules only its own schedule', async () => {
      const storage = new MemoryStorage();
      const ops = opsAt(storage);
      await storage.createSchedule({ ...recurring(), paused: true });
      await storage.createSchedule({ ...recurring(), id: 'sched-2', paused: true });

      await ops.resumeSchedule('sched-1');

      expect((await ops.getSchedule('sched-1'))!.nextRunAt!.getTime()).toBe(Date.parse('2026-08-16T12:01:00Z'));
      expect((await ops.getSchedule('sched-2'))!.nextRunAt!.getTime()).toBe(Date.parse('2026-08-16T11:00:00Z'));
    });

    it('leaves a FUTURE slot alone (a resume must not postpone a healthy schedule)', async () => {
      const storage = new MemoryStorage();
      const ops = opsAt(storage);
      await storage.upsertTask(makeTask({ paused: true }));
      await storage.createSchedule({ ...recurring(), nextRunAt: new Date('2026-08-16T12:30:00Z') });

      await ops.resumeTask('task-a');

      expect((await ops.getSchedule('sched-1'))!.nextRunAt!.getTime()).toBe(Date.parse('2026-08-16T12:30:00Z'));
    });

    it('keeps a one-shot slot due (it carries an operator intent and must play once)', async () => {
      const storage = new MemoryStorage();
      const ops = opsAt(storage);
      const at = new Date('2026-08-16T11:00:00Z');
      await storage.upsertTask(makeTask({ paused: true }));
      await storage.createSchedule({ ...recurring(), schedule: { kind: 'once', at } });

      await ops.resumeTask('task-a');

      expect((await ops.getSchedule('sched-1'))!.nextRunAt).toEqual(at);
    });

    it('keeps a pending retry due (same reason as one-shots — never drop real work)', async () => {
      const storage = new MemoryStorage();
      const ops = opsAt(storage);
      await storage.upsertTask(makeTask({ paused: true }));
      await storage.createSchedule({ ...recurring(), retryCount: 1 });

      await ops.resumeTask('task-a');

      expect((await ops.getSchedule('sched-1'))!.nextRunAt!.getTime()).toBe(Date.parse('2026-08-16T11:00:00Z'));
    });

    it('keeps an in-flight slot alone (the lock owner decides, not the resume)', async () => {
      const storage = new MemoryStorage();
      const ops = opsAt(storage);
      await storage.upsertTask(makeTask({ paused: true }));
      await storage.createSchedule({ ...recurring(), lockedAt: new Date('2026-08-16T11:59:00Z') });

      await ops.resumeTask('task-a');

      expect((await ops.getSchedule('sched-1'))!.nextRunAt!.getTime()).toBe(Date.parse('2026-08-16T11:00:00Z'));
    });

    it('never pulls the task row backwards over a deferred past slot', async () => {
      const storage = new MemoryStorage();
      const ops = opsAt(storage);
      await storage.upsertTask(makeTask({ paused: true, nextRunAt: new Date('2026-08-16T11:30:00Z') }));
      await storage.createSchedule({ ...recurring(), schedule: { kind: 'once', at: new Date('2026-08-16T10:00:00Z') } });

      await ops.resumeTask('task-a');

      // the overdue recurring sibling advanced, the deferred one-shot stayed past —
      // the row keeps its own (later) value instead of jumping back to 10:00
      expect((await ops.getTask('task-a'))!.nextRunAt!.getTime()).toBe(Date.parse('2026-08-16T11:30:00Z'));
    });

    it('is a cheap no-op for an unknown task (no schedule scan, no write)', async () => {
      const storage = new MemoryStorage();
      const ops = opsAt(storage);
      await storage.createSchedule(recurring());

      await expect(ops.resumeTask('nope')).resolves.toBeUndefined();

      expect((await ops.getSchedule('sched-1'))!.nextRunAt!.getTime()).toBe(Date.parse('2026-08-16T11:00:00Z'));
    });
  });

  it('getTask returns null for a missing task', async () => {
    const storage = new MemoryStorage();
    const ops = createTaskOps(storage);
    expect(await ops.getTask('nope')).toBeNull();
  });

  it('deleteTask removes a task', async () => {
    const storage = new MemoryStorage();
    const ops = createTaskOps(storage);
    await storage.upsertTask(makeTask());

    await ops.deleteTask('task-a');
    expect(await ops.getTask('task-a')).toBeNull();
  });
});
