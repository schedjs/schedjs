import { randomUUID } from 'node:crypto';
import type { Storage } from '../storage.js';
import type {
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
  RunRecord,
} from '../types.js';
import { ORPHANED_RUN_ERROR, OUTBOUND_EVENTS } from './events.js';
import type { OutboundEventFields, OutboundEventType } from './events.js';
import type { OutboundEmitter } from './emit.js';

/**
 * Outbound fanout + reconcile (canon §23 C4, requirements:266 AC2/AC4/AC5/AC6).
 *
 * Fanout: pick candidate subscriptions for an event (type / glob filters or a
 * preset predicate), create one idempotent delivery per candidate, then close
 * the event with a `fanoutDone` CAS. Reconcile is the idempotent backstop:
 * it re-emits events for runs / auto-disabled subscriptions in the 24h window
 * and retries unfinished fanouts up to 10 attempts.
 */

/** Characters allowed in a glob pattern (canon C4): `*` + `[A-Za-z0-9_.:-]`. */
export const OUTBOUND_GLOB_RE = /^[A-Za-z0-9_.*:-]+$/;
/** Max fanout attempts before the reconcile gives up and closes the event (canon C4). */
export const OUTBOUND_FANOUT_MAX_ATTEMPTS = 10;
export const OUTBOUND_RECONCILE_INTERVAL_MS = 60_000;
export const OUTBOUND_RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Failure-streak history scan cap (canon C4). */
export const OUTBOUND_HISTORY_SCAN_LIMIT = 100;

/** Canon error code 422 `invalid-glob`. */
export class OutboundGlobError extends Error {
  readonly code = 'invalid-glob' as const;
  constructor(readonly pattern: string) {
    super(`invalid-glob: ${pattern}`);
    this.name = 'OutboundGlobError';
  }
}

export function isValidGlob(pattern: string): boolean {
  return OUTBOUND_GLOB_RE.test(pattern);
}

/** Throw {@link OutboundGlobError} when the pattern has characters outside the canon alphabet. */
export function validateGlob(pattern: string): void {
  if (!isValidGlob(pattern)) throw new OutboundGlobError(pattern);
}

function escapeRegExpLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Glob match (canon C4): `*` = any substring, everything else is a literal,
 * the whole string must match, case-sensitive. Throws on an invalid pattern.
 */
export function matchGlob(pattern: string, value: string): boolean {
  validateGlob(pattern);
  const source = pattern.split('*').map(escapeRegExpLiteral).join('.*');
  return new RegExp(`^${source}$`).test(value);
}

/**
 * Preset predicate interface (canon C4/C11): the alerts preset implementation
 * is a later layer (R4); fanout only asks the registered predicate after the
 * subscription's `taskNames` filter has passed.
 */
export type OutboundPresetMatcher = (
  event: OutboundEventRecord,
  subscription: OutboundSubscriptionRecord,
) => boolean;

export interface OutboundCandidateOptions {
  /** Predicate per preset (`alerts` — canon C11, implemented in R4). */
  presetMatchers?: Partial<Record<string, OutboundPresetMatcher>>;
}

function matchesFilterList(list: string[] | null | undefined, value: string | null): boolean {
  if (list === null || list === undefined || list.length === 0) return true;
  if (value === null) return false;
  return list.some((pattern) => matchGlob(pattern, value));
}

/**
 * Is this subscription a fanout candidate for the event? (canon §23 C4)
 * `!disabled && !paused && createdAt <= occurredAt`, then type/glob filters
 * (non-preset) or taskNames filter + preset predicate (preset).
 */
export function isFanoutCandidate(
  subscription: OutboundSubscriptionRecord,
  event: OutboundEventRecord,
  options: OutboundCandidateOptions = {},
): boolean {
  if (subscription.disabled || subscription.paused) return false;
  if (subscription.createdAt.getTime() > event.occurredAt.getTime()) return false;
  // taskNames filter: root preset `null` passes everything (incl. null taskName);
  // a non-empty list never matches an event with taskName=null.
  if (!matchesFilterList(subscription.taskNames, event.taskName)) return false;

  if (subscription.preset !== null) {
    const matcher = options.presetMatchers?.[subscription.preset];
    if (!matcher) return false;
    return matcher(event, subscription);
  }

  if (!subscription.types.includes(event.type)) return false;
  if (!matchesFilterList(subscription.externalIds, event.externalId)) return false;
  return true;
}

/** All candidate subscriptions for an event — no subscription cap (canon C4). */
export function selectFanoutSubscriptions(
  event: OutboundEventRecord,
  subscriptions: OutboundSubscriptionRecord[],
  options: OutboundCandidateOptions = {},
): OutboundSubscriptionRecord[] {
  return subscriptions.filter((subscription) => isFanoutCandidate(subscription, event, options));
}

