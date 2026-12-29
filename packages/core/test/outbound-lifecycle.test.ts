import { describe, expect, it, vi } from 'vitest';
import { outboundEventId } from '../src/outbound/events.js';
import {
  deleteOutboundSubscription as removeSubscription,
  disableOutboundSubscription,
  enableOutboundSubscription,
  pauseOutboundSubscription,
  resumeOutboundSubscription,
  rotateOutboundSubscriptionSecret,
} from '../src/outbound/lifecycle.js';
import { OutboundError } from '../src/outbound/ssrf.js';
import type {
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
} from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function makeSubscription(over: Partial<OutboundSubscriptionRecord> = {}): OutboundSubscriptionRecord {
  return {
    id: 'sub-1',
    url: 'https://example.test/hook',
    secret: `whsec_${Buffer.alloc(32, 3).toString('base64')}`,
    previousSecret: null,
    previousSecretExpiresAt: null,
    types: ['run.failed'],
    taskNames: null,
    externalIds: null,
    headers: null,
    allowPrivate: false,
    timeoutMs: null,
    paused: false,
    disabled: false,
    disabledBy: null,
    disabledAt: null,
    enabledAt: new Date(NOW.getTime() - DAY),
    lastDeliveredAt: null,
    preset: null,
    presetConfig: null,
    fileManaged: false,
    dedupKey: null,
    createdAt: new Date(NOW.getTime() - DAY),
    updatedAt: new Date(NOW.getTime() - DAY),
    ...over,
  };
}

function makeEvent(n: number): OutboundEventRecord {
  const occurredAt = NOW;
  return {
    id: outboundEventId(`run.failed:run-${n}:1`),
    type: 'run.failed',
    contractVersion: 1,
    occurredAt,
    taskName: 'task-a',
    scheduleId: null,
    externalId: null,
    runId: `run-${n}`,
    payload: { version: 1, event: 'run.failed', type: 'run.failed', timestamp: occurredAt.toISOString() },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: occurredAt,
  };
}

function makeDelivery(
  id: string,
  eventId: string,
  over: Partial<OutboundDeliveryRecord> = {},
): OutboundDeliveryRecord {
  return {
    id,
    eventId,
    subscriptionId: 'sub-1',
    status: 'pending',
    reason: null,
    attempts: 0,
    attemptLogSeq: 0,
    nextAttemptAt: NOW,
    leaseToken: null,
    leaseUntil: null,
    lastStatusCode: null,
    lastError: null,
    attemptLog: [],
    createdAt: NOW,
    resubmittedAt: null,
    resubmitCount: 0,
    finishedAt: null,
    ...over,
  };
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(OutboundError);
  expect((caught as OutboundError).code).toBe(code);
}

async function seedDelivery(
  storage: MemoryStorage,
  n: number,
  id: string,
  subId = 'sub-1',
  over: Partial<OutboundDeliveryRecord> = {},
): Promise<OutboundDeliveryRecord> {
  const event = makeEvent(n);
  await storage.appendOutboundEvent(event);
  const delivery: OutboundDeliveryRecord = makeDelivery(id, event.id, { subscriptionId: subId, ...over });
  await storage.createOutboundDelivery(delivery);
  return delivery;
}

