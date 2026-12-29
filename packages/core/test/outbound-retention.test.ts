import { describe, expect, it } from 'vitest';
import { createEngine } from '../src/engine.js';
import type { Runner } from '../src/engine.js';
import { outboundEventId } from '../src/outbound/events.js';
import type {
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
} from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const DAY = 24 * 3600 * 1000;

function makeRunner(): Runner {
  return { async run() { return { status: 'succeeded' }; } };
}

function makeSubscription(over: Partial<OutboundSubscriptionRecord> = {}): OutboundSubscriptionRecord {
  return {
    id: 'sub-1',
    url: 'https://example.test/hook',
    secret: `whsec_${Buffer.alloc(32, 1).toString('base64')}`,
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
    enabledAt: NOW,
    lastDeliveredAt: null,
    preset: null,
    presetConfig: null,
    fileManaged: false,
    dedupKey: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function makeEvent(id: string, over: Partial<OutboundEventRecord> = {}): OutboundEventRecord {
  return {
    id: outboundEventId(id),
    type: 'run.failed',
    contractVersion: 1,
    occurredAt: NOW,
    taskName: 'task-a',
    scheduleId: null,
    externalId: null,
    runId: 'run-1',
    payload: { version: 1, event: 'run.failed', type: 'run.failed', timestamp: NOW.toISOString() },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: NOW,
    ...over,
  };
}

function makeDelivery(id: string, eventId: string, over: Partial<OutboundDeliveryRecord> = {}): OutboundDeliveryRecord {
  return {
    id,
    eventId,
    subscriptionId: 'sub-1',
    status: 'delivered',
    reason: null,
    attempts: 1,
    attemptLogSeq: 1,
    nextAttemptAt: NOW,
    leaseToken: null,
    leaseUntil: null,
    lastStatusCode: 200,
    lastError: null,
    attemptLog: [],
    createdAt: NOW,
    resubmittedAt: null,
    resubmitCount: 0,
    finishedAt: NOW,
    ...over,
  };
}

describe('engine retention step prunes outbound rows (task:6076, canon §23 C10)', () => {
  it('prunes terminal deliveries older than 30d, then done events with no deliveries left', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription());
    const now = NOW;
    const old = new Date(now.getTime() - 31 * DAY);
    const fresh = new Date(now.getTime() - 29 * DAY);

    const oldEvent = makeEvent('old-event', { createdAt: old });
    await storage.appendOutboundEvent(oldEvent);
    await storage.createOutboundDelivery(
      makeDelivery('dlv-old-delivered', oldEvent.id, { status: 'delivered', finishedAt: old, createdAt: old }),
    );
    const oldCancelledEvent = makeEvent('old-cancelled-event', { createdAt: old });
    await storage.appendOutboundEvent(oldCancelledEvent);
    await storage.createOutboundDelivery(
      makeDelivery('dlv-old-cancelled', oldCancelledEvent.id, {
        status: 'cancelled',
        reason: 'subscription-disabled',
        finishedAt: old,
        createdAt: old,
      }),
    );
    const oldDiscardedEvent = makeEvent('old-discarded-event', { createdAt: old });
    await storage.appendOutboundEvent(oldDiscardedEvent);
    await storage.createOutboundDelivery(
      makeDelivery('dlv-old-discarded', oldDiscardedEvent.id, {
        status: 'discarded',
        finishedAt: old,
        createdAt: old,
      }),
    );
    // fresh terminal delivery: kept, and its old event stays too
    const freshEvent = makeEvent('fresh-event', { createdAt: fresh });
    await storage.appendOutboundEvent(freshEvent);
    await storage.createOutboundDelivery(
      makeDelivery('dlv-fresh', freshEvent.id, { status: 'delivered', finishedAt: fresh, createdAt: fresh }),
    );

    const engine = createEngine({ storage, runner: makeRunner(), now: () => now });
    await engine.runRetentionOnce(now);

    expect(await storage.getOutboundDelivery('dlv-old-delivered')).toBeNull();
    expect(await storage.getOutboundDelivery('dlv-old-cancelled')).toBeNull();
    expect(await storage.getOutboundDelivery('dlv-old-discarded')).toBeNull();
    expect(await storage.getOutboundDelivery('dlv-fresh')).not.toBeNull();
    // events pruned same pass: deliveries first, then events with no rows left
    expect(await storage.getOutboundEvent(oldEvent.id)).toBeNull();
    expect(await storage.getOutboundEvent(oldCancelledEvent.id)).toBeNull();
    expect(await storage.getOutboundEvent(oldDiscardedEvent.id)).toBeNull();
    expect(await storage.getOutboundEvent(freshEvent.id)).not.toBeNull();
  });

  it('never prunes dead/pending/inflight deliveries, and keeps their events', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription());
    const old = new Date(NOW.getTime() - 40 * DAY);

    const deadEvent = makeEvent('dead-event', { createdAt: old });
    await storage.appendOutboundEvent(deadEvent);
    await storage.createOutboundDelivery(
      makeDelivery('dlv-dead', deadEvent.id, { status: 'dead', lastStatusCode: 500, finishedAt: old, createdAt: old }),
    );
    const pendingEvent = makeEvent('pending-event', { createdAt: old });
    await storage.appendOutboundEvent(pendingEvent);
    await storage.createOutboundDelivery(
      makeDelivery('dlv-pending', pendingEvent.id, {
        status: 'pending',
        finishedAt: null,
        nextAttemptAt: old,
        createdAt: old,
      }),
    );
    const inflightEvent = makeEvent('inflight-event', { createdAt: old });
    await storage.appendOutboundEvent(inflightEvent);
    await storage.createOutboundDelivery(
      makeDelivery('dlv-inflight', inflightEvent.id, {
        status: 'inflight',
        finishedAt: null,
        leaseToken: 'lease-x',
        leaseUntil: new Date(NOW.getTime() + 60_000),
        createdAt: old,
      }),
    );

    const engine = createEngine({ storage, runner: makeRunner(), now: () => NOW });
    await engine.runRetentionOnce(NOW);

    for (const id of ['dlv-dead', 'dlv-pending', 'dlv-inflight']) {
      expect(await storage.getOutboundDelivery(id)).not.toBeNull();
    }
    for (const ev of [deadEvent, pendingEvent, inflightEvent]) {
      expect(await storage.getOutboundEvent(ev.id)).not.toBeNull();
    }
  });

  it('keeps an old finished event that is not fanoutDone and an old event with a live delivery', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeSubscription());
    const old = new Date(NOW.getTime() - 40 * DAY);

    const notDone = makeEvent('not-done', { createdAt: old, fanoutDone: false });
    await storage.appendOutboundEvent(notDone);
    const withDead = makeEvent('with-dead', { createdAt: old });
    await storage.appendOutboundEvent(withDead);
    await storage.createOutboundDelivery(
      makeDelivery('dlv-dead-2', withDead.id, {
        status: 'dead',
        finishedAt: old,
        createdAt: old,
        eventId: withDead.id,
      }),
    );

    const engine = createEngine({ storage, runner: makeRunner(), now: () => NOW });
    await engine.runRetentionOnce(NOW);

    expect(await storage.getOutboundEvent(notDone.id)).not.toBeNull();
    expect(await storage.getOutboundEvent(withDead.id)).not.toBeNull();
  });

  it('runs on the retention interval/timer alongside run pruning (same owner, same pass)', async () => {
    const storage = new MemoryStorage();
    const old = new Date(NOW.getTime() - 31 * DAY);
    const event = makeEvent('timer-event', { createdAt: old });
    await storage.appendOutboundEvent(event);
    await storage.createOutboundDelivery(
      makeDelivery('dlv-timer', event.id, { status: 'delivered', finishedAt: old, createdAt: old }),
    );
    const engine = createEngine({ storage, runner: makeRunner(), now: () => NOW });
    await engine.runRetentionOnce();
    expect(await storage.getOutboundDelivery('dlv-timer')).toBeNull();
    expect(await storage.getOutboundEvent(event.id)).toBeNull();
  });
});