export type OutboundFanoutStorage = Pick<
  Storage,
  'listOutboundSubscriptions' | 'createOutboundDelivery' | 'updateOutboundEvent' | 'getOutboundEvent'
>;

export interface OutboundFanoutOptions extends OutboundCandidateOptions {
  storage: OutboundFanoutStorage;
  /** false → the whole outbound layer is off (canon §23 C5). Default: true. */
  enabled?: boolean;
  now?: () => Date;
  log?: (message: string) => void;
  maxAttempts?: number;
  /** Test seam for delivery ids; default `dlv_<uuid>`. */
  newDeliveryId?: () => string;
}

export interface OutboundFanoutResult {
  candidates: number;
  created: number;
  attempts: number;
  done: boolean;
}

function makeDelivery(
  event: OutboundEventRecord,
  subscription: OutboundSubscriptionRecord,
  now: Date,
  id: string,
): OutboundDeliveryRecord {
  return {
    id,
    eventId: event.id,
    subscriptionId: subscription.id,
    status: 'pending',
    reason: null,
    attempts: 0,
    attemptLogSeq: 0,
    nextAttemptAt: now,
    leaseToken: null,
    leaseUntil: null,
    lastStatusCode: null,
    lastError: null,
    attemptLog: [],
    createdAt: now,
    resubmittedAt: null,
    resubmitCount: 0,
    finishedAt: null,
  };
}

/**
 * Run one fanout round for an event: create the deliveries (create-if-absent,
 * `created:false` is an idempotent success) and close the event with a
 * `fanoutDone` CAS. On a storage failure the attempt counter is bumped; the
 * 10th failed attempt closes the event and logs (canon C4).
 */