describe('outbound subscription lifecycle — pause/resume (task:6077, canon §23 C8)', () => {
  it('pause marks the subscription paused (idempotent) and claim takes nothing', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription());
    await seedDelivery(storage, 1, 'dlv_1', 'sub-1', { nextAttemptAt: new Date(NOW.getTime() - 1000) });

    const paused = await pauseOutboundSubscription(storage, 'sub-1', { now: () => NOW });
    expect(paused.paused).toBe(true);
    expect(paused.updatedAt).toEqual(NOW);

    const claimed = await storage.claimOutboundDeliveries({
      now: NOW,
      limit: 10,
      perSubscriptionLimit: 5,
      leaseToken: 'lease-x',
      leaseMs: 30_000,
    });
    expect(claimed).toEqual([]);
    const row = (await storage.getOutboundDelivery('dlv_1'))!;
    expect(row.status).toBe('pending');
    expect(row.attempts).toBe(0);

    // idempotent second pause
    const again = await pauseOutboundSubscription(storage, 'sub-1', { now: () => new Date(NOW.getTime() + HOUR) });
    expect(again.paused).toBe(true);
  });

  it('resume staggers overdue pending rows now + min(index,60)*1s ordered by created_at,id; leaves future rows alone', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription({ paused: true }));
    const base = NOW.getTime() - 10 * HOUR;
    // inserted out of order: index must come from (createdAt, id)
    await seedDelivery(storage, 1, 'dlv_c', 'sub-1', { createdAt: new Date(base + 2000), nextAttemptAt: new Date(base) });
    await seedDelivery(storage, 2, 'dlv_a', 'sub-1', { createdAt: new Date(base), nextAttemptAt: new Date(base) });
    await seedDelivery(storage, 3, 'dlv_b', 'sub-1', { createdAt: new Date(base + 1000), nextAttemptAt: new Date(base) });
    await seedDelivery(storage, 4, 'dlv_future', 'sub-1', {
      createdAt: new Date(base),
      nextAttemptAt: new Date(NOW.getTime() + HOUR),
    });
    await seedDelivery(storage, 5, 'dlv_fresh', 'sub-1', {
      createdAt: new Date(base),
      nextAttemptAt: new Date(NOW.getTime() - 1),
    });

    const resumed = await resumeOutboundSubscription(storage, 'sub-1', { now: () => NOW });
    expect(resumed.paused).toBe(false);

    // overdue (<= now) rows sorted by createdAt,id: dlv_a (base), dlv_b (base+1s), dlv_c (base+2s), dlv_fresh (NOW-1).
    // createdAt order: base: dlv_a, dlv_future (future, skipped), dlv_fresh... wait: dlv_fresh created base? yes base.
    const a = (await storage.getOutboundDelivery('dlv_a'))!;
    const b = (await storage.getOutboundDelivery('dlv_b'))!;
    const c = (await storage.getOutboundDelivery('dlv_c'))!;
    const fresh = (await storage.getOutboundDelivery('dlv_fresh'))!;
    const future = (await storage.getOutboundDelivery('dlv_future'))!;
    expect(future.nextAttemptAt).toEqual(new Date(NOW.getTime() + HOUR)); // untouched
    // ordering by createdAt then id: (base, dlv_a) < (base, dlv_fresh) < (base+1s, dlv_b) < (base+2s, dlv_c)
    expect([a.nextAttemptAt, fresh.nextAttemptAt, b.nextAttemptAt, c.nextAttemptAt]).toEqual([
      new Date(NOW.getTime()),
      new Date(NOW.getTime() + 1000),
      new Date(NOW.getTime() + 2000),
      new Date(NOW.getTime() + 3000),
    ]);

    // after resume, claim can take the due row (stagger index 0 = now)
    const claimed = await storage.claimOutboundDeliveries({
      now: NOW,
      limit: 10,
      perSubscriptionLimit: 10,
      leaseToken: 'lease-x',
      leaseMs: 30_000,
    });
    expect(claimed.map((d) => d.id)).toEqual(['dlv_a']);
  });

  it('resume stagger clamps the index at 60s and is a no-op when already unpaused', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription({ paused: true }));
    for (let i = 0; i < 62; i++) {
      const id = `dlv_${String(i).padStart(2, '0')}`;
      await seedDelivery(storage, i + 1, id, 'sub-1', {
        createdAt: new Date(NOW.getTime() - 10 * HOUR + i),
        nextAttemptAt: new Date(NOW.getTime() - 10 * HOUR),
      });
    }
    await resumeOutboundSubscription(storage, 'sub-1', { now: () => NOW });
    const first = (await storage.getOutboundDelivery('dlv_00'))!;
    const index60 = (await storage.getOutboundDelivery('dlv_60'))!;
    const index61 = (await storage.getOutboundDelivery('dlv_61'))!;
    expect(first.nextAttemptAt).toEqual(new Date(NOW.getTime()));
    expect(index60.nextAttemptAt).toEqual(new Date(NOW.getTime() + 60_000));
    expect(index61.nextAttemptAt).toEqual(new Date(NOW.getTime() + 60_000));

    // already unpaused → no-op (nextAttemptAt stays)
    const storage2 = new MemoryStorage();
    await storage2.upsertOutboundSubscription(makeSubscription());
    await seedDelivery(storage2, 1, 'dlv_old', 'sub-1', { nextAttemptAt: new Date(NOW.getTime() - HOUR) });
    await resumeOutboundSubscription(storage2, 'sub-1', { now: () => NOW });
    expect((await storage2.getOutboundDelivery('dlv_old'))!.nextAttemptAt).toEqual(new Date(NOW.getTime() - HOUR));
  });
});

