/** Run status vocabulary shared by every sched UI item (Admin API /runs statuses). */
export const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

const LABELS: Record<RunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const TERMINAL: ReadonlySet<RunStatus> = new Set(['succeeded', 'failed', 'cancelled']);

export function isRunStatus(value: unknown): value is RunStatus {
  return typeof value === 'string' && (RUN_STATUSES as readonly string[]).includes(value);
}

export function statusLabel(status: RunStatus): string {
  return LABELS[status];
}

export function isTerminalStatus(status: RunStatus): boolean {
  return TERMINAL.has(status);
}

export interface RunAttemptShape {
  attempt?: number | undefined;
  retryOf?: string | null | undefined;
}

/** Attempt number of a run; 1 when the run does not carry an attempt. */
export function attemptOf(run: RunAttemptShape): number {
  const n = run.attempt;
  return typeof n === 'number' && Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

/** A run is a retry/retry-of-retry when it points at a parent run or attempt > 1. */
export function isRetry(run: RunAttemptShape): boolean {
  if (typeof run.retryOf === 'string' && run.retryOf.trim().length > 0) return true;
  return attemptOf(run) > 1;
}

export type RunStatusTone = 'neutral' | 'info' | 'success' | 'error' | 'muted';

const TONES: Record<RunStatus, RunStatusTone> = {
  queued: 'muted',
  running: 'info',
  succeeded: 'success',
  failed: 'error',
  cancelled: 'neutral',
};

/** Semantic tone key per run status (color comes from the consumer's theme tokens). */
export function runStatusTone(status: RunStatus): RunStatusTone {
  return TONES[status];
}

/** Clamps a progress value into 0..100; returns null when progress is not a finite number. */
export function clampProgress(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0) return 0;
  if (value > 100) return 100;
  return Math.round(value);
}
