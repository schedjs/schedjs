import { randomUUID } from 'node:crypto';
import { nextRun } from './cron.js';
import { InputValidationError, validateInput } from './input-schema.js';
import { resolveSchedulePolicy } from './policy.js';
import { ceilingViolation, GLOBAL_POLICY_ID, sourceCeilingOfData } from './policy-ceilings.js';
import type { GlobalCeiling, SourceCeiling } from './policy-ceilings.js';
import {
  SecretError,
  assertSecretRefsAllowed,
  createSecretStore,
  findSecretRefs,
  parseSecretRef,
  resolveConfigRefs,
  secretNameAllowed,
} from './secrets.js';
import type { SecretPolicy, SecretRefKind, SecretStore } from './secrets.js';
import { skipOverdueSlots } from './reschedule.js';
import type { Storage } from './storage.js';
import type { ArtifactRef, DeliveryRecord, RetryPolicy, RunRecord, ScheduleRecord, TaskRecord, WebhookRecord } from './types.js';
import type { OutboundEmitter } from './outbound/emit.js';
import type { OutboundEventFields, OutboundEventType } from './outbound/events.js';
import { ORPHANED_RUN_ERROR } from './outbound/events.js';

/** Orphaned-run error string (canon §23 C3) — defined in the outbound event registry, re-exported here. */
export { ORPHANED_RUN_ERROR };

export type RunOutcome =
  | {
      status: 'succeeded';
      result?: unknown | null;
      progress?: number | null;
      log?: string | null;
      artifacts?: ArtifactRef[] | null;
    }
  | {
      status: 'failed';
      error: string;
      result?: unknown | null;
      progress?: number | null;
      log?: string | null;
      artifacts?: ArtifactRef[] | null;
    }
  | {
      status: 'cancelled';
      error: string;
      result?: unknown | null;
      progress?: number | null;
      log?: string | null;
      artifacts?: ArtifactRef[] | null;
    }
  | { status: 'accepted'; statusUrl: string; pollIntervalMs: number; cancelUrl?: string };

/** One response from the worker poll endpoint (pull model). */
export type PollResult =  | {
      status: 'queued' | 'running';
      progress?: number | null;
      log?: string | null;
      result?: unknown | null;
    }
  | {
      status: 'succeeded';
      result?: unknown | null;
      progress?: number | null;
      log?: string | null;
      artifacts?: ArtifactRef[] | null;
    }
  | {
      status: 'failed';
      error: string;
      result?: unknown | null;
      progress?: number | null;
      log?: string | null;
      artifacts?: ArtifactRef[] | null;
    };

/** Terminal poll variants only — what `finishAsyncRun` accepts. */
export type TerminalPollResult = Extract<PollResult, { status: 'succeeded' }> | Extract<PollResult, { status: 'failed' }>;

/** RunOutcome minus the accepted variant — what `recordFinish` persists. */
type SyncOutcome = Exclude<RunOutcome, { status: 'accepted' }>;

/**
 * One engine-lifecycle event (level 3 of sched's observability — see
 * docs/12.logging.md). Fired via {@link EngineConfig.onEvent}; consumers get a
 * typed union, so retries and zombie reaps carry distinct payloads instead of
 * being flattened into a single log call.
 *
 * `tick` fires only when something is actually due (a 1s-cadence "0 due" line
 * would be noise). `zombie-reaped` likewise only when locks were reaped.
 * Retry semantics: a failed attempt emits `run-failed` (per-attempt) and — when
 * a retry is still planned — `retry-scheduled` with the backoff; the final,
 * exhausted failure emits only `run-failed` (the persistent-fail alert lands
 * via {@link EngineConfig.onRunFinal}).
 */
export type EngineEvent =
  | { type: 'tick'; at: Date; dueCount: number }
  | { type: 'claim'; taskName: string; runId: string; attempt: number }
  | { type: 'dispatch'; taskName: string; runId: string; runner: string; attempt: number }
  | { type: 'run-succeeded'; taskName: string; runId: string; attempt: number }
  | { type: 'run-failed'; taskName: string; runId: string; attempt: number; error: string }
  | { type: 'run-cancelled'; taskName: string; runId: string; attempt: number; error: string }
  | {
      type: 'missed-slot';
      taskName: string;
      scheduleId: string;
      runner: string;
      /** The slot that was missed (schedule.nextRunAt at dispatch time). */
      scheduledAt: Date;
      /** How late the catch-up dispatch is (dispatch time − scheduledAt). */
      delayMs: number;
    }
  | { type: 'retry-scheduled'; taskName: string; runId: string; attempt: number; nextRunAt: Date; backoffMs: number }
  /**
   * A due slot was deferred by the startup grace window
   * ({@link EngineConfig.startupGraceMs}): the daemon is up, its apps may not
   * be yet. Emitted once per deferred schedule per window; the slot stays due.
   */
  | { type: 'startup-deferred'; taskName: string; scheduleId: string; slotAt: Date }
  /**
   * An async run's lock refresh found no lock to extend — the run is still
   * alive but its schedule was released (reaped by the watchdog / cleared by a
   * restart), so a later tick may dispatch a parallel copy. Fired once per run,
   * not once per refresh attempt.
   */
  | { type: 'lock-refresh-missed'; taskName: string; runId: string; scheduleId: string }
  /**
   * A due slot found a run of the same task still alive and the schedule's
   * overlap policy is `skip` (task:4726): the slot was dropped, `nextRunAt`
   * moved to the next slot. Fired once per skipped series, not once per tick.
   */
  | { type: 'overlap-skipped'; taskName: string; scheduleId: string; liveRunId: string; slotAt: Date }
  | { type: 'poll'; taskName: string; runId: string; status: PollResult['status']; progress: number | null }
  | { type: 'zombie-reaped'; olderThan: Date; count: number }
  /**
   * A run left in flight by a dead process was failed by the sweep (issue:251) —
   * recovered without waiting for a daemon restart, which is the only thing that
   * used to free the slot.
   */
  | { type: 'orphaned-run'; taskName: string; runId: string; startedAt: Date }
  /**
   * The queue was frozen ({@link Engine.pause}) — no new claims until resume.
   * `startPaused` distinguishes a process-start freeze (daemon `startPaused` /
   * `SCHED_START_PAUSED=1`) from an operator command.
   */
  | { type: 'queue-paused'; pausedAt: Date; startPaused: boolean }
  /**
   * The queue was released ({@link Engine.resume}). The counters say what the
   * pause cost: `skippedSchedules` recurring slots dropped (skip, not catch-up),
   * `deferredRuns` overdue one-shots / pending retries left to play once.
   */
  | { type: 'queue-resumed'; pausedMs: number; skippedSchedules: number; deferredRuns: number }
  | { type: 'recovered-orphans'; count: number; clearedLocks: number }
  | { type: 'retention-pruned'; olderThanTemporary: Date; olderThanRegular: Date; removed: number }
  | { type: 'error'; message: string }
  /**
   * The daemon's tasks.json sync failed (storage unreachable, broken file).
   * Emitted by the daemon's sync loop, not the engine — same alerts channel.
   * `consecutiveFailures` counts the current streak (1 = first failure).
   */
  | { type: 'sync-failed'; error: string; consecutiveFailures: number }
  // Async-cancel channel observability (battle-stand debugging 2026-08-21):
  // one line per cancel attempt so the operator can tell «signal never sent»
  // from «sent and failed» from «acked» (docs/08.logging.md → Engine events).
  | { type: 'cancel-sent'; taskName: string; runId: string; cancelUrl: string }
  | { type: 'cancel-ack'; taskName: string; runId: string; status?: number }
  | { type: 'cancel-failed'; taskName: string; runId: string; error: string }
  | { type: 'cancel-no-channel'; taskName: string; runId: string };

/**
 * Snapshot of the queue-freeze state — the admin API's `GET /queue` body and
 * the daemon's startup report. `startPaused` is true only while the pause came
 * from the daemon `startPaused` option / `SCHED_START_PAUSED=1` ("frozen since
 * process start"), never for an operator command.
 */
export interface PauseInfo {
  paused: boolean;
  pausedAt: Date | null;
  startPaused: boolean;
}

/**
 * What a {@link Engine.resume} pass cost. `pausedMs` is wall time frozen;
 * `skippedSchedules` counts recurring slots dropped (nextRunAt jumped to the
 * next future slot); `deferredRuns` counts overdue one-shots and pending retries
 * left in place to play exactly once after the pause.
 */
export interface ResumeInfo {
  pausedMs: number;
  skippedSchedules: number;
  deferredRuns: number;
}

/**
 * Executes a claimed task. The engine owns scheduling and state; the runner owns
 * *how* a task runs — HTTP call, docker container, in-process function (tests).
 *
 * A sync outcome carries everything the worker reports back (result/log/progress/
 * artifacts) — the engine stores it verbatim on the RunRecord via `finishRun`.
 *
 * `poll` is optional: a runner that never returns `accepted` doesn't need it.
 * When `run` returns `accepted`, the engine marks the run `queued` and calls
 * `poll(runId, statusUrl)` on its own cadence until a terminal result arrives.
 */
export interface RunnerRunHooks {
  /**
   * Report live progress (0–100) while the run is in flight. Sync runners that
   * understand granular progress (e.g. process/docker stdio envelope) call it
   * on each intermediate `running` update; the engine persists it to storage
   * so the UI can show it growing before the run finishes.
   */
  onProgress?(progress: number): void | Promise<void>;
  /**
   * User-cancel signal (POST /runs/:id/cancel → engine.cancelRun). A runner
   * MUST react to `abort`: kill/abort its work and reject (or return a
   * `cancelled` outcome). The engine maps an `AbortError` rejection to
   * `cancelled`. Absent → the run cannot be cancelled mid-flight (still
   * cancellable while queued).
   */
  signal?: AbortSignal;
  /**
   * Secret resolver seam (requirements:197 §7, §16.2; task:5786). Resolves a
   * `secret:<name>` / `env:<name>` ref to its runtime value through the engine
   * (policy + audit + secret store); runners NEVER read `process.env`
   * themselves. Missing/denied ref → throws {@link SecretError} (message starts
   * with `secret: `) — the runner maps it to a failed outcome.
   */
  resolve?(ref: string): Promise<string> | string;
}

export interface Runner {
  run(
    task: TaskRecord,
    runId: string,
    startedAt: Date,
    hooks?: RunnerRunHooks,
  ): Promise<RunOutcome>;
  /**
   * Optional load-time validation. The host (daemon) calls it for every task at
   * start; throwing aborts startup with a clear error (fail-fast, before any
   * run). Lets a runner reject a bad task config early — e.g. a docker task
   * whose image is outside the allowlist.
   */
  validateConfig?(task: { name: string; config?: unknown }): void;
  /**
   * Polls an accepted run's statusUrl. `task` is the originating task — needed
   * by runners whose poll request must carry per-task config (e.g. auth).
   */
  poll?(runId: string, statusUrl: string, task?: TaskRecord): Promise<PollResult>;
  /**
   * Optional user-cancel channel for accepted (async) runs — called by
   * `cancelRun` while the run is still being polled. The runner tells its
   * worker to stop (the http runner POSTs `{runId}` to the worker's advertised
   * `cancelUrl`; a custom runner can kill its process/container). Absent →
   * cancel = stop polling only (legacy: the worker may keep running until it
   * finishes on its own — documented). A throw still cancels the run (the
   * signal is best-effort); the failure lands in the run's error so the
   * operator knows the worker may still be executing. Returns the transport
   * status when one applies (the http runner returns the response status).
   */
  cancel?(runId: string, statusUrl: string, task?: TaskRecord, cancelUrl?: string | null): Promise<number | void>;
}

/**
 * Streak context handed to {@link EngineConfig.onRunFinal} alongside the
 * finished run — what the alert contract (`onStreak` / `consecutiveFailures` /
 * «отпустило») is computed from.
 *
 * Source: the engine's in-memory consecutive-terminal-failure tracker, keyed by
 * task name, snapshotted BEFORE the terminal write (the run being finished is
 * not counted). "Terminal" = the run reached a persistent verdict: a failure
 * with a retry still scheduled is *not* counted (the whole ladder is one
 * incident — `run.attempt` carries its depth), and a `cancelled` run counts for
 * neither side (a human acted, not the pipeline).
 *
 * Why not `failCount`: the storage field is *cumulative* — every adapter does
 * `fail_count += failed ? 1 : 0` and a success never resets it (pinned by the
 * shared contract suite), so it cannot express «consecutive». A reset-on-success
 * column would be a Storage-contract change (5 adapters), out of scope for the
 * streak alert. Accepted cost (design wiki:3700): a daemon restart forgets an
 * in-flight streak, so the count restarts at 1 — with `onStreak > 1` the next
 * failure is silent (1 ≠ N) and the alert only lands after a further N−1
 * terminal failures, reporting `consecutiveFailures: N` (the post-restart count) rather
 * than the incident's true depth. The cost is lateness of up to N−1 runs, never
 * silence: no alert is ever *lost*, which is the direction that matters (a red
 * task must not go quiet).
 */
export interface RunFinalContext {
  /** Terminal (persistent) failures of the current streak BEFORE this run (0 = fresh incident). */
  previousFailures: number;
}

/** Per-(storage, source) dispatch chains — keeps check+createRun atomic for maxParallelRuns. */
const dispatchChains = new WeakMap<object, Map<string, Promise<unknown>>>();

