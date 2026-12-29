import { randomBytes } from 'node:crypto';
import type { Storage } from '../storage.js';
import type { OutboundSubscriptionRecord } from '../types.js';
import { OutboundError } from './ssrf.js';

/**
 * Outbound subscription lifecycle (canon §23 C7/C8, requirements:268 AC1).
 *
 * pause/resume (stagger overdue pending rows now+min(index,60)*1s on resume),
 * disable (CAS disabled → cancel pending, no event), enable (idempotent,
 * sets enabledAt=now, never revives cancelled rows), delete (cancel pending,
 * keep delivery history), rotate (CAS secret rotation with 24h previous
 * secret, one retry then rotate-conflict). fileManaged rows reject every API
 * mutation with 409 file-managed.
 */

const HOUR_MS = 60 * 60 * 1000;
const ROTATION_TTL_MS = 24 * HOUR_MS;
const STAGGER_STEP_MS = 1000;
const STAGGER_MAX_INDEX = 60;
const PAGE_LIMIT = 200;

export type OutboundLifecycleStorage = Pick<
  Storage,
  | 'getOutboundSubscription'
  | 'updateOutboundSubscription'
  | 'deleteOutboundSubscription'
  | 'rotateOutboundSecret'
  | 'cancelPendingOutboundDeliveries'
  | 'listOutboundDeliveries'
  | 'updateOutboundDelivery'
>;

export interface OutboundLifecycleOptions {
  now?: () => Date;
}

export interface RotateSubscriptionSecretOptions extends OutboundLifecycleOptions {
  /** Test seam; default is a fresh whsec_ + base64(32 random bytes). */
  newSecret?: string;
}

export interface DeleteSubscriptionResult {
  deleted: true;
  cancelledDeliveries: number;
}

export interface RotateSubscriptionSecretResult {
  id: string;
  secret: string;
  previousSecretExpiresAt: Date;
}

async function requireSubscription(
  storage: OutboundLifecycleStorage,
  id: string,
): Promise<OutboundSubscriptionRecord> {
  const sub = await storage.getOutboundSubscription(id);
  if (!sub) throw new OutboundError('not-found', `subscription not found: ${id}`);
  return sub;
}

/** fileManaged rows are owned by sync/tasks.json — API mutations are 409 file-managed. */
function assertMutable(sub: OutboundSubscriptionRecord): void {
  if (sub.fileManaged) {
    throw new OutboundError('file-managed', `subscription ${sub.id} is file-managed`);
  }
}

function generateSecret(): string {
  return `whsec_${randomBytes(32).toString('base64')}`;
}

/** Pause: new deliveries stop, pending rows freeze, inflight finishes (idempotent). */
export async function pauseOutboundSubscription(
  storage: OutboundLifecycleStorage,
  id: string,
  options: OutboundLifecycleOptions = {},
): Promise<OutboundSubscriptionRecord> {
  const clock = options.now ?? (() => new Date());
  const sub = await requireSubscription(storage, id);
  assertMutable(sub);
  if (sub.paused) return sub;
  const at = clock();
  await storage.updateOutboundSubscription(id, { patch: { paused: true, updatedAt: at } });
  return (await storage.getOutboundSubscription(id)) ?? { ...sub, paused: true, updatedAt: at };
}

/**
 * Resume: lift paused and stagger every overdue pending row to
 * now + min(index, 60) * 1s, index over (createdAt ASC, id ASC) computed once.
 * Rows already due in the future are left alone.
 */
