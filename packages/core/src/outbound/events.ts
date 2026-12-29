import { createHash, randomBytes } from 'node:crypto';

/**
 * Outbound webhook event registry (canon §23 C3, requirements:266 AC1).
 *
 * Every event carries a flat envelope: `{version, event, type, timestamp, ...}`
 * where `event` is the transitional duplicate of `type` (deprecated at 1.0).
 * `externalId` sits at the top level only when it is not null; `task` is
 * `{name, runner}`; `run.error` / `run.scheduleId` / `run.triggeredBy` are
 * explicit nulls.
 *
 * Reconcilable events derive their id from the canonical key
 * (`evt_<sha256(key)[:24]>`), so a re-emit for the same key is idempotent in
 * storage; transient events get a random 12-hex id.
 */

export const OUTBOUND_CONTRACT_VERSION = 1 as const;

export type OutboundEventType =
  | 'run.started'
  | 'run.succeeded'
  | 'run.failed'
  | 'run.cancelled'
  | 'run.orphaned'
  | 'run.retry.scheduled'
  | 'schedule.missed'
  | 'schedule.overlap-skipped'
  | 'sync.failed'
  | 'queue.paused'
  | 'queue.resumed'
  | 'subscription.disabled';

export interface OutboundTaskRef {
  name: string;
  runner: string;
}

/** Storage-ready event draft (task:6071 emit) — id, index columns and the payload envelope. */
export interface OutboundEventDraft {
  id: string;
  type: OutboundEventType;
  contractVersion: number;
  occurredAt: Date;
  taskName: string | null;
  scheduleId: string | null;
  externalId: string | null;
  runId: string | null;
  payload: Record<string, unknown>;
}

export interface OutboundEventDefinition<F = never> {
  type: OutboundEventType;
  contractVersion: number;
  description: string;
  reconcilable: boolean;
  build(fields: F): OutboundEventDraft;
}