export interface EngineConfig {
  storage: Storage;
  runner: Runner;
  /**
   * Outbound webhook emitter (task:6071, canon §23 C3/C4). When present and
   * enabled the engine emits run.started / terminal run.* / retry.scheduled /
   * schedule.missed / schedule.overlap-skipped / queue.paused / queue.resumed.
   * Absent or disabled -> no outbound events; emit never breaks a run.
   */
  outbound?: OutboundEmitter;
  /** Injectable clock for deterministic tests. Default: `() => new Date()`. */
  now?: () => Date;
  /**
   * Fired after a run reaches a terminal state (succeeded / failed / cancelled),
   * with the finished RunRecord and its streak context. Platform-level
   * consumers: status alerts, metrics.
   * A failed run that still has retries scheduled does NOT fire the hook — the
   * alert lands only on the final, exhausted failure (persistent fail).
   */
  onRunFinal?: (run: RunRecord, context: RunFinalContext) => void | Promise<void>;
  /**
   * A schedule dispatched more than `missedSlotGraceMs` after its slot fires a
   * `missed-slot` event (downtime catch-up, wedged lock). Signal is
   * cause-agnostic — a long queue behind other runs reads the same as downtime;
   * tune the grace to your engine's expected queueing delay. Fresh schedules
   * (never run) never fire it — a fresh schedule's first slot is always in the
   * future, and the check additionally requires run history (`lastRunAt`), so a
   * history-less schedule dispatched late (e.g. a one-shot with `at` in the
   * past) is not reported as a miss either.
   * Default: 120_000 (2 min).
   */
  missedSlotGraceMs?: number;
  /**
   * Startup grace window: for the first N ms of ticking, due (catch-up) slots —
   * overdue recurring slots, overdue one-shots and pending retries alike — are
   * NOT dispatched — a `startup-deferred` event is fired instead and
   * the slot stays due, playing once the window closes. Nothing is skipped.
   *
   * For hosts where the scheduler comes up before the services its http tasks
   * call: without the grace every overdue slot fires at once on boot and each
   * fails with a connection error, turning a host reboot into a false alert
   * storm (task:3765, books VDS 2026-10-08).
   * Default: 0 (off — catch-up fires immediately, the historic behaviour).
   */
  startupGraceMs?: number;
  /**
   * Engine-lifecycle observer: claim / dispatch / run outcome / retry schedule /
   * poll / zombie reap — the native "engine events" level (docs/12.logging.md).
   * Default: no-op — the engine stays silent, exactly as before. Observer
   * errors are swallowed: a throwing logger must never break the scheduler.
   * See {@link createEventLogger} for the ready-made console/pino adapter.
   */
  onEvent?: (event: EngineEvent) => void;
  /**
   * How many due tasks may run concurrently. Default: 1 (sequential — the
   * daemon behaviour). Embedded mode raises it to parallelize in-process
   * handlers. Per-task overlap is still impossible: the storage claim is
   * atomic, so a task never runs twice while locked.
   */
  maxConcurrent?: number;
  /** Zombie-lock threshold. Default: 30 min. */
  lockTtlMs?: number;
  /**
   * How old a `running`/`queued` run must be before the sweep treats it as an
   * orphan (a run this engine is not tracking and has not moved for this long).
   * Default: `lockTtlMs`. See {@link Engine.runOrphanSweep}.
   */
  orphanAfterMs?: number;
  /**
   * Lock-heartbeat cadence: while a sync run is in flight, the engine refreshes
   * the task's lock every `lockHeartbeatMs` so a long run (longer than
   * `lockTtlMs`) is never reaped mid-flight by the zombie watchdog. Must be
   * < `lockTtlMs`. Default: `lockTtlMs / 3` (10 min at the 30 min default).
   */
  lockHeartbeatMs?: number;
  /**
   * Retention TTL for regular runs (terminal `succeeded|failed|cancelled`),
   * measured from `finishedAt`. Default: 30 days. See {@link Engine.runRetentionOnce}.
   */
  retentionMs?: number;
  /** Retention TTL for `temporary: true` runs. Default: 24 hours. */
  temporaryRetentionMs?: number;
  /**
   * Retention TTL for terminal webhook deliveries without a derived slot
   * (task:5558, K10). Default: 7 days. 0 = keep deliveries forever.
   */
  deliveryRetentionMs?: number;
  /** Tick cadence. Default: 1s. */
  tickIntervalMs?: number;
  /** Watchdog cadence. Default: 60s. */
  watchdogIntervalMs?: number;
  /** Poll cadence (how often queued async runs are re-polled). Default: 1s. */
  pollIntervalMs?: number;
  /** Retention sweep cadence. Default: 1h. */
  retentionIntervalMs?: number;
  /**
   * Hard ceiling for an async (accepted) run, measured from acceptance.
   * Must be < `lockTtlMs` — otherwise the zombie watchdog could unlock the task
   * and re-dispatch a live async run right when its poll times out. Default:
   * 25 min (5 min margin under the 30 min lock TTL, so the poll always fails the
   * run before the watchdog can reap its lock). Passed run → failed.
   */
  pollTimeoutMs?: number;
  /**
   * Secret store (requirements:197 §7, §16.2; task:5786). An embedding host
   * may inject a prepared store; otherwise the engine builds one over storage
   * with the master key from `secretKey` or env `SCHED_SECRET_KEY`
   * (`secretPreviousKey` / `SCHED_SECRET_KEY_PREVIOUS` for the rotation
   * window). No key → store disabled, `secret:` refs fail the run explicitly.
   */
  secretStore?: SecretStore | null;
  /** Master key override (wins over env `SCHED_SECRET_KEY`). */
  secretKey?: string;
  /** Previous master key override (wins over env `SCHED_SECRET_KEY_PREVIOUS`). */
  secretPreviousKey?: string;
  /** Env source for `env:` refs; default `process.env` (injected in tests). */
  env?: Record<string, string | undefined>;
  /**
   * Source-ceiling lookup for a task (task:5786/5788 seam). Default: a task
   * with `origin = 'source:<id>'` reads the `policy` row with that id
   * (`secretsAllowlist` applies to its refs).
   */
  sourceCeiling?: (task: TaskRecord) => Promise<SourceCeiling | null> | SourceCeiling | null;
}

export interface Engine {
  /** Start tick + watchdog intervals. */
  start(): void;
  /** Stop both intervals. In-flight run is awaited by the caller, not interrupted. */
  stop(): void;
  /**
   * Freeze the queue: no new claims until {@link resume}. Idempotent (a second
   * pause keeps the original `pausedAt`/`startPaused` and fires no event).
   * In-flight runs, the async poll loop, retention/prune and alerts keep
   * running — a pause is a queue brake, not a process stop.
   * `opts.startPaused` marks a process-start freeze (daemon startup).
   */
  pause(at?: Date, opts?: { startPaused?: boolean }): void;
  /**
   * Release the freeze and apply skip semantics: recurring (`cron`/`interval`)
   * slots that came due while paused are SKIPPED (`nextRunAt` moves to the next
   * future slot, no `missed-slot` for the pause window), while overdue one-shots
   * and pending retries are left in place to play exactly once. Idempotent when
   * the queue is already active (returns zeros, fires no event).
   */
  resume(at?: Date): Promise<ResumeInfo>;
  /** True while the queue is frozen. */
  isPaused(): boolean;
  /** Pause-state snapshot (admin `GET /queue`). */
  getPauseInfo(): PauseInfo;
  /** One tick pass: fire everything due at `now` (defaults to the clock). */
  runOnce(now?: Date): Promise<void>;
  /** One watchdog pass: reap zombie locks older than `now - lockTtl`. */
  runWatchdogOnce(now?: Date): Promise<void>;
  /**
   * Fail runs left `running`/`queued` by a process that is gone — the in-process
   * twin of {@link Engine.recoverOrphanRuns} (issue:251: a 7-day orphan froze a
   * task until the container was restarted). Returns how many were failed.
   */
  runOrphanSweep(now?: Date): Promise<number>;
  /** One poll pass: poll every queued async run whose interval has elapsed. */
  runPollOnce(now?: Date): Promise<void>;
  /**
   * One retention pass: prune terminal runs past their TTL — temporary class
   * older than `temporaryRetentionMs` (24h), regular class older than
   * `retentionMs` (30d). Runs in-process so embedded engines stay clean too.
   */
  runRetentionOnce(now?: Date): Promise<void>;
  /**
   * Startup recovery: cancel orphaned in-flight runs (`running`/`queued` with
   * `finishedAt = null` — left behind by a previous process) and release every
   * task lock immediately, without waiting for lockTtl. At-least-once: the
   * affected tasks re-dispatch on the next tick (catch-up). Unlike
   * `runWatchdogOnce` it does NOT bump failCount — an interrupted run is an
   * infrastructure event, not a task failure. Returns the number of recovered
   * runs. The daemon calls this on start, before `engine.start()`.
   */
  recoverOrphanRuns(now?: Date): Promise<number>;
  /**
   * Ad-hoc run (agenda.now() equivalent): execute the task immediately through
   * the runner, recording run history, WITHOUT touching its schedule. Works for
   * paused/disabled tasks (explicit manual trigger). Returns null if unknown.
   * `opts.data` overrides the task's default data (`{ ...task.config.data,
   * ...opts.data }` — books one-off parity); `opts.temporary` selects the
   * retention class; `opts.triggeredBy` names the caller (identity-agnostic).
   */
  triggerTask(name: string, opts?: TriggerTaskOptions, now?: Date): Promise<RunRecord | null>;
  /**
   * Manual retry (admin `POST /runs/:id/retry`): execute the original run again
   * with `data = run.data` (not task defaults), `retryOf = run.id`, `trigger =
   * 'manual'`, `temporary` inherited from the original, `triggeredBy` fresh.
   * The original run is never touched (audit). Returns null if the run or its
   * task is unknown.
   */
  retryRun(runId: string, opts?: { triggeredBy?: string | null }, now?: Date): Promise<RunRecord | null>;
  /**
   * User cancel (admin `POST /runs/:id/cancel`). Returns the (now terminal)
   * RunRecord, or null for an unknown run. For a run still being polled
   * (queued / running-async) it is dropped from the poll queue and finished
   * `cancelled` (schedule advanced, lock released). For a sync run in flight it
   * aborts the runner via `hooks.signal` and AWAITS the actual stop (the run
   * comes back `cancelled`). A terminal run is returned unchanged — the caller
   * decides (409).
   */
  cancelRun(runId: string, now?: Date): Promise<RunRecord | null>;
}

export interface TriggerTaskOptions {
  /** Data override — merged over the task's default `config.data` (books one-off parity). */
  data?: unknown;
  /** Retention class of the resulting run. Default: false (regular, 30d TTL). */
  temporary?: boolean;
  /** Caller identity (email/name). sched stays identity-agnostic — caller-supplied. */
  triggeredBy?: string | null;
}

/**
 * triggerTask data-override (books one-off parity): merge `opts.data` over the
 * task's default data. No override → the default unchanged. A scalar override
 * replaces the default wholesale (a merge only makes sense object-over-object).
 */
function mergeRunData(base: unknown, override: unknown): unknown {
  if (override === undefined) return base;
  const isObj = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(override)) return override;
  return { ...(isObj(base) ? base : {}), ...override };
}

/**
 * Dispatch view: the runner sees the run's data as the payload — config.data/body
 * overridden when the run carries data. Same mechanism as the schedule path, so
 * a manual trigger's data override (decision 12) and a retry's run.data (decision
 * 6) reach the worker instead of living only in the run record. Runners stay
 * dumb: they keep reading task.config.data/body.
 */
function dispatchView(task: TaskRecord, data: unknown): TaskRecord {
  return data !== null && data !== undefined
    ? { ...task, config: { ...task.config, data, body: data } }
    : task;
}

/**
 * Self-rolled scheduler core: a deterministic tick loop + zombie watchdog over
 * the {@link Storage} seam. Single-replica by design (HA = BullMQ / SKIP LOCKED,
 * see books scheduler-core-replace).
 *
 * Catch-up: tasks whose nextRunAt is in the past fire once on the next tick,
 * then reschedule from *completion time* — missed slots are not back-filled.
 */