export async function resumeOutboundSubscription(
  storage: OutboundLifecycleStorage,
  id: string,
  options: OutboundLifecycleOptions = {},
): Promise<OutboundSubscriptionRecord> {
  const clock = options.now ?? (() => new Date());
  const sub = await requireSubscription(storage, id);
  assertMutable(sub);
  if (!sub.paused) return sub;
  const at = clock();

  const pending: Array<{ id: string; createdAt: Date; nextAttemptAt: Date }> = [];
  let cursor: string | undefined;
  do {
    const page = await storage.listOutboundDeliveries({
      subscriptionId: id,
      status: 'pending',
      limit: PAGE_LIMIT,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    for (const d of page.items) {
      pending.push({ id: d.id, createdAt: d.createdAt, nextAttemptAt: d.nextAttemptAt });
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);

  const overdue = pending
    .filter((d) => d.nextAttemptAt.getTime() <= at.getTime())
    .sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  for (let index = 0; index < overdue.length; index++) {
    const target = new Date(at.getTime() + Math.min(index, STAGGER_MAX_INDEX) * STAGGER_STEP_MS);
    await storage.updateOutboundDelivery(overdue[index]!.id, {
      expect: { status: 'pending' },
      patch: { nextAttemptAt: target },
    });
  }

  // Unpause after staggering so a concurrent tick cannot grab an overdue row first.
  await storage.updateOutboundSubscription(id, { patch: { paused: false, updatedAt: at } });
  return (await storage.getOutboundSubscription(id)) ?? { ...sub, paused: false, updatedAt: at };
}

/** Operator disable: CAS disabled=true, then cancel pending; emits no event (idempotent). */
export async function disableOutboundSubscription(
  storage: OutboundLifecycleStorage,
  id: string,
  options: OutboundLifecycleOptions = {},
): Promise<OutboundSubscriptionRecord> {
  const clock = options.now ?? (() => new Date());
  const sub = await requireSubscription(storage, id);
  assertMutable(sub);
  if (sub.disabled) return sub;
  const at = clock();
  const won = await storage.updateOutboundSubscription(id, {
    expect: { disabled: false },
    patch: { disabled: true, disabledBy: 'operator', disabledAt: at, updatedAt: at },
  });
  if (!won) return requireSubscription(storage, id);
  await storage.cancelPendingOutboundDeliveries({
    subscriptionId: id,
    now: at,
    reason: 'subscription-disabled',
  });
  return (
    (await storage.getOutboundSubscription(id)) ?? {
      ...sub,
      disabled: true,
      disabledBy: 'operator',
      disabledAt: at,
      updatedAt: at,
    }
  );
}

/**
 * Enable (idempotent): already enabled → no-op; otherwise CAS expect disabled:true
 * → disabled=false, disabledBy/disabledAt=null, enabledAt=now (cooldown restart).
 * Cancelled deliveries are not revived and the disabled window is not replayed.
 */
export async function enableOutboundSubscription(
  storage: OutboundLifecycleStorage,
  id: string,
  options: OutboundLifecycleOptions = {},
): Promise<OutboundSubscriptionRecord> {
  const clock = options.now ?? (() => new Date());
  const sub = await requireSubscription(storage, id);
  assertMutable(sub);
  if (!sub.disabled) return sub;
  const at = clock();
  const patch = {
    disabled: false,
    disabledBy: null,
    disabledAt: null,
    enabledAt: at,
    updatedAt: at,
  } as const;
  let won = await storage.updateOutboundSubscription(id, { expect: { disabled: true }, patch });
  if (!won) {
    const fresh = await requireSubscription(storage, id);
    if (!fresh.disabled) return fresh;
    won = await storage.updateOutboundSubscription(id, { expect: { disabled: true }, patch });
    if (!won) return requireSubscription(storage, id);
  }
  return (await storage.getOutboundSubscription(id)) ?? { ...sub, ...patch };
}

/**
 * Delete: cancel pending rows (subscription-deleted), then remove the row;
 * delivery history stays, no event is emitted.
 */
export async function deleteOutboundSubscription(
  storage: OutboundLifecycleStorage,
  id: string,
  options: OutboundLifecycleOptions = {},
): Promise<DeleteSubscriptionResult> {
  const clock = options.now ?? (() => new Date());
  const sub = await requireSubscription(storage, id);
  assertMutable(sub);
  const at = clock();
  const cancelledDeliveries = await storage.cancelPendingOutboundDeliveries({
    subscriptionId: id,
    now: at,
    reason: 'subscription-deleted',
  });
  await storage.deleteOutboundSubscription(id);
  return { deleted: true, cancelledDeliveries };
}

/**
 * Rotate secret (canon C7): CAS on the current secret, one retry after a
 * re-read, then 409 rotate-conflict. previousSecret=old with a 24h expiry; a
 * second rotate overwrites the previous secret (lazy expiry at send time).
 */
export async function rotateOutboundSubscriptionSecret(
  storage: OutboundLifecycleStorage,
  id: string,
  options: RotateSubscriptionSecretOptions = {},
): Promise<RotateSubscriptionSecretResult> {
  const clock = options.now ?? (() => new Date());
  const sub = await requireSubscription(storage, id);
  assertMutable(sub);
  const secret = options.newSecret ?? generateSecret();
  const rotatedAt = clock();
  let previousSecretExpiresAt = new Date(rotatedAt.getTime() + ROTATION_TTL_MS);
  let expectSecret = sub.secret;
  let previousSecret = sub.secret;
  let rotated = await storage.rotateOutboundSecret(id, {
    expectSecret,
    newSecret: secret,
    previousSecret,
    previousSecretExpiresAt,
    updatedAt: rotatedAt,
  });
  if (!rotated) {
    const fresh = await requireSubscription(storage, id);
    expectSecret = fresh.secret;
    previousSecret = fresh.secret;
    const retryAt = clock();
    previousSecretExpiresAt = new Date(retryAt.getTime() + ROTATION_TTL_MS);
    rotated = await storage.rotateOutboundSecret(id, {
      expectSecret,
      newSecret: secret,
      previousSecret,
      previousSecretExpiresAt,
      updatedAt: retryAt,
    });
    if (!rotated) throw new OutboundError('rotate-conflict', `rotate conflict: ${id}`);
  }
  return { id, secret, previousSecretExpiresAt };
}
