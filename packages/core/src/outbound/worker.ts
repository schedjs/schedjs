import { createHmac, randomUUID } from 'node:crypto';
import type { ClaimedOutboundDelivery, OutboundDeliveryPatch, Storage } from '../storage.js';
import type {
  OutboundAttemptLogEntry,
  OutboundDeliveryRecord,
  OutboundDeliveryStatus,
  OutboundSubscriptionRecord,
} from '../types.js';
import type { OutboundEventFields } from './events.js';
import { ALERTS_SIGNATURE_HEADER, legacyAlertsSignatureHeader } from './presets.js';
import { OutboundError, postOutbound } from './ssrf.js';
import type { DnsLookupFn, OutboundPostOptions, OutboundPostResult } from './ssrf.js';

/**
 * Outbound delivery worker (canon §23 C5, requirements:267 AC1/AC3/AC6).
 *
 * Claims due deliveries (1s tick + in-process nudge), sends a signed Standard
 * Webhooks POST through the SSRF-pinned transport, appends the attempt to
 * `attemptLog` and writes the outcome with a CAS on `status + leaseToken`.
 * A lost CAS writes nothing. Missing/disabled subscriptions cancel without
 * HTTP. `enabled: false` turns the whole loop off.
 */

export const OUTBOUND_DEFAULT_CONCURRENCY = 8;
export const OUTBOUND_DEFAULT_PER_SUBSCRIPTION_CONCURRENCY = 2;
export const OUTBOUND_DEFAULT_TICK_INTERVAL_MS = 1000;
export const OUTBOUND_DEFAULT_DELIVERY_MAX_LIFETIME_MS = 96 * 60 * 60 * 1000;
/** Canon retry ladder: 5s, 5m, 30m, 2h, 5h, 10h, 14h, 20h, 24h. */
export const OUTBOUND_RETRY_LADDER_MS = [
  5_000,
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
  5 * 60 * 60_000,
  10 * 60 * 60_000,
  14 * 60 * 60_000,
  20 * 60 * 60_000,
  24 * 60 * 60_000,
] as const;
export const OUTBOUND_MAX_ATTEMPTS = 10;
export const OUTBOUND_ATTEMPT_LOG_MAX = 40;
export const OUTBOUND_ATTEMPT_LOG_BODY_ENTRIES = 3;
export const OUTBOUND_RESPONSE_BODY_MAX_BYTES = 2048;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RETRY_AFTER_CAP_MS = 24 * HOUR_MS;
const AUTO_DISABLE_MIN_AGE_MS = 24 * HOUR_MS;
const AUTO_DISABLE_QUIET_MS = 7 * DAY_MS;

/** Lease for one attempt: max(30s, resolvedTimeoutMs + 15s) (canon C5/D14). */
export function outboundLeaseMs(resolvedTimeoutMs: number): number {
  return Math.max(30_000, resolvedTimeoutMs + 15_000);
}

/**
 * Storage claim takes one leaseMs for the whole batch; the worker passes the
 * canon ceiling (max subscription timeout 60s + 15s) so no claimed row's
 * lease can expire before its own timeout; the per-attempt HTTP timeout
 * always comes from the claimed row's resolvedTimeoutMs.
 */
const CLAIM_LEASE_MS = outboundLeaseMs(60_000);

/** Webhook signing key: `whsec_` → base64decode(tail); otherwise utf8(secret) (canon C5/C7). */
export function deriveWebhookKey(secret: string): Buffer {
  if (secret.startsWith('whsec_')) return Buffer.from(secret.slice('whsec_'.length), 'base64');
  return Buffer.from(secret, 'utf8');
}

/** One Standard Webhooks v1 signature token: `v1,<base64(HMAC-SHA256(key, "id.ts.body"))>`. */
export function signWebhookV1(
  key: Buffer,
  webhookId: string,
  timestampSec: number,
  body: string,
  prefix = 'v1',
): string {
  const mac = createHmac('sha256', key).update(`${webhookId}.${timestampSec}.${body}`).digest('base64');
  return `${prefix},${mac}`;
}

