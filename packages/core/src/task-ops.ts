import { skipOverdueSlots } from './reschedule.js';
import type { Storage } from './storage.js';
import type { RunRecord, ScheduleRecord, TaskRecord } from './types.js';

/**
 * Task operations over the {@link Storage} seam — the queue-ops surface from
 * books Phase 3 (pause/resume/disable/enable + delete). Thin read-modify-write
 * on the paused/disabled flags; fine for single-replica v1.
 *
 * Pause has TWO levels (decision 2026-08-18, AND semantics): `pauseTask` is the
 * family stop (repair window — stops every schedule of the task), `pauseSchedule`
 * stops one instance (one tenant). `resume` clears only its own level.
 */
export interface TaskOps {
  pauseTask(name: string): Promise<void>;
  resumeTask(name: string): Promise<void>;
  pauseSchedule(id: string): Promise<void>;
  resumeSchedule(id: string): Promise<void>;
  disableTask(name: string): Promise<void>;
  enableTask(name: string): Promise<void>;
  deleteTask(name: string): Promise<void>;
  getTask(name: string): Promise<TaskRecord | null>;
  getSchedule(id: string): Promise<ScheduleRecord | null>;
  listTasks(): Promise<TaskRecord[]>;
  getRun(runId: string): Promise<RunRecord | null>;
}

export function createTaskOps(storage: Storage, options: { now?: () => Date } = {}): TaskOps {
  const clock = options.now ?? (() => new Date());
  const setFlag = async (name: string, patch: Partial<TaskRecord>): Promise<void> => {
    const task = await storage.getTask(name);
    if (!task) return; // idempotent: pausing a missing task is a no-op
    await storage.upsertTask({ ...task, ...patch });
  };

  return {
    // resume also re-plans its overdue slots (issue:251): clearing the flag
    // alone left `nextRunAt` in the past, so the task never fired again while
    // every surface read "active".
    pauseTask: (name) => setFlag(name, { paused: true }),
    resumeTask: async (name) => {
      if (!(await storage.getTask(name))) return; // idempotent no-op — do not scan for a task that is gone
      await setFlag(name, { paused: false });
      await skipOverdueSlots(storage, clock(), (s) => s.taskName === name);
    },
    pauseSchedule: (id) => storage.updateSchedule(id, { paused: true }),
    resumeSchedule: async (id) => {
      await storage.updateSchedule(id, { paused: false });
      await skipOverdueSlots(storage, clock(), (s) => s.id === id);
    },
    // marked as operator intent: sync only ever clears its own 'sync' flag
    // (task:4218) — a hand-stop must survive every re-sync
    disableTask: (name) => setFlag(name, { disabled: true, disabledBy: 'operator' }),
    enableTask: (name) => setFlag(name, { disabled: false, disabledBy: null }),
    deleteTask: (name) => storage.deleteTask(name),
    getTask: (name) => storage.getTask(name),
    getSchedule: (id) => storage.getSchedule(id),
    listTasks: () => storage.listTasks(),
    getRun: (runId) => storage.getRun(runId),
  };
}