describe('outbound subscription lifecycle — disable/enable (canon §23 C8)', () => {
  it('disable(operator): CAS disabled, pending cancelled, inflight untouched, no event emitted, idempotent', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription());
    await seedDelivery(storage, 1, 'dlv_pending', 'sub-1');
    await seedDelivery(storage, 2, 'dlv_inflight', 'sub-1', {
      status: 'inflight',
      leaseToken: 'lease-other',
      leaseUntil: new Date(NOW.getTime() + 60_000),
      attempts: 1,
    });

    const out = await disableOutboundSubscription(storage, 'sub-1', { now: () => NOW });
    expect(out.disabled).toBe(true);
    expect(out.disabledBy).toBe('operator');
    expect(out.disabledAt).toEqual(NOW);

    const pending = (await storage.getOutboundDelivery('dlv_pending'))!;
    expect(pending.status).toBe('cancelled');
    expect(pending.reason).toBe('subscription-disabled');
    expect(pending.finishedAt).toEqual(NOW);
    expect(pending.leaseToken).toBeNull();
    const inflight = (await storage.getOutboundDelivery('dlv_inflight'))!;
    expect(inflight.status).toBe('inflight'); // inflight finishes on its own

    const events = (await storage.listOutboundEvents({ limit: 200 })).items;
    expect(events.filter((e) => e.type === 'subscription.disabled')).toHaveLength(0);

    // idempotent: second disable keeps the original disabledAt and doesn't touch a new pending row
    await seedDelivery(storage, 3, 'dlv_late', 'sub-1');
    const again = await disableOutboundSubscription(storage, 'sub-1', { now: () => new Date(NOW.getTime() + HOUR) });
    expect(again.disabledAt).toEqual(NOW);
    expect((await storage.getOutboundDelivery('dlv_late'))!.status).toBe('pending');
  });

  it('disable keeps an existing non-operator disabledBy (idempotent no-op)', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(
      makeSubscription({ disabled: true, disabledBy: 'auto', disabledAt: new Date(NOW.getTime() - HOUR) }),
    );
    const out = await disableOutboundSubscription(storage, 'sub-1', { now: () => NOW });
    expect(out.disabledBy).toBe('auto');
    expect(out.disabledAt).toEqual(new Date(NOW.getTime() - HOUR));
  });

  it('enable: CAS disabled:true → disabled false/disabledBy null/disabledAt null/enabledAt=now; does not revive cancelled', async () => {
    for (const disabledBy of ['operator', 'auto', 'gone', 'sync'] as const) {
      const storage = new MemoryStorage();
      await storage.upsertOutboundSubscription(
        makeSubscription({
          disabled: true,
          disabledBy,
          disabledAt: new Date(NOW.getTime() - HOUR),
          enabledAt: new Date(NOW.getTime() - 5 * DAY),
        }),
      );
      await seedDelivery(storage, 1, 'dlv_cancelled', 'sub-1', {
        status: 'cancelled',
        reason: 'subscription-disabled',
        finishedAt: new Date(NOW.getTime() - HOUR),
      });

      const out = await enableOutboundSubscription(storage, 'sub-1', { now: () => NOW });
      expect(out.disabled).toBe(false);
      expect(out.disabledBy).toBeNull();
      expect(out.disabledAt).toBeNull();
      expect(out.enabledAt).toEqual(NOW); // cooldown restarts
      expect((await storage.getOutboundDelivery('dlv_cancelled'))!.status).toBe('cancelled');

      // already enabled → no-op, enabledAt untouched
      const again = await enableOutboundSubscription(storage, 'sub-1', {
        now: () => new Date(NOW.getTime() + HOUR),
      });
      expect(again.enabledAt).toEqual(NOW);
      expect(again).toEqual(out);
    }
  });

  it('enable does not replay events from the disabled window and creates no deliveries', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(
      makeSubscription({ disabled: true, disabledBy: 'auto', disabledAt: new Date(NOW.getTime() - HOUR) }),
    );
    await storage.appendOutboundEvent(makeEvent(1));
    const before = (await storage.listOutboundEvents({ limit: 200 })).items.length;
    await enableOutboundSubscription(storage, 'sub-1', { now: () => NOW });
    const after = (await storage.listOutboundEvents({ limit: 200 })).items.length;
    expect(after).toBe(before);
    expect((await storage.listOutboundDeliveries({ limit: 200 })).items).toEqual([]);
  });
});