/**
 * `webhook-signature` header: one signature per secret, space separated.
 * During rotation the caller passes [current, previous] → "v1,new v1,old".
 */
export function buildWebhookSignatureHeader(
  secrets: string[],
  webhookId: string,
  timestampSec: number,
  body: string,
): string {
  return secrets
    .map((secret) => signWebhookV1(deriveWebhookKey(secret), webhookId, timestampSec, body))
    .join(' ');
}

/** Trim untrusted receiver text to ≤maxBytes UTF-8 without splitting a character (canon C5). */
export function truncateResponseBody(value: string, maxBytes = OUTBOUND_RESPONSE_BODY_MAX_BYTES): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  const buf = Buffer.from(value, 'utf8');
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

/**
 * `Retry-After` (canon C5): seconds or HTTP-date, only when valid and in the
 * future relative to `now`; seconds of 0/negative and past dates are ignored.
 */
export function parseRetryAfterMs(value: string | string[] | undefined, now: Date): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined) return null;
  const text = raw.trim();
  if (text.length === 0) return null;
  if (/^\d+$/.test(text)) {
    const seconds = Number.parseInt(text, 10);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return seconds * 1000;
  }
  const at = Date.parse(text);
  if (!Number.isFinite(at)) return null;
  const delta = at - now.getTime();
  return delta > 0 ? delta : null;
}

function prepareAttemptLog(
  existing: OutboundAttemptLogEntry[],
  entry: OutboundAttemptLogEntry,
): { log: OutboundAttemptLogEntry[]; seq: number } {
  const all = [...existing, entry];
  const trimmed = all.length > OUTBOUND_ATTEMPT_LOG_MAX ? all.slice(-OUTBOUND_ATTEMPT_LOG_MAX) : all;
  const keepBody = new Set(
    trimmed
      .map((e) => e.n)
      .sort((a, b) => b - a)
      .slice(0, OUTBOUND_ATTEMPT_LOG_BODY_ENTRIES),
  );
  const log = trimmed.map((e) =>
    keepBody.has(e.n) || e.responseBody === null ? e : { ...e, responseBody: null },
  );
  return { log, seq: entry.n };
}

const SEND_ERROR_CODES = new Set(['ssrf-blocked', 'connect-refused', 'timeout', 'network-error']);

export type OutboundWorkerStorage = Pick<
  Storage,
  | 'claimOutboundDeliveries'
  | 'updateOutboundDelivery'
  | 'getOutboundSubscription'
  | 'updateOutboundSubscription'
  | 'getOutboundEvent'
  | 'cancelPendingOutboundDeliveries'
>;

export type OutboundDlqStorage = Pick<
  Storage,
  'getOutboundDelivery' | 'getOutboundSubscription' | 'updateOutboundDelivery'
>;

export interface OutboundWorkerOptions {
  storage: OutboundWorkerStorage;
  /** false → no claims, no ticks, no nudges (canon C5). Default: true. */
  enabled?: boolean;
  concurrency?: number;
  perSubscriptionConcurrency?: number;
  deliveryMaxLifetimeMs?: number;
  /** Test seam; canon tick is 1000 ms. */
  tickIntervalMs?: number;
  /** Daemon version → `User-Agent: sched/<version>`. */
  version?: string;
  /** Explicit User-Agent override (wins over version). */
  userAgent?: string;
  now?: () => Date;
  log?: (message: string) => void;
  lookup?: DnsLookupFn;
  post?: (options: OutboundPostOptions) => Promise<OutboundPostResult>;
  /** Jitter source (0..1), default Math.random. */
  random?: () => number;
  /** Best-effort emitter for subscription.disabled (410 gone / auto-disable). */
  emit?: (
    type: 'subscription.disabled',
    fields: OutboundEventFields<'subscription.disabled'>,
  ) => void | Promise<void>;
}