export async function fanoutEvent(
  event: OutboundEventRecord,
  options: OutboundFanoutOptions,
): Promise<OutboundFanoutResult> {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string) => console.error(message));
  const maxAttempts = options.maxAttempts ?? OUTBOUND_FANOUT_MAX_ATTEMPTS;
  const newDeliveryId = options.newDeliveryId ?? (() => `dlv_${randomUUID()}`);

  if (options.enabled === false) {
    return { candidates: 0, created: 0, attempts: event.fanoutAttempts, done: event.fanoutDone };
  }

  let current = event;
  try {
    const fresh = await options.storage.getOutboundEvent(event.id);
    if (fresh) current = fresh;
  } catch {
    // fall back to the passed snapshot; the round is idempotent either way
  }
  if (current.fanoutDone) {
    return { candidates: 0, created: 0, attempts: current.fanoutAttempts, done: true };
  }
  // canon C4: an event already at the attempt cap is closed, never fanned out again
  if (current.fanoutAttempts >= maxAttempts) {
    let closed = false;
    try {
      closed = await options.storage.updateOutboundEvent(current.id, {
        expect: { fanoutDone: false },
        patch: { fanoutDone: true },
      });
    } catch (err) {
      log(
        `sched: outbound fanout for ${current.id} (${current.type}) close at attempt cap failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (closed) {
      log(`sched: outbound fanout for ${current.id} (${current.type}) gave up after ${current.fanoutAttempts} attempts`);
    }
    return { candidates: 0, created: 0, attempts: current.fanoutAttempts, done: closed };
  }

  const attempts = current.fanoutAttempts + 1;
  let candidates = 0;
  let created = 0;
  let failed: unknown = null;
  try {
    const subscriptions = await options.storage.listOutboundSubscriptions();
    const chosen = selectFanoutSubscriptions(current, subscriptions, options);
    candidates = chosen.length;
    const stamp = now();
    for (const subscription of chosen) {
      const res = await options.storage.createOutboundDelivery(
        makeDelivery(current, subscription, stamp, newDeliveryId()),
      );
      if (res.created) created++;
    }
  } catch (err) {
    failed = err;
  }

  if (failed === null) {
    // a storage failure on the closing CAS must not escape: it is a failed round
    // and goes through the attempt-counter path below (canon C4 never throws)
    try {
      const updated = await options.storage.updateOutboundEvent(current.id, {
        expect: { fanoutDone: false },
        patch: { fanoutDone: true, fanoutAttempts: attempts },
      });
      return { candidates, created, attempts, done: updated };
    } catch (err) {
      failed = err;
    }
  }

  const giveUp = attempts >= maxAttempts;
  const reason = failed instanceof Error ? failed.message : String(failed);
  if (giveUp) {
    log(`sched: outbound fanout for ${current.id} (${current.type}) gave up after ${attempts} attempts: ${reason}`);
  } else {
    log(`sched: outbound fanout for ${current.id} (${current.type}) failed (attempt ${attempts}): ${reason}`);
  }
  let done = false;
  try {
    done = await options.storage.updateOutboundEvent(current.id, {
      expect: { fanoutDone: false, fanoutAttempts: current.fanoutAttempts },
      patch: { fanoutDone: giveUp, fanoutAttempts: attempts },
    });
    if (done) done = giveUp;
  } catch (err) {
    log(
      `sched: outbound fanout for ${current.id} attempt counter update failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return { candidates, created, attempts, done };
}

export type OutboundReconcileStorage = OutboundFanoutStorage &
  Pick<Storage, 'listOutboundEvents' | 'listRuns'>;

export interface OutboundReconcileOptions extends Omit<OutboundFanoutOptions, 'storage'> {
  storage: OutboundReconcileStorage;
  /** The emit layer used to append repaired events (idempotent by event id). */
  emit: Pick<OutboundEmitter, 'emit'>;
  /** Reconcile window for runs and auto-disabled subscriptions. Default 24h. */
  windowMs?: number;
  /** Reconcile cadence for start(). Default 60s. */
  intervalMs?: number;
  /** Run history scan cap for the failure streak. Default 100. */
  historyScanLimit?: number;
  /** Page size for the run window scan. Default 100. */
  runPageSize?: number;
}

export interface OutboundReconcileResult {
  runs: number;
  events: number;
  subscriptions: number;
  fanout: number;
}

export interface OutboundReconciler {
  runOnce(now?: Date): Promise<OutboundReconcileResult>;
  start(): void;
  stop(): void;
}

function emptyResult(): OutboundReconcileResult {
  return { runs: 0, events: 0, subscriptions: 0, fanout: 0 };
}

/**
 * Reconcile factory (canon §23 C4): (a) runs in the window → run.started /
 * terminal (failed only when not orphaned and with no retryOf child), with
 * the consecutiveFailures streak from history; (b) auto/gone-disabled
 * subscriptions whose disabledAt is in the window → subscription.disabled
 * (key from the stored column only); (c) fanoutDone=false events with
 * fanoutAttempts<10 → fanout repair. Everything is idempotent.
 */
export function createOutboundReconciler(options: OutboundReconcileOptions): OutboundReconciler {
  const enabled = options.enabled ?? true;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string) => console.error(message));
  const windowMs = options.windowMs ?? OUTBOUND_RECONCILE_WINDOW_MS;
  const intervalMs = options.intervalMs ?? OUTBOUND_RECONCILE_INTERVAL_MS;
  const maxAttempts = options.maxAttempts ?? OUTBOUND_FANOUT_MAX_ATTEMPTS;
  const historyScanLimit = options.historyScanLimit ?? OUTBOUND_HISTORY_SCAN_LIMIT;
  const runPageSize = options.runPageSize ?? 100;

  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;

  /** Emit one reconstructed event and count it only when it was not stored yet. */
  async function emitReconstructed<T extends OutboundEventType>(
    type: T,
    fields: OutboundEventFields<T>,
    result: OutboundReconcileResult,
  ): Promise<void> {
    let id: string | null = null;
    try {
      id = OUTBOUND_EVENTS[type].build(fields).id;
    } catch {
      id = null;
    }
    let existed = false;
    if (id !== null) {
      try {
        existed = (await options.storage.getOutboundEvent(id)) !== null;
      } catch {
        existed = false;
      }
    }
    await options.emit.emit(type, fields);
    if (!existed) result.events++;
  }

  async function failureStreak(run: RunRecord): Promise<number> {
    const rows = await options.storage.listRuns({ taskName: run.taskName, limit: historyScanLimit });
    const anchor = run.finishedAt?.getTime() ?? Number.POSITIVE_INFINITY;
    // The streak as of THIS run: only terminal runs that finished at or before
    // it, newest first, counted until the first non-failed one (canon C4).
    const terminal = rows
      .filter((r) => r.finishedAt !== null && r.finishedAt.getTime() <= anchor)
      .sort(
        (a, b) =>
          b.finishedAt!.getTime() - a.finishedAt!.getTime() ||
          b.startedAt.getTime() - a.startedAt.getTime() ||
          (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
    let streak = 0;
    for (const r of terminal) {
      if (r.status === 'failed') streak++;
      else break;
    }
    return streak;
  }

  async function reconcileRuns(windowStart: Date, result: OutboundReconcileResult): Promise<void> {
    const runs: RunRecord[] = [];
    for (let offset = 0; ; offset += runPageSize) {
      const page = await options.storage.listRuns({ since: windowStart, limit: runPageSize, offset });
      runs.push(...page);
      if (page.length < runPageSize) break;
    }
    for (const run of runs) {
      result.runs++;
      const task = { name: run.taskName, runner: run.runner };
      await emitReconstructed(
        'run.started',
        {
          task,
          run: {
            id: run.id,
            attempt: run.attempt,
            trigger: run.trigger,
            scheduleId: run.scheduleId,
            startedAt: run.startedAt,
            triggeredBy: run.triggeredBy,
          },
        },
        result,
      );
      if (run.finishedAt === null) continue;
      if (run.status === 'succeeded') {
        await emitReconstructed(
          'run.succeeded',
          {
            task,
            run: {
              id: run.id,
              attempt: run.attempt,
              startedAt: run.startedAt,
              finishedAt: run.finishedAt,
              scheduleId: run.scheduleId,
            },
          },
          result,
        );
      } else if (run.status === 'cancelled') {
        await emitReconstructed(
          'run.cancelled',
          {
            task,
            run: {
              id: run.id,
              attempt: run.attempt,
              error: run.error,
              startedAt: run.startedAt,
              finishedAt: run.finishedAt,
              scheduleId: run.scheduleId,
            },
          },
          result,
        );
      } else if (run.status === 'failed') {
        // Orphaned check comes FIRST: an orphaned run emits run.orphaned and
        // never run.failed, even when it also has a retry child.
        if (run.error === ORPHANED_RUN_ERROR) {
          await emitReconstructed(
            'run.orphaned',
            {
              task,
              run: {
                id: run.id,
                attempt: run.attempt,
                startedAt: run.startedAt,
                finishedAt: run.finishedAt,
                scheduleId: run.scheduleId,
              },
            },
            result,
          );
        } else {
          const children = await options.storage.listRuns({ retryOf: run.id, limit: 1 });
          if (children.length === 0) {
            const consecutiveFailures = await failureStreak(run);
            await emitReconstructed(
              'run.failed',
              {
                task,
                run: {
                  id: run.id,
                  attempt: run.attempt,
                  error: run.error ?? '',
                  startedAt: run.startedAt,
                  finishedAt: run.finishedAt,
                  scheduleId: run.scheduleId,
                },
                consecutiveFailures,
              },
              result,
            );
          }
        }
      }
    }
  }

  async function reconcileSubscriptions(
    windowStart: Date,
    at: Date,
    result: OutboundReconcileResult,
  ): Promise<void> {
    const subs = await options.storage.listOutboundSubscriptions();
    for (const sub of subs) {
      if (!sub.disabled) continue;
      if (sub.disabledBy !== 'auto' && sub.disabledBy !== 'gone') continue;
      const disabledAt = sub.disabledAt;
      if (disabledAt === null) continue;
      if (disabledAt.getTime() < windowStart.getTime() || disabledAt.getTime() > at.getTime()) continue;
      result.subscriptions++;
      await emitReconstructed(
        'subscription.disabled',
        { subscription: { id: sub.id }, reason: sub.disabledBy, disabledAt },
        result,
      );
    }
  }

  async function repairFanout(result: OutboundReconcileResult): Promise<void> {
    const fanoutOptions: OutboundFanoutOptions = {
      storage: options.storage,
      now,
      log,
      maxAttempts,
      ...(options.presetMatchers ? { presetMatchers: options.presetMatchers } : {}),
      ...(options.newDeliveryId ? { newDeliveryId: options.newDeliveryId } : {}),
    };
    let cursor: string | undefined;
    do {
      const page = await options.storage.listOutboundEvents({
        limit: 200,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      for (const ev of page.items) {
        if (ev.fanoutDone) continue;
        if (ev.fanoutAttempts >= maxAttempts) {
          const closed = await options.storage.updateOutboundEvent(ev.id, {
            expect: { fanoutDone: false },
            patch: { fanoutDone: true },
          });
          if (closed) {
            log(`sched: outbound fanout for ${ev.id} (${ev.type}) closed after ${ev.fanoutAttempts} attempts`);
          }
          continue;
        }
        try {
          const res = await fanoutEvent(ev, fanoutOptions);
          if (res.attempts > ev.fanoutAttempts) result.fanout++;
        } catch (err) {
          log(
            `sched: outbound fanout repair for ${ev.id} failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
  }

  async function runOnce(nowArg?: Date): Promise<OutboundReconcileResult> {
    if (!enabled) return emptyResult();
    const at = nowArg ?? now();
    const windowStart = new Date(at.getTime() - windowMs);
    const result = emptyResult();
    await reconcileRuns(windowStart, result);
    await reconcileSubscriptions(windowStart, at, result);
    await repairFanout(result);
    return result;
  }

  function tick(): void {
    if (inFlight) return;
    inFlight = true;
    void runOnce()
      .catch((err) => {
        log(`sched: outbound reconcile failed: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        inFlight = false;
      });
  }

  function start(): void {
    if (!enabled || timer !== null) return;
    tick();
    timer = setInterval(tick, intervalMs);
    (timer as { unref?: () => void }).unref?.();
  }

  function stop(): void {
    if (timer !== null) clearInterval(timer);
    timer = null;
  }

  return { runOnce, start, stop };
}