describe('outbound subscription lifecycle — delete (canon §23 C8)', () => {
  it('delete cancels pending (subscription-deleted), returns cancelledDeliveries, deletes row, keeps history, no event', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription());
    await seedDelivery(storage, 1, 'dlv_p1');
    await seedDelivery(storage, 2, 'dlv_p2', 'sub-1', { nextAttemptAt: new Date(NOW.getTime() + HOUR) });
    await seedDelivery(storage, 3, 'dlv_done', 'sub-1', {
      status: 'delivered',
      finishedAt: new Date(NOW.getTime() - HOUR),
      lastStatusCode: 200,
    });
    await seedDelivery(storage, 4, 'dlv_inflight', 'sub-1', {
      status: 'inflight',
      leaseToken: 'lease-other',
      leaseUntil: new Date(NOW.getTime() + 60_000),
    });

    const out = await removeSubscription(storage, 'sub-1', { now: () => NOW });
    expect(out).toEqual({ deleted: true, cancelledDeliveries: 2 });

    expect(await storage.getOutboundSubscription('sub-1')).toBeNull();
    const history = (await storage.listOutboundDeliveries({ limit: 200 })).items;
    expect(history).toHaveLength(4); // history remains
    const p1 = (await storage.getOutboundDelivery('dlv_p1'))!;
    expect(p1.status).toBe('cancelled');
    expect(p1.reason).toBe('subscription-deleted');
    expect(p1.finishedAt).toEqual(NOW);
    expect((await storage.getOutboundDelivery('dlv_p2'))!.status).toBe('cancelled');
    expect((await storage.getOutboundDelivery('dlv_done'))!.status).toBe('delivered');
    expect((await storage.getOutboundDelivery('dlv_inflight'))!.status).toBe('inflight');
    const events = (await storage.listOutboundEvents({ limit: 200 })).items;
    expect(events.filter((e) => e.type === 'subscription.disabled')).toHaveLength(0);
  });
});

