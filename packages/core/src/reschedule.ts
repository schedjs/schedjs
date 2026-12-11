import type { Storage } from './storage.js';
import { initialNextRun } from './tasks-json.js';
import type { ScheduleRecord } from './types.js';

export interface SkipResult {
  skippedSchedules: number;
  deferredRuns: number;
}

/** Page size for the overdue scan (a 1000+ schedule tenant must not silently skip only the first page). */
const SCAN_PAGE = 500;

/**
 * Advance every overdue recurring slot to its next FUTURE one — the "a freeze
 * ended, do not replay a stale window" rule. Used by the engine's queue resume
 * AND by the task/schedule resume paths (issue:251: a resume that left
 * `nextRunAt` in the past left the task dead while every flag read "active").
 *
 * One-shot slots and pending retries are real operator-visible work: they stay
 * due and play exactly once. A locked slot belongs to an in-flight run — its
 * owner decides. The task row's `nextRunAt` (what the operator reads) is moved
 * forward with its schedules.
 */
export async function skipOverdueSlots(
  storage: Storage,
  now: Date,
  match: (s: ScheduleRecord) => boolean = () => true,
): Promise<SkipResult> {
  const schedules: ScheduleRecord[] = [];
  for (let offset = 0; ; offset += SCAN_PAGE) {
    const page = await storage.listSchedules({ limit: SCAN_PAGE, offset });
    schedules.push(...page);
    if (page.length < SCAN_PAGE) break;
  }

  const advanced = new Map<string, Date | null>();
  const touchedTasks = new Set<string>();
  let skippedSchedules = 0;
  let deferredRuns = 0;
  for (const s of schedules) {
    if (!match(s) || s.nextRunAt === null || s.nextRunAt.getTime() > now.getTime()) continue;
    if (s.lockedAt !== null) continue; // an in-flight run's slot is not a lost slot
    if (s.paused || s.disabled) continue;
    if (s.schedule.kind === 'once' || s.retryCount > 0) {
      deferredRuns += 1;
      continue;
    }
    const next = initialNextRun(s.schedule, s.tz, now);
    await storage.updateSchedule(s.id, { nextRunAt: next });
    advanced.set(s.id, next);
    touchedTasks.add(s.taskName);
    skippedSchedules += 1;
  }

  for (const taskName of touchedTasks) {
    const task = await storage.getTask(taskName);
    if (!task) continue; // schedule survived but its task is gone — nothing to mirror
    const live = schedules
      .filter((s) => s.taskName === taskName && !s.paused && !s.disabled)
      .map((s) => (advanced.has(s.id) ? advanced.get(s.id) : s.nextRunAt))
      .filter((d): d is Date => d !== null);
    if (live.length === 0) continue;
    // Only ever move the row FORWARD: a deferred past slot (one-shot / pending
    // retry) or a sibling this scan cannot see must never pull it backwards.
    const stale = task.nextRunAt === null || task.nextRunAt.getTime() <= now.getTime();
    const earliest = new Date(Math.min(...live.map((d) => d.getTime())));
    if (stale && (task.nextRunAt === null || earliest.getTime() > task.nextRunAt.getTime())) {
      await storage.upsertTask({ ...task, nextRunAt: earliest });
    }
  }

  return { skippedSchedules, deferredRuns };
}