/** Deterministic id for a reconcilable event: `evt_<sha256(key)[:24]>`. */
export function outboundEventId(key: string): string {
  return `evt_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
}

/** Random id for a transient event: `evt_` + 12 hex chars. */
function transientEventId(): string {
  return `evt_${randomBytes(6).toString('hex')}`;
}

function iso(d: Date): string {
  return d.toISOString();
}

function taskPayload(task: OutboundTaskRef): Record<string, unknown> {
  return { name: task.name, runner: task.runner };
}

function envelope(
  type: OutboundEventType,
  occurredAt: Date,
  rest: Record<string, unknown>,
  externalId: string | null,
): Record<string, unknown> {
  return {
    version: OUTBOUND_CONTRACT_VERSION,
    event: type,
    type,
    timestamp: iso(occurredAt),
    ...(externalId === null ? {} : { externalId }),
    ...rest,
  };
}

// --- run.* ---

export interface RunStartedFields {
  task: OutboundTaskRef;
  run: {
    id: string;
    attempt: number;
    trigger: 'schedule' | 'manual';
    scheduleId: string | null;
    startedAt: Date;
    triggeredBy: string | null;
  };
  externalId?: string | null;
}

export interface RunSucceededFields {
  task: OutboundTaskRef;
  run: {
    id: string;
    attempt: number;
    startedAt: Date;
    finishedAt: Date;
    scheduleId: string | null;
  };
  previousFailures?: number;
  externalId?: string | null;
}

export interface RunFailedFields {
  task: OutboundTaskRef;
  run: {
    id: string;
    attempt: number;
    error: string;
    startedAt: Date;
    finishedAt: Date;
    scheduleId: string | null;
  };
  consecutiveFailures: number;
  externalId?: string | null;
}

export interface RunCancelledFields {
  task: OutboundTaskRef;
  run: {
    id: string;
    attempt: number;
    error: string | null;
    startedAt: Date;
    finishedAt: Date;
    scheduleId: string | null;
  };
  externalId?: string | null;
}

export interface RunOrphanedFields {
  task: OutboundTaskRef;
  run: {
    id: string;
    attempt: number;
    startedAt: Date;
    finishedAt: Date;
    scheduleId: string | null;
  };
  externalId?: string | null;
}

export interface RunRetryScheduledFields {
  task: OutboundTaskRef;
  run: { id: string; attempt: number; error: string };
  nextRunAt: Date;
  backoffMs: number;
  occurredAt: Date;
  externalId?: string | null;
}

// --- schedule.* / sync / queue / subscription ---

export interface ScheduleMissedFields {
  task: OutboundTaskRef;
  schedule: { id: string; scheduledAt: Date; delayMs: number };
  externalId?: string | null;
}

export interface ScheduleOverlapSkippedFields {
  task: OutboundTaskRef;
  schedule: { id: string; slotAt: Date };
  run: { id: string };
  externalId?: string | null;
}

export interface SyncFailedFields {
  error: string;
  consecutiveFailures: number;
  occurredAt: Date;
}

export interface QueuePausedFields {
  pausedAt: Date;
  startPaused: boolean;
}

export interface QueueResumedFields {
  pausedMs: number;
  skippedSchedules: number;
  deferredRuns: number;
  occurredAt: Date;
}

export interface SubscriptionDisabledFields {
  subscription: { id: string };
  reason: 'auto' | 'gone';
  disabledAt: Date;
}

const runStarted: OutboundEventDefinition<RunStartedFields> = {
  type: 'run.started',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'A run was dispatched (status=running)',
  reconcilable: true,
  build({ task, run, externalId = null }) {
    const occurredAt = run.startedAt;
    return {
      id: outboundEventId(`run.started:${run.id}:${run.attempt}`),
      type: 'run.started',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: task.name,
      scheduleId: run.scheduleId,
      externalId,
      runId: run.id,
      payload: envelope(
        'run.started',
        occurredAt,
        {
          task: taskPayload(task),
          run: {
            id: run.id,
            status: 'running',
            attempt: run.attempt,
            trigger: run.trigger,
            scheduleId: run.scheduleId,
            startedAt: iso(run.startedAt),
            triggeredBy: run.triggeredBy,
          },
        },
        externalId,
      ),
    };
  },
};

const runSucceeded: OutboundEventDefinition<RunSucceededFields> = {
  type: 'run.succeeded',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'A run finished successfully',
  reconcilable: true,
  build({ task, run, previousFailures = 0, externalId = null }) {
    const occurredAt = run.finishedAt;
    return {
      id: outboundEventId(`run.succeeded:${run.id}:${run.attempt}`),
      type: 'run.succeeded',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: task.name,
      scheduleId: run.scheduleId,
      externalId,
      runId: run.id,
      payload: envelope(
        'run.succeeded',
        occurredAt,
        {
          task: taskPayload(task),
          run: {
            id: run.id,
            status: 'succeeded',
            attempt: run.attempt,
            error: null,
            startedAt: iso(run.startedAt),
            finishedAt: iso(run.finishedAt),
            scheduleId: run.scheduleId,
          },
          ...(previousFailures > 0 ? { previousFailures } : {}),
        },
        externalId,
      ),
    };
  },
};

const runFailed: OutboundEventDefinition<RunFailedFields> = {
  type: 'run.failed',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'A run failed terminally (retries exhausted)',
  reconcilable: true,
  build({ task, run, consecutiveFailures, externalId = null }) {
    const occurredAt = run.finishedAt;
    return {
      id: outboundEventId(`run.failed:${run.id}:${run.attempt}`),
      type: 'run.failed',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: task.name,
      scheduleId: run.scheduleId,
      externalId,
      runId: run.id,
      payload: envelope(
        'run.failed',
        occurredAt,
        {
          task: taskPayload(task),
          run: {
            id: run.id,
            status: 'failed',
            attempt: run.attempt,
            error: run.error,
            startedAt: iso(run.startedAt),
            finishedAt: iso(run.finishedAt),
            scheduleId: run.scheduleId,
          },
          consecutiveFailures,
        },
        externalId,
      ),
    };
  },
};

const runCancelled: OutboundEventDefinition<RunCancelledFields> = {
  type: 'run.cancelled',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'A run was cancelled',
  reconcilable: true,
  build({ task, run, externalId = null }) {
    const occurredAt = run.finishedAt;
    return {
      id: outboundEventId(`run.cancelled:${run.id}:${run.attempt}`),
      type: 'run.cancelled',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: task.name,
      scheduleId: run.scheduleId,
      externalId,
      runId: run.id,
      payload: envelope(
        'run.cancelled',
        occurredAt,
        {
          task: taskPayload(task),
          run: {
            id: run.id,
            status: 'cancelled',
            attempt: run.attempt,
            error: run.error,
            startedAt: iso(run.startedAt),
            finishedAt: iso(run.finishedAt),
            scheduleId: run.scheduleId,
          },
        },
        externalId,
      ),
    };
  },
};

const runOrphaned: OutboundEventDefinition<RunOrphanedFields> = {
  type: 'run.orphaned',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'A run was orphaned — no live worker holds it',
  reconcilable: true,
  build({ task, run, externalId = null }) {
    const occurredAt = run.finishedAt;
    return {
      id: outboundEventId(`run.orphaned:${run.id}`),
      type: 'run.orphaned',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: task.name,
      scheduleId: run.scheduleId,
      externalId,
      runId: run.id,
      payload: envelope(
        'run.orphaned',
        occurredAt,
        {
          task: taskPayload(task),
          run: {
            id: run.id,
            status: 'failed',
            attempt: run.attempt,
            error: ORPHANED_RUN_ERROR,
            startedAt: iso(run.startedAt),
            finishedAt: iso(run.finishedAt),
            scheduleId: run.scheduleId,
          },
        },
        externalId,
      ),
    };
  },
};

/**
 * Error string the engine stamps on orphaned runs (canon §23 C3, shared with
 * engine.ts): `orphaned ⟺ status='failed' && error===ORPHANED_RUN_ERROR`.
 */
export const ORPHANED_RUN_ERROR = 'orphaned run — no live worker holds it';

const runRetryScheduled: OutboundEventDefinition<RunRetryScheduledFields> = {
  type: 'run.retry.scheduled',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'A failed attempt scheduled a retry',
  reconcilable: false,
  build({ task, run, nextRunAt, backoffMs, occurredAt, externalId = null }) {
    return {
      id: transientEventId(),
      type: 'run.retry.scheduled',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: task.name,
      scheduleId: null,
      externalId,
      runId: run.id,
      payload: envelope(
        'run.retry.scheduled',
        occurredAt,
        {
          task: taskPayload(task),
          run: { id: run.id, attempt: run.attempt, error: run.error },
          nextRunAt: iso(nextRunAt),
          backoffMs,
        },
        externalId,
      ),
    };
  },
};

const scheduleMissed: OutboundEventDefinition<ScheduleMissedFields> = {
  type: 'schedule.missed',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'A schedule slot was missed and skipped',
  reconcilable: false,
  build({ task, schedule, externalId = null }) {
    const occurredAt = schedule.scheduledAt;
    return {
      id: transientEventId(),
      type: 'schedule.missed',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: task.name,
      scheduleId: schedule.id,
      externalId,
      runId: null,
      payload: envelope(
        'schedule.missed',
        occurredAt,
        {
          task: taskPayload(task),
          schedule: { id: schedule.id, scheduledAt: iso(schedule.scheduledAt), delayMs: schedule.delayMs },
        },
        externalId,
      ),
    };
  },
};

const scheduleOverlapSkipped: OutboundEventDefinition<ScheduleOverlapSkippedFields> = {
  type: 'schedule.overlap-skipped',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'A schedule slot was skipped by the overlap policy',
  reconcilable: false,
  build({ task, schedule, run, externalId = null }) {
    const occurredAt = schedule.slotAt;
    return {
      id: transientEventId(),
      type: 'schedule.overlap-skipped',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: task.name,
      scheduleId: schedule.id,
      externalId,
      runId: run.id,
      payload: envelope(
        'schedule.overlap-skipped',
        occurredAt,
        {
          task: taskPayload(task),
          schedule: { id: schedule.id, slotAt: iso(schedule.slotAt) },
          run: { id: run.id },
        },
        externalId,
      ),
    };
  },
};

const syncFailed: OutboundEventDefinition<SyncFailedFields> = {
  type: 'sync.failed',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'Tasks sync failed (consecutiveFailures===1 is the first failure)',
  reconcilable: false,
  build({ error, consecutiveFailures, occurredAt }) {
    return {
      id: transientEventId(),
      type: 'sync.failed',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: null,
      scheduleId: null,
      externalId: null,
      runId: null,
      payload: envelope('sync.failed', occurredAt, { error, consecutiveFailures }, null),
    };
  },
};

const queuePaused: OutboundEventDefinition<QueuePausedFields> = {
  type: 'queue.paused',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'The queue was paused',
  reconcilable: false,
  build({ pausedAt, startPaused }) {
    return {
      id: transientEventId(),
      type: 'queue.paused',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt: pausedAt,
      taskName: null,
      scheduleId: null,
      externalId: null,
      runId: null,
      payload: envelope(
        'queue.paused',
        pausedAt,
        { pausedAt: iso(pausedAt), startPaused },
        null,
      ),
    };
  },
};

const queueResumed: OutboundEventDefinition<QueueResumedFields> = {
  type: 'queue.resumed',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'The queue was resumed',
  reconcilable: false,
  build({ pausedMs, skippedSchedules, deferredRuns, occurredAt }) {
    return {
      id: transientEventId(),
      type: 'queue.resumed',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt,
      taskName: null,
      scheduleId: null,
      externalId: null,
      runId: null,
      payload: envelope(
        'queue.resumed',
        occurredAt,
        { pausedMs, skippedSchedules, deferredRuns },
        null,
      ),
    };
  },
};

const subscriptionDisabled: OutboundEventDefinition<SubscriptionDisabledFields> = {
  type: 'subscription.disabled',
  contractVersion: OUTBOUND_CONTRACT_VERSION,
  description: 'A subscription was disabled automatically (410 auto / gone)',
  reconcilable: true,
  build({ subscription, reason, disabledAt }) {
    return {
      id: outboundEventId(`subscription.disabled:${subscription.id}:${iso(disabledAt)}`),
      type: 'subscription.disabled',
      contractVersion: OUTBOUND_CONTRACT_VERSION,
      occurredAt: disabledAt,
      taskName: null,
      scheduleId: null,
      externalId: null,
      runId: null,
      payload: envelope(
        'subscription.disabled',
        disabledAt,
        { subscription: { id: subscription.id }, reason },
        null,
      ),
    };
  },
};

/** Builder fields per event type — the `emit(type, fields)` contract. */
export interface OutboundEventFieldsMap {
  'run.started': RunStartedFields;
  'run.succeeded': RunSucceededFields;
  'run.failed': RunFailedFields;
  'run.cancelled': RunCancelledFields;
  'run.orphaned': RunOrphanedFields;
  'run.retry.scheduled': RunRetryScheduledFields;
  'schedule.missed': ScheduleMissedFields;
  'schedule.overlap-skipped': ScheduleOverlapSkippedFields;
  'sync.failed': SyncFailedFields;
  'queue.paused': QueuePausedFields;
  'queue.resumed': QueueResumedFields;
  'subscription.disabled': SubscriptionDisabledFields;
}

export type OutboundEventFields<T extends OutboundEventType> = OutboundEventFieldsMap[T];

export const OUTBOUND_EVENTS: { [K in OutboundEventType]: OutboundEventDefinition<OutboundEventFieldsMap[K]> } = {
  'run.started': runStarted,
  'run.succeeded': runSucceeded,
  'run.failed': runFailed,
  'run.cancelled': runCancelled,
  'run.orphaned': runOrphaned,
  'run.retry.scheduled': runRetryScheduled,
  'schedule.missed': scheduleMissed,
  'schedule.overlap-skipped': scheduleOverlapSkipped,
  'sync.failed': syncFailed,
  'queue.paused': queuePaused,
  'queue.resumed': queueResumed,
  'subscription.disabled': subscriptionDisabled,
};

export const OUTBOUND_EVENT_TYPES = Object.keys(OUTBOUND_EVENTS) as OutboundEventType[];