export interface OutboundWorker {
  readonly enabled: boolean;
  readonly active: number;
  start(): void;
  stop(): void;
  nudge(): void;
  /** One claim + delivery pass; awaits every attempt claimed in this pass. */
  tickOnce(now?: Date): Promise<void>;
}

export function createOutboundWorker(options: OutboundWorkerOptions): OutboundWorker {
  const enabled = options.enabled ?? true;
  const concurrency = Math.max(1, options.concurrency ?? OUTBOUND_DEFAULT_CONCURRENCY);
  const perSubscriptionConcurrency = Math.max(
    1,
    options.perSubscriptionConcurrency ?? OUTBOUND_DEFAULT_PER_SUBSCRIPTION_CONCURRENCY,
  );
  const deliveryMaxLifetimeMs = options.deliveryMaxLifetimeMs ?? OUTBOUND_DEFAULT_DELIVERY_MAX_LIFETIME_MS;
  const tickIntervalMs = options.tickIntervalMs ?? OUTBOUND_DEFAULT_TICK_INTERVAL_MS;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string) => console.error(message));
  const post = options.post ?? postOutbound;
  const random = options.random ?? Math.random;
  const userAgent = options.userAgent ?? `sched/${options.version ?? '0.0.0'}`;

  let timer: ReturnType<typeof setInterval> | null = null;
  let active = 0;
  let ticking = false;
  let nudgeRequested = false;

  async function cancelWithoutHttp(
    claim: ClaimedOutboundDelivery,
    leaseToken: string,
    reason: 'subscription-deleted' | 'subscription-disabled',
    at: Date,
  ): Promise<void> {
    const ok = await options.storage.updateOutboundDelivery(claim.id, {
      expect: { status: 'inflight', leaseToken },
      patch: { status: 'cancelled', reason, finishedAt: at, leaseToken: null, leaseUntil: null },
    });
    if (!ok) log(`sched: outbound delivery ${claim.id} cancel CAS lost (${reason})`);
  }

  async function emitDisabled(
    subscriptionId: string,
    reason: 'auto' | 'gone',
    disabledAt: Date,
  ): Promise<void> {
    if (!options.emit) return;
    try {
      await options.emit('subscription.disabled', { subscription: { id: subscriptionId }, reason, disabledAt });
    } catch (err) {
      log(
        `sched: outbound subscription.disabled emit failed for ${subscriptionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async function disableSubscriptionWithCleanup(
    sub: OutboundSubscriptionRecord,
    reason: 'auto' | 'gone',
    at: Date,
  ): Promise<void> {
    const won = await options.storage.updateOutboundSubscription(sub.id, {
      expect: { disabled: false },
      patch: { disabled: true, disabledBy: reason, disabledAt: at, updatedAt: at },
    });
    if (!won) return;
    await options.storage.cancelPendingOutboundDeliveries({
      subscriptionId: sub.id,
      now: at,
      reason: 'subscription-disabled',
    });
    await emitDisabled(sub.id, reason, at);
  }

  /** Auto-disable only on the transition to dead; thresholds 24h/24h/7d (canon C5/D13). */
  async function maybeAutoDisable(sub: OutboundSubscriptionRecord, at: Date): Promise<void> {
    const createdAt = sub.createdAt.getTime();
    const enabledAt = (sub.enabledAt ?? sub.createdAt).getTime();
    const nowMs = at.getTime();
    if (nowMs - createdAt < AUTO_DISABLE_MIN_AGE_MS) return;
    if (nowMs - enabledAt < AUTO_DISABLE_MIN_AGE_MS) return;
    const quietOk =
      sub.lastDeliveredAt === null
        ? nowMs - createdAt >= AUTO_DISABLE_QUIET_MS
        : nowMs - sub.lastDeliveredAt.getTime() >= AUTO_DISABLE_QUIET_MS;
    if (!quietOk) return;
    await disableSubscriptionWithCleanup(sub, 'auto', at);
  }

  async function processOne(claim: ClaimedOutboundDelivery, leaseToken: string): Promise<void> {
    const sub = await options.storage.getOutboundSubscription(claim.subscriptionId);
    if (!sub) {
      await cancelWithoutHttp(claim, leaseToken, 'subscription-deleted', now());
      return;
    }
    if (sub.disabled) {
      await cancelWithoutHttp(claim, leaseToken, 'subscription-disabled', now());
      return;
    }

    const event = await options.storage.getOutboundEvent(claim.eventId);
    const attemptStarted = now();
    let statusCode: number | null = null;
    let error: string | null = null;
    let responseText: string | null = null;
    let retryAfterHeader: string | string[] | undefined;
    let outcome: 'success' | 'gone' | 'failure' = 'failure';

    if (!event) {
      // events are retained while deliveries exist; a missing row is an
      // observability failure, not a receiver answer
      error = 'network-error';
    } else {
      const body = JSON.stringify(event.payload);
      const timestampSec = Math.floor(attemptStarted.getTime() / 1000);
      const secrets = [sub.secret];
      if (
        sub.previousSecret !== null &&
        sub.previousSecret !== sub.secret &&
        (sub.previousSecretExpiresAt === null || sub.previousSecretExpiresAt.getTime() > attemptStarted.getTime())
      ) {
        secrets.push(sub.previousSecret);
      }
      const headers: Record<string, string> = {
        ...(sub.headers ?? {}),
        'Content-Type': 'application/json',
        'webhook-id': event.id,
        'webhook-timestamp': String(timestampSec),
        'webhook-signature': buildWebhookSignatureHeader(secrets, event.id, timestampSec, body),
        'user-agent': userAgent,
      };
      const legacySignature = legacyAlertsSignatureHeader(sub, body);
      if (legacySignature !== null) headers[ALERTS_SIGNATURE_HEADER] = legacySignature;
      try {
        const res = await post({
          url: sub.url,
          body,
          headers,
          allowPrivate: sub.allowPrivate,
          timeoutMs: claim.resolvedTimeoutMs,
          ...(options.lookup ? { lookup: options.lookup } : {}),
        });
        statusCode = res.statusCode;
        responseText = res.body;
        retryAfterHeader = res.headers['retry-after'];
        if (res.statusCode >= 200 && res.statusCode <= 299) outcome = 'success';
        else if (res.statusCode === 410) outcome = 'gone';
        else error = `http-${res.statusCode}`;
      } catch (err) {
        if (err instanceof OutboundError && SEND_ERROR_CODES.has(err.code)) error = err.code;
        else error = 'network-error';
      }
    }

    const finishedAt = now();
    const durationMs = Math.max(0, finishedAt.getTime() - attemptStarted.getTime());
    const entry: OutboundAttemptLogEntry = {
      n: claim.attemptLogSeq + 1,
      at: finishedAt,
      statusCode,
      durationMs,
      error,
      responseBody: responseText === null ? null : truncateResponseBody(responseText),
    };
    const { log: attemptLog, seq } = prepareAttemptLog(claim.attemptLog, entry);
    const cas = { status: 'inflight' as const, leaseToken };

    if (outcome === 'success') {
      const patch: OutboundDeliveryPatch = {
        status: 'delivered',
        reason: null,
        attemptLog,
        attemptLogSeq: seq,
        leaseToken: null,
        leaseUntil: null,
        lastStatusCode: statusCode,
        lastError: null,
        finishedAt,
      };
      const ok = await options.storage.updateOutboundDelivery(claim.id, {
        expect: cas,
        patch,
      });
      if (!ok) {
        log(`sched: outbound delivery ${claim.id} result CAS lost (delivered)`);
        return;
      }
      await options.storage.updateOutboundSubscription(claim.subscriptionId, {
        patch: { lastDeliveredAt: finishedAt },
      });
      return;
    }

    if (outcome === 'gone') {
      // 410: dead row first, then disable(gone) + cleanup only when the CAS wins
      const patch: OutboundDeliveryPatch = {
        status: 'dead',
        reason: null,
        attemptLog,
        attemptLogSeq: seq,
        lastStatusCode: statusCode,
        lastError: null,
        nextAttemptAt: claim.nextAttemptAt,
        leaseToken: null,
        leaseUntil: null,
        finishedAt,
      };
      const ok = await options.storage.updateOutboundDelivery(claim.id, {
        expect: cas,
        patch,
      });
      if (!ok) {
        log(`sched: outbound delivery ${claim.id} result CAS lost (gone)`);
        return;
      }
      await disableSubscriptionWithCleanup(sub, 'gone', finishedAt);
      return;
    }

    const deadline = (claim.resubmittedAt ?? claim.createdAt).getTime() + deliveryMaxLifetimeMs;
    const nowMs = finishedAt.getTime();
    let status: 'pending' | 'dead' = 'pending';
    let finished: Date | null = null;
    let nextAttemptAt = claim.nextAttemptAt;
    if (claim.attempts >= OUTBOUND_MAX_ATTEMPTS || nowMs >= deadline) {
      status = 'dead';
      finished = finishedAt;
    } else {
      const base =
        OUTBOUND_RETRY_LADDER_MS[Math.min(Math.max(0, claim.attempts - 1), OUTBOUND_RETRY_LADDER_MS.length - 1)]!;
      const jittered = base * (0.9 + random() * 0.2);
      const retryAfter = parseRetryAfterMs(retryAfterHeader, finishedAt);
      const delay =
        retryAfter === null ? jittered : Math.max(jittered, Math.min(retryAfter, RETRY_AFTER_CAP_MS));
      const cap = deadline - nowMs;
      if (cap <= 0) {
        status = 'dead';
        finished = finishedAt;
      } else {
        nextAttemptAt = new Date(nowMs + Math.min(delay, cap));
      }
    }
    const patch: OutboundDeliveryPatch = {
      status,
      reason: null,
      attemptLog,
      attemptLogSeq: seq,
      lastStatusCode: statusCode,
      lastError: error,
      nextAttemptAt,
      leaseToken: null,
      leaseUntil: null,
      ...(finished !== null ? { finishedAt: finished } : {}),
    };
    const ok = await options.storage.updateOutboundDelivery(claim.id, {
      expect: cas,
      patch,
    });
    if (!ok) {
      log(`sched: outbound delivery ${claim.id} result CAS lost (${error})`);
      return;
    }
    if (status === 'dead') await maybeAutoDisable(sub, finishedAt);
  }

  async function tickOnce(at?: Date): Promise<void> {
    if (!enabled || ticking) return;
    ticking = true;
    try {
      const free = concurrency - active;
      if (free <= 0) return;
      const claimNow = at ?? now();
      const leaseToken = `lease_${randomUUID()}`;
      let claimed: ClaimedOutboundDelivery[];
      try {
        claimed = await options.storage.claimOutboundDeliveries({
          now: claimNow,
          limit: free,
          perSubscriptionLimit: perSubscriptionConcurrency,
          leaseToken,
          leaseMs: CLAIM_LEASE_MS,
        });
      } catch (err) {
        log(`sched: outbound claim failed: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (claimed.length === 0) return;
      const jobs = claimed.map((delivery) => {
        active++;
        return processOne(delivery, leaseToken)
          .catch((err) => {
            log(
              `sched: outbound delivery ${delivery.id} crashed: ${err instanceof Error ? err.message : String(err)}`,
            );
          })
          .finally(() => {
            active--;
          });
      });
      await Promise.all(jobs);
    } finally {
      ticking = false;
      if (nudgeRequested && enabled) {
        nudgeRequested = false;
        queueMicrotask(() => {
          void tickOnce();
        });
      }
    }
  }

  function nudge(): void {
    if (!enabled) return;
    if (ticking) {
      nudgeRequested = true;
      return;
    }
    void tickOnce();
  }

  function start(): void {
    if (!enabled || timer !== null) return;
    timer = setInterval(() => {
      void tickOnce();
    }, tickIntervalMs);
    (timer as { unref?: () => void }).unref?.();
    void tickOnce();
  }

  function stop(): void {
    if (timer !== null) clearInterval(timer);
    timer = null;
    nudgeRequested = false;
  }

  return {
    enabled,
    get active() {
      return active;
    },
    start,
    stop,
    nudge,
    tickOnce,
  };
}