export function createEngine(config: EngineConfig): Engine {
  const { storage, runner } = config;
  const clock = config.now ?? (() => new Date());
  const lockTtlMs = config.lockTtlMs ?? 30 * 60 * 1000;
  const orphanAfterMs = config.orphanAfterMs ?? lockTtlMs;
  /** Page size for the orphan scan (listRuns caps at 100 — a stuck tenant can hold more). */
  const runScanPage = 500;
  let sweeping = false;
  const lockHeartbeatMs = config.lockHeartbeatMs ?? Math.floor(lockTtlMs / 3);
  const retentionMs = config.retentionMs ?? 30 * 24 * 60 * 60 * 1000; // 30 days
  const temporaryRetentionMs = config.temporaryRetentionMs ?? 24 * 60 * 60 * 1000; // 24 hours
  const deliveryRetentionMs = config.deliveryRetentionMs ?? 7 * 24 * 60 * 60 * 1000; // 7 days
  /** A scheduled delivery without its derived slot is recovered after this delay (K19). */
  const DERIVED_SLOT_RECOVERY_DELAY_MS = 60_000;
  let webhookRecovering = false;
  const maxConcurrent = config.maxConcurrent ?? 1;
  const tickIntervalMs = config.tickIntervalMs ?? 1_000;
  const watchdogIntervalMs = config.watchdogIntervalMs ?? 60_000;
  const pollIntervalMs = config.pollIntervalMs ?? 1_000;
  const missedSlotGraceMs = config.missedSlotGraceMs ?? 2 * 60 * 1000;
  const startupGraceMs = config.startupGraceMs ?? 0;
  // Startup grace is measured from the FIRST TICK, not from engine creation: a
  // daemon builds the engine while wiring storage/admin and only starts ticking
  // later, and time spent wiring must not eat the window the operator asked for.
  let graceAnchorMs: number | null = null;
  /** Schedules already reported as startup-deferred (one event per window). */
  const startupDeferred = new Set<string>();
  const retentionIntervalMs = config.retentionIntervalMs ?? 60 * 60 * 1000; // 1 hour
  const OUTBOUND_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (canon C10)
  // 25 min < lockTtl 30 min: the poll must fail a hung async run before the
  // zombie watchdog could unlock its task and re-dispatch a live run.
  const pollTimeoutMs = config.pollTimeoutMs ?? 25 * 60 * 1000;

  // r7 F2: enforce the documented invariant instead of silently accepting a
  // config where the zombie watchdog can reap a live long sync run. The async
  // poll ceiling keeps its margin by test (defaults 25 min < 30 min), not by a
  // runtime throw — a sync-only config with a tiny lockTtl stays legal.
  if (lockHeartbeatMs >= lockTtlMs) {
    throw new Error(`engine: lockHeartbeatMs (${lockHeartbeatMs}) must be < lockTtlMs (${lockTtlMs})`);
  }

  let tickTimer: NodeJS.Timeout | null = null;
  let watchdogTimer: NodeJS.Timeout | null = null;
  let pollTimer: NodeJS.Timeout | null = null;
  let retentionTimer: NodeJS.Timeout | null = null;
  let ticking = false;

  /**
   * Consecutive terminal failures per task — the streak behind
   * {@link RunFinalContext.previousFailures}. In-memory by design: the storage
   * `failCount` is cumulative (see the interface docs) and a persisted
   * consecutive-counter would be a Storage-contract change. Only *terminal*
   * (alert-eligible) runs count: a retry-pending failure is not an incident yet,
   * and `cancelled` neither counts nor breaks a streak (a human acted, not the
   * pipeline). Keyed by task name — the same key alerts route on.
   */
  const failureStreaks = new Map<string, number>();

  /**
   * Queue freeze (R2 pause) — runtime state, deliberately NOT in Storage: a
   * pause is a process kill-switch, not durable data. `pausedAt` is the moment
   * the freeze started (process-start time for `startPaused`), `startPaused`
   * says whether it came from the daemon startup flag, and `pauseWindow`
   * remembers the last completed freeze so a deferred dispatch can tell a slot
   * skipped on purpose from one genuinely lost (missed-slot suppression).
   */
  let paused = false;
  let pausedAt: Date | null = null;
  let startPaused = false;
  let lastPauseWindow: { from: Date; to: Date } | null = null;
  /**
   * Bumped on every pause/resume transition. A tick that started before a pause
   * (and is awaiting storage) must not dispatch its stale due-snapshot after a
   * resume — the resume pass may already have skipped those slots. Cheap
   * generation check beats re-reading every schedule at dispatch time.
   */
  let pauseGeneration = 0;
  /** Emit an engine-lifecycle event; observer errors never break the engine. */
  function fire(event: EngineEvent): void {
    if (!config.onEvent) return;
    try {
      config.onEvent(event);
    } catch {
      // an observer bug is an observability problem, not an engine bug
    }
  }

  /**
   * Outbound seam (canon §23 C3/C4): append the matching outbound event via
   * the injected emitter. Absent/disabled emitter = no-op; emit swallows its
   * own errors and the belt-and-braces catch keeps an emitter bug away from
   * the engine.
   */
  async function emitOutbound<T extends OutboundEventType>(type: T, fields: OutboundEventFields<T>): Promise<void> {
    const out = config.outbound;
    if (!out || !out.enabled) return;
    try {
      await out.emit(type, fields);
    } catch {
      // outbound is observability - never let it fail a run
    }
  }

  async function emitRunStarted(
    task: TaskRecord,
    runId: string,
    attempt: number,
    trigger: 'schedule' | 'manual',
    scheduleId: string | null,
    startedAt: Date,
    triggeredBy: string | null,
  ): Promise<void> {
    await emitOutbound('run.started', {
      task: { name: task.name, runner: task.runner },
      run: { id: runId, attempt, trigger, scheduleId, startedAt, triggeredBy },
    });
  }

  /**
   * In-memory queue of accepted async runs (Model A pull). Not persisted across
   * restarts — a daemon crash mid-poll leaves the run `queued` in storage; the
   * runId-idempotent re-dispatch (http-runner v2) makes the next run safe.
   */
  interface AsyncRun {
    task: TaskRecord;
    /** The schedule that fired this run; null → ad-hoc trigger/retry (schedule untouched on completion). */
    schedule: ScheduleRecord | null;
    statusUrl: string;
    /** Worker cancel channel advertised in the accepted envelope; null → legacy stop-polling cancel. */
    cancelUrl: string | null;
    /** True once a cancel signal was sent — guards against a double POST /cancel (user cancel racing a timeout). */
    cancelSignaled: boolean;
    /** True once finishAsyncRun started — atomic first-finisher-wins across cancelRun and the poll/timeout paths. */
    finishing: boolean;
    pollIntervalMs: number;
    nextPollAt: number;
    acceptedAt: number;
    /** The run's own deadline timer (task:4754) — see {@link runCeilingMs}. */
    deadlineTimer: NodeJS.Timeout | null;
    /** Last async lock refresh (task:4724) — see the poll loop's heartbeat. */
    lastLockRefreshAt: number;
    /** True once `lock-refresh-missed` was fired for this run (one report per run). */
    lockLostReported: boolean;
  }
  const asyncRuns = new Map<string, AsyncRun>();

  /**
   * Sync runs currently in flight (runner invoked, not yet terminal), keyed by
   * runId — the cancel registry. `done` resolves when the run finishes; a
   * non-abortable runner that hangs keeps `done` pending (the run was going to
   * hang anyway — that is what cancel is for).
   */
  const runningRuns = new Map<string, { controller: AbortController; done: Promise<void>; taskName: string }>();

  /** Schedules already reported as `overlap-skipped` (one event per series). */
  const overlapSkipped = new Set<string>();
  /**
   * Slots deferred by the `queue` policy: scheduleId → the slot key it is
   * waiting on. Its late dispatch is not a miss; the entry is dropped as soon as
   * that slot dispatches and pruned after a day so a paused/removed schedule
   * cannot hold a stale excuse forever.
   */
  const queuedOverlapSlots = new Map<string, { key: string; queuedAt: number }>();
  const queuedSlotKey = (schedule: ScheduleRecord): string =>
    schedule.nextRunAt === null ? '' : schedule.nextRunAt.toISOString();
  function pruneQueuedOverlapSlots(now: Date): void {
    const cutoff = now.getTime() - 24 * 60 * 60 * 1000;
    for (const [id, entry] of queuedOverlapSlots) if (entry.queuedAt < cutoff) queuedOverlapSlots.delete(id);
  }

  /**
   * The live run of this task, or null — the overlap detector (task:4726). Both
   * registries are engine-owned and cover every run this process started; runs
   * left by a previous process were cancelled at startup (`recoverOrphanRuns`),
   * so no storage scan is needed per dispatch.
   */
  function liveRunOf(taskName: string): string | null {
    for (const [runId, ar] of asyncRuns) if (ar.task.name === taskName) return runId;
    for (const [runId, r] of runningRuns) if (r.taskName === taskName) return runId;
    return null;
  }

  /** Map a throwing runner to an outcome: user-cancel → cancelled, everything else → failed. */
  function outcomeFromThrow(err: unknown): Extract<RunOutcome, { status: 'cancelled' } | { status: 'failed' }> {
    if (err instanceof Error && err.name === 'AbortError') {
      return { status: 'cancelled', error: err.message };
    }
    return { status: 'failed', error: err instanceof Error ? err.message : String(err) };
  }

  interface RunDeadline {
    fired: () => boolean;
    dispose: () => void;
    /** null = the operator opted out with `timeoutMs: -1` — no ceiling at all. */
    ceiling: { ms: number; label: string } | null;
  }

  /**
   * Arm the run-deadline abort for a sync run — the same ceiling the async path
   * uses (see {@link runCeilingMs}): an unset `timeoutMs` is capped by the
   * engine's `pollTimeoutMs`, an explicit `-1` is not. Without this a silent
   * worker hung the whole tick loop (issue:251, 7 days).
   */
  function armRunDeadline(task: TaskRecord, controller: AbortController): RunDeadline {
    const ceiling = runCeilingMs(task);
    if (ceiling === null) return { fired: () => false, dispose: () => {}, ceiling: null };
    // A sync run's deadline is the run's own; "poll timeout" is the async word for
    // the same knob and would mislead the operator reading a sync failure.
    const label = { ms: ceiling.ms, label: 'run timeout' };
    let fired = false;
    const timer = setTimeout(() => {
      fired = true;
      controller.abort();
    }, ceiling.ms);
    return { fired: () => fired, dispose: () => clearTimeout(timer), ceiling: label };
  }

  /** A run that aborted because its deadline fired reports a timeout failure (never 'cancelled by user'). */
  function applyRunDeadline(outcome: RunOutcome, deadline: RunDeadline): RunOutcome {
    if (deadline.ceiling !== null && deadline.fired() && (outcome.status === 'cancelled' || outcome.status === 'failed')) {
      return { status: 'failed', error: `${deadline.ceiling.label} after ${deadline.ceiling.ms}ms` };
    }
    return outcome;
  }

  function computeNext(schedule: ScheduleRecord, from: Date): Date | null {
    switch (schedule.schedule.kind) {
      case 'cron':
        return nextRun(schedule.schedule.cron, from, { tz: schedule.tz });
      case 'interval':
        return new Date(from.getTime() + schedule.schedule.ms);
      case 'once':
        return null; // one-shot fired — schedule exhausted
    }
  }

  /**
   * Retry plan for a failed run: `null` when no policy / retries exhausted.
   * Backoff grows as `backoffMs * multiplier^retriesConsumed`. `maxAttempts` is
   * the total attempts budget (1 = no retries), so a retry is scheduled while
   * `retryCount < maxAttempts - 1`. The policy is the schedule's EFFECTIVE one
   * (materialized at sync: schedule ?? task default — slice 3 refines).
   */
  function planRetry(policy: RetryPolicy | null, retryCount: number, now: Date): { nextRunAt: Date; count: number } | null {
    if (!policy) return null;
    if (retryCount >= policy.maxAttempts - 1) return null; // no attempts left
    const multiplier = policy.multiplier ?? 1;
    const backoff = policy.backoffMs * Math.pow(multiplier, retryCount);
    return { nextRunAt: new Date(now.getTime() + backoff), count: retryCount + 1 };
  }

  /**
   * Snapshot the run BEFORE finishRun and notify the final hook from it — the
   * alert must NOT depend on a second storage read after the terminal write
   * (a storage hiccup in that window loses the alert while the run IS failed —
   * books/mongo incident class 2026-08-24, task:1390). The pre-finish record
   * carries id/runner/startedAt/attempt; the outcome supplies the terminal
   * fields (status/error/result/progress/log/artifacts/finishedAt).
   */
  async function finalRunRecord(runId: string, outcome: SyncOutcome): Promise<RunRecord | null> {
    const base = await storage.getRun(runId);
    if (!base) return null;
    return {
      ...base,
      status: outcome.status,
      error: outcome.status === 'failed' || outcome.status === 'cancelled' ? outcome.error : null,
      result: outcome.result ?? null,
      progress: outcome.progress ?? null,
      log: outcome.log ?? null,
      artifacts: outcome.artifacts ?? null,
      // engine clock — the same source the schedule advance uses; the persisted
      // finishedAt lands a moment later (storage write), the alert is the
      // engine's view of «when it finished»
      finishedAt: clock(),
    };
  }

  /** Persist live progress reported by the runner (sync path) while the run is in flight. */
  async function reportProgress(runId: string, progress: number): Promise<void> {
    try {
      await storage.updateRun(runId, { progress });
    } catch {
      // a progress write must never fail a run — best-effort observability
    }
  }

  /**
   * Books `job.touch()` parity (see lock-heartbeat): refresh the claimed
   * SCHEDULE's lock every `lockHeartbeatMs` while a sync run is in flight, so a
   * long run (longer than `lockTtlMs`) is never reaped mid-flight by the zombie
   * watchdog. Returns a stop function. Errors are swallowed — a failed refresh
   * must never fail the run; the watchdog stays the ceiling for a genuinely
   * hung run whose heartbeat died (daemon down → no refresh → lock ages → reap
   * → re-dispatch, at-least-once intact).
   */
  function startHeartbeat(scheduleId: string): () => void {
    const timer = setInterval(() => {
      storage.refreshScheduleLock(scheduleId, clock()).catch(() => {
        // best-effort: heartbeat is liveness, not correctness
      });
    }, lockHeartbeatMs);
    return () => clearInterval(timer);
  }

  function recordFinish(taskName: string, runId: string, outcome: SyncOutcome, attempt: number, notify = true): Promise<void> {
    fire(outcomeEvent(taskName, runId, outcome, attempt));
    // Streak snapshot BEFORE the terminal write (the run in flight is not
    // counted yet). The counter itself is advanced only AFTER the write lands
    // (below) — a failed write must not move a streak for a run that never went
    // terminal — and only for terminal, alert-eligible runs: a retry-pending
    // failure (`notify: false`) leaves the incident open, and `cancelled` is
    // neither a failure nor a recovery.
    const previousFailures = failureStreaks.get(taskName) ?? 0;
    return (async () => {
      // Snapshot BEFORE finishRun — the final hook must not re-read storage
      // after the terminal write (a read failure there silently loses the
      // alert; task:1390). The snapshot carries the identity fields (attempt
      // from the persisted record — the run's actual value); outcome supplies
      // the terminal ones.
      const wantsFinal = notify && (config.onRunFinal !== undefined || (config.outbound?.enabled ?? false));
      const finalRecord = wantsFinal ? await finalRunRecord(runId, outcome) : null;
      await storage.finishRun(runId, {
        status: outcome.status,
        error: outcome.status === 'failed' || outcome.status === 'cancelled' ? outcome.error : null,
        result: outcome.result ?? null,
        progress: outcome.progress ?? null,
        log: outcome.log ?? null,
        artifacts: outcome.artifacts ?? null,
      });
      if (notify) {
        if (outcome.status === 'failed') failureStreaks.set(taskName, previousFailures + 1);
        else if (outcome.status === 'succeeded') failureStreaks.delete(taskName);
      }
      if (finalRecord) await config.onRunFinal?.(finalRecord, { previousFailures });
      if (notify && finalRecord) await emitRunFinal(finalRecord, outcome, previousFailures);
    })();
  }

  /** Terminal outbound event for a finished run (canon §23 C3 seams). */
  async function emitRunFinal(run: RunRecord, outcome: SyncOutcome, previousFailures: number): Promise<void> {
    const task = { name: run.taskName, runner: run.runner };
    const finishedAt = run.finishedAt ?? clock();
    const base = {
      id: run.id,
      attempt: run.attempt,
      startedAt: run.startedAt,
      finishedAt,
      scheduleId: run.scheduleId,
    };
    if (outcome.status === 'succeeded') {
      await emitOutbound('run.succeeded', { task, run: base, previousFailures });
    } else if (outcome.status === 'failed') {
      await emitOutbound('run.failed', {
        task,
        run: { ...base, error: outcome.error },
        consecutiveFailures: previousFailures + 1,
      });
    } else {
      await emitOutbound('run.cancelled', { task, run: { ...base, error: outcome.error ?? null } });
    }
  }

  /** Per-attempt terminal event for a sync/async outcome (retry state excluded). */
  function outcomeEvent(taskName: string, runId: string, outcome: SyncOutcome, attempt: number): EngineEvent {
    switch (outcome.status) {
      case 'succeeded':
        return { type: 'run-succeeded', taskName, runId, attempt };
      case 'failed':
        return { type: 'run-failed', taskName, runId, attempt, error: outcome.error };
      case 'cancelled':
        return { type: 'run-cancelled', taskName, runId, attempt, error: outcome.error };
    }
  }

  /**
   * Finish a schedule-fired run and advance the SCHEDULE (runtime state lives
   * on schedule rows since slice 2). A failed run with retries left reschedules
   * at the backoff time (retryCount++, no failCount, no final hook); otherwise
   * the schedule advances normally and the failure is final.
   */
  async function completeScheduleRun(
    schedule: ScheduleRecord,
    task: TaskRecord,
    runId: string,
    outcome: SyncOutcome,
    finishedAt: Date,
    opts: { retry?: boolean } = {},
  ): Promise<void> {
    const isFailed = outcome.status === 'failed';
    const attempt = schedule.retryCount + 1;
    // Effective policy at retry-planning time (snapshot semantics: an edit in
    // the backoff window affects the NEXT dispatch, not this pending retry).
    const effective = resolveSchedulePolicy(task, schedule);
    const retryPlan =
      opts.retry !== false && isFailed ? planRetry(effective.retry, schedule.retryCount, finishedAt) : null;
    if (retryPlan) {
      await recordFinish(schedule.taskName, runId, outcome, attempt, false); // alert deferred — a retry is pending
      fire({
        type: 'retry-scheduled',
        taskName: schedule.taskName,
        runId,
        attempt,
        nextRunAt: retryPlan.nextRunAt,
        backoffMs: retryPlan.nextRunAt.getTime() - finishedAt.getTime(),
      });
      await emitOutbound('run.retry.scheduled', {
        task: { name: task.name, runner: task.runner },
        run: { id: runId, attempt, error: outcome.status === 'succeeded' ? '' : outcome.error },
        nextRunAt: retryPlan.nextRunAt,
        backoffMs: retryPlan.nextRunAt.getTime() - finishedAt.getTime(),
        occurredAt: finishedAt,
      });
      await storage.completeSchedule(schedule.id, {
        nextRunAt: retryPlan.nextRunAt,
        lastRunAt: finishedAt,
        failed: false, // not a persistent failure yet
        retryCount: retryPlan.count,
        lastRunId: runId,
      });
      return;
    }
    await recordFinish(schedule.taskName, runId, outcome, attempt, true);
    await storage.completeSchedule(schedule.id, {
      nextRunAt: computeNext(schedule, finishedAt),
      lastRunAt: finishedAt,
      failed: isFailed,
      retryCount: 0,
      lastRunId: runId,
    });
    // Webhook derived slot (K7/K10, task:5556): retire on terminal completion;
    // a manual cancel keeps the slot (at-least-once, K8), only trims payload.
    if (schedule.id.startsWith('wh:')) {
      await finalizeDerivedSlot(schedule, {
        failed: isFailed,
        error: outcome.status === 'failed' ? outcome.error : undefined,
        retire: outcome.status !== 'cancelled',
      });
    }
  }

  /**
   * Signal the worker to stop at the next stage boundary (async cancel channel
   * advertised in the accepted envelope). Shared by user cancel (cancelRun) and
   * auto-termination (poll/run timeout) — both must tell the worker BEFORE
   * finishing the run, otherwise the verdict diverges from reality (the worker
   * keeps publishing after a timeout is recorded). Returns a suffix to append to
   * the run's error when the signal itself failed ('' on success or no channel);
   * fires cancel-sent/cancel-ack/cancel-failed/cancel-no-channel events. Never
   * throws — a cancel-signal failure must not mask the timeout itself.
   */
  async function signalCancel(runId: string, ar: AsyncRun): Promise<string> {
    if (ar.cancelSignaled) return ''; // idempotent: cancelRun racing a timeout must not double-POST
    ar.cancelSignaled = true;
    if (ar.cancelUrl && runner.cancel) {
      fire({ type: 'cancel-sent', taskName: ar.task.name, runId, cancelUrl: ar.cancelUrl });
      try {
        const status = await runner.cancel(runId, ar.statusUrl, ar.task, ar.cancelUrl);
        fire({
          type: 'cancel-ack',
          taskName: ar.task.name,
          runId,
          ...(status !== undefined ? { status } : {}),
        });
        return '';
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        fire({ type: 'cancel-failed', taskName: ar.task.name, runId, error: reason });
        return ` (cancel signal failed: ${reason})`;
      }
    }
    // no channel (or the runner has no cancel hook) — legacy stop-polling
    fire({ type: 'cancel-no-channel', taskName: ar.task.name, runId });
    return '';
  }

  /** Disarm the run's own deadline timer (task:4754) — always before the entry leaves the poll queue. */
  function disarmAsyncDeadline(ar: AsyncRun): void {
    if (ar.deadlineTimer !== null) clearTimeout(ar.deadlineTimer);
    ar.deadlineTimer = null;
  }

  /**
   * The run's ceiling and the label its failure carries — one rule for sync and
   * async runs: `task.timeoutMs` > 0 wins, `-1` removes every ceiling (only
   * manual cancel stops the run), and ``null`` (unset in tasks.json, or a legacy
   * row not yet re-synced) falls back to the engine's `pollTimeoutMs`. `0` is not
   * a legal task value (tasks.json rejects it) — it falls back to the global
   * ceiling too, i.e. the run still has a guard.
   */
  function runCeilingMs(task: TaskRecord): { ms: number; label: string } | null {
    const t = task.timeoutMs ?? null;
    if (t === -1) return null;
    if (t !== null && t > 0) return { ms: t, label: 'run timeout' };
    return pollTimeoutMs > 0 ? { ms: pollTimeoutMs, label: 'poll timeout' } : null;
  }

  /** Cap on the deadline-retry delay: a failed terminal write is retried soon, not a whole ceiling later. */
  const deadlineRetryCapMs = 30_000;

  function armAsyncDeadline(runId: string, ar: AsyncRun, ceiling: { ms: number; label: string }, delayMs: number): void {
    disarmAsyncDeadline(ar);
    ar.deadlineTimer = setTimeout(() => {
      void expireAsyncRun(runId, ceiling).catch((err) =>
        fire({ type: 'error', message: err instanceof Error ? err.message : String(err) }),
      );
    }, delayMs);
    ar.deadlineTimer.unref(); // a pending deadline must not hold the process open
  }

  /**
   * Re-arm the deadline after a terminal write threw. Without this the guard
   * dies on the very storage blip it is meant to outlive — and the poll loop it
   * was moved out of may be wedged too (task:4754).
   */
  function rearmAfterFailedFinish(runId: string, ar: AsyncRun): void {
    const ceiling = runCeilingMs(ar.task);
    if (ceiling === null || asyncRuns.get(runId) !== ar) return; // no ceiling, or the entry is gone
    armAsyncDeadline(runId, ar, ceiling, Math.min(ceiling.ms, deadlineRetryCapMs));
  }

  async function finishAsyncRun(runId: string, ar: AsyncRun, poll: TerminalPollResult): Promise<void> {
    if (ar.finishing) return; // cancelRun claimed the run while this tick's snapshot was in flight — it finishes it
    if (asyncRuns.get(runId) !== ar) return; // a stale snapshot / a fired timer whose entry was already finished
    ar.finishing = true;
    try {
      const finishedAt = clock();
      if (ar.schedule !== null) {
        await completeScheduleRun(ar.schedule, ar.task, runId, poll, finishedAt);
      } else {
        await recordFinish(ar.task.name, runId, poll, ar.task.retryCount + 1, true); // manual trigger — schedule untouched
        // r6 F5: reflect the manual run on the task (lastRunId/lastRunAt) without moving the schedule
        await storage.completeTask(ar.task.name, {
          nextRunAt: ar.task.nextRunAt,
          lastRunAt: finishedAt,
          failed: poll.status === 'failed',
          lastRunId: runId,
        });
      }
    } catch (err) {
      // A failed terminal write (storage blip / reconnect window) must not wedge
      // the run: the claim goes back and the deadline re-arms, so the next pass
      // retries the finish instead of short-circuiting on `finishing` forever.
      ar.finishing = false;
      rearmAfterFailedFinish(runId, ar);
      throw err;
    }
    disarmAsyncDeadline(ar);
    asyncRuns.delete(runId);
  }

  /** Async branch: `accepted` from the runner → queued + poll queue. Returns false when the
   * runner contract was violated (accepted without `poll()`) and the run was failed fast. */
  async function startAsyncRun(
    runId: string,
    task: TaskRecord,
    schedule: ScheduleRecord | null,
    accepted: Extract<RunOutcome, { status: 'accepted' }>,
  ): Promise<boolean> {
    if (!runner.poll) {
      // fail-fast: accepted without a poll implementation is a contract violation
      const failure: SyncOutcome = {
        status: 'failed',
        error: `runner '${task.runner}' returned accepted but has no poll()`,
      };
      if (schedule !== null) {
        await completeScheduleRun(schedule, task, runId, failure, clock(), { retry: false }); // config bug — deterministic
      } else {
        await recordFinish(task.name, runId, failure, task.retryCount + 1, true);
        await storage.completeTask(task.name, {
          nextRunAt: task.nextRunAt,
          lastRunAt: clock(),
          failed: true,
          lastRunId: runId,
        });
      }
      return false;
    }
    await storage.updateRun(runId, { status: 'queued', workerRef: accepted.statusUrl });
    const at = clock().getTime();
    const ar: AsyncRun = {
      task,
      schedule,
      statusUrl: accepted.statusUrl,
      cancelUrl: accepted.cancelUrl ?? null,
      cancelSignaled: false,
      finishing: false,
      pollIntervalMs: accepted.pollIntervalMs,
      nextPollAt: at + accepted.pollIntervalMs,
      acceptedAt: at,
      deadlineTimer: null,
      lastLockRefreshAt: at,
      lockLostReported: false,
    };
    asyncRuns.set(runId, ar);
    // The run's own deadline (task:4754). Prod 2026-11-21: a worker recreated
    // mid-run left the run `running` for 110 min although its `task.timeoutMs`
    // was 25 min — the ceiling used to be a check INSIDE the poll loop, so it
    // died with the poll loop (wedged poll request, hung storage await) as
    // surely as it died with the worker. A timer does not depend on either.
    const ceiling = runCeilingMs(task);
    if (ceiling !== null) armAsyncDeadline(runId, ar, ceiling, ceiling.ms);
    return true;
  }

  /** Deadline-timer path of the async ceiling (task:4754) — the poll loop is not involved. */
  async function expireAsyncRun(runId: string, ceiling: { ms: number; label: string }): Promise<void> {
    const ar = asyncRuns.get(runId);
    if (!ar || ar.finishing) return; // already finishing/finished — the other path wins
    try {
      const cancelError = await signalCancel(runId, ar);
      await finishAsyncRun(runId, ar, {
        status: 'failed',
        error: `${ceiling.label} after ${ceiling.ms}ms${cancelError}`,
      });
    } catch (err) {
      // Same boundary as pollOnce: a storage failure here must not crash the
      // daemon. Only finishAsyncRun can throw here (signalCancel swallows its
      // own worker errors) and it re-arms the deadline before rethrowing.
      fire({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }

  let polling = false;
  async function pollOnce(now: Date): Promise<void> {
    if (polling) return; // non-reentrant: a slow network poll must never stack (double-finish)
    polling = true;
    try {
      await pollOnceInner(now);
    } catch (err) {
      // Prod defect 1 (books post-cutover 2026-08-22): a mongo connection drop
      // rejects the in-flight storage op (the driver reconnects on its own, but
      // the op that hit the gap throws MongoNetworkError). The daemon's interval
      // calls are `void pollOnce()` — an unhandled rejection would crash Node 24.
      // Same boundary as tick(): fire an error event, keep the loop alive.
      fire({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      polling = false;
    }
  }

  async function pollOnceInner(now: Date): Promise<void> {
    const at = now.getTime();
    for (const [runId, ar] of [...asyncRuns]) {
      // Async lock heartbeat (task:4724): a live async run must keep its
      // schedule claim fresh. Nothing else refreshes it (`runSchedule` stops
      // its heartbeat on `accepted`), so without this the zombie watchdog reaps
      // the lock after lockTtlMs and the next tick dispatches a second copy of
      // the same slot — forever, when `timeoutMs: -1` disables the poll ceiling.
      // The poll loop is the run's liveness signal: same cadence as the sync
      // heartbeat, best-effort like it.
      if (ar.schedule !== null && at - ar.lastLockRefreshAt >= lockHeartbeatMs) {
        try {
          const refreshed = await storage.refreshScheduleLock(ar.schedule.id, now);
          ar.lastLockRefreshAt = at;
          if (!refreshed && !ar.lockLostReported) {
            ar.lockLostReported = true;
            fire({ type: 'lock-refresh-missed', taskName: ar.task.name, runId, scheduleId: ar.schedule.id });
          }
        } catch {
          // best-effort, like the sync heartbeat: a storage hiccup must not fail
          // the run. A dead process stops refreshing entirely, so the watchdog
          // still reaps genuinely orphaned locks.
        }
      }
      // Run-deadline (task.timeoutMs / pollTimeoutMs), measured from acceptance
      // (≈ run start for async). Checked BEFORE the poll-interval gate — the
      // ceiling is not a property of the worker's advertised poll cadence
      // (task:4754: a long pollIntervalMs must not postpone the verdict).
      const ceiling = runCeilingMs(ar.task);
      if (ceiling !== null && at - ar.acceptedAt >= ceiling.ms) {
        const cancelError = await signalCancel(runId, ar);
        await finishAsyncRun(runId, ar, {
          status: 'failed',
          error: `${ceiling.label} after ${ceiling.ms}ms${cancelError}`,
        });
        continue;
      }
      if (ar.nextPollAt > at) continue;
      let poll: PollResult;
      try {
        poll = await runner.poll!(runId, ar.statusUrl, ar.task);
      } catch (err) {
        await finishAsyncRun(runId, ar, { status: 'failed', error: err instanceof Error ? err.message : String(err) });
        continue;
      }
      fire({ type: 'poll', taskName: ar.task.name, runId, status: poll.status, progress: poll.progress ?? null });
      if (poll.status === 'succeeded' || poll.status === 'failed') {
        await finishAsyncRun(runId, ar, poll);
      } else {
        // intermediate: apply progress/log, keep polling
        await storage.updateRun(runId, {
          status: poll.status,
          progress: poll.progress ?? null,
          log: poll.log ?? null,
          result: poll.result ?? null,
        });
        ar.nextPollAt = at + ar.pollIntervalMs;
      }
    }
  }

  /**
   * Webhook derived-slot dispatch transition (K7, task:5554): CAS
   * `scheduled → dispatched` + payload trim to ≤64 KB in the same patch. No-op
   * for missing deliveries or non-`wh:` slots.
   */
  async function markDerivedSlotDispatched(scheduleId: string): Promise<boolean> {
    const parsed = parseDerivedSlotId(scheduleId);
    if (!parsed) return true;
    const d = await storage.getDeliveryByKey(parsed.webhookId, parsed.deliveryId);
    if (!d) return true; // K7: no delivery — the CAS is a no-op, dispatch continues
    if (d.status === 'scheduled') {
      const ok = await storage.updateDelivery(d.id, {
        expect: 'scheduled',
        patch: { status: 'dispatched', payload: truncatePayload(d.payload) },
      });
      if (ok) return true;
      // Lost a CAS race: proceed only if the delivery is now dispatched (another
      // dispatch / at-least-once re-fire); a terminal or vanished delivery must
      // not fire a run.
      const fresh = await storage.getDeliveryByKey(parsed.webhookId, parsed.deliveryId);
      return fresh === null || fresh.status === 'dispatched';
    }
    // K8 at-least-once: a slot re-fired after a crash keeps status dispatched.
    return d.status === 'dispatched';
  }

  /**
   * Webhook derived-slot skip branch (K7, task:5555): CAS `scheduled → failed`
   * with the reason code, trim payload, then delete the slot.
   */
  async function failDerivedSlot(schedule: ScheduleRecord, code: 'task-missing' | 'task-disabled'): Promise<void> {
    const parsed = parseDerivedSlotId(schedule.id);
    if (parsed) {
      const d = await storage.getDeliveryByKey(parsed.webhookId, parsed.deliveryId);
      if (d && d.status === 'scheduled') {
        const ok = await storage.updateDelivery(d.id, {
          expect: 'scheduled',
          patch: {
            status: 'failed',
            reason: code === 'task-missing' ? 'task not found' : 'task disabled',
            reasonCode: code,
            payload: truncatePayload(d.payload),
          },
        });
        if (!ok) {
          const fresh = await storage.getDeliveryByKey(parsed.webhookId, parsed.deliveryId);
          if (fresh && fresh.status === 'scheduled') return; // CAS lost without a transition — retry next tick
          if (fresh && fresh.status === 'dispatched') return; // in-flight run owns the slot (K8)
        }
      } else if (d && d.status === 'dispatched') {
        return; // in-flight run owns the slot (K8)
      }
    }
    await storage.deleteSchedule(schedule.id);
  }

  /**
   * Webhook derived-slot finalization (K10, task:5556): trim payload to ≤64 KB
   * on terminal transition (`failed` when the final outcome failed), then
   * retire the slot when `retire` is set (completeScheduleRun with retryPlan
   * null and a non-cancelled outcome).
   */
  async function finalizeDerivedSlot(
    schedule: ScheduleRecord,
    opts: { failed: boolean; error?: string | undefined; retire: boolean },
  ): Promise<void> {
    const parsed = parseDerivedSlotId(schedule.id);
    if (parsed) {
      // Re-read + retry on a lost CAS so the terminal payload trim / failed
      // status is not silently dropped (K5).
      let finalized = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        const d = await storage.getDeliveryByKey(parsed.webhookId, parsed.deliveryId);
        if (!d) {
          finalized = true;
          break;
        }
        const patch: Partial<DeliveryRecord> = {};
        const trimmed = truncatePayload(d.payload);
        if (trimmed !== d.payload) patch.payload = trimmed;
        if (opts.failed && d.status === 'dispatched') {
          patch.status = 'failed';
          if (opts.error) patch.reason = opts.error;
        }
        if (Object.keys(patch).length === 0) {
          finalized = true;
          break;
        }
        if (await storage.updateDelivery(d.id, { expect: d.status, patch })) {
          finalized = true;
          break;
        }
      }
      if (!finalized) fire({ type: 'error', message: `derived slot ${schedule.id}: finalize CAS lost 3 times` });
    }
    if (opts.retire) await storage.deleteSchedule(schedule.id);
  }

  /**
   * Runtime ceiling gate (requirements:197 §6, §16.4; task:5785): reads the
   * global policy from storage on every dispatch (no restart to edit). Tasks
   * with origin tasks.json/api are checked against the global ceiling only.
   * Returns the failure message (`ceiling: ...`) or null.
   */
  /** Source ceiling of the task's origin (`source:<id>` → source.data.ceiling); legacy tasks carry none. */
  async function sourceCeilingFor(task: TaskRecord): Promise<SourceCeiling | undefined> {
    const origin = task.origin;
    if (typeof origin !== 'string' || !origin.startsWith('source:')) return undefined;
    const source = await storage.getSource(origin.slice('source:'.length));
    return source ? sourceCeilingOfData(source.data) : undefined;
  }

  /** Page size for full-table scans of in-flight runs (dispatch hot path). */
  const SCAN_PAGE = 500;

  /** Source id of a source-owned task (origin `source:<id>`), else null. */
  function sourceIdOf(task: TaskRecord): string | null {
    const origin = task.origin;
    return typeof origin === 'string' && origin.startsWith('source:') ? origin.slice('source:'.length) : null;
  }

  /**
   * In-flight (running/queued) runs of one source, ordered deterministically by
   * (startedAt, id). Imported tasks are always named `<source-id>:<id>`
   * (requirements:197 §8), so the name prefix identifies the source's runs
   * without scanning the task table.
   */
  async function sourceInFlightRuns(sourceId: string): Promise<Array<{ id: string; startedAt: number }>> {
    const prefix = `${sourceId}:`;
    const runs: Array<{ id: string; startedAt: number }> = [];
    for (const status of ['running', 'queued'] as const) {
      for (let offset = 0; ; offset += SCAN_PAGE) {
        const page = await storage.listRuns({ status, limit: SCAN_PAGE, offset });
        for (const r of page) {
          if (r.taskName.startsWith(prefix)) {
            runs.push({ id: r.id, startedAt: new Date(r.startedAt).getTime() });
          }
        }
        if (page.length < SCAN_PAGE) break;
      }
    }
    runs.sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return runs;
  }

  /**
   * Per-source dispatch mutex (requirements:197 §6 maxParallelRuns): the
   * pre-check → run-row creation sequence must be atomic, otherwise two
   * concurrent dispatches of one source both see the free slot and both start
   * (a post-create rank sort cannot fix that: the earlier run already passed
   * its check before the later row exists). Non-reentrant — never call
   * dispatch paths from inside.
   */
  function withDispatchSlot<T>(task: TaskRecord, fn: () => Promise<T>): Promise<T> {
    const sourceId = sourceIdOf(task);
    if (sourceId === null) return fn();
    let map = dispatchChains.get(storage);
    if (!map) {
      map = new Map();
      dispatchChains.set(storage, map);
    }
    const key = `source:${sourceId}`;
    const prev = map.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    map.set(key, tail);
    // drop the entry once the chain is idle (no leak per source id)
    void tail.then(() => {
      if (map.get(key) === tail) map.delete(key);
    });
    return next;
  }

  function maxParallelCap(sourceCeiling: SourceCeiling | undefined): number | null {
    const cap = sourceCeiling?.maxParallelRuns;
    return typeof cap === 'number' && cap > 0 ? cap : null;
  }

  /**
   * `maxParallelRuns` gate: the source already has the cap in in-flight runs
   * (running/queued) → the run is failed with `ceiling: …` before a run row is
   * created. Called inside {@link withDispatchSlot}, so the check and the run
   * row creation are one unit within this process.
   */
  async function maxParallelFailure(task: TaskRecord, sourceCeiling: SourceCeiling | undefined): Promise<string | null> {
    const sourceId = sourceIdOf(task);
    const cap = maxParallelCap(sourceCeiling);
    if (sourceId === null || cap === null) return null;
    const inFlight = await sourceInFlightRuns(sourceId);
    return inFlight.length >= cap
      ? `source '${sourceId}' maxParallelRuns ${cap} reached (${inFlight.length} in flight)`
      : null;
  }

  async function ceilingFailure(task: TaskRecord): Promise<string | null> {
    const row = await storage.getPolicy(GLOBAL_POLICY_ID);
    let global: GlobalCeiling = {};
    if (row) {
      const data = row.data;
      if (data === null || typeof data !== 'object' || Array.isArray(data)) {
        // fail closed: a malformed ceiling document must not silently disable the gate
        return 'ceiling: stored global policy is malformed (expected an object)';
      }
      global = data as GlobalCeiling;
    }
    // requirements:197 §6: source ceiling is enforced on import AND on run — a
    // source task is checked against global + its own source ceiling (legacy
    // tasks.json/api tasks carry no source ceiling, §16.4).
    const sourceCeiling = await sourceCeilingFor(task);
    if (!row && !sourceCeiling) return null;
    const violation = ceilingViolation(task, global, sourceCeiling);
    if (violation) return `ceiling: ${violation}`;
    const parallel = await maxParallelFailure(task, sourceCeiling);
    return parallel ? `ceiling: ${parallel}` : null;
  }

  // --- secret store + resolver seam (requirements:197 §7, §16.2; task:5786) ---
  const secretStore: SecretStore =
    config.secretStore !== undefined
      ? config.secretStore ?? createSecretStore(storage, { masterKey: null, previousKey: null })
      : createSecretStore(storage, {
          masterKey: config.secretKey ?? process.env.SCHED_SECRET_KEY,
          previousKey: config.secretPreviousKey ?? process.env.SCHED_SECRET_KEY_PREVIOUS,
          actor: 'engine',
        });
  const refEnv = config.env ?? process.env;

  /** Resolve the secret policy for a task: global pattern/deny + source allowlist. */
  async function secretPolicyFor(task: TaskRecord): Promise<SecretPolicy> {
    const policy: SecretPolicy = {};
    const globalRow = await storage.getPolicy(GLOBAL_POLICY_ID);
    if (globalRow && globalRow.data !== null && typeof globalRow.data === 'object' && !Array.isArray(globalRow.data)) {
      const secrets = (globalRow.data as GlobalCeiling).secrets;
      if (secrets?.pattern !== undefined) policy.pattern = secrets.pattern;
      if (secrets?.deny !== undefined) policy.deny = secrets.deny;
    }
    let sourceCeiling: SourceCeiling | null = null;
    if (config.sourceCeiling) {
      sourceCeiling = await config.sourceCeiling(task);
    } else {
      // Source tasks carry their ceiling on the source record (`data.ceiling`) —
      // that is where /api/sources writes it. The legacy `policy` row keyed by
      // `source:<id>` stays as a fallback for hosts that seeded one by hand.
      const byTask = await sourceCeilingFor(task);
      if (byTask) sourceCeiling = byTask;
      else {
        const origin = (task as { origin?: unknown }).origin;
        if (typeof origin === 'string' && origin.startsWith('source:')) {
          const row = await storage.getPolicy(origin);
          if (row && row.data !== null && typeof row.data === 'object' && !Array.isArray(row.data)) {
            sourceCeiling = row.data as SourceCeiling;
          }
        }
      }
    }
    const allowlist = sourceCeiling?.secretsAllowlist;
    if (Array.isArray(allowlist) && allowlist.length > 0) policy.allowlist = allowlist;
    return policy;
  }

  /**
   * Resolve the runtime config for one dispatch: every `secret:`/`env:` ref in
   * `view.config` (any depth) is replaced in a COPY — the passed task and the
   * run snapshot keep the refs as they are. `secret:` failures come back as
   * `{ ok: false, error: 'secret: ...' }` (run failed, reason=secret).
   */
  async function prepareDispatch(
    task: TaskRecord,
    view: TaskRecord,
    runId: string,
  ): Promise<
    | { ok: true; runtimeTask: TaskRecord; resolveHook: (ref: string) => Promise<string> }
    | { ok: false; error: string }
  > {
    const policy = await secretPolicyFor(task);
    const audited = new Set<string>();
    const auditUse = async (ref: string): Promise<void> => {
      if (audited.has(ref)) return;
      audited.add(ref);
      // names only — values NEVER reach the audit journal
      await storage.appendAudit({
        actor: 'engine',
        action: 'secret.use',
        taskName: task.name,
        detail: JSON.stringify({ runId, name: ref }),
      });
    };
    const resolveOne = async (kind: SecretRefKind, name: string, ref: string): Promise<string> => {
      if (!secretNameAllowed(name, policy)) {
        throw new SecretError(`name '${name}' is denied by policy`);
      }
      let value: string | undefined;
      if (kind === 'env') {
        value = refEnv[name];
        if (value === undefined) throw new SecretError(`env '${name}' is not set`);
      } else {
        if (!secretStore.enabled) throw new SecretError('secret store is disabled (SCHED_SECRET_KEY is not set)');
        const found = await secretStore.get(name);
        if (found === null) throw new SecretError(`'${name}' not found`);
        value = found;
      }
      await auditUse(ref);
      return value;
    };
    try {
      const refs = findSecretRefs(view.config);
      assertSecretRefsAllowed(refs, policy);
      const resolved = await resolveConfigRefs(view.config, {
        resolve: (kind, name) => resolveOne(kind, name, `${kind}:${name}`),
      });
      return {
        ok: true,
        runtimeTask: { ...view, config: resolved as Record<string, unknown> },
        resolveHook: async (ref: string) => {
          const parsed = parseSecretRef(ref);
          if (!parsed) throw new SecretError(`invalid ref '${ref}'`);
          return resolveOne(parsed.kind, parsed.name, parsed.ref);
        },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message.startsWith('secret:') ? message : `secret: ${message}` };
    }
  }

  /** Shared run-row template for the ceiling-gate failure paths (no runner invoked). */
  function ceilingRun(args: {
    task: TaskRecord;
    runId: string;
    startedAt: Date;
    data: unknown;
    attempt: number;
    trigger: RunRecord['trigger'];
    triggeredBy: string | null;
    scheduleId: string | null;
    temporary: boolean;
    retryOf: string | null;
  }): RunRecord {
    return {
      id: args.runId,
      taskName: args.task.name,
      runner: args.task.runner,
      startedAt: args.startedAt,
      finishedAt: null,
      status: 'running',
      data: args.data,
      result: null,
      error: null,
      progress: null,
      log: null,
      artifacts: null,
      workerRef: null,
      attempt: args.attempt,
      trigger: args.trigger,
      triggeredBy: args.triggeredBy,
      scheduleId: args.scheduleId,
      temporary: args.temporary,
      retryOf: args.retryOf,
    };
  }

  async function runSchedule(schedule: ScheduleRecord, task: TaskRecord, now: Date): Promise<void> {
    // Queue freeze (R2): while paused the engine claims nothing new — checked
    // here as well as in tick(), so a direct dispatch stays frozen too.
    if (paused) return;
    // Pause AND (decision 2026-08-18): a run fires iff !task.paused &&
    // !schedule.paused. The due query filters schedule.paused; the task flag is
    // the family stop (repair window) — checked here at dispatch (and the
    // atomic claim stays race-free against it).
    if (task.paused || schedule.paused) return;
    // Orphaned source task (requirements:197 §16.1, §17; task:5789): the engine
    // never starts a new run — a running one finishes on its own.
    if (task.meta?.orphaned === true) return;

    // Overlap policy (task:4726): a slot can come due while a run of this task
    // is still alive — the schedule lock cannot stop that, because manual runs
    // (triggerTask / admin API) never take one. Resolved before the claim: a
    // deferred or skipped slot must not hold the lock.
    const liveRunId = liveRunOf(task.name);
    let skipDueToOverlap = false;
    if (liveRunId !== null) {
      const { onOverlap } = resolveSchedulePolicy(task, schedule);
      // A pending retry is operator-visible work, not a disposable catch-up slot:
      // never drop it, wait instead (`skip` and `queue` behave alike here, the
      // same reason `skipPausedSlots` defers retries and one-shots).
      const mustWait = onOverlap === 'queue' || schedule.retryCount > 0 || schedule.schedule.kind === 'once';
      if (mustWait) {
        // Stay due; the next tick after the live run ends plays this slot. The
        // wait is intentional, so its late dispatch must not be a missed-slot.
        queuedOverlapSlots.set(schedule.id, { key: queuedSlotKey(schedule), queuedAt: now.getTime() });
        pruneQueuedOverlapSlots(now);
        return;
      }
      if (onOverlap === 'cancel') {
        // Stop the live run first: the slot replaces it, never runs beside it.
        // The live run cannot be a schedule-fired run of THIS schedule (a locked
        // schedule is never due), so its cancellation never consumes the slot
        // being started — it either holds no lock (manual) or another row's.
        await cancelRunInner(liveRunId);
      } else {
        skipDueToOverlap = true; // claimed + consumed below (one atomic write)
      }
    }

    const claimed = await storage.claimSchedule(schedule.id, now);
    if (!claimed) return; // lost the race (locked / paused / disabled / sibling of same task in flight)

    if (skipDueToOverlap) {
      // skip (default): consume the slot as if it had run — through the same
      // atomic complete as a real finish, so two concurrent ticks cannot advance
      // past two slots (a bare updateSchedule outside the claim could).
      const slotAt = schedule.nextRunAt;
      await storage.completeSchedule(schedule.id, {
        nextRunAt: computeNext(schedule, now),
        // the slot is consumed, not run. `lastRunAt` stays the last REAL run
        // (a never-run schedule keeps `now` because the storage contract's
        // completeSchedule always writes one).
        lastRunAt: schedule.lastRunAt ?? now,
        failed: false,
      });
      if (slotAt !== null && !overlapSkipped.has(schedule.id)) {
        overlapSkipped.add(schedule.id);
        fire({
          type: 'overlap-skipped',
          taskName: task.name,
          scheduleId: schedule.id,
          liveRunId: liveRunId!,
          slotAt,
        });
        await emitOutbound('schedule.overlap-skipped', {
          task: { name: task.name, runner: task.runner },
          schedule: { id: schedule.id, slotAt },
          run: { id: liveRunId! },
        });
      }
      return;
    }
    overlapSkipped.delete(schedule.id); // a run is starting — the series is over

    // Webhook derived-slot dispatch transition (K7, task:5554): CAS
    // scheduled→dispatched before the run is created; no-op without a delivery.
    if (schedule.id.startsWith('wh:')) {
      if (!(await markDerivedSlotDispatched(schedule.id))) return;
    }

    // missed-slot: a schedule with history dispatching way past its slot means
    // the slot was lost (engine down / wedged lock) — the catch-up run is not
    // the on-time one. Cause-agnostic by design; grace is configurable.
    // Exception: a slot that fell inside the pause window was skipped ON
    // PURPOSE (queue freeze) — deferred one-shots/retries still play, and
    // reporting their pause window as a "miss" would be a lie.
    const slotInPauseWindow =
      schedule.nextRunAt !== null &&
      lastPauseWindow !== null &&
      schedule.nextRunAt.getTime() >= lastPauseWindow.from.getTime() &&
      schedule.nextRunAt.getTime() <= lastPauseWindow.to.getTime();
    // A slot deferred by the `queue` overlap policy waited on purpose.
    const queued = queuedOverlapSlots.get(schedule.id);
    const queuedOverlapSlot = queued !== undefined && queued.key === queuedSlotKey(schedule);
    if (queuedOverlapSlot) queuedOverlapSlots.delete(schedule.id);
    if (
      !queuedOverlapSlot &&
      !slotInPauseWindow &&
      schedule.lastRunAt !== null &&
      schedule.nextRunAt !== null &&
      now.getTime() - schedule.nextRunAt.getTime() > missedSlotGraceMs
    ) {
      fire({
        type: 'missed-slot',
        taskName: task.name,
        scheduleId: schedule.id,
        runner: task.runner,
        scheduledAt: schedule.nextRunAt,
        delayMs: now.getTime() - schedule.nextRunAt.getTime(),
      });
      await emitOutbound('schedule.missed', {
        task: { name: task.name, runner: task.runner },
        schedule: {
          id: schedule.id,
          scheduledAt: schedule.nextRunAt,
          delayMs: now.getTime() - schedule.nextRunAt.getTime(),
        },
      });
    }

    // Lock heartbeat: armed on claim, stopped on finish (finally) — a long
    // sync run survives lockTtlMs. Async runs handed to the poll queue are
    // covered by the pollTimeoutMs < lockTtlMs invariant instead (the poll
    // fails the run before the watchdog could reap its lock).
    const stopHeartbeat = startHeartbeat(schedule.id);
    // Cancel registry entry: declared OUTSIDE the try so the finally can see it
    // (let/const are try-block-scoped — a finally cannot read them).
    const runId = randomUUID();
    const controller = new AbortController();
    let runFinished!: () => void;
    const runDone = new Promise<void>((r) => (runFinished = r));
    runningRuns.set(runId, { controller, done: runDone, taskName: task.name });
    const deadline = armRunDeadline(task, controller);
    try {
      fire({ type: 'claim', taskName: task.name, runId, attempt: schedule.retryCount + 1 });
      const startedAt = now;
      const dispatchResult = await withDispatchSlot(task, async () => {
        const ceilingErr = await ceilingFailure(task);
        if (ceilingErr) {
          // ceiling failure = the run is recorded as failed, no retry planned and
          // the runner is never invoked (requirements:197 §16.4).
          await storage.createRun({
            ...ceilingRun({
              task,
              runId,
              startedAt,
              data: schedule.data ?? task.config.data ?? task.config.body ?? null,
              attempt: schedule.retryCount + 1,
              trigger: 'schedule',
              triggeredBy: null,
              scheduleId: schedule.id,
              temporary: false,
              retryOf: schedule.retryCount > 0 ? schedule.lastRunId : null,
            }),
            status: 'failed' as const,
            error: ceilingErr,
            finishedAt: clock(),
          });
          return { kind: 'failed' as const, error: ceilingErr };
        }
        const view = dispatchView(task, schedule.data);
        const prep = await prepareDispatch(task, view, runId);
        if (!prep.ok) {
          // unresolved/denied secret = run failed(reason=secret), no retry, no runner call
          await storage.createRun({
            ...ceilingRun({
              task,
              runId,
              startedAt,
              data: schedule.data ?? task.config.data ?? task.config.body ?? null,
              attempt: schedule.retryCount + 1,
              trigger: 'schedule',
              triggeredBy: null,
              scheduleId: schedule.id,
              temporary: false,
              retryOf: schedule.retryCount > 0 ? schedule.lastRunId : null,
            }),
            status: 'failed' as const,
            error: prep.error,
            finishedAt: clock(),
          });
          return { kind: 'failed' as const, error: prep.error };
        }
        await storage.createRun({
          id: runId,
          taskName: task.name,
          runner: task.runner,
          startedAt,
          finishedAt: null,
          status: 'running',
          // the run takes its parameters FROM THE SCHEDULE (slice 2); a schedule
          // without data falls back to the task's defaults (v1 parity).
          data: schedule.data ?? task.config.data ?? task.config.body ?? null,
          result: null,
          error: null,
          progress: null,
          log: null,
          artifacts: null,
          workerRef: null,
          attempt: schedule.retryCount + 1,
          trigger: 'schedule',
          triggeredBy: null,
          scheduleId: schedule.id, // audit: which schedule shot — per-tenant usage falls out of it
          temporary: false,
          // retry-linking: a run dispatched while a retry is pending is a retry of
          // the previous finished run (schedule.lastRunId written at its finish).
          retryOf: schedule.retryCount > 0 ? schedule.lastRunId : null,
        });
        return { kind: 'ok' as const, prep };
      });
      if (dispatchResult.kind === 'failed') {
        await completeScheduleRun(schedule, task, runId, { status: 'failed', error: dispatchResult.error }, clock(), { retry: false });
        return;
      }
      const prep = dispatchResult.prep;

      let outcome: RunOutcome;
      fire({ type: 'dispatch', taskName: task.name, runId, runner: task.runner, attempt: schedule.retryCount + 1 });
      await emitRunStarted(task, runId, schedule.retryCount + 1, 'schedule', schedule.id, startedAt, null);
      try {
        // dispatch view: the runner sees the schedule's data as the payload
        // (config.data/body overridden when the schedule carries data); refs
        // are resolved in the runtime copy only (task:5786).
        outcome = await runner.run(prep.runtimeTask, runId, startedAt, {
          onProgress: (p) => reportProgress(runId, p),
          signal: controller.signal,
          resolve: prep.resolveHook,
        });
      } catch (err) {
        // A throwing runner is a failed run, never a crashed engine; an
        // AbortError (user cancel) is a cancelled run.
        outcome = outcomeFromThrow(err);
      }
      outcome = applyRunDeadline(outcome, deadline);

      if (outcome.status === 'accepted') {
        await startAsyncRun(runId, prep.runtimeTask, schedule, outcome);
        return; // schedule stays claimed; poll loop completes it
      }

      const finishedAt = clock();
      await completeScheduleRun(schedule, task, runId, outcome, finishedAt);
    } finally {
      deadline.dispose();
      stopHeartbeat();
      runningRuns.delete(runId);
      runFinished();
    }
  }

  async function tick(now: Date): Promise<void> {
    if (ticking) return; // non-reentrant: never stack ticks
    ticking = true;
    try {
      // Queue freeze (R2): no new claims while paused. Everything that is not a
      // claim keeps running (async polls, watchdog, retention, alerts) — those
      // live on their own loops, not here.
      if (paused) return;
      // Startup grace (task:3765): a daemon that comes up before its http apps
      // would otherwise fire every overdue slot at once, each one failing on a
      // connection error — a reboot reads as "prod is broken". Defer the
      // dispatches until the window closes; the slots stay due (nothing is
      // skipped) and play once when the apps are up.
      graceAnchorMs ??= now.getTime();
      if (startupGraceMs > 0 && now.getTime() < graceAnchorMs + startupGraceMs) {
        for (const schedule of await storage.listDueSchedules(now)) {
          // One event per schedule per window — the tick would otherwise repeat
          // it every second and turn the grace into its own noise source.
          if (schedule.nextRunAt === null || startupDeferred.has(schedule.id)) continue;
          startupDeferred.add(schedule.id);
          fire({
            type: 'startup-deferred',
            taskName: schedule.taskName,
            scheduleId: schedule.id,
            slotAt: schedule.nextRunAt,
          });
        }
        return;
      }
      startupDeferred.clear(); // window closed — a later window starts clean
      await recoverDerivedSlots(now); // webhook reaper (K19, task:5558): restore missing wh: slots
      const generation = pauseGeneration;
      const due = await storage.listDueSchedules(now);
      if (due.length > 0) fire({ type: 'tick', at: now, dueCount: due.length });
      // Batches of maxConcurrent, priority-ordered (storage sorts priority DESC).
      // Claims stay atomic per schedule — parallelism never overlaps one task
      // (per-task ceiling 1 is enforced by the storage claim).
      for (let i = 0; i < due.length; i += maxConcurrent) {
        const batch = due.slice(i, i + maxConcurrent);
        await Promise.all(
          batch.map(async (schedule) => {
            // A pause/resume that landed while this tick was awaiting storage
            // invalidates the snapshot — its slots were skipped on purpose.
            if (generation !== pauseGeneration) return;
            const task = await storage.getTask(schedule.taskName);
            if (schedule.id.startsWith('wh:')) {
              // Webhook derived slot checks BEFORE claimSchedule (K7, task:5555)
              if (!task) {
                await failDerivedSlot(schedule, 'task-missing');
                return;
              }
              if (task.disabled) {
                await failDerivedSlot(schedule, 'task-disabled');
                return;
              }
              if (task.paused) return; // waits; fires after resume
              await runSchedule(schedule, task, now);
              return;
            }
            if (!task) return; // schedule survived but its task is gone — nothing to dispatch
            if (task.meta?.orphaned === true) return; // orphaned: queued slot does not start
            await runSchedule(schedule, task, now);
          }),
        );
      }
    } catch (err) {
      // Error boundary: a storage/runner failure must not kill the loop silently —
      // the watchdog + retries handle the run; the daemon keeps ticking.
      fire({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      ticking = false;
    }
  }

  /** Watchdog pass: reap zombie locks (task + schedule), emit an event only when something was reaped. */
  async function reap(olderThan: Date): Promise<void> {
    try {
      const count =
        (await storage.reapZombieLocks(olderThan)) + (await storage.reapZombieScheduleLocks(olderThan));
      if (count > 0) fire({ type: 'zombie-reaped', olderThan, count });
    } catch (err) {
      // Prod defect 1: a transient storage failure (mongo reconnect window) must
      // never crash the daemon — fire an error event and let the next pass retry.
      fire({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Orphan sweep (issue:251): a run left `running`/`queued` by a process that
   * died mid-flight used to be recovered only at the next daemon start, so a
   * long-lived process kept the corpse forever — with `maxConcurrent: 1` and a
   * per-task slot claim, the task never ran again and nothing said so.
   *
   * Ownership is the run's schedule lock: an in-flight run always claims one, and
   * its owner keeps it fresh (`lockHeartbeatMs` sync, the poll loop for async).
   * The sweep fails a run this engine is not tracking, older than
   * `orphanAfterMs`, whose lock is gone (the zombie reap runs on the same pass and
   * clears it) or has aged past `lockTtlMs` — no owner is left in either case.
   *
   * A run with NO schedule (`scheduleId: null` — manual trigger/retry) carries no
   * ownership signal and is never swept: it blocks no task (overlap detection is
   * registry based), so it stays the operator's call.
   */
  async function sweepOrphans(now: Date): Promise<number> {
    if (sweeping) return 0; // a slow scan must not stack with itself on the watchdog interval
    sweeping = true;
    try {
      const cutoff = now.getTime() - orphanAfterMs;
      const lockCutoff = now.getTime() - lockTtlMs;
      // listRuns caps at 100 rows — page, or the OLDEST orphans (the ones that
      // matter) would be the ones missed.
      const candidates: RunRecord[] = [];
      for (const status of ['running', 'queued'] as const) {
        for (let offset = 0; ; offset += runScanPage) {
          const page = await storage.listRuns({ status, limit: runScanPage, offset });
          candidates.push(...page);
          if (page.length < runScanPage) break;
        }
      }
      const orphans: RunRecord[] = [];
      for (const run of candidates) {
        if (runningRuns.has(run.id) || asyncRuns.has(run.id)) continue; // live in this process
        if (run.startedAt.getTime() > cutoff) continue; // too young to judge
        const schedule = run.scheduleId === null ? null : await storage.getSchedule(run.scheduleId);
        if (schedule === null) continue; // no schedule → no ownership signal (manual run / deleted task)
        if (schedule.lockedAt !== null && schedule.lockedAt.getTime() > lockCutoff) continue; // a live owner is refreshing it
        orphans.push(run);
      }
      for (const run of orphans) {
        await storage.finishRun(run.id, {
          status: 'failed',
          error: ORPHANED_RUN_ERROR,
        });
        await emitOutbound('run.orphaned', {
          task: { name: run.taskName, runner: run.runner },
          run: {
            id: run.id,
            attempt: run.attempt,
            startedAt: run.startedAt,
            finishedAt: now,
            scheduleId: run.scheduleId,
          },
        });
        fire({ type: 'orphaned-run', taskName: run.taskName, runId: run.id, startedAt: run.startedAt });
      }
      return orphans.length;
    } catch (err) {
      // Same boundary as reap(): a storage blip must never crash the daemon loop.
      fire({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      return 0;
    } finally {
      sweeping = false;
    }
  }

  /**
   * Webhook reaper (K19, task:5558): a `scheduled` delivery older than 60 s
   * whose derived slot is gone/never created gets its slot back via
   * createDerivedSlot (idempotent by construction). Runs on start + every tick.
   */
  async function recoverDerivedSlots(now: Date): Promise<void> {
    if (webhookRecovering) return; // non-reentrant
    webhookRecovering = true;
    try {
      const cutoff = now.getTime() - DERIVED_SLOT_RECOVERY_DELAY_MS;
      const stale: DeliveryRecord[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = await storage.listDeliveries({ status: 'scheduled', limit: 100, offset });
        for (const d of page) {
          if (d.receivedAt.getTime() <= cutoff && d.scheduleId !== null) stale.push(d);
        }
        if (page.length < 100) break;
      }
      for (const d of stale) {
        try {
          if (await storage.getSchedule(d.scheduleId!)) continue;
          const webhook = await storage.getWebhook(d.webhookId);
          if (!webhook) continue; // orphan delivery (webhook gone) — pruneDerivedSlots will handle leftovers
          await storage.createDerivedSlot(buildDerivedSlot(webhook, d.deliveryId, d.data, now));
        } catch (err) {
          // one failing delivery must not abort the rest of the recovery batch
          fire({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        }
      }
    } catch (err) {
      fire({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      webhookRecovering = false;
    }
  }

  /** Retention pass — prune terminal runs past their class TTL (see runRetentionOnce). */
  async function retentionOnce(now: Date): Promise<void> {
    // Prod defect 6 (books post-cutover 2026-08-22): 0 = retention disabled —
    // the operator must be able to keep run history as an archive. Defaults
    // remain 30d / 24h when the config value is omitted.
    try {
      if (retentionMs > 0 || temporaryRetentionMs > 0) {
        const removed =
          (temporaryRetentionMs > 0
            ? await storage.pruneRuns({ olderThan: new Date(now.getTime() - temporaryRetentionMs), temporary: true })
            : 0) +
          (retentionMs > 0
            ? await storage.pruneRuns({ olderThan: new Date(now.getTime() - retentionMs), temporary: false })
            : 0);
        if (removed > 0) {
          fire({
            type: 'retention-pruned',
            olderThanTemporary: new Date(now.getTime() - temporaryRetentionMs),
            olderThanRegular: new Date(now.getTime() - retentionMs),
            removed,
          });
        }
      }
      // Webhook retention/reaper (K10/K13/K19, task:5558): expired rotation
      // secrets, terminal slots, terminal deliveries past TTL, stale scheduled
      // deliveries without a slot. Independent of run-history retention.
      await expirePreviousSecrets(storage, now);
      await storage.pruneDerivedSlots();
      if (deliveryRetentionMs > 0) {
        await storage.pruneDeliveries({ olderThan: new Date(now.getTime() - deliveryRetentionMs) });
      }
      // Outbound webhook retention (canon §23 C10, task:6076): terminal
      // deliveries and then their events past 30 days; dead/pending/inflight
      // rows and events with live deliveries stay.
      const outboundCutoff = new Date(now.getTime() - OUTBOUND_RETENTION_MS);
      await storage.pruneOutbound({ eventsBefore: outboundCutoff, deliveriesBefore: outboundCutoff });
      await recoverDerivedSlots(now);
    } catch (err) {
      // Prod defect 1: a transient storage failure must not crash the daemon.
      fire({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Resume skip pass: an overdue recurring slot is dropped (nextRunAt jumps to
   * the next FUTURE slot), an overdue one-shot or pending retry is left in place
   * (it carries an operator intent and must play once). Runs while the queue is
   * still marked frozen — the state flips to active only after every skip write
   * landed, so a concurrent tick can never claim a slot this pass was about to
   * skip. Shared with the task/schedule resume paths (issue:251) — one rule,
   * one implementation.
   */
  async function skipPausedSlots(now: Date): Promise<{ skippedSchedules: number; deferredRuns: number }> {
    return skipOverdueSlots(storage, now);
  }

  /**
   * Internal cancel path — the public `cancelRun` and the `cancel` overlap
   * policy (task:4726) both go through it. Never throws for an unknown run.
   */
  async function cancelRunInner(runId: string): Promise<RunRecord | null> {
    const run = await storage.getRun(runId);
    if (!run) return null;

    // Async pull run (queued or running-async, still being polled): drop it
    // from the poll queue and finish cancelled — schedule advanced, lock
    // released (same terminal path as a normal poll finish).
    const ar = asyncRuns.get(runId);
    if (ar) {
      ar.finishing = true; // claimed: a stale poll-tick snapshot must not double-finish
      disarmAsyncDeadline(ar);
      const finishedAt = clock();
      // Tell the worker to stop BEFORE finishing cancelled — the accepted
      // envelope's cancelUrl is the worker's cancel channel (the http runner
      // POSTs {runId}; the worker stops at the next stage boundary). A
      // worker without a cancelUrl, or a failed signal, is left to finish on
      // its own — the run's error records that honestly instead of silently
      // orphaning the worker (battle-stand report 2026-08-21: cancel did not
      // reach the worker, which kept publishing after cancel). Each step
      // fires a cancel-* event so stdout shows where a signal gets lost.
      try {
        const cancelError = await signalCancel(runId, ar);
        const cancelled: SyncOutcome = { status: 'cancelled', error: `cancelled by user${cancelError}` };
        if (ar.schedule !== null) {
          await completeScheduleRun(ar.schedule, ar.task, runId, cancelled, finishedAt);
        } else {
          await recordFinish(ar.task.name, runId, cancelled, ar.task.retryCount + 1, true);
        }
      } catch (err) {
        // The entry stays in the poll queue (claim released, deadline re-armed)
        // so the run is not orphaned `running`/`queued` with nobody to finish it.
        ar.finishing = false;
        rearmAfterFailedFinish(runId, ar);
        throw err;
      }
      asyncRuns.delete(runId);
      return storage.getRun(runId);
    }

    // Sync run in flight: abort the runner via hooks.signal and AWAIT the
    // actual stop — the run comes back cancelled (built-in runners react to
    // abort; a non-abortable custom runner keeps the run hanging, which is
    // what cancel is for).
    const entry = runningRuns.get(runId);
    if (entry) {
      entry.controller.abort();
      await entry.done;
      return storage.getRun(runId);
    }

    // Terminal (or present-but-not-in-flight) run — nothing to cancel.
    return storage.getRun(runId);
  }

  return {
    async runOnce(now) {
      await tick(now ?? clock());
    },

    pause(at, opts) {
      if (paused) return; // idempotent: keep the original pausedAt / startPaused
      pausedAt = at ?? clock();
      paused = true;
      startPaused = opts?.startPaused ?? false;
      pauseGeneration += 1;
      fire({ type: 'queue-paused', pausedAt, startPaused });
      void emitOutbound('queue.paused', { pausedAt, startPaused });
    },

    async resume(at) {
      if (!paused) return { pausedMs: 0, skippedSchedules: 0, deferredRuns: 0 };
      const now = at ?? clock();
      // `paused ⇒ pausedAt set`; the fallback only guards against a future bug
      // leaving a queue frozen with no way back through this path.
      const from = pausedAt ?? now;
      const pausedMs = now.getTime() - from.getTime();
      const { skippedSchedules, deferredRuns } = await skipPausedSlots(now); // still frozen here
      // Window BEFORE the flag flip: the two writes are synchronous, and this
      // order keeps missed-slot suppression correct even if an await is ever
      // inserted between them.
      lastPauseWindow = { from, to: now };
      paused = false;
      pausedAt = null;
      startPaused = false;
      pauseGeneration += 1;
      const info = { pausedMs, skippedSchedules, deferredRuns };
      fire({ type: 'queue-resumed', ...info });
      await emitOutbound('queue.resumed', { ...info, occurredAt: now });
      return info;
    },

    isPaused() {
      return paused;
    },

    getPauseInfo() {
      return { paused, pausedAt, startPaused };
    },

    async triggerTask(name, opts, now) {
      const at = now ?? clock();
      const task = await storage.getTask(name);
      if (!task) return null;
      // Orphaned source task: manual trigger does not start either (task:5789).
      if (task.meta?.orphaned === true) return null;

      const runId = randomUUID();
      let merged = mergeRunData(task.config.data ?? task.config.body ?? null, opts?.data);
      // task:1658 — run_once validation: the merged data must match the task's
      // inputSchema (defaults applied; the run records the EFFECTIVE data, so
      // the worker and the record always agree). A mismatch is a caller error —
      // throw (the admin API maps it to 400 with details).
      if (task.inputSchema !== null && task.inputSchema !== undefined) {
        const res = validateInput(task.inputSchema as Record<string, unknown>, merged);
        if (!res.ok) throw new InputValidationError(res.issues);
        merged = res.data;
      }
      const dispatchResult = await withDispatchSlot(task, async () => {
        const ceilingErr = await ceilingFailure(task);
        if (ceilingErr) {
          await storage.createRun({
            ...ceilingRun({
              task,
              runId,
              startedAt: at,
              data: merged,
              attempt: task.retryCount + 1,
              trigger: 'manual',
              triggeredBy: opts?.triggeredBy ?? null,
              scheduleId: null,
              temporary: opts?.temporary ?? false,
              retryOf: null,
            }),
            status: 'failed' as const,
            error: ceilingErr,
            finishedAt: clock(),
          });
          const finishedAt = clock();
          return { kind: 'failed' as const, error: ceilingErr };
        }
        const manualView = dispatchView(task, opts?.data !== undefined ? merged : undefined);
        const manualPrep = await prepareDispatch(task, manualView, runId);
        if (!manualPrep.ok) {
          await storage.createRun({
            ...ceilingRun({
              task,
              runId,
              startedAt: at,
              data: merged,
              attempt: task.retryCount + 1,
              trigger: 'manual',
              triggeredBy: opts?.triggeredBy ?? null,
              scheduleId: null,
              temporary: opts?.temporary ?? false,
              retryOf: null,
            }),
            status: 'failed' as const,
            error: manualPrep.error,
            finishedAt: clock(),
          });
          return { kind: 'failed' as const, error: manualPrep.error };
        }
        await storage.createRun({
          id: runId,
          taskName: name,
          runner: task.runner,
          startedAt: at,
          finishedAt: null,
          status: 'running',
          data: merged,
          result: null,
          error: null,
          progress: null,
          log: null,
          artifacts: null,
          workerRef: null,
          attempt: task.retryCount + 1,
          trigger: 'manual',
          triggeredBy: opts?.triggeredBy ?? null,
          scheduleId: null, // manual runs never carry a schedule
          temporary: opts?.temporary ?? false,
          retryOf: null,
        });
        return { kind: 'ok' as const, prep: manualPrep };
      });
      if (dispatchResult.kind === 'failed') {
        const finishedAt = clock();
        await recordFinish(name, runId, { status: 'failed', error: dispatchResult.error }, task.retryCount + 1, true);
        await storage.completeTask(task.name, {
          nextRunAt: task.nextRunAt,
          lastRunAt: finishedAt,
          failed: true,
          lastRunId: runId,
        });
        return storage.getRun(runId);
      }
      const manualPrep = dispatchResult.prep;

      let outcome: RunOutcome;
      fire({ type: 'dispatch', taskName: name, runId, runner: task.runner, attempt: task.retryCount + 1 });
      await emitRunStarted(task, runId, task.retryCount + 1, 'manual', null, at, opts?.triggeredBy ?? null);
      const controller = new AbortController();
      let runFinished!: () => void;
      const runDone = new Promise<void>((r) => (runFinished = r));
      runningRuns.set(runId, { controller, done: runDone, taskName: name });
      const deadline = armRunDeadline(task, controller);
      try {
        try {
          // dispatch view: only an actual override rewrites the payload — a run that
          // fell back to task defaults dispatches the raw task (body untouched),
          // mirroring the schedule path. The worker receives the MERGED data
          // (base + override), so the run record and the worker always agree.
          outcome = await runner.run(manualPrep.runtimeTask, runId, at, {
            onProgress: (p) => reportProgress(runId, p),
            signal: controller.signal,
            resolve: manualPrep.resolveHook,
          });
        } catch (err) {
          outcome = outcomeFromThrow(err);
        }
        // Timer lifecycle unchanged from the pre-fix shape: disarmed as soon as
        // the runner settled, before the terminal bookkeeping below.
        deadline.dispose();
        outcome = applyRunDeadline(outcome, deadline);

        if (outcome.status === 'accepted') {
          await startAsyncRun(runId, manualPrep.runtimeTask, null, outcome);
          // trigger: schedule untouched, no claim to release — poll only finishes the run
          return storage.getRun(runId);
        }

        const finishedAt = clock();
        // manual trigger: never auto-retries, alerts immediately, schedule untouched
        await recordFinish(name, runId, outcome, task.retryCount + 1, true);
        // r6 F5: reflect the manual run on the task (lastRunId/lastRunAt) without moving the schedule
        await storage.completeTask(task.name, {
          nextRunAt: task.nextRunAt,
          lastRunAt: finishedAt,
          failed: outcome.status === 'failed',
          lastRunId: runId,
        });
        return storage.getRun(runId);
      } finally {
        // Registry teardown LAST: a concurrent `cancelRun` awaits `done` and then
        // reads the run — releasing it before the terminal write (live phase-2
        // gate finding) handed the caller a stale `running` snapshot.
        runningRuns.delete(runId);
        runFinished();
      }
    },

    async retryRun(runId, opts, now) {
      const at = now ?? clock();
      const original = await storage.getRun(runId);
      if (!original) return null;
      const task = await storage.getTask(original.taskName);
      if (!task) return null; // run survived but its task is gone — nothing to execute

      const newRunId = randomUUID();
      const dispatchResult = await withDispatchSlot(task, async () => {
        const ceilingErr = await ceilingFailure(task);
        if (ceilingErr) {
          await storage.createRun({
            ...ceilingRun({
              task,
              runId: newRunId,
              startedAt: at,
              data: original.data,
              attempt: task.retryCount + 1,
              trigger: 'manual',
              triggeredBy: opts?.triggeredBy ?? null,
              scheduleId: null,
              temporary: original.temporary,
              retryOf: original.id,
            }),
            status: 'failed' as const,
            error: ceilingErr,
            finishedAt: clock(),
          });
          return { kind: 'failed' as const, error: ceilingErr };
        }
        const retryView = dispatchView(task, original.data);
        const retryPrep = await prepareDispatch(task, retryView, newRunId);
        if (!retryPrep.ok) {
          await storage.createRun({
            ...ceilingRun({
              task,
              runId: newRunId,
              startedAt: at,
              data: original.data,
              attempt: task.retryCount + 1,
              trigger: 'manual',
              triggeredBy: opts?.triggeredBy ?? null,
              scheduleId: null,
              temporary: original.temporary,
              retryOf: original.id,
            }),
            status: 'failed' as const,
            error: retryPrep.error,
            finishedAt: clock(),
          });
          return { kind: 'failed' as const, error: retryPrep.error };
        }
        await storage.createRun({
          id: newRunId,
          taskName: original.taskName,
          runner: task.runner,
          startedAt: at,
          finishedAt: null,
          status: 'running',
          data: original.data,
          result: null,
          error: null,
          progress: null,
          log: null,
          artifacts: null,
          workerRef: null,
          attempt: task.retryCount + 1,
          trigger: 'manual',
          triggeredBy: opts?.triggeredBy ?? null,
          scheduleId: null, // manual retries are not schedule-fired
          temporary: original.temporary, // retention class inherited from the original
          retryOf: original.id, // predecessor — the run being retried
        });
        return { kind: 'ok' as const, prep: retryPrep };
      });
      if (dispatchResult.kind === 'failed') {
        const finishedAt = clock();
        await recordFinish(original.taskName, newRunId, { status: 'failed', error: dispatchResult.error }, task.retryCount + 1, true);
        await storage.completeTask(task.name, {
          nextRunAt: task.nextRunAt,
          lastRunAt: finishedAt,
          failed: true,
          lastRunId: newRunId,
        });
        return storage.getRun(newRunId);
      }
      const retryPrep = dispatchResult.prep;

      let outcome: RunOutcome;
      fire({ type: 'dispatch', taskName: original.taskName, runId: newRunId, runner: task.runner, attempt: task.retryCount + 1 });
      await emitRunStarted(task, newRunId, task.retryCount + 1, 'manual', null, at, opts?.triggeredBy ?? null);
      const controller = new AbortController();
      let runFinished!: () => void;
      const runDone = new Promise<void>((r) => (runFinished = r));
      runningRuns.set(newRunId, { controller, done: runDone, taskName: task.name });
      const deadline = armRunDeadline(task, controller);
      try {
        try {
          // dispatch view: a retry carries the original run's data (decision 6), not
          // the task defaults — same view the original was dispatched with.
          outcome = await runner.run(retryPrep.runtimeTask, newRunId, at, {
            onProgress: (p) => reportProgress(newRunId, p),
            signal: controller.signal,
            resolve: retryPrep.resolveHook,
          });
        } catch (err) {
          outcome = outcomeFromThrow(err);
        }
        // Timer lifecycle unchanged from the pre-fix shape (see triggerTask).
        deadline.dispose();
        outcome = applyRunDeadline(outcome, deadline);

        if (outcome.status === 'accepted') {
          await startAsyncRun(newRunId, retryPrep.runtimeTask, null, outcome);
          return storage.getRun(newRunId);
        }

        const finishedAt = clock();
        // manual retry: schedule untouched, never auto-retries, alerts immediately
        await recordFinish(original.taskName, newRunId, outcome, task.retryCount + 1, true);
        return storage.getRun(newRunId);
      } finally {
        // Registry teardown LAST — see triggerTask (cancelRun reads the run
        // after `done` resolves; the terminal write must have landed).
        runningRuns.delete(newRunId);
        runFinished();
      }
    },

    async cancelRun(runId) {
      // One implementation with the internal path (the `cancel` overlap policy
      // uses it too) — the async branch has to stay in one place to keep the
      // deadline timer and the poll-queue entry consistent (task:4754).
      return cancelRunInner(runId);
    },

    async runWatchdogOnce(now) {
      const at = now ?? clock();
      await reap(new Date(at.getTime() - lockTtlMs));
      await sweepOrphans(at);
    },

    async runOrphanSweep(now) {
      return sweepOrphans(now ?? clock());
    },

    async runPollOnce(now) {
      await pollOnce(now ?? clock());
    },

    async runRetentionOnce(now) {
      await retentionOnce(now ?? clock());
    },

    async recoverOrphanRuns(now) {
      const at = now ?? clock();
      const orphans = [];
      for (const status of ['running', 'queued'] as const) {
        orphans.push(...(await storage.listRuns({ status })));
      }
      for (const run of orphans) {
        await storage.finishRun(run.id, {
          status: 'cancelled',
          error: 'daemon restarted — orphaned run recovered',
        });
      }
      const clearedLocks = (await storage.clearLocks()) + (await storage.clearScheduleLocks());
      if (orphans.length > 0 || clearedLocks > 0) {
        fire({ type: 'recovered-orphans', count: orphans.length, clearedLocks });
      }
      return orphans.length;
    },

    start() {
      tickTimer = setInterval(() => {
        void tick(clock());
      }, tickIntervalMs);
      void recoverDerivedSlots(clock()); // startup reaper pass (K19, task:5558)
      watchdogTimer = setInterval(() => {
        void reap(new Date(clock().getTime() - lockTtlMs));
        void sweepOrphans(clock());
      }, watchdogIntervalMs);
      pollTimer = setInterval(() => {
        void pollOnce(clock());
      }, pollIntervalMs);
      retentionTimer = setInterval(() => {
        void retentionOnce(clock());
      }, retentionIntervalMs);
    },

    stop() {
      if (tickTimer) clearInterval(tickTimer);
      if (watchdogTimer) clearInterval(watchdogTimer);
      if (pollTimer) clearInterval(pollTimer);
      if (retentionTimer) clearInterval(retentionTimer);
      tickTimer = null;
      watchdogTimer = null;
      pollTimer = null;
      retentionTimer = null;
    },
  };
}

/**
 * Secret-rotation retention sweep (K13, requirements:161 AC4): clear
 * `previousSecret` + `previousSecretExpiresAt` on every webhook whose old
 * secret has expired. Called from the daemon retention/reaper pass (task:5558).
 * Pages through listWebhooks so >100 webhooks are covered. Returns the count
 * of webhooks cleared.
 */
export async function expirePreviousSecrets(storage: Storage, now: Date): Promise<number> {
  // Two passes: collect first, then clear — so a page never shifts under us
  // regardless of how an adapter orders listWebhooks.
  const expiredIds: string[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await storage.listWebhooks({ limit: 100, offset });
    for (const wh of page) {
      if (wh.previousSecretExpiresAt !== null && wh.previousSecretExpiresAt <= now) expiredIds.push(wh.id);
    }
    if (page.length < 100) break;
  }
  let cleared = 0;
  for (const id of expiredIds) {
    // Re-read before clearing: a concurrent rotation may have written a fresh
    // previousSecret + future expiry between the collect pass and the clear.
    const fresh = await storage.getWebhook(id);
    if (!fresh || fresh.previousSecretExpiresAt === null || fresh.previousSecretExpiresAt > now) continue;
    await storage.updateWebhook(id, {
      previousSecret: null,
      previousSecretExpiresAt: null,
      updatedAt: now,
    });
    cleared += 1;
  }
  return cleared;
}

/**
 * Build a derived slot record `wh:<webhookId>:<deliveryId>` with the full K6
 * field set (task:5558). Used by the ingestion pipeline (task:5562) and the
 * engine reaper; createDerivedSlot is create-if-absent, so repeat calls are safe.
 */
export function buildDerivedSlot(
  webhook: WebhookRecord,
  deliveryId: string,
  data: unknown,
  at: Date = new Date(),
): ScheduleRecord {
  return {
    id: `wh:${webhook.id}:${deliveryId}`,
    taskName: webhook.taskName,
    schedule: { kind: 'once', at },
    tz: 'UTC',
    data: data ?? null,
    externalId: null,
    dedupKey: null,
    nextRunAt: at,
    lastRunAt: null,
    lockedAt: null,
    failCount: 0,
    priority: webhook.priority,
    retry: webhook.retry,
    onOverlap: null,
    retryCount: 0,
    lastRunId: null,
    paused: webhook.paused,
    disabled: webhook.disabled,
    disabledBy: webhook.disabledBy,
    fileManaged: false,
  };
}

/** Terminal payload cap (K5): deliveries keep at most 64 KB once terminal. */
const PAYLOAD_TERMINAL_MAX_BYTES = 64 * 1024;

/** Truncate a payload string to at most `maxBytes` UTF-8 bytes without splitting a code point. */
export function truncatePayload(payload: string, maxBytes: number = PAYLOAD_TERMINAL_MAX_BYTES): string {
  const buf = Buffer.from(payload, 'utf8');
  if (buf.length <= maxBytes) return payload;
  let end = maxBytes;
  // walk back to a code-point boundary
  let lead = end - 1;
  while (lead >= 0 && (buf[lead]! & 0xc0) === 0x80) lead--;
  if (lead >= 0) {
    const b = buf[lead]!;
    const need = b < 0x80 ? 1 : (b & 0xe0) === 0xc0 ? 2 : (b & 0xf0) === 0xe0 ? 3 : (b & 0xf8) === 0xf0 ? 4 : 1;
    if (lead + need > maxBytes) end = lead;
  }
  return buf.subarray(0, end).toString('utf8');
}

/** Parse a derived slot id `wh:<webhookId>:<deliveryId>` (deliveryId may contain colons). */
export function parseDerivedSlotId(scheduleId: string): { webhookId: string; deliveryId: string } | null {
  if (!scheduleId.startsWith('wh:')) return null;
  const rest = scheduleId.slice(3);
  const idx = rest.indexOf(':');
  if (idx <= 0 || idx === rest.length - 1) return null;
  return { webhookId: rest.slice(0, idx), deliveryId: rest.slice(idx + 1) };
}

/**
 * Mirror webhook state into its derived slots (K7, task:5557). One core
 * function shared by `syncTasks` and the admin API:
 * - paused → every slot of a `scheduled` delivery gets `paused = true`; resumed → false;
 * - disabled (or `slot-deleted` mode) → CAS `scheduled → skipped(reasonCode)` (payload
 *   trimmed to ≤64 KB in the same patch) and delete every slot of the webhook;
 * - enable never resurrects a slot (deleted slots stay gone, skipped stays skipped).
 * Deliveries are paged through `listDeliveries(webhookId)` (>100 safe).
 */
export async function mirrorWebhookState(
  storage: Storage,
  webhook: WebhookRecord,
  reasonCode?: 'webhook-disabled' | 'slot-deleted',
): Promise<void> {
  const deliveries: DeliveryRecord[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await storage.listDeliveries({ webhookId: webhook.id, limit: 100, offset });
    deliveries.push(...page);
    if (page.length < 100) break;
  }

  const retire = reasonCode === 'slot-deleted' || webhook.disabled;
  if (retire) {
    const code = reasonCode === 'slot-deleted' ? 'slot-deleted' : 'webhook-disabled';
    const reason = code === 'slot-deleted' ? 'webhook deleted' : 'webhook disabled';
    for (const d of deliveries) {
      if (d.scheduleId === null) continue;
      if (d.status === 'scheduled') {
        await storage.updateDelivery(d.id, {
          expect: 'scheduled',
          patch: {
            status: 'skipped',
            reason,
            reasonCode: code,
            payload: truncatePayload(d.payload),
          },
        });
      }
      // deleteSchedule is idempotent; completeScheduleRun still finalizes the
      // delivery from its schedule snapshot even if the slot row is gone.
      await storage.deleteSchedule(d.scheduleId);
    }
    return;
  }

  // pause / resume mirroring — only slots of still-scheduled deliveries.
  for (const d of deliveries) {
    if (d.scheduleId === null || d.status !== 'scheduled') continue;
    const slot = await storage.getSchedule(d.scheduleId);
    if (!slot) continue;
    if (slot.paused !== webhook.paused) {
      await storage.updateSchedule(slot.id, { paused: webhook.paused });
    }
  }
}