describe('outbound subscription lifecycle — rotate (canon §23 C7/C8)', () => {
  it('rotate generates whsec_ 32-byte secret, sets previousSecret + 24h expiry; a second rotate overwrites previous', async () => {
    const storage = new MemoryStorage();
    const original = makeSubscription();
    await storage.upsertOutboundSubscription(original);

    const first = await rotateOutboundSubscriptionSecret(storage, 'sub-1', { now: () => NOW });
    expect(first.id).toBe('sub-1');
    expect(first.secret).toMatch(/^whsec_[A-Za-z0-9+/]+=*$/);
    expect(Buffer.from(first.secret.slice('whsec_'.length), 'base64')).toHaveLength(32);
    expect(first.previousSecretExpiresAt).toEqual(new Date(NOW.getTime() + 24 * HOUR));
    let stored = (await storage.getOutboundSubscription('sub-1'))!;
    expect(stored.secret).toBe(first.secret);
    expect(stored.previousSecret).toBe(original.secret);
    expect(stored.previousSecretExpiresAt).toEqual(new Date(NOW.getTime() + 24 * HOUR));

    const later = new Date(NOW.getTime() + HOUR);
    const second = await rotateOutboundSubscriptionSecret(storage, 'sub-1', { now: () => later });
    expect(second.secret).not.toBe(first.secret);
    stored = (await storage.getOutboundSubscription('sub-1'))!;
    expect(stored.secret).toBe(second.secret);
    expect(stored.previousSecret).toBe(first.secret); // previous overwritten by the current secret
    expect(stored.previousSecretExpiresAt).toEqual(new Date(later.getTime() + 24 * HOUR));
  });

  it('rotate retries once on a CAS miss with the re-read secret, then succeeds', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription());
    const otherSecret = `whsec_${Buffer.alloc(32, 9).toString('base64')}`;
    const realRotate = storage.rotateOutboundSecret.bind(storage);
    const calls: string[] = [];
    vi.spyOn(storage, 'rotateOutboundSecret').mockImplementation(async (id, rotation) => {
      calls.push(rotation.expectSecret);
      if (calls.length === 1) {
        // concurrent writer rotated between our read and CAS
        await storage.upsertOutboundSubscription(makeSubscription({ secret: otherSecret }));
        return false;
      }
      return realRotate(id, rotation);
    });

    const out = await rotateOutboundSubscriptionSecret(storage, 'sub-1', {
      now: () => NOW,
      newSecret: `whsec_${Buffer.alloc(32, 7).toString('base64')}`,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe(otherSecret);
    expect(out.secret).toBe(`whsec_${Buffer.alloc(32, 7).toString('base64')}`);
    expect((await storage.getOutboundSubscription('sub-1'))!.previousSecret).toBe(otherSecret);
  });

  it('rotate twice conflicting → 409 rotate-conflict', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription());
    vi.spyOn(storage, 'rotateOutboundSecret').mockResolvedValue(false);
    await expectCode(rotateOutboundSubscriptionSecret(storage, 'sub-1', { now: () => NOW }), 'rotate-conflict');
  });
});

describe('outbound subscription lifecycle — guards (canon §23 C8)', () => {
  it('missing subscription → 404 not-found for every lifecycle operation', async () => {
    const storage = new MemoryStorage();
    await expectCode(pauseOutboundSubscription(storage, 'ghost'), 'not-found');
    await expectCode(resumeOutboundSubscription(storage, 'ghost'), 'not-found');
    await expectCode(disableOutboundSubscription(storage, 'ghost'), 'not-found');
    await expectCode(enableOutboundSubscription(storage, 'ghost'), 'not-found');
    await expectCode(removeSubscription(storage, 'ghost'), 'not-found');
    await expectCode(rotateOutboundSubscriptionSecret(storage, 'ghost'), 'not-found');
  });

  it('fileManaged=true: every API mutation → 409 file-managed and nothing changes', async () => {
    const storage = new MemoryStorage();
    const original = makeSubscription({
      fileManaged: true,
      disabled: true,
      disabledBy: 'sync',
      disabledAt: new Date(NOW.getTime() - HOUR),
    });
    await storage.upsertOutboundSubscription(original);
    await seedDelivery(storage, 1, 'dlv_p1');

    await expectCode(pauseOutboundSubscription(storage, 'sub-1', { now: () => NOW }), 'file-managed');
    await expectCode(resumeOutboundSubscription(storage, 'sub-1', { now: () => NOW }), 'file-managed');
    await expectCode(disableOutboundSubscription(storage, 'sub-1', { now: () => NOW }), 'file-managed');
    await expectCode(enableOutboundSubscription(storage, 'sub-1', { now: () => NOW }), 'file-managed');
    await expectCode(removeSubscription(storage, 'sub-1', { now: () => NOW }), 'file-managed');
    await expectCode(rotateOutboundSubscriptionSecret(storage, 'sub-1', { now: () => NOW }), 'file-managed');

    expect(await storage.getOutboundSubscription('sub-1')).toEqual(original);
    expect((await storage.getOutboundDelivery('dlv_p1'))!.status).toBe('pending');
  });
});