const RESUBMITTABLE: ReadonlySet<OutboundDeliveryStatus> = new Set([
  'delivered',
  'dead',
  'discarded',
  'cancelled',
]);

/**
 * Resubmit a terminal delivery back to `pending` (canon §23 C9): CAS on the
 * current status, attempts=0, resubmittedAt=now, resubmitCount+1, deadline and
 * budget restart from resubmittedAt, attemptLog/attemptLogSeq are preserved.
 * Throws OutboundError with the canon codes on a precondition failure.
 */
export async function resubmitOutboundDelivery(
  storage: OutboundDlqStorage,
  deliveryId: string,
  options: { now?: () => Date } = {},
): Promise<OutboundDeliveryRecord> {
  const clock = options.now ?? (() => new Date());
  let delivery = await storage.getOutboundDelivery(deliveryId);
  if (!delivery) throw new OutboundError('delivery-not-found');
  if (!RESUBMITTABLE.has(delivery.status)) throw new OutboundError('delivery-not-resubmittable');
  const sub = await storage.getOutboundSubscription(delivery.subscriptionId);
  if (!sub) throw new OutboundError('subscription-not-found');
  if (sub.disabled) throw new OutboundError('subscription-inactive');
  for (let attempt = 0; attempt < 2; attempt++) {
    const nowDate = clock();
    const patch: OutboundDeliveryPatch = {
      status: 'pending',
      reason: null,
      attempts: 0,
      nextAttemptAt: nowDate,
      leaseToken: null,
      leaseUntil: null,
      finishedAt: null,
      lastStatusCode: null,
      lastError: null,
      resubmittedAt: nowDate,
      resubmitCount: delivery.resubmitCount + 1,
    };
    const ok = await storage.updateOutboundDelivery(delivery.id, {
      expect: { status: delivery.status },
      patch,
    });
    if (ok) {
      const fresh = await storage.getOutboundDelivery(delivery.id);
      return fresh ?? ({ ...delivery, ...patch } as OutboundDeliveryRecord);
    }
    const reloaded = await storage.getOutboundDelivery(delivery.id);
    if (!reloaded) throw new OutboundError('delivery-not-found');
    if (!RESUBMITTABLE.has(reloaded.status)) throw new OutboundError('delivery-not-resubmittable');
    delivery = reloaded;
  }
  throw new OutboundError('delivery-not-resubmittable');
}

/**
 * Discard a `dead` delivery (canon §23 C9): only dead → discarded with
 * finishedAt=now; the row stays for audit. Other statuses → not-dead.
 */
export async function discardOutboundDelivery(
  storage: OutboundDlqStorage,
  deliveryId: string,
  options: { now?: () => Date } = {},
): Promise<OutboundDeliveryRecord> {
  const clock = options.now ?? (() => new Date());
  const delivery = await storage.getOutboundDelivery(deliveryId);
  if (!delivery) throw new OutboundError('delivery-not-found');
  if (delivery.status !== 'dead') throw new OutboundError('not-dead');
  const nowDate = clock();
  const ok = await storage.updateOutboundDelivery(delivery.id, {
    expect: { status: 'dead' },
    patch: { status: 'discarded', finishedAt: nowDate },
  });
  if (!ok) throw new OutboundError('not-dead');
  const fresh = await storage.getOutboundDelivery(delivery.id);
  return fresh ?? { ...delivery, status: 'discarded', finishedAt: nowDate };
}
