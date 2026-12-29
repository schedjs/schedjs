import type { beforeEach, describe, expect, it } from 'vitest';
import type { CompleteResult, Storage } from './storage.js';
import type {
  ApiKeyRecord,
  ArtifactRef,
  DeliveryReasonCode,
  DeliveryRecord,
  RunRecord,
  ScheduleRecord,
  SecretRecord,
  SessionRecord,
  SourceRecord,
  SourceTaskDriftRecord,
  SourceTokenRecord,
  TaskRecord,
  TriggerToken,
  UserRecord,
  WebhookRecord,
  OutboundSubscriptionRecord,
  OutboundEventRecord,
  OutboundDeliveryRecord,
} from './types.js';


/** Contract default: a runtime outbound subscription (enabled, fileManaged=false). */
export function makeOutboundSubscription(
  overrides: Partial<OutboundSubscriptionRecord> = {},
): OutboundSubscriptionRecord {
  return {
    id: 'sub-1',
    url: 'https://hooks.example.test/outbound',
    secret: 'whsec_c2VjcmV0LWN1cnJlbnQtMzItYnl0ZXMtYmFzZTY0AAA',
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
    enabledAt: new Date('2026-08-16T09:00:00Z'),
    lastDeliveredAt: null,
    preset: null,
    presetConfig: null,
    fileManaged: false,
    dedupKey: null,
    createdAt: new Date('2026-08-16T09:00:00Z'),
    updatedAt: new Date('2026-08-16T09:00:00Z'),
    ...overrides,
  };
}

/** Contract default: a captured outbound event (fanout not done yet). */
export function makeOutboundEvent(overrides: Partial<OutboundEventRecord> = {}): OutboundEventRecord {
  return {
    id: 'evt_1',
    type: 'run.failed',
    contractVersion: 1,
    occurredAt: new Date('2026-08-16T09:00:00Z'),
    taskName: 'task-a',
    scheduleId: null,
    externalId: null,
    runId: 'run-1',
    payload: { version: 1, event: 'run.failed', type: 'run.failed', run: { id: 'run-1', status: 'failed' } },
    fanoutDone: false,
    fanoutAttempts: 0,
    createdAt: new Date('2026-08-16T09:00:00Z'),
    ...overrides,
  };
}

/** Contract default: a fresh pending outbound delivery due at T0. */
export function makeOutboundDelivery(
  overrides: Partial<OutboundDeliveryRecord> = {},
): OutboundDeliveryRecord {
  return {
    id: 'dlv_1',
    eventId: 'evt_1',
    subscriptionId: 'sub-1',
    status: 'pending',
    reason: null,
    attempts: 0,
    attemptLogSeq: 0,
    nextAttemptAt: new Date('2026-08-16T09:00:00Z'),
    leaseToken: null,
    leaseUntil: null,
    lastStatusCode: null,
    lastError: null,
    attemptLog: [],
    createdAt: new Date('2026-08-16T09:00:00Z'),
    resubmittedAt: null,
    resubmitCount: 0,
    finishedAt: null,
    ...overrides,
  };
}

/**
 * The vitest surface the contract suite needs. Injected by the caller (their
 * own vitest) instead of imported here — so the published `storage-contract`
 * subpath has zero runtime dependencies and any adapter author can run it with
 * the test runner they already have.
 */
export interface ContractTestApi {
  describe: typeof describe;
  it: typeof it;
  expect: typeof expect;
  beforeEach: typeof beforeEach;
}

export function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    name: 'task-a',
    runner: 'http',
    schedule: { kind: 'cron', cron: '0 9 * * *' },
    tz: 'UTC',
    config: {},
    // contract default: no inputSchema (any data is accepted)
    inputSchema: null,
    label: null,
    description: null,
    nextRunAt: new Date('2026-08-16T09:00:00Z'),
    lastRunAt: null,
    lockedAt: null,
    failCount: 0,
    priority: 0,
    retry: null,
    onOverlap: 'skip',
    retryCount: 0,
    lastRunId: null,
    timeoutMs: null,
    paused: false,
    disabled: false,
    // contract default: no recorded reason (legacy rows / enabled rows — treated as operator intent)
    disabledBy: null,
    // contract default: tasks are file-managed (runtime POST /tasks sets false)
    fileManaged: true,
    // contract default: file origin (runtime API = 'api'; sources = 'source:<id>')
    origin: 'tasks.json',
    ...overrides,
  };
}

/**
 * Contract default: tasks are file-managed (runtime POST /tasks sets false)
 */
export function makeSchedule(overrides: Partial<ScheduleRecord> = {}): ScheduleRecord {
  return {
    id: 'sched-1',
    taskName: 'task-a',
    schedule: { kind: 'cron', cron: '0 9 * * *' },
    tz: 'UTC',
    data: null,
    externalId: null,
    dedupKey: null,
    nextRunAt: new Date('2026-08-16T09:00:00Z'),
    lastRunAt: null,
    lockedAt: null,
    failCount: 0,
    priority: 0,
    retry: null,
    onOverlap: null,
    retryCount: 0,
    lastRunId: null,
    paused: false,
    disabled: false,
    // contract default: no recorded reason (legacy rows / enabled rows — treated as operator intent)
    disabledBy: null,
    // contract default: file-managed (runtime POST /schedules sets false)
    fileManaged: true,
    ...overrides,
  };
}

const completed: CompleteResult = {
  nextRunAt: new Date('2026-08-17T09:00:00Z'),
  lastRunAt: new Date('2026-08-16T09:05:00Z'),
  failed: false,
};

/** Contract default: a runtime webhook (unguessable id, no dedupKey). */
export function makeWebhook(overrides: Partial<WebhookRecord> = {}): WebhookRecord {
  return {
    id: 'wh-1',
    taskName: 'task-a',
    provider: 'generic',
    providerConfig: {},
    secret: 'secret-current',
    previousSecret: null,
    previousSecretExpiresAt: null,
    filter: null,
    template: null,
    priority: 0,
    retry: null,
    dedupKey: null,
    paused: false,
    disabled: false,
    disabledBy: null,
    fileManaged: false,
    createdAt: new Date('2026-08-16T09:00:00Z'),
    updatedAt: new Date('2026-08-16T09:00:00Z'),
    ...overrides,
  };
}

/** Contract default: an accepted \`scheduled\` delivery with a derived-slot id. */
export function makeDelivery(overrides: Partial<DeliveryRecord> = {}): DeliveryRecord {
  return {
    id: 'del-1',
    webhookId: 'wh-1',
    deliveryId: 'delivery-1',
    receivedAt: new Date('2026-08-16T09:00:00Z'),
    status: 'scheduled',
    reason: null,
    reasonCode: null,
    payloadDigest: 'sha256:abc',
    payloadSize: 12,
    payload: '{"hello":1}',
    scheduleId: null,
    data: null,
    ...overrides,
  };
}

export function makeTriggerToken(overrides: Partial<TriggerToken> = {}): TriggerToken {
  return {
    id: 'tok-1',
    taskName: 'task-a',
    label: 'ci',
    tokenHash: 'a'.repeat(64),
    createdAt: new Date('2026-08-16T09:00:00Z'),
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    ...overrides,
  };
}

/** Contract default: an active admin user (access storm brainstorm:296). */
export function makeUser(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    id: 'u-1',
    login: 'alice',
    passwordHash: 'scrypt$16384$8$1$salt$hash',
    role: 'admin',
    createdAt: new Date('2026-08-16T09:00:00Z'),
    disabledAt: null,
    lastLoginAt: null,
    ...overrides,
  };
}

/** Contract default: a role-scoped API key with no owner (service key). */
export function makeApiKey(overrides: Partial<ApiKeyRecord> = {}): ApiKeyRecord {
  return {
    id: 'k-1',
    label: 'ci',
    keyHash: '1'.repeat(64),
    prefix: 'sched_ak',
    scope: 'admin',
    taskName: null,
    subjectUserId: null,
    createdBy: null,
    createdAt: new Date('2026-08-16T09:00:00Z'),
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    ...overrides,
  };
}

/** Contract default: a live session for makeUser().id. */
export function makeSession(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 'ses-1',
    userId: 'u-1',
    tokenHash: 'd'.repeat(64),
    createdAt: new Date('2026-08-16T09:00:00Z'),
    lastSeenAt: new Date('2026-08-16T09:00:00Z'),
    expiresAt: new Date('2026-08-23T09:00:00Z'),
    revokedAt: null,
    ip: '127.0.0.1',
    userAgent: 'vitest',
    ...overrides,
  };
}

/** Contract default: a full K6 derived slot (id = wh:<webhookId>:<deliveryId>). */
export function makeDerivedSlot(overrides: Partial<ScheduleRecord> = {}): ScheduleRecord {
  const at = new Date('2026-08-16T09:00:00Z');
  return {
    id: 'wh:wh-1:delivery-1',
    taskName: 'task-a',
    schedule: { kind: 'once', at },
    tz: 'UTC',
    data: { idSeller: 2 },
    externalId: null,
    dedupKey: null,
    nextRunAt: at,
    lastRunAt: null,
    lockedAt: null,
    failCount: 0,
    priority: 0,
    retry: null,
    onOverlap: null,
    retryCount: 0,
    lastRunId: null,
    paused: false,
    disabled: false,
    disabledBy: null,
    fileManaged: false,
    ...overrides,
  };
}

/**
 * Shared contract for every Storage adapter. New adapters (MariaDB, Postgres,
 * in-memory) must pass this suite unchanged — pins the seam the engine relies on.
 *
 * Pass your own vitest API in the first argument:
 *
 * ```ts
 * import { describe, it, expect, beforeEach } from 'vitest';
 * import { storageContractTests } from '@schedjs/core/storage-contract';
 * storageContractTests({ describe, it, expect, beforeEach }, 'my-custom', make);
 * ```
 */
export function storageContractTests(api: ContractTestApi, name: string, make: () => Storage): void {
  const { describe, it, expect, beforeEach } = api;
  describe(`storage contract — ${name}`, () => {
    let s: Storage;
    beforeEach(() => {
      s = make();
    });

    describe('tasks CRUD', () => {
      it('round-trips a task through upsert → get', async () => {
        await s.upsertTask(makeTask());
        expect(await s.getTask('task-a')).toEqual(makeTask());
      });

      it('round-trips source ownership meta (orphaned/pinned/lastAccepted; task:5789)', async () => {
        await s.upsertTask(makeTask({ meta: { orphaned: true, pinned: true, lastAccepted: { id: 't1', config: { url: 'https://x' } } } }));
        const stored = (await s.getTask('task-a'))!;
        expect(stored.meta).toEqual({ orphaned: true, pinned: true, lastAccepted: { id: 't1', config: { url: 'https://x' } } });
        await s.upsertTask(makeTask({ meta: { orphaned: false, pinned: false } }));
        expect((await s.getTask('task-a'))!.meta).toEqual({ orphaned: false, pinned: false });
      });

      it('returns null for a missing task', async () => {
        expect(await s.getTask('nope')).toBeNull();
      });

      it('upsert overwrites an existing task (no duplicates)', async () => {
        await s.upsertTask(makeTask());
        await s.upsertTask(makeTask({ tz: 'Europe/Moscow', failCount: 2 }));
        const all = await s.listTasks();
        expect(all).toHaveLength(1);
        expect(all[0]!.tz).toBe('Europe/Moscow');
        expect(all[0]!.failCount).toBe(2);
      });

      it('listTasks applies limit and offset (name ASC)', async () => {
        for (let i = 1; i <= 5; i++) {
          await s.upsertTask(makeTask({ name: `task-${i}` }));
        }
        const page = await s.listTasks({ limit: 2, offset: 1 });
        expect(page.map((t) => t.name)).toEqual(['task-2', 'task-3']); // name ASC, skip 1, take 2
      });

      it('preserves runner config through upsert → get', async () => {
        await s.upsertTask(
          makeTask({ config: { url: 'http://worker:3000/tasks/sync', method: 'POST', timeoutMs: 5000 } }),
        );
        const t = await s.getTask('task-a');
        expect(t!.config).toEqual({ url: 'http://worker:3000/tasks/sync', method: 'POST', timeoutMs: 5000 });
      });

      it('deleteTask removes a task', async () => {
        await s.upsertTask(makeTask());
        await s.deleteTask('task-a');
        expect(await s.getTask('task-a')).toBeNull();
      });

      it('round-trips disabledBy (the disable reason distinguishes sync from operator — task:4218)', async () => {
        await s.upsertTask(makeTask({ disabled: true, disabledBy: 'sync' }));
        expect((await s.getTask('task-a'))!.disabledBy).toBe('sync');
        await s.upsertTask(makeTask({ disabled: false, disabledBy: null }));
        expect((await s.getTask('task-a'))!.disabledBy).toBeNull();
      });
    });

    describe('due selection', () => {
      const now = new Date('2026-08-16T10:00:00Z');

      it('selects due, unlocked, unpaused, enabled tasks ordered by nextRunAt', async () => {
        await s.upsertTask(makeTask({ name: 'b', nextRunAt: new Date('2026-08-16T09:45:00Z') }));
        await s.upsertTask(makeTask({ name: 'a', nextRunAt: new Date('2026-08-16T09:30:00Z') }));
        await s.upsertTask(makeTask({ name: 'future', nextRunAt: new Date('2026-08-17T00:00:00Z') }));
        const due = await s.listDueTasks(now);
        expect(due.map((t) => t.name)).toEqual(['a', 'b']);
      });

      it('orders by priority DESC first, then nextRunAt ASC', async () => {
        await s.upsertTask(makeTask({ name: 'urgent', priority: 10, nextRunAt: new Date('2026-08-16T09:59:00Z') }));
        await s.upsertTask(makeTask({ name: 'normal', priority: 0, nextRunAt: new Date('2026-08-16T09:00:00Z') }));
        await s.upsertTask(makeTask({ name: 'high', priority: 5, nextRunAt: new Date('2026-08-16T09:30:00Z') }));
        const due = await s.listDueTasks(now);
        expect(due.map((t) => t.name)).toEqual(['urgent', 'high', 'normal']);
      });

      it('excludes locked, paused, disabled, and null-nextRunAt tasks', async () => {
        await s.upsertTask(makeTask({ name: 'locked', lockedAt: new Date('2026-08-16T09:00:00Z') }));
        await s.upsertTask(makeTask({ name: 'paused', paused: true }));
        await s.upsertTask(makeTask({ name: 'disabled', disabled: true }));
        await s.upsertTask(makeTask({ name: 'done', nextRunAt: null }));
        const due = await s.listDueTasks(now);
        expect(due).toHaveLength(0);
      });
    });

    describe('claiming', () => {
      it('claims a free task exactly once (atomic)', async () => {
        await s.upsertTask(makeTask());
        expect(await s.claimTask('task-a', new Date('2026-08-16T09:00:00Z'))).toBe(true);
        expect(await s.claimTask('task-a', new Date('2026-08-16T09:00:01Z'))).toBe(false);
      });

      it('refuses to claim a paused or disabled task', async () => {
        await s.upsertTask(makeTask({ paused: true }));
        expect(await s.claimTask('task-a', new Date('2026-08-16T09:00:00Z'))).toBe(false);
        await s.upsertTask(makeTask({ disabled: true }));
        expect(await s.claimTask('task-a', new Date('2026-08-16T09:00:00Z'))).toBe(false);
      });

      it('records the lock timestamp', async () => {
        await s.upsertTask(makeTask());
        const at = new Date('2026-08-16T09:00:00Z');
        await s.claimTask('task-a', at);
        expect((await s.getTask('task-a'))!.lockedAt).toEqual(at);
      });
    });

    describe('completion', () => {
      it('clears the lock and advances next/last run', async () => {
        await s.upsertTask(makeTask({ lockedAt: new Date('2026-08-16T09:00:00Z') }));
        await s.completeTask('task-a', completed);
        const t = await s.getTask('task-a');
        expect(t!.lockedAt).toBeNull();
        expect(t!.nextRunAt).toEqual(completed.nextRunAt);
        expect(t!.lastRunAt).toEqual(completed.lastRunAt);
        expect(t!.failCount).toBe(0);
      });

      it('increments failCount when the run failed', async () => {
        await s.upsertTask(makeTask({ lockedAt: new Date('2026-08-16T09:00:00Z') }));
        await s.completeTask('task-a', { ...completed, failed: true });
        expect((await s.getTask('task-a'))!.failCount).toBe(1);
      });

      it('persists the retryCount passed in the result (absolute, not incremental)', async () => {
        await s.upsertTask(makeTask({ lockedAt: new Date('2026-08-16T09:00:00Z'), retryCount: 1 }));
        await s.completeTask('task-a', { ...completed, retryCount: 3 });
        expect((await s.getTask('task-a'))!.retryCount).toBe(3);
        await s.completeTask('task-a', { ...completed, retryCount: 0 });
        expect((await s.getTask('task-a'))!.retryCount).toBe(0);
      });
    });

    describe('zombie reaping', () => {
      it('unlocks stale locks and bumps failCount; leaves fresh locks alone', async () => {
        const olderThan = new Date('2026-08-16T09:00:00Z');
        await s.upsertTask(makeTask({ name: 'stale', lockedAt: new Date('2026-08-16T08:00:00Z') }));
        await s.upsertTask(makeTask({ name: 'fresh', lockedAt: new Date('2026-08-16T09:05:00Z') }));
        await s.upsertTask(makeTask({ name: 'free' }));
        expect(await s.reapZombieLocks(olderThan)).toBe(1);
        const stale = await s.getTask('stale');
        expect(stale!.lockedAt).toBeNull();
        expect(stale!.failCount).toBe(1);
        expect((await s.getTask('fresh'))!.lockedAt).not.toBeNull();
      });
    });

    describe('lock heartbeat (refreshLock)', () => {
      it('extends lockedAt on a claimed task, leaving schedule/state fields untouched', async () => {
        await s.upsertTask(makeTask({ lockedAt: new Date('2026-08-16T09:00:00Z') }));
        await s.refreshLock('task-a', new Date('2026-08-16T10:30:00Z'));
        const t = await s.getTask('task-a');
        expect(t!.lockedAt).toEqual(new Date('2026-08-16T10:30:00Z'));
        expect(t!.nextRunAt).toEqual(makeTask().nextRunAt); // schedule untouched
        expect(t!.failCount).toBe(0); // failCount is reap's job, never the heartbeat's
      });

      it('is a no-op for an unlocked task (never locks it)', async () => {
        await s.upsertTask(makeTask());
        await s.refreshLock('task-a', new Date('2026-08-16T10:30:00Z'));
        expect((await s.getTask('task-a'))!.lockedAt).toBeNull();
      });

      it('is a no-op for an unknown task', async () => {
        await expect(s.refreshLock('nope', new Date('2026-08-16T10:30:00Z'))).resolves.toBeUndefined();
      });
    });

    describe('startup recovery (clearLocks)', () => {
      it('releases every lock without touching other state', async () => {
        await s.upsertTask(makeTask({ name: 'a', lockedAt: new Date('2026-08-16T09:00:00Z') }));
        await s.upsertTask(makeTask({ name: 'b', lockedAt: new Date('2026-08-16T10:00:00Z') }));
        await s.upsertTask(makeTask({ name: 'free' }));
        expect(await s.clearLocks()).toBe(2);
        expect((await s.getTask('a'))!.lockedAt).toBeNull();
        expect((await s.getTask('b'))!.lockedAt).toBeNull();
        expect((await s.getTask('free'))!.lockedAt).toBeNull(); // already unlocked
        expect((await s.getTask('a'))!.failCount).toBe(0); // not reap — no failCount bump
        expect((await s.getTask('a'))!.nextRunAt).toEqual(makeTask().nextRunAt); // schedule untouched
      });
    });

    describe('schedules CRUD (schedule-as-entity, slice 1)', () => {
      it('round-trips schedule owner (manifest | operator; task:5789)', async () => {
        const rec = makeSchedule({ owner: 'operator' });
        await s.createSchedule(rec);
        expect((await s.getSchedule(rec.id))!.owner).toBe('operator');
        await s.updateSchedule(rec.id, { owner: 'manifest' });
        expect((await s.getSchedule(rec.id))!.owner).toBe('manifest');
      });
      it('round-trips a schedule with all fields (data/externalId/dedupKey/policy/runtime state)', async () => {
        const sched = makeSchedule({
          data: { idSeller: 2 },
          externalId: 'tenant-7',
          dedupKey: 'seller-2',
          retry: { maxAttempts: 3, backoffMs: 60_000 },
          priority: 5,
          nextRunAt: new Date('2026-08-17T09:00:00Z'),
          lastRunAt: new Date('2026-08-16T09:05:00Z'),
          failCount: 1,
          retryCount: 2,
          lastRunId: 'r9',
        });
        await s.createSchedule(sched);
        expect(await s.getSchedule('sched-1')).toEqual(sched);
      });

      it('round-trips disabledBy through create and updateSchedule (task:4218)', async () => {
        await s.createSchedule(makeSchedule({ disabled: true, disabledBy: 'sync' }));
        expect((await s.getSchedule('sched-1'))!.disabledBy).toBe('sync');
        await s.updateSchedule('sched-1', { disabled: true, disabledBy: 'operator' });
        expect((await s.getSchedule('sched-1'))!.disabledBy).toBe('operator');
        await s.updateSchedule('sched-1', { disabled: false, disabledBy: null });
        expect((await s.getSchedule('sched-1'))!.disabledBy).toBeNull();
      });

      it('dedupKey upsert: second create with the same key updates the row (id preserved, no duplicate)', async () => {
        await s.createSchedule(makeSchedule({ id: 's1', dedupKey: 'seller-2', data: { idSeller: 2 } }));
        const stored = await s.createSchedule(
          makeSchedule({ id: 's2', dedupKey: 'seller-2', data: { idSeller: 2, extra: true } }),
        );
        // the dedupKey is the stable handle — the existing row is updated, its id survives
        expect(stored.id).toBe('s1');
        const all = await s.listSchedules();
        expect(all).toHaveLength(1);
        expect(all[0]!.id).toBe('s1');
        expect(all[0]!.data).toEqual({ idSeller: 2, extra: true });
      });

      it('listSchedules filters by taskName, paginates, orders by id ASC; deleteSchedule removes', async () => {
        await s.createSchedule(makeSchedule({ id: 'b', taskName: 'task-b' }));
        await s.createSchedule(makeSchedule({ id: 'a', taskName: 'task-a' }));
        await s.createSchedule(makeSchedule({ id: 'c', taskName: 'task-a' }));
        const forA = await s.listSchedules({ taskName: 'task-a' });
        expect(forA.map((x) => x.id)).toEqual(['a', 'c']); // id ASC
        const page = await s.listSchedules({ taskName: 'task-a', limit: 1, offset: 1 });
        expect(page.map((x) => x.id)).toEqual(['c']);
        await s.deleteSchedule('a');
        await s.deleteSchedule('missing'); // idempotent no-op
        expect((await s.listSchedules()).map((x) => x.id).sort()).toEqual(['b', 'c']);
      });

      it('updateSchedule patches only the given fields; unknown id is a no-op', async () => {
        await s.createSchedule(makeSchedule());
        await s.updateSchedule('sched-1', { paused: true, data: { idSeller: 3 } });
        const mid = await s.getSchedule('sched-1');
        expect(mid!.paused).toBe(true);
        expect(mid!.data).toEqual({ idSeller: 3 });
        expect(mid!.schedule).toEqual(makeSchedule().schedule); // untouched
        expect(mid!.nextRunAt).toEqual(makeSchedule().nextRunAt); // untouched
        await expect(s.updateSchedule('missing', { paused: true })).resolves.toBeUndefined();
      });
    });

    describe('schedules tick loop (slice 2: engine on schedules)', () => {
      const now = new Date('2026-08-16T10:00:00Z');

      it('selects due, unlocked, unpaused, enabled schedules ordered by priority DESC, nextRunAt ASC', async () => {
        await s.createSchedule(makeSchedule({ id: 'b', nextRunAt: new Date('2026-08-16T09:45:00Z') }));
        await s.createSchedule(makeSchedule({ id: 'a', nextRunAt: new Date('2026-08-16T09:30:00Z') }));
        await s.createSchedule(makeSchedule({ id: 'future', nextRunAt: new Date('2026-08-17T00:00:00Z') }));
        expect((await s.listDueSchedules(now)).map((x) => x.id)).toEqual(['a', 'b']);
      });

      it('orders by priority DESC first, then nextRunAt ASC', async () => {
        await s.createSchedule(makeSchedule({ id: 'urgent', priority: 10, nextRunAt: new Date('2026-08-16T09:59:00Z') }));
        await s.createSchedule(makeSchedule({ id: 'normal', priority: 0, nextRunAt: new Date('2026-08-16T09:00:00Z') }));
        await s.createSchedule(makeSchedule({ id: 'high', priority: 5, nextRunAt: new Date('2026-08-16T09:30:00Z') }));
        expect((await s.listDueSchedules(now)).map((x) => x.id)).toEqual(['urgent', 'high', 'normal']);
      });

      it('excludes locked, paused, disabled, and null-nextRunAt schedules', async () => {
        await s.createSchedule(makeSchedule({ id: 'locked', lockedAt: new Date('2026-08-16T09:00:00Z') }));
        await s.createSchedule(makeSchedule({ id: 'paused', paused: true }));
        await s.createSchedule(makeSchedule({ id: 'disabled', disabled: true }));
        await s.createSchedule(makeSchedule({ id: 'done', nextRunAt: null }));
        expect(await s.listDueSchedules(now)).toHaveLength(0);
      });

      it('per-task ceiling: a second schedule of a locked task is not due and not claimable', async () => {
        await s.createSchedule(makeSchedule({ id: 'x-a', taskName: 'x', nextRunAt: new Date('2026-08-16T09:00:00Z') }));
        await s.createSchedule(makeSchedule({ id: 'x-b', taskName: 'x', nextRunAt: new Date('2026-08-16T09:00:00Z') }));
        expect(await s.claimSchedule('x-a', new Date('2026-08-16T09:00:00Z'))).toBe(true);
        // same task, other schedule: excluded from due AND the atomic claim refuses
        expect((await s.listDueSchedules(now)).map((x) => x.id)).toEqual([]);
        expect(await s.claimSchedule('x-b', new Date('2026-08-16T09:00:01Z'))).toBe(false);
        // a different task's schedule is unaffected
        await s.createSchedule(makeSchedule({ id: 'y-a', taskName: 'y', nextRunAt: new Date('2026-08-16T09:00:00Z') }));
        expect(await s.claimSchedule('y-a', new Date('2026-08-16T09:00:02Z'))).toBe(true);
      });

      it('claims a free schedule exactly once (atomic) and records the lock timestamp', async () => {
        await s.createSchedule(makeSchedule());
        const at = new Date('2026-08-16T09:00:00Z');
        expect(await s.claimSchedule('sched-1', at)).toBe(true);
        expect(await s.claimSchedule('sched-1', new Date('2026-08-16T09:00:01Z'))).toBe(false);
        expect((await s.getSchedule('sched-1'))!.lockedAt).toEqual(at);
      });

      it('refuses to claim a paused or disabled schedule', async () => {
        await s.createSchedule(makeSchedule({ paused: true }));
        expect(await s.claimSchedule('sched-1', new Date('2026-08-16T09:00:00Z'))).toBe(false);
        await s.createSchedule(makeSchedule({ disabled: true }));
        expect(await s.claimSchedule('sched-1', new Date('2026-08-16T09:00:00Z'))).toBe(false);
      });

      it('completeSchedule clears the lock, advances next/last, failCount on failed, retryCount absolute', async () => {
        const done: CompleteResult = {
          nextRunAt: new Date('2026-08-17T09:00:00Z'),
          lastRunAt: new Date('2026-08-16T09:05:00Z'),
          failed: false,
          retryCount: 0,
          lastRunId: 'r9',
        };
        await s.createSchedule(makeSchedule({ lockedAt: new Date('2026-08-16T09:00:00Z'), retryCount: 2 }));
        await s.completeSchedule('sched-1', done);
        const sch = await s.getSchedule('sched-1');
        expect(sch!.lockedAt).toBeNull();
        expect(sch!.nextRunAt).toEqual(done.nextRunAt);
        expect(sch!.lastRunAt).toEqual(done.lastRunAt);
        expect(sch!.lastRunId).toBe('r9');
        expect(sch!.failCount).toBe(0);
        expect(sch!.retryCount).toBe(0);

        await s.completeSchedule('sched-1', { ...done, failed: true, retryCount: 3 });
        expect((await s.getSchedule('sched-1'))!.failCount).toBe(1);
        expect((await s.getSchedule('sched-1'))!.retryCount).toBe(3);
      });

      it('reapZombieScheduleLocks unlocks stale locks and bumps failCount; leaves fresh locks alone', async () => {
        const olderThan = new Date('2026-08-16T09:00:00Z');
        await s.createSchedule(makeSchedule({ id: 'stale', lockedAt: new Date('2026-08-16T08:00:00Z') }));
        await s.createSchedule(makeSchedule({ id: 'fresh', lockedAt: new Date('2026-08-16T09:05:00Z') }));
        await s.createSchedule(makeSchedule({ id: 'free' }));
        expect(await s.reapZombieScheduleLocks(olderThan)).toBe(1);
        expect((await s.getSchedule('stale'))!.lockedAt).toBeNull();
        expect((await s.getSchedule('stale'))!.failCount).toBe(1);
        expect((await s.getSchedule('fresh'))!.lockedAt).not.toBeNull();
      });

      it('refreshScheduleLock extends a claimed lock; reports false when unlocked or unknown', async () => {
        await s.createSchedule(makeSchedule({ lockedAt: new Date('2026-08-16T09:00:00Z') }));
        // true = the lock WAS held and is now extended (task:4727 — the engine
        // reports a lost lock, so the no-op must be distinguishable)
        await expect(s.refreshScheduleLock('sched-1', new Date('2026-08-16T10:30:00Z'))).resolves.toBe(true);
        expect((await s.getSchedule('sched-1'))!.lockedAt).toEqual(new Date('2026-08-16T10:30:00Z'));
        await s.createSchedule(makeSchedule({ id: 'free' }));
        await expect(s.refreshScheduleLock('free', new Date('2026-08-16T10:30:00Z'))).resolves.toBe(false);
        expect((await s.getSchedule('free'))!.lockedAt).toBeNull();
        await expect(s.refreshScheduleLock('nope', new Date('2026-08-16T10:30:00Z'))).resolves.toBe(false);
      });

      it('round-trips the overlap policy on a schedule (task:4726)', async () => {
        await s.createSchedule(makeSchedule({ id: 'ov', onOverlap: 'cancel' }));
        expect((await s.getSchedule('ov'))!.onOverlap).toBe('cancel');
        // absent = inherit (task default skip) — never silently turned into 'skip' on the row
        await s.createSchedule(makeSchedule({ id: 'inherit', onOverlap: null }));
        expect((await s.getSchedule('inherit'))!.onOverlap).toBeNull();
      });

      it('clearScheduleLocks releases every schedule lock without touching other state', async () => {
        await s.createSchedule(makeSchedule({ id: 'a', lockedAt: new Date('2026-08-16T09:00:00Z') }));
        await s.createSchedule(makeSchedule({ id: 'b', lockedAt: new Date('2026-08-16T10:00:00Z') }));
        expect(await s.clearScheduleLocks()).toBe(2);
        expect((await s.getSchedule('a'))!.lockedAt).toBeNull();
        expect((await s.getSchedule('b'))!.lockedAt).toBeNull();
        expect((await s.getSchedule('a'))!.failCount).toBe(0); // not reap — no failCount bump
        expect((await s.getSchedule('a'))!.nextRunAt).toEqual(makeSchedule().nextRunAt);
      });
    });

    describe('run history', () => {
      /** 2026-08-16 at `h` o'clock UTC — distinct, deterministic start times. */
      const at = (h: number): Date => new Date(`2026-08-16T${String(h).padStart(2, '0')}:00:00Z`);

      const baseRun: RunRecord = {
        id: 'r1',
        taskName: 'task-a',
        runner: 'http',
        startedAt: new Date('2026-08-16T09:00:00Z'),
        finishedAt: null,
        status: 'running',
        data: null,
        result: null,
        error: null,
        progress: null,
        log: null,
        artifacts: null,
        workerRef: null,
        attempt: 1,
        trigger: 'schedule',
        triggeredBy: null,
        scheduleId: null,
        temporary: false,
        retryOf: null,
      };

      const fullRun: RunRecord = {
        ...baseRun,
        status: 'queued',
        data: { dryRun: true, page: 2 },
        progress: 42,
        log: 'line1\nline2',
        workerRef: 'http://worker:3000/status/r1',
      };

      const artifacts: ArtifactRef[] = [
        { kind: 's3', ref: 's3://bucket/report.pdf', label: 'Отчёт' },
        { kind: 'url', ref: 'https://example.com/out', label: null },
      ];

      it('round-trips a run with all v2 fields (data/result/progress/log/artifacts/workerRef/queued)', async () => {
        await s.createRun({ ...fullRun, result: { ok: true, count: 7 } });
        expect(await s.getRun('r1')).toEqual({ ...fullRun, result: { ok: true, count: 7 } });
      });

      it('round-trips run metadata parity (trigger/triggeredBy/temporary/retryOf/scheduleId)', async () => {
        await s.createRun({
          ...baseRun,
          status: 'failed',
          trigger: 'manual',
          triggeredBy: 'user@example.com',
          temporary: true,
          retryOf: 'r0',
          scheduleId: 'sched-7',
        });
        expect(await s.getRun('r1')).toEqual({
          ...baseRun,
          status: 'failed',
          trigger: 'manual',
          triggeredBy: 'user@example.com',
          temporary: true,
          retryOf: 'r0',
          scheduleId: 'sched-7',
        });
      });

      it('round-trips a minimal running run (null v2 fields)', async () => {
        await s.createRun(baseRun);
        expect(await s.getRun('r1')).toEqual(baseRun);
      });

      it('getRun returns null for a missing run', async () => {
        expect(await s.getRun('missing')).toBeNull();
      });

      it('deleteRun removes a run; getRun then returns null', async () => {
        await s.createRun(baseRun);
        await s.deleteRun('r1');
        expect(await s.getRun('r1')).toBeNull();
      });

      it('deleteRun is a no-op for an unknown run', async () => {
        await expect(s.deleteRun('missing')).resolves.toBeUndefined();
      });

      it('listRuns returns runs newest-first, empty when none', async () => {
        expect(await s.listRuns()).toEqual([]);
        await s.createRun({ ...baseRun, id: 'r1', startedAt: new Date('2026-08-16T09:00:00Z') });
        await s.createRun({ ...baseRun, id: 'r2', startedAt: new Date('2026-08-16T10:00:00Z') });
        await s.createRun({ ...baseRun, id: 'r3', startedAt: new Date('2026-08-16T08:00:00Z') });
        expect((await s.listRuns()).map((r) => r.id)).toEqual(['r2', 'r1', 'r3']);
      });

      it('countRuns counts filtered runs and ignores limit/offset', async () => {
        await s.createRun({ ...baseRun, id: 'r1', taskName: 'task-a', status: 'succeeded', startedAt: at(8) });
        await s.createRun({ ...baseRun, id: 'r2', taskName: 'task-a', status: 'failed', startedAt: at(9) });
        await s.createRun({ ...baseRun, id: 'r3', taskName: 'task-b', status: 'succeeded', startedAt: at(10) });
        expect(await s.countRuns()).toBe(3);
        expect(await s.countRuns({ taskName: 'task-a' })).toBe(2);
        expect(await s.countRuns({ status: 'succeeded' })).toBe(2);
        expect(await s.countRuns({ taskName: 'task-a', status: 'failed' })).toBe(1);
        expect(await s.countRuns({ since: at(9), until: at(10) })).toBe(2);
        // pagination does not change the count
        expect(await s.countRuns({ limit: 1, offset: 2 })).toBe(3);
        expect(await s.countRuns({ taskName: 'nope' })).toBe(0);
      });

      it('listRuns filters by taskName and status', async () => {
        await s.createRun({ ...baseRun, id: 'r1', taskName: 'task-a', status: 'succeeded' });
        await s.createRun({ ...baseRun, id: 'r2', taskName: 'task-a', status: 'failed' });
        await s.createRun({ ...baseRun, id: 'r3', taskName: 'task-b', status: 'succeeded' });
        const byTask = await s.listRuns({ taskName: 'task-a' });
        expect(byTask.map((r) => r.id).sort()).toEqual(['r1', 'r2']);
        const byStatus = await s.listRuns({ status: 'succeeded' });
        expect(byStatus.map((r) => r.id).sort()).toEqual(['r1', 'r3']);
        const both = await s.listRuns({ taskName: 'task-a', status: 'failed' });
        expect(both.map((r) => r.id)).toEqual(['r2']);
      });

      it('listRuns filters by the startedAt window, bounds inclusive', async () => {
        for (let h = 6; h <= 10; h++) {
          await s.createRun({ ...baseRun, id: `r${h}`, startedAt: at(h) });
        }
        expect((await s.listRuns({ since: at(7) })).map((r) => r.id)).toEqual(['r10', 'r9', 'r8', 'r7']);
        expect((await s.listRuns({ until: at(8) })).map((r) => r.id)).toEqual(['r8', 'r7', 'r6']);
        // both bounds inclusive: 07:00 and 09:00 rows must stay in
        expect((await s.listRuns({ since: at(7), until: at(9) })).map((r) => r.id)).toEqual(['r9', 'r8', 'r7']);
      });

      it('listRuns filters by runner and combines with taskName/status/window', async () => {
        await s.createRun({ ...baseRun, id: 'r1', taskName: 'task-a', runner: 'http', status: 'succeeded', startedAt: at(9) });
        await s.createRun({ ...baseRun, id: 'r2', taskName: 'task-a', runner: 'docker', status: 'succeeded', startedAt: at(10) });
        await s.createRun({ ...baseRun, id: 'r3', taskName: 'task-b', runner: 'docker', status: 'failed', startedAt: at(11) });

        expect((await s.listRuns({ runner: 'docker' })).map((r) => r.id)).toEqual(['r3', 'r2']);
        expect((await s.listRuns({ runner: 'http' })).map((r) => r.id)).toEqual(['r1']);
        const combined = await s.listRuns({ runner: 'docker', taskName: 'task-a', status: 'succeeded', since: at(9), until: at(10) });
        expect(combined.map((r) => r.id)).toEqual(['r2']);
      });

      it('listRuns keeps an unfinished run inside the window (finishedAt stays out of it)', async () => {
        // The window is anchored on startedAt, so a queued/running run is never
        // dropped the way a finishedAt window would drop it (docs/05.runs.md).
        await s.createRun({ ...baseRun, id: 'running', status: 'running', finishedAt: null, startedAt: at(8) });
        await s.createRun({ ...baseRun, id: 'done', status: 'succeeded', finishedAt: at(9), startedAt: at(8) });
        expect((await s.listRuns({ since: at(8), until: at(8) })).map((r) => r.id).sort()).toEqual(['done', 'running']);
        expect((await s.listRuns({ status: 'running', since: at(8), until: at(8) })).map((r) => r.id)).toEqual(['running']);
      });

      it('listRuns returns empty when no run matches the filter', async () => {
        await s.createRun({ ...baseRun, id: 'r1', runner: 'http', startedAt: at(9) });
        expect(await s.listRuns({ since: at(20) })).toEqual([]);
        expect(await s.listRuns({ until: at(1) })).toEqual([]);
        expect(await s.listRuns({ runner: 'docker' })).toEqual([]);
        expect(await s.listRuns({ taskName: 'task-a', status: 'failed' })).toEqual([]);
      });

      it('listRuns applies limit and offset', async () => {
        for (let i = 1; i <= 5; i++) {
          await s.createRun({ ...baseRun, id: `r${i}`, startedAt: new Date(`2026-08-16T0${i}:00:00Z`) });
        }
        const page = await s.listRuns({ limit: 2, offset: 1 });
        expect(page.map((r) => r.id)).toEqual(['r4', 'r3']); // newest-first: r5,r4,r3,r2,r1 → skip 1, take 2
      });

      it('listRuns applies limit and offset inside a window', async () => {
        for (let h = 6; h <= 10; h++) {
          await s.createRun({ ...baseRun, id: `r${h}`, startedAt: at(h) });
        }
        // window [07:00, 09:00] → r9,r8,r7 newest-first; skip 1, take 1
        expect((await s.listRuns({ since: at(7), until: at(9), limit: 1, offset: 1 })).map((r) => r.id)).toEqual(['r8']);
        expect((await s.listRuns({ since: at(7), until: at(9), limit: 2 })).map((r) => r.id)).toEqual(['r9', 'r8']);
      });

      it('finishRun sets terminal status + finishedAt and carries result/log/progress/artifacts', async () => {
        await s.createRun(baseRun);
        await s.finishRun('r1', {
          status: 'failed',
          error: 'boom',
          result: null,
          progress: 100,
          log: 'stack trace…',
          artifacts,
        });
        const done = await s.getRun('r1');
        expect(done!.status).toBe('failed');
        expect(done!.error).toBe('boom');
        expect(done!.result).toBeNull();
        expect(done!.progress).toBe(100);
        expect(done!.log).toBe('stack trace…');
        expect(done!.artifacts).toEqual(artifacts);
        expect(done!.finishedAt).not.toBeNull();
      });

      it('updateRun patches only the given fields mid-flight', async () => {
        await s.createRun(baseRun);
        await s.updateRun('r1', { progress: 25, log: 'halfway' });
        const mid = await s.getRun('r1');
        expect(mid!.progress).toBe(25);
        expect(mid!.log).toBe('halfway');
        expect(mid!.status).toBe('running');
        expect(mid!.result).toBeNull();
        expect(mid!.finishedAt).toBeNull();
        expect(mid!.workerRef).toBeNull();

        await s.updateRun('r1', { workerRef: 'http://worker:3000/status/r1', result: { part: 1 } });
        const later = await s.getRun('r1');
        expect(later!.workerRef).toBe('http://worker:3000/status/r1');
        expect(later!.result).toEqual({ part: 1 });
        expect(later!.progress).toBe(25); // untouched
      });

      it('updateRun can clear a field back to null', async () => {
        await s.createRun({ ...baseRun, log: 'stale' });
        await s.updateRun('r1', { log: null });
        expect((await s.getRun('r1'))!.log).toBeNull();
      });
    });

    describe('pruneRuns (retention sweep)', () => {
      const olderThan = new Date('2026-08-10T00:00:00Z');
      const old = new Date('2026-08-09T00:00:00Z'); // finished before olderThan
      const fresh = new Date('2026-08-11T00:00:00Z');
      const baseRun: RunRecord = {
        id: 'r',
        taskName: 'task-a',
        runner: 'http',
        startedAt: new Date('2026-08-01T00:00:00Z'),
        finishedAt: null,
        status: 'running',
        data: null,
        result: null,
        error: null,
        progress: null,
        log: null,
        artifacts: null,
        workerRef: null,
        attempt: 1,
        trigger: 'schedule',
        triggeredBy: null,
        scheduleId: null,
        temporary: false,
        retryOf: null,
      };

      it('deletes only terminal runs of the matching temporary class finished before olderThan', async () => {
        await s.createRun({ ...baseRun, id: 'temp-old', temporary: true, status: 'succeeded', finishedAt: old });
        await s.createRun({ ...baseRun, id: 'temp-old-failed', temporary: true, status: 'failed', finishedAt: old });
        await s.createRun({ ...baseRun, id: 'reg-old', temporary: false, status: 'succeeded', finishedAt: old }); // other class
        await s.createRun({ ...baseRun, id: 'temp-fresh', temporary: true, status: 'succeeded', finishedAt: fresh });
        await s.createRun({ ...baseRun, id: 'temp-running', temporary: true, status: 'running', finishedAt: null });

        expect(await s.pruneRuns({ olderThan, temporary: true })).toBe(2);
        const remaining = (await s.listRuns()).map((r) => r.id).sort();
        expect(remaining).toEqual(['reg-old', 'temp-fresh', 'temp-running']);
      });

      it('prunes the regular class separately', async () => {
        await s.createRun({ ...baseRun, id: 'temp-old', temporary: true, status: 'succeeded', finishedAt: old });
        await s.createRun({ ...baseRun, id: 'reg-old', temporary: false, status: 'succeeded', finishedAt: old });
        await s.createRun({ ...baseRun, id: 'reg-cancelled', temporary: false, status: 'cancelled', finishedAt: old });
        await s.createRun({ ...baseRun, id: 'reg-queued', temporary: false, status: 'queued', finishedAt: null });

        expect(await s.pruneRuns({ olderThan, temporary: false })).toBe(2);
        const remaining = (await s.listRuns()).map((r) => r.id).sort();
        expect(remaining).toEqual(['reg-queued', 'temp-old']);
      });

      it('is a no-op when nothing is old enough', async () => {
        await s.createRun({ ...baseRun, id: 'temp-fresh', temporary: true, status: 'succeeded', finishedAt: fresh });
        expect(await s.pruneRuns({ olderThan, temporary: true })).toBe(0);
        expect((await s.listRuns()).map((r) => r.id)).toEqual(['temp-fresh']);
      });

      it('listRuns filters by scheduleId (delivery run projection, K21)', async () => {
        const t = (h: number) => new Date(`2026-08-16T${String(h).padStart(2, '0')}:00:00Z`);
        await s.createRun({ ...baseRun, id: 'a1', scheduleId: 'wh:wh-1:delivery-1', startedAt: t(9) });
        await s.createRun({ ...baseRun, id: 'a2', scheduleId: 'wh:wh-1:delivery-1', startedAt: t(10) });
        await s.createRun({ ...baseRun, id: 'other', scheduleId: 'sched-7', startedAt: t(11) });
        await s.createRun({ ...baseRun, id: 'manual', scheduleId: null, startedAt: t(12) });
        expect((await s.listRuns({ scheduleId: 'wh:wh-1:delivery-1' })).map((r) => r.id)).toEqual(['a2', 'a1']);
        expect((await s.listRuns({ scheduleId: 'wh:none:x' })).length).toBe(0);
        const combined = await s.listRuns({ scheduleId: 'wh:wh-1:delivery-1', status: 'running' });
        expect(combined.map((r) => r.id)).toEqual(['a2', 'a1']);
      });
    });

    describe('webhooks CRUD (K1, K16)', () => {
      it('round-trips every field through createWebhook → getWebhook', async () => {
        const wh = makeWebhook({
          id: 'wh-1',
          provider: 'stripe',
          providerConfig: { toleranceSeconds: 120 },
          secret: 's2',
          previousSecret: 's1',
          previousSecretExpiresAt: new Date('2026-08-17T09:00:00Z'),
          filter: { conditions: [{ source: 'body', path: '$.action', operator: 'equals', value: 'opened' }] },
          template: { orderId: '$.object.id' },
          priority: 5,
          retry: { maxAttempts: 3, backoffMs: 60_000 },
          dedupKey: 'stripe-opened',
          paused: true,
          disabled: true,
          disabledBy: 'operator',
          fileManaged: true,
          updatedAt: new Date('2026-08-16T10:00:00Z'),
        });
        await s.createWebhook(wh);
        expect(await s.getWebhook('wh-1')).toEqual(wh);
      });

      it('returns null for a missing webhook', async () => {
        expect(await s.getWebhook('nope')).toBeNull();
      });

      it('createWebhook upserts by id (no duplicate)', async () => {
        await s.createWebhook(makeWebhook());
        await s.createWebhook(makeWebhook({ priority: 9, paused: true }));
        const all = await s.listWebhooks();
        expect(all).toHaveLength(1);
        expect(all[0]!.priority).toBe(9);
        expect(all[0]!.paused).toBe(true);
      });

      it('two runtime webhooks with dedupKey null both insert (SQL UNIQUE allows multiple NULLs)', async () => {
        await s.createWebhook(makeWebhook({ id: 'wh-a', dedupKey: null }));
        await s.createWebhook(makeWebhook({ id: 'wh-b', dedupKey: null }));
        expect((await s.listWebhooks()).map((w) => w.id)).toEqual(['wh-a', 'wh-b']);
      });

      it('rejects a duplicate non-null dedupKey on another webhook', async () => {
        await s.createWebhook(makeWebhook({ id: 'wh-a', dedupKey: 'shared' }));
        await expect(s.createWebhook(makeWebhook({ id: 'wh-b', dedupKey: 'shared' }))).rejects.toThrow();
        expect((await s.listWebhooks()).map((w) => w.id)).toEqual(['wh-a']);
      });

      it('updateWebhook patches only the given fields; id is not patchable; unknown id is a no-op', async () => {
        await s.createWebhook(makeWebhook({ paused: false }));
        await s.updateWebhook('wh-1', { paused: true, priority: 3, updatedAt: new Date('2026-08-16T11:00:00Z') });
        const mid = (await s.getWebhook('wh-1'))!;
        expect(mid.paused).toBe(true);
        expect(mid.priority).toBe(3);
        expect(mid.updatedAt).toEqual(new Date('2026-08-16T11:00:00Z'));
        expect(mid.secret).toBe('secret-current');
        expect(mid.taskName).toBe('task-a');
        await expect(s.updateWebhook('nope', { paused: true })).resolves.toBeUndefined();
      });

      it('updateWebhook of a deleted id does not resurrect the webhook', async () => {
        await s.createWebhook(makeWebhook({ id: 'wh-1' }));
        await s.deleteWebhook('wh-1');
        await s.updateWebhook('wh-1', { paused: true });
        expect(await s.getWebhook('wh-1')).toBeNull();
      });

      it('deleteWebhook removes the webhook; unknown id is a no-op', async () => {
        await s.createWebhook(makeWebhook());
        await s.deleteWebhook('wh-1');
        expect(await s.getWebhook('wh-1')).toBeNull();
        await expect(s.deleteWebhook('nope')).resolves.toBeUndefined();
      });

      it('listWebhooks orders by id ASC and paginates', async () => {
        await s.createWebhook(makeWebhook({ id: 'wh-c' }));
        await s.createWebhook(makeWebhook({ id: 'wh-a' }));
        await s.createWebhook(makeWebhook({ id: 'wh-b' }));
        expect((await s.listWebhooks()).map((w) => w.id)).toEqual(['wh-a', 'wh-b', 'wh-c']);
        expect((await s.listWebhooks({ limit: 1, offset: 1 })).map((w) => w.id)).toEqual(['wh-b']);
      });
    });

    describe('webhook deliveries (K5, K16, K22)', () => {
      it('recordDelivery is create-if-absent by (webhookId, deliveryId): second call does not overwrite', async () => {
        const first = await s.recordDelivery(makeDelivery({ data: { v: 1 } }));
        expect(first).toEqual({ created: true });
        const second = await s.recordDelivery(
          makeDelivery({ id: 'del-2', status: 'failed', reason: 'second', data: { v: 2 } }),
        );
        expect(second).toEqual({ created: false });
        const all = await s.listDeliveries();
        expect(all).toHaveLength(1);
        expect(all[0]!.id).toBe('del-1');
        expect(all[0]!.status).toBe('scheduled');
        expect(all[0]!.data).toEqual({ v: 1 });
        expect(await s.getDeliveryByKey('wh-1', 'delivery-1')).toEqual(all[0]);
      });

      it('round-trips every delivery field incl. reasonCode union (getDelivery / getDeliveryByKey)', async () => {
        const del = makeDelivery({
          status: 'rejected',
          reason: 'schema mismatch',
          reasonCode: 'bad-schema',
          scheduleId: 'wh:wh-1:delivery-1',
          data: { idSeller: 2, nested: [1, 2] },
          payload: 'raw-body',
          payloadDigest: 'digest',
          payloadSize: 8,
        });
        await s.recordDelivery(del);
        expect(await s.getDelivery('del-1')).toEqual(del);
        expect(await s.getDeliveryByKey('wh-1', 'delivery-1')).toEqual(del);
        expect(await s.getDelivery('missing')).toBeNull();
        expect(await s.getDeliveryByKey('wh-1', 'missing')).toBeNull();
      });

      it('reasonCode is a closed union (type-level, K5)', () => {
        const ok: DeliveryReasonCode[] = [
          'bad-schema',
          'task-missing',
          'task-disabled',
          'webhook-disabled',
          'slot-deleted',
          'storage-error',
        ];
        // @ts-expect-error not part of the union
        const bad: DeliveryReasonCode = 'nope';
        expect(ok).toHaveLength(6);
        expect(bad).toBe('nope');
      });

      it('updateDelivery CAS: patches on matching status, false on mismatch/missing without changes', async () => {
        await s.recordDelivery(makeDelivery({ status: 'scheduled' }));
        await expect(
          s.updateDelivery('del-1', { expect: 'dispatched', patch: { status: 'failed', reason: 'boom' } }),
        ).resolves.toBe(false);
        expect((await s.getDelivery('del-1'))!.status).toBe('scheduled');
        await expect(
          s.updateDelivery('del-1', { expect: 'scheduled', patch: { status: 'dispatched' } }),
        ).resolves.toBe(true);
        expect((await s.getDelivery('del-1'))!.status).toBe('dispatched');
        // the old expect no longer matches — CAS is one-way
        await expect(
          s.updateDelivery('del-1', { expect: 'scheduled', patch: { status: 'failed' } }),
        ).resolves.toBe(false);
        await expect(
          s.updateDelivery('missing', { expect: 'scheduled', patch: { status: 'failed' } }),
        ).resolves.toBe(false);
      });

      it('updateDelivery CAS applies non-status patch fields (reason/reasonCode/data)', async () => {
        await s.recordDelivery(makeDelivery({ status: 'scheduled', scheduleId: 'wh:wh-1:delivery-1' }));
        await expect(
          s.updateDelivery('del-1', {
            expect: 'scheduled',
            patch: { reason: 'storage down', reasonCode: 'storage-error' },
          }),
        ).resolves.toBe(true);
        const row = (await s.getDelivery('del-1'))!;
        expect(row.status).toBe('scheduled');
        expect(row.reason).toBe('storage down');
        expect(row.reasonCode).toBe('storage-error');
        expect(row.scheduleId).toBe('wh:wh-1:delivery-1');
      });

      it('listDeliveries filters by webhookId/status, orders receivedAt DESC then id ASC, paginates', async () => {
        const r = (h: number) => new Date(`2026-08-16T${String(h).padStart(2, '0')}:00:00Z`);
        await s.recordDelivery(makeDelivery({ id: 'd1', deliveryId: 'k1', receivedAt: r(8) }));
        await s.recordDelivery(makeDelivery({ id: 'd2', deliveryId: 'k2', receivedAt: r(9) }));
        await s.recordDelivery(makeDelivery({ id: 'd3', deliveryId: 'k3', receivedAt: r(9) }));
        await s.recordDelivery(
          makeDelivery({ id: 'd4', deliveryId: 'k4', receivedAt: r(10), webhookId: 'wh-2', status: 'failed' }),
        );
        expect((await s.listDeliveries()).map((d) => d.id)).toEqual(['d4', 'd2', 'd3', 'd1']);
        expect((await s.listDeliveries({ webhookId: 'wh-1' })).map((d) => d.id)).toEqual(['d2', 'd3', 'd1']);
        expect((await s.listDeliveries({ status: 'failed' })).map((d) => d.id)).toEqual(['d4']);
        expect((await s.listDeliveries({ webhookId: 'wh-1', limit: 1, offset: 1 })).map((d) => d.id)).toEqual([
          'd3',
        ]);
      });

      it('pruneDeliveries deletes only old terminal deliveries without a derived slot (K10)', async () => {
        const olderThan = new Date('2026-08-17T00:00:00Z');
        const old = new Date('2026-08-16T00:00:00Z');
        const fresh = new Date('2026-08-18T00:00:00Z');

        // old terminal, no slot → delete
        for (const [id, status] of [
          ['old-dispatched', 'dispatched'],
          ['old-filtered', 'filtered'],
          ['old-rejected', 'rejected'],
          ['old-skipped', 'skipped'],
          ['old-failed', 'failed'],
        ] as const) {
          await s.recordDelivery(makeDelivery({ id, deliveryId: id, receivedAt: old, status }));
        }
        // old scheduled → never pruned
        await s.recordDelivery(makeDelivery({ id: 'old-scheduled', deliveryId: 'old-scheduled', receivedAt: old, status: 'scheduled' }));
        // fresh terminal → kept
        await s.recordDelivery(makeDelivery({ id: 'fresh', deliveryId: 'fresh', receivedAt: fresh, status: 'dispatched' }));
        // old terminal WITH a derived slot → kept
        await s.recordDelivery(
          makeDelivery({
            id: 'with-slot',
            deliveryId: 'with-slot',
            receivedAt: old,
            status: 'dispatched',
            scheduleId: 'wh:wh-1:with-slot',
          }),
        );
        await s.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh-1:with-slot' }));

        expect(await s.pruneDeliveries({ olderThan })).toBe(5);
        expect((await s.listDeliveries()).map((d) => d.id).sort()).toEqual([
          'fresh',
          'old-scheduled',
          'with-slot',
        ]);
        expect((await s.listDeliveries()).some((d) => d.scheduleId === 'wh:wh-1:with-slot')).toBe(true);
      });
    });

    describe('derived webhook slots (K6, K10, K16)', () => {
      it('createDerivedSlot round-trips a full K6 slot', async () => {
        const slot = makeDerivedSlot({
          paused: true,
          disabled: true,
          disabledBy: 'sync',
          priority: 4,
          retry: { maxAttempts: 2, backoffMs: 1000 },
          data: { idSeller: 7 },
        });
        expect(await s.createDerivedSlot(slot)).toEqual({ created: true });
        expect(await s.getSchedule(slot.id)).toEqual(slot);
      });

      it('createDerivedSlot is create-if-absent: repeat returns {created:false} and keeps lockedAt/nextRunAt', async () => {
        const lockedAt = new Date('2026-08-16T09:00:05Z');
        const nextRunAt = new Date('2026-08-16T09:00:00Z');
        await s.createDerivedSlot(makeDerivedSlot({ lockedAt, nextRunAt }));
        const again = await s.createDerivedSlot(
          makeDerivedSlot({ lockedAt: null, nextRunAt: new Date('2030-01-01T00:00:00Z'), data: { overwritten: true } }),
        );
        expect(again).toEqual({ created: false });
        const stored = (await s.getSchedule('wh:wh-1:delivery-1'))!;
        expect(stored.lockedAt).toEqual(lockedAt);
        expect(stored.nextRunAt).toEqual(nextRunAt);
        expect(stored.data).toEqual({ idSeller: 2 });
      });

      it('createDerivedSlot never overwrites a slot already created by createSchedule (create-if-absent by id)', async () => {
        await s.createSchedule(makeSchedule({ id: 'wh:wh-1:delivery-1', data: { from: 'createSchedule' } }));
        expect(await s.createDerivedSlot(makeDerivedSlot())).toEqual({ created: false });
        expect((await s.getSchedule('wh:wh-1:delivery-1'))!.data).toEqual({ from: 'createSchedule' });
      });

      it('inserts a derived slot with the max 168-char id (wh:<uuid36>:<deliveryId128>, K16/§22)', async () => {
        const webhookId = '11111111-2222-3333-4444-555555555555';
        const deliveryId = 'd'.repeat(128);
        const id = `wh:${webhookId}:${deliveryId}`;
        expect(id).toHaveLength(168);
        const slot = makeDerivedSlot({ id });
        expect(await s.createDerivedSlot(slot)).toEqual({ created: true });
        expect(await s.getSchedule(id)).toEqual(slot);
      });

      it('pruneDerivedSlots deletes unlocked orphan/terminal slots, keeps live or locked; normal schedules untouched', async () => {
        const webhookId = 'wh-1';
        await s.createWebhook(makeWebhook({ id: webhookId }));
        const terminal = new Date('2026-08-16T09:10:00Z');

        // orphan: no delivery row → delete
        await s.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh-1:orphan' }));
        // orphan: webhook missing (but delivery exists) → delete
        await s.recordDelivery(
          makeDelivery({ id: 'd-nowh', deliveryId: 'nowh', webhookId: 'wh-gone', status: 'scheduled', scheduleId: 'wh:wh-gone:nowh' }),
        );
        await s.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh-gone:nowh' }));
        // live: webhook + scheduled delivery → keep
        await s.recordDelivery(
          makeDelivery({ id: 'd-live', deliveryId: 'live', webhookId, status: 'scheduled', scheduleId: 'wh:wh-1:live' }),
        );
        await s.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh-1:live' }));
        // terminal delivery, unlocked → delete
        await s.recordDelivery(
          makeDelivery({ id: 'd-done', deliveryId: 'done', webhookId, status: 'dispatched', scheduleId: 'wh:wh-1:done' }),
        );
        await s.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh-1:done' }));
        // terminal delivery, LOCKED → keep (a run is in flight)
        await s.recordDelivery(
          makeDelivery({ id: 'd-locked', deliveryId: 'locked', webhookId, status: 'dispatched', scheduleId: 'wh:wh-1:locked' }),
        );
        await s.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh-1:locked', lockedAt: terminal }));
        // orphan but LOCKED → keep
        await s.createDerivedSlot(makeDerivedSlot({ id: 'wh:wh-1:orphan-locked', lockedAt: terminal }));
        // non-derived schedule (no wh: prefix) → never touched
        await s.createSchedule(makeSchedule({ id: 'regular-sched' }));

        expect(await s.pruneDerivedSlots()).toBe(3);
        const remaining = (await s.listSchedules()).map((x) => x.id).sort();
        expect(remaining).toEqual([
          'regular-sched',
          'wh:wh-1:live',
          'wh:wh-1:locked',
          'wh:wh-1:orphan-locked',
        ]);
      });
    });

    describe('trigger tokens (K12, K16)', () => {
      it('createTriggerToken → getTriggerTokenByHash round-trip', async () => {
        const tok = makeTriggerToken({
          id: 'tok-1',
          label: 'ci',
          expiresAt: new Date('2027-01-01T00:00:00Z'),
        });
        await s.createTriggerToken(tok);
        expect(await s.getTriggerTokenByHash(tok.tokenHash)).toEqual(tok);
        expect(await s.getTriggerTokenByHash('b'.repeat(64))).toBeNull();
      });

      it('rejects a duplicate tokenHash (UNIQUE)', async () => {
        await s.createTriggerToken(makeTriggerToken({ id: 'tok-1', tokenHash: 'c'.repeat(64) }));
        await expect(s.createTriggerToken(makeTriggerToken({ id: 'tok-2', tokenHash: 'c'.repeat(64) }))).rejects.toThrow();
        expect((await s.listTriggerTokens()).map((t) => t.id)).toEqual(['tok-1']);
      });

      it('listTriggerTokens orders by id ASC and paginates', async () => {
        await s.createTriggerToken(makeTriggerToken({ id: 'tok-c', tokenHash: 'c'.repeat(64) }));
        await s.createTriggerToken(makeTriggerToken({ id: 'tok-a', tokenHash: 'a'.repeat(64) }));
        await s.createTriggerToken(makeTriggerToken({ id: 'tok-b', tokenHash: 'b'.repeat(64) }));
        expect((await s.listTriggerTokens()).map((t) => t.id)).toEqual(['tok-a', 'tok-b', 'tok-c']);
        expect((await s.listTriggerTokens({ limit: 1, offset: 2 })).map((t) => t.id)).toEqual(['tok-c']);
      });

      it('revokeTriggerToken sets revokedAt; unknown id is a no-op', async () => {
        await s.createTriggerToken(makeTriggerToken());
        const at = new Date('2026-08-16T12:00:00Z');
        await s.revokeTriggerToken('tok-1', at);
        const row = (await s.getTriggerTokenByHash('a'.repeat(64)))!;
        expect(row.revokedAt).toEqual(at);
        expect(row.lastUsedAt).toBeNull();
        await expect(s.revokeTriggerToken('nope', at)).resolves.toBeUndefined();
      });

      it('touchTriggerToken updates lastUsedAt only; unknown id is a no-op', async () => {
        await s.createTriggerToken(makeTriggerToken());
        const at = new Date('2026-08-16T12:30:00Z');
        await s.touchTriggerToken('tok-1', at);
        const row = (await s.getTriggerTokenByHash('a'.repeat(64)))!;
        expect(row.lastUsedAt).toEqual(at);
        expect(row.revokedAt).toBeNull();
        expect(row.label).toBe('ci');
        await expect(s.touchTriggerToken('nope', at)).resolves.toBeUndefined();
      });

      it('retry of createTriggerToken with the identical token is idempotent (partial-failure retry)', async () => {
        // task:5827 (requirements:211): dual-write writes api_keys first and
        // trigger_tokens second; if the second step failed, the caller retries —
        // the retry must converge to one row in each table, not throw a UNIQUE error.
        const tok = makeTriggerToken({ id: 'tok-1', tokenHash: 'd'.repeat(64), taskName: 'task-a', label: 'ci' });
        await s.createTriggerToken(tok);
        await expect(s.createTriggerToken(tok)).resolves.toBeUndefined();
        expect((await s.listTriggerTokens()).map((t) => t.id)).toEqual(['tok-1']);
        expect((await s.listApiKeys({ scope: 'trigger' })).map((k) => k.id)).toEqual(['tok-1']);
        expect(await s.getTriggerTokenByHash(tok.tokenHash)).toEqual(tok);
      });
    });

    // --- runtime policy (task:5785): one row per policy id ('global', 'source:<id>') ---
    describe('policy', () => {
      it('getPolicy returns null when the row is absent', async () => {
        expect(await s.getPolicy('global')).toBeNull();
      });

      it('putPolicy round-trips arbitrary JSON data and stamps updatedAt', async () => {
        const data = { runners: { process: ['node'] }, secrets: { deny: ['AWS_*'] } };
        await s.putPolicy({ id: 'global', data });
        const row = (await s.getPolicy('global'))!;
        expect(row.id).toBe('global');
        expect(row.data).toEqual(data);
        expect(row.updatedAt).toBeInstanceOf(Date);
        expect(Number.isFinite(row.updatedAt.getTime())).toBe(true);
      });

      it('putPolicy upserts an existing row and keeps policies independent by id', async () => {
        await s.putPolicy({ id: 'global', data: { v: 1 } });
        const firstAt = (await s.getPolicy('global'))!.updatedAt.getTime();
        await s.putPolicy({ id: 'source:a', data: { v: 'a' } });
        await new Promise((r) => setTimeout(r, 5));
        await s.putPolicy({ id: 'global', data: { v: 2 } });
        const row = (await s.getPolicy('global'))!;
        expect(row.data).toEqual({ v: 2 });
        expect(row.updatedAt.getTime()).toBeGreaterThan(firstAt);
        expect((await s.getPolicy('source:a'))!.data).toEqual({ v: 'a' });
        expect(await s.getPolicy('missing')).toBeNull();
      });
    });

    // --- secret store + audit journal (task:5786) ---
    describe('secret store', () => {
      const secret = (overrides: Partial<SecretRecord> = {}): SecretRecord => ({
        name: 'API_KEY',
        ciphertext: 'v1:iv:tag:ct',
        keyVersion: 1,
        updatedBy: 'tester',
        createdAt: new Date('2026-08-16T12:00:00Z'),
        updatedAt: new Date('2026-08-16T12:00:00Z'),
        ...overrides,
      });

      it('getSecret returns null when the row is absent', async () => {
        expect(await s.getSecret('missing')).toBeNull();
      });

      it('putSecret round-trips ciphertext + meta and listSecrets is ordered by name', async () => {
        await s.putSecret(secret({ name: 'B_KEY' }));
        await s.putSecret(secret({ name: 'A_KEY', keyVersion: 2, updatedBy: 'rotator' }));
        const row = (await s.getSecret('A_KEY'))!;
        expect(row.name).toBe('A_KEY');
        expect(row.ciphertext).toBe('v1:iv:tag:ct');
        expect(row.keyVersion).toBe(2);
        expect(row.updatedBy).toBe('rotator');
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(row.updatedAt).toBeInstanceOf(Date);
        const all = await s.listSecrets();
        expect(all.map((r) => r.name)).toEqual(['A_KEY', 'B_KEY']);
      });

      it('putSecret upserts by name, keeps createdAt, updates ciphertext/keyVersion/updatedBy', async () => {
        await s.putSecret(secret());
        const later = new Date('2026-08-16T12:05:00Z');
        await s.putSecret(secret({ ciphertext: 'v1:iv2:tag2:ct2', keyVersion: 3, updatedBy: 'rotator', updatedAt: later }));
        const row = (await s.getSecret('API_KEY'))!;
        expect(row.ciphertext).toBe('v1:iv2:tag2:ct2');
        expect(row.keyVersion).toBe(3);
        expect(row.updatedBy).toBe('rotator');
        expect(row.createdAt).toEqual(new Date('2026-08-16T12:00:00Z'));
        expect(row.updatedAt).toEqual(later);
        expect(await s.listSecrets()).toHaveLength(1);
      });

      it('deleteSecret removes the row and is idempotent for an unknown name', async () => {
        await s.putSecret(secret());
        await s.deleteSecret('API_KEY');
        expect(await s.getSecret('API_KEY')).toBeNull();
        expect(await s.listSecrets()).toEqual([]);
        await expect(s.deleteSecret('API_KEY')).resolves.toBeUndefined();
      });
    });

    describe('audit journal', () => {
      it('appendAudit assigns id/at and round-trips fields', async () => {
        const rec = await s.appendAudit({
          actor: 'operator',
          action: 'secret.set',
          sourceId: 'src1',
          taskName: 'task-a',
          digestFrom: 'aaa',
          digestTo: 'bbb',
          detail: JSON.stringify({ name: 'API_KEY' }),
        });
        expect(typeof rec.id).toBe('string');
        expect(rec.id.length).toBeGreaterThan(0);
        expect(rec.at).toBeInstanceOf(Date);
        const rows = await s.listAudit();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          id: rec.id,
          actor: 'operator',
          action: 'secret.set',
          sourceId: 'src1',
          taskName: 'task-a',
          digestFrom: 'aaa',
          digestTo: 'bbb',
          detail: JSON.stringify({ name: 'API_KEY' }),
        });
        expect(rows[0]!.at).toEqual(rec.at);
        // nullable fields default to null
        const rec2 = await s.appendAudit({ action: 'secret.use' });
        expect(rec2.actor).toBeNull();
        expect(rec2.sourceId).toBeNull();
        expect(rec2.detail).toBeNull();
      });

      it('listAudit returns newest first and filters by action/taskName/sourceId with limit', async () => {
        await s.appendAudit({ action: 'secret.set', taskName: 't1', sourceId: 's1', at: new Date('2026-08-16T12:00:00Z') });
        await s.appendAudit({ action: 'secret.use', taskName: 't1', sourceId: 's1', at: new Date('2026-08-16T12:01:00Z') });
        await s.appendAudit({ action: 'secret.use', taskName: 't2', sourceId: 's2', at: new Date('2026-08-16T12:02:00Z') });

        const all = await s.listAudit();
        expect(all.map((r) => r.at.getTime())).toEqual([
          new Date('2026-08-16T12:02:00Z').getTime(),
          new Date('2026-08-16T12:01:00Z').getTime(),
          new Date('2026-08-16T12:00:00Z').getTime(),
        ]);
        expect((await s.listAudit({ action: 'secret.use' })).map((r) => r.taskName)).toEqual(['t2', 't1']);
        expect((await s.listAudit({ taskName: 't1' })).map((r) => r.action)).toEqual(['secret.use', 'secret.set']);
        expect(await s.listAudit({ sourceId: 's2' })).toHaveLength(1);
        expect(await s.listAudit({ action: 'secret.use', limit: 1 })).toHaveLength(1);
      });

      it('listAudit filters by actor and inclusive time range (from/to)', async () => {
        await s.appendAudit({ action: 'auth.login.fail', actor: null, at: new Date('2026-08-16T12:00:00Z') });
        await s.appendAudit({ action: 'auth.login.ok', actor: 'user-1', at: new Date('2026-08-16T12:01:00Z') });
        await s.appendAudit({ action: 'key.issue', actor: 'user-1', at: new Date('2026-08-16T12:02:00Z') });
        expect((await s.listAudit({ actor: 'user-1' })).map((r) => r.action)).toEqual(['key.issue', 'auth.login.ok']);
        const range = await s.listAudit({
          from: new Date('2026-08-16T12:01:00Z'),
          to: new Date('2026-08-16T12:02:00Z'),
        });
        expect(range.map((r) => r.action)).toEqual(['key.issue', 'auth.login.ok']);
        expect((await s.listAudit({ from: new Date('2026-08-16T12:01:30Z') })).map((r) => r.action)).toEqual(['key.issue']);
        expect((await s.listAudit({ to: new Date('2026-08-16T12:00:30Z') })).map((r) => r.action)).toEqual(['auth.login.fail']);
      });

      it('pruneAudit deletes rows strictly older than `before` and returns the count', async () => {
        await s.appendAudit({ action: 'a', at: new Date('2026-08-16T10:00:00Z') });
        await s.appendAudit({ action: 'b', at: new Date('2026-08-16T11:00:00Z') });
        await s.appendAudit({ action: 'c', at: new Date('2026-08-16T12:00:00Z') });
        expect(await s.pruneAudit(new Date('2026-08-16T11:00:00Z'))).toBe(1);
        expect((await s.listAudit()).map((r) => r.action).sort()).toEqual(['b', 'c']);
        expect(await s.pruneAudit(new Date('2026-08-15T00:00:00Z'))).toBe(0);
      });
    });

    // --- access: users, api keys, sessions (intent:81, brainstorm:296) ---
    describe('users (access)', () => {
      it('createUser → getUserById / getUserByLogin round-trip (disabled user still returned)', async () => {
        const off = new Date('2026-08-17T00:00:00Z');
        await s.createUser(makeUser({ id: 'u-1', login: 'alice', disabledAt: off }));
        const byId = (await s.getUserById('u-1'))!;
        expect(byId.login).toBe('alice');
        expect(byId.role).toBe('admin');
        expect(byId.disabledAt).toEqual(off);
        expect(byId.createdAt).toEqual(new Date('2026-08-16T09:00:00Z'));
        const byLogin = (await s.getUserByLogin('alice'))!;
        expect(byLogin.id).toBe('u-1');
        expect(byLogin.disabledAt).toEqual(off);
        expect(await s.getUserById('nope')).toBeNull();
        expect(await s.getUserByLogin('nope')).toBeNull();
      });

      it('rejects a duplicate login (UNIQUE)', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice' }));
        await expect(s.createUser(makeUser({ id: 'u-2', login: 'alice' }))).rejects.toThrow();
        expect((await s.listUsers()).map((u) => u.id)).toEqual(['u-1']);
      });

      it('listUsers orders by id ASC and paginates', async () => {
        await s.createUser(makeUser({ id: 'u-c', login: 'carol' }));
        await s.createUser(makeUser({ id: 'u-a', login: 'alice' }));
        await s.createUser(makeUser({ id: 'u-b', login: 'bob' }));
        expect((await s.listUsers()).map((u) => u.id)).toEqual(['u-a', 'u-b', 'u-c']);
        expect((await s.listUsers({ limit: 1, offset: 1 })).map((u) => u.id)).toEqual(['u-b']);
      });

      it('updateUser replaces the record; unknown id is a no-op', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice' }));
        const later = new Date('2026-08-16T12:00:00Z');
        await s.updateUser({
          ...makeUser({ id: 'u-1', login: 'alice' }),
          role: 'viewer',
          disabledAt: later,
          lastLoginAt: later,
        });
        const row = (await s.getUserById('u-1'))!;
        expect(row.role).toBe('viewer');
        expect(row.disabledAt).toEqual(later);
        expect(row.lastLoginAt).toEqual(later);
        await expect(s.updateUser(makeUser({ id: 'nope', login: 'nobody' }))).resolves.toBeUndefined();
        expect(await s.getUserById('nope')).toBeNull();
      });
    });

    describe('api keys (access)', () => {
      it('createApiKey → getApiKeyByHash returns the key plus the owner-disabled join flag', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice' }));
        const key = makeApiKey({ id: 'k-1', keyHash: '1'.repeat(64), subjectUserId: 'u-1' });
        await s.createApiKey(key);
        const hit = (await s.getApiKeyByHash(key.keyHash))!;
        expect(hit.key).toEqual(key);
        expect(hit.subjectDisabledAt).toBe(false);
        expect(await s.getApiKeyByHash('f'.repeat(64))).toBeNull();
        const owner = (await s.getUserById('u-1'))!;
        await s.updateUser({ ...owner, disabledAt: new Date('2026-08-17T00:00:00Z') });
        expect((await s.getApiKeyByHash(key.keyHash))!.subjectDisabledAt).toBe(true);
      });

      it('a service key (subjectUserId null) never reports a disabled owner', async () => {
        await s.createApiKey(makeApiKey({ id: 'k-s', keyHash: '2'.repeat(64), subjectUserId: null }));
        const hit = (await s.getApiKeyByHash('2'.repeat(64)))!;
        expect(hit.subjectDisabledAt).toBe(false);
      });

      it('rejects a duplicate keyHash (UNIQUE)', async () => {
        await s.createApiKey(makeApiKey({ id: 'k-1', keyHash: '3'.repeat(64) }));
        await expect(s.createApiKey(makeApiKey({ id: 'k-2', keyHash: '3'.repeat(64) }))).rejects.toThrow();
        expect((await s.listApiKeys()).map((k) => k.id)).toEqual(['k-1']);
      });

      it('enforces scope=trigger ⇔ non-empty taskName (invariant)', async () => {
        await expect(s.createApiKey(makeApiKey({ id: 'k-a', scope: 'trigger', taskName: null }))).rejects.toThrow();
        await expect(s.createApiKey(makeApiKey({ id: 'k-b', scope: 'trigger', taskName: '   ' }))).rejects.toThrow();
        await expect(s.createApiKey(makeApiKey({ id: 'k-c', scope: 'admin', taskName: 'task-a' }))).rejects.toThrow();
        await expect(s.createApiKey(makeApiKey({ id: 'k-d', scope: 'admin', taskName: null }))).resolves.toBeUndefined();
        await expect(
          s.createApiKey(makeApiKey({ id: 'k-e', keyHash: '4'.repeat(64), scope: 'trigger', taskName: 'task-a' })),
        ).resolves.toBeUndefined();
      });

      it('listApiKeys orders by id ASC, filters by scope/taskName/subjectUserId, paginates', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice' }));
        await s.createApiKey(makeApiKey({ id: 'k-c', keyHash: 'c'.repeat(64), scope: 'viewer', subjectUserId: 'u-1' }));
        await s.createApiKey(makeApiKey({ id: 'k-a', keyHash: 'a'.repeat(64), scope: 'admin' }));
        await s.createApiKey(
          makeApiKey({ id: 'k-b', keyHash: 'b'.repeat(64), scope: 'trigger', taskName: 'task-a' }),
        );
        expect((await s.listApiKeys()).map((k) => k.id)).toEqual(['k-a', 'k-b', 'k-c']);
        expect((await s.listApiKeys({ scope: 'trigger' })).map((k) => k.id)).toEqual(['k-b']);
        expect((await s.listApiKeys({ taskName: 'task-a' })).map((k) => k.id)).toEqual(['k-b']);
        expect((await s.listApiKeys({ subjectUserId: 'u-1' })).map((k) => k.id)).toEqual(['k-c']);
        expect((await s.listApiKeys({ limit: 1, offset: 1 })).map((k) => k.id)).toEqual(['k-b']);
      });

      it('revokeApiKey sets revokedAt once; unknown id is a no-op', async () => {
        await s.createApiKey(makeApiKey());
        const at = new Date('2026-08-16T12:00:00Z');
        await s.revokeApiKey('k-1', at);
        expect((await s.getApiKeyByHash('1'.repeat(64)))!.key.revokedAt).toEqual(at);
        await s.revokeApiKey('k-1', new Date('2026-08-18T00:00:00Z'));
        expect((await s.getApiKeyByHash('1'.repeat(64)))!.key.revokedAt).toEqual(at);
        await expect(s.revokeApiKey('nope', at)).resolves.toBeUndefined();
      });

      it('touchApiKey updates lastUsedAt only; unknown id is a no-op', async () => {
        await s.createApiKey(makeApiKey());
        const at = new Date('2026-08-16T12:30:00Z');
        await s.touchApiKey('k-1', at);
        const row = (await s.getApiKeyByHash('1'.repeat(64)))!.key;
        expect(row.lastUsedAt).toEqual(at);
        expect(row.revokedAt).toBeNull();
        expect(row.label).toBe('ci');
        await expect(s.touchApiKey('nope', at)).resolves.toBeUndefined();
      });

      it('createTriggerToken retry converges for the same token; a divergent taskName conflicts', async () => {
        const tok = makeTriggerToken({ id: 'tok-1', tokenHash: '7'.repeat(64), taskName: 'task-a' });
        await s.createTriggerToken(tok);
        await expect(s.createTriggerToken(tok)).resolves.toBeUndefined();
        await expect(s.createTriggerToken({ ...tok, taskName: 'task-b' })).rejects.toThrow();
        expect((await s.getApiKeyByHash('7'.repeat(64)))!.key.taskName).toBe('task-a');
      });

      it('legacy TriggerToken aliases map onto api_keys scope=trigger', async () => {
        const tok = makeTriggerToken({ id: 'tok-1', tokenHash: '5'.repeat(64), taskName: 'task-a', label: 'ci' });
        await s.createTriggerToken(tok);
        expect(await s.getTriggerTokenByHash(tok.tokenHash)).toEqual(tok);
        const stored = (await s.getApiKeyByHash(tok.tokenHash))!;
        expect(stored.key.scope).toBe('trigger');
        expect(stored.key.taskName).toBe('task-a');
        expect(stored.key.label).toBe('ci');
        expect((await s.listTriggerTokens()).map((t) => t.id)).toEqual(['tok-1']);
        // role-scoped keys stay invisible to the legacy trigger alias
        await s.createApiKey(makeApiKey({ id: 'k-admin', keyHash: '6'.repeat(64), scope: 'admin' }));
        expect(await s.getTriggerTokenByHash('6'.repeat(64))).toBeNull();
        expect((await s.listTriggerTokens()).map((t) => t.id)).toEqual(['tok-1']);
        // alias revoke/touch land in api_keys
        const at = new Date('2026-08-16T12:30:00Z');
        await s.revokeTriggerToken('tok-1', at);
        await s.touchTriggerToken('tok-1', at);
        const after = (await s.getApiKeyByHash(tok.tokenHash))!.key;
        expect(after.revokedAt).toEqual(at);
        expect(after.lastUsedAt).toEqual(at);
      });
    });

    describe('sessions (access)', () => {
      it('createSession → getSessionByHash returns session joined with login/role/subjectDisabledAt', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice', role: 'operator' }));
        await s.createSession(makeSession({ id: 'ses-1', userId: 'u-1', tokenHash: '7'.repeat(64) }));
        const hit = (await s.getSessionByHash('7'.repeat(64)))!;
        expect(hit.session.id).toBe('ses-1');
        expect(hit.login).toBe('alice');
        expect(hit.role).toBe('operator');
        expect(hit.subjectDisabledAt).toBe(false);
        expect(await s.getSessionByHash('8'.repeat(64))).toBeNull();
        const user = (await s.getUserById('u-1'))!;
        await s.updateUser({ ...user, role: 'admin', disabledAt: new Date('2026-08-17T00:00:00Z') });
        const after = (await s.getSessionByHash('7'.repeat(64)))!;
        expect(after.role).toBe('admin');
        expect(after.subjectDisabledAt).toBe(true);
      });

      it('rejects a duplicate tokenHash (UNIQUE)', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice' }));
        await s.createSession(makeSession({ id: 's-1', tokenHash: '9'.repeat(64) }));
        await expect(s.createSession(makeSession({ id: 's-2', tokenHash: '9'.repeat(64) }))).rejects.toThrow();
        expect((await s.listSessions()).map((x) => x.id)).toEqual(['s-1']);
      });

      it('listSessions orders by id ASC, filters by userId, paginates', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice' }));
        await s.createUser(makeUser({ id: 'u-2', login: 'bob' }));
        await s.createSession(makeSession({ id: 's-c', userId: 'u-1', tokenHash: 'c'.repeat(64) }));
        await s.createSession(makeSession({ id: 's-a', userId: 'u-1', tokenHash: 'a'.repeat(64) }));
        await s.createSession(makeSession({ id: 's-b', userId: 'u-2', tokenHash: 'b'.repeat(64) }));
        expect((await s.listSessions()).map((x) => x.id)).toEqual(['s-a', 's-b', 's-c']);
        expect((await s.listSessions({ userId: 'u-1' })).map((x) => x.id)).toEqual(['s-a', 's-c']);
        expect((await s.listSessions({ limit: 1, offset: 1 })).map((x) => x.id)).toEqual(['s-b']);
      });

      it('touchSession updates lastSeenAt only; unknown id is a no-op', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice' }));
        await s.createSession(makeSession());
        const at = new Date('2026-08-16T12:30:00Z');
        await s.touchSession('ses-1', at);
        const row = (await s.getSessionByHash('d'.repeat(64)))!.session;
        expect(row.lastSeenAt).toEqual(at);
        expect(row.revokedAt).toBeNull();
        await expect(s.touchSession('nope', at)).resolves.toBeUndefined();
      });

      it('revokeSession sets revokedAt once; unknown id is a no-op', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice' }));
        await s.createSession(makeSession());
        const at = new Date('2026-08-16T12:00:00Z');
        await s.revokeSession('ses-1', at);
        expect((await s.getSessionByHash('d'.repeat(64)))!.session.revokedAt).toEqual(at);
        await s.revokeSession('ses-1', new Date('2026-08-18T00:00:00Z'));
        expect((await s.getSessionByHash('d'.repeat(64)))!.session.revokedAt).toEqual(at);
        await expect(s.revokeSession('nope', at)).resolves.toBeUndefined();
      });

      it('revokeUserSessions revokes only that user’s live sessions, returns count, idempotent', async () => {
        await s.createUser(makeUser({ id: 'u-1', login: 'alice' }));
        await s.createUser(makeUser({ id: 'u-2', login: 'bob' }));
        await s.createSession(makeSession({ id: 's1', userId: 'u-1', tokenHash: '1'.repeat(64) }));
        await s.createSession(makeSession({ id: 's2', userId: 'u-1', tokenHash: '2'.repeat(64) }));
        await s.createSession(makeSession({ id: 's3', userId: 'u-2', tokenHash: '3'.repeat(64) }));
        const at = new Date('2026-08-16T13:00:00Z');
        expect(await s.revokeUserSessions('u-1', at)).toBe(2);
        expect((await s.listSessions({ userId: 'u-1' })).every((x) => x.revokedAt?.getTime() === at.getTime())).toBe(
          true,
        );
        expect((await s.listSessions({ userId: 'u-2' }))[0]!.revokedAt).toBeNull();
        expect(await s.revokeUserSessions('u-1', new Date('2026-08-16T14:00:00Z'))).toBe(0);
      });
    });

    // --- sources + source task drift (task:5788) ---
    describe('sources', () => {
      const source = (overrides: Partial<SourceRecord> = {}): SourceRecord => ({
        id: 'src1',
        type: 'http',
        state: 'ok',
        lastError: null,
        data: { url: 'https://manifest.example/v1.json', ceiling: { degradedAfter: 3 } },
        createdAt: new Date('2026-08-16T12:00:00Z'),
        updatedAt: new Date('2026-08-16T12:00:00Z'),
        ...overrides,
      });

      it('getSource returns null when absent; putSource round-trips fields and listSources is ordered by id', async () => {
        expect(await s.getSource('missing')).toBeNull();
        await s.putSource(source({ id: 'b', type: 'docker', state: 'degraded', lastError: 'boom' }));
        await s.putSource(source({ id: 'a' }));
        const row = (await s.getSource('b'))!;
        expect(row.id).toBe('b');
        expect(row.type).toBe('docker');
        expect(row.state).toBe('degraded');
        expect(row.lastError).toBe('boom');
        expect(row.data).toEqual({ url: 'https://manifest.example/v1.json', ceiling: { degradedAfter: 3 } });
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(row.updatedAt).toBeInstanceOf(Date);
        expect((await s.listSources()).map((r) => r.id)).toEqual(['a', 'b']);
      });

      it('putSource upserts by id, keeps createdAt, updates state/lastError/data', async () => {
        await s.putSource(source());
        const later = new Date('2026-08-16T12:10:00Z');
        await s.putSource(source({ state: 'invalid', lastError: 'bad field', data: { n: 2 }, updatedAt: later }));
        const row = (await s.getSource('src1'))!;
        expect(row.state).toBe('invalid');
        expect(row.lastError).toBe('bad field');
        expect(row.data).toEqual({ n: 2 });
        expect(row.createdAt).toEqual(new Date('2026-08-16T12:00:00Z'));
        expect(row.updatedAt).toEqual(later);
        expect(await s.listSources()).toHaveLength(1);
      });

      it('deleteSource removes the row and is idempotent for an unknown id', async () => {
        await s.putSource(source());
        await s.deleteSource('src1');
        expect(await s.getSource('src1')).toBeNull();
        await expect(s.deleteSource('src1')).resolves.toBeUndefined();
      });
    });

    describe('source task drift', () => {
      const drift = (overrides: Partial<SourceTaskDriftRecord> = {}): SourceTaskDriftRecord => ({
        sourceId: 'src1',
        taskName: 'src1:t1',
        digest: 'd1',
        rejectedBy: 'operator',
        rejectedAt: new Date('2026-08-16T12:00:00Z'),
        ...overrides,
      });

      it('putSourceTaskDrift upserts by (sourceId, taskName, digest) and list filters by source', async () => {
        await s.putSourceTaskDrift(drift());
        await s.putSourceTaskDrift(drift()); // idempotent re-put
        await s.putSourceTaskDrift(drift({ taskName: 'src1:t2', digest: 'd2', rejectedBy: null }));
        await s.putSourceTaskDrift(drift({ sourceId: 'src2', taskName: 'src2:t1' }));
        const all = await s.listSourceTaskDrift();
        expect(all).toHaveLength(3);
        expect(all.map((r) => r.sourceId)).toEqual(['src1', 'src1', 'src2']);
        const one = await s.listSourceTaskDrift('src1');
        expect(one.map((r) => r.taskName)).toEqual(['src1:t1', 'src1:t2']);
        expect(one[0]!.rejectedAt).toEqual(new Date('2026-08-16T12:00:00Z'));
        expect(one[1]!.rejectedBy).toBeNull();
        // re-put with a new actor/timestamp updates in place (no duplicate row)
        const later = new Date('2026-08-16T13:00:00Z');
        await s.putSourceTaskDrift(drift({ rejectedBy: 'admin', rejectedAt: later }));
        expect(await s.listSourceTaskDrift('src1')).toHaveLength(2);
        expect((await s.listSourceTaskDrift('src1'))[0]!.rejectedBy).toBe('admin');
      });

      it('deleteSourceTaskDrift removes one row and is idempotent when absent', async () => {
        await s.putSourceTaskDrift(drift());
        await s.deleteSourceTaskDrift('src1', 'src1:t1', 'd1');
        expect(await s.listSourceTaskDrift()).toEqual([]);
        await expect(s.deleteSourceTaskDrift('src1', 'src1:t1', 'd1')).resolves.toBeUndefined();
      });
    });

    describe('source push tokens (task:5791)', () => {
      const tok = (over: Partial<SourceTokenRecord> = {}): SourceTokenRecord => ({
        id: 'tok-1',
        sourceId: 'src1',
        label: 'ci',
        tokenHash: 'a'.repeat(64),
        createdAt: new Date('2026-08-16T12:00:00Z'),
        revokedAt: null,
        ...over,
      });

      it('putSourceToken → getSourceTokenByHash / listSourceTokens round-trip', async () => {
        await s.putSourceToken(tok());
        await s.putSourceToken(tok({ id: 'tok-2', sourceId: 'src2', tokenHash: 'b'.repeat(64), label: 'ops' }));
        const hit = (await s.getSourceTokenByHash('a'.repeat(64)))!;
        expect(hit).toMatchObject({ id: 'tok-1', sourceId: 'src1', label: 'ci', revokedAt: null });
        expect(hit.createdAt).toEqual(new Date('2026-08-16T12:00:00Z'));
        expect(await s.getSourceTokenByHash('c'.repeat(64))).toBeNull();
        expect((await s.listSourceTokens()).map((t) => t.id)).toEqual(['tok-1', 'tok-2']);
        expect((await s.listSourceTokens('src1')).map((t) => t.id)).toEqual(['tok-1']);
      });

      it('revokeSourceToken sets revokedAt once and is idempotent', async () => {
        await s.putSourceToken(tok());
        const at = new Date('2026-08-17T00:00:00Z');
        await s.revokeSourceToken('tok-1', at);
        expect((await s.listSourceTokens('src1'))[0]!.revokedAt).toEqual(at);
        await s.revokeSourceToken('tok-1', new Date('2026-08-18T00:00:00Z'));
        expect((await s.listSourceTokens('src1'))[0]!.revokedAt).toEqual(at);
        await expect(s.revokeSourceToken('nope')).resolves.toBeUndefined();
      });
    });
  });
}

/**
 * Outbound-webhooks contract (intent:90, requirements:265, brainstorm:303 §23 C2/C17).
 * Kept as its own entry point so an adapter wires it next to `storageContractTests`
 * once its outbound layer exists (memory now; sqlite/mysql/postgres/mongo in 6066-6069).
 */
export function outboundStorageContractTests(api: ContractTestApi, name: string, make: () => Storage): void {
  const { describe, it, expect, beforeEach } = api;
  describe(`outbound storage contract — ${name}`, () => {
    let s: Storage;
    beforeEach(() => {
      s = make();
    });

    const T0 = new Date('2026-08-16T09:00:00Z');

    const makeRun = (id: string, overrides: Partial<RunRecord> = {}): RunRecord => ({
      id,
      taskName: 'task-a',
      runner: 'http',
      startedAt: new Date('2026-08-16T09:00:00Z'),
      finishedAt: null,
      status: 'running',
      data: null,
      result: null,
      error: null,
      progress: null,
      log: null,
      artifacts: null,
      workerRef: null,
      attempt: 1,
      trigger: 'schedule',
      triggeredBy: null,
      scheduleId: null,
      temporary: false,
      retryOf: null,
      ...overrides,
    });

    describe('outbound subscriptions', () => {
      it('upsertOutboundSubscription round-trips every field verbatim and reports created', async () => {
        const full = makeOutboundSubscription({
          id: 'sub-full',
          previousSecret: 'whsec_old',
          previousSecretExpiresAt: new Date('2026-08-17T09:00:00Z'),
          types: ['run.failed', 'schedule.missed'],
          taskNames: ['task-a', 'task-*'],
          externalIds: ['tenant-1'],
          headers: { 'X-Custom': 'yes' },
          allowPrivate: true,
          timeoutMs: 5000,
          paused: true,
          disabled: true,
          disabledBy: 'operator',
          disabledAt: new Date('2026-08-16T09:30:00Z'),
          lastDeliveredAt: new Date('2026-08-16T09:15:00Z'),
          preset: 'alerts',
          presetConfig: { on: ['failed'], onStreak: 2 },
          fileManaged: true,
          dedupKey: 'root-alerts',
          updatedAt: new Date('2026-08-16T09:45:00Z'),
        });
        expect(await s.upsertOutboundSubscription(full)).toEqual({ created: true });
        expect(await s.getOutboundSubscription('sub-full')).toEqual(full);

        const changed = { ...full, url: 'https://hooks.example.test/other', types: ['run.succeeded'] };
        expect(await s.upsertOutboundSubscription(changed)).toEqual({ created: false });
        expect(await s.getOutboundSubscription('sub-full')).toEqual(changed);
        expect(await s.listOutboundSubscriptions()).toHaveLength(1);
      });

      it('get returns null for a missing id; list is ordered by id; delete reports presence', async () => {
        expect(await s.getOutboundSubscription('nope')).toBeNull();
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-b' }));
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-a' }));
        expect((await s.listOutboundSubscriptions()).map((x) => x.id)).toEqual(['sub-a', 'sub-b']);
        expect(await s.deleteOutboundSubscription('sub-a')).toBe(true);
        expect(await s.deleteOutboundSubscription('sub-a')).toBe(false);
        expect(await s.getOutboundSubscription('sub-a')).toBeNull();
        expect((await s.listOutboundSubscriptions()).map((x) => x.id)).toEqual(['sub-b']);
      });

      it('updateOutboundSubscription is CAS: undefined skips, null demands null, mismatch returns false', async () => {
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-cas', disabled: false, disabledBy: null }));
        const at = new Date('2026-08-16T10:00:00Z');

        // expect.disabledBy null matches only a genuinely-null column
        expect(
          await s.updateOutboundSubscription('sub-cas', {
            expect: { disabled: false, disabledBy: null, secret: makeOutboundSubscription().secret },
            patch: { disabled: true, disabledBy: 'auto', disabledAt: at, updatedAt: at },
          }),
        ).toBe(true);
        const stored = (await s.getOutboundSubscription('sub-cas'))!;
        expect(stored.disabled).toBe(true);
        expect(stored.disabledBy).toBe('auto');
        expect(stored.disabledAt).toEqual(at);

        // the same expect no longer matches (disabled is true, disabledBy is 'auto')
        expect(
          await s.updateOutboundSubscription('sub-cas', {
            expect: { disabled: false },
            patch: { disabled: false },
          }),
        ).toBe(false);
        expect(
          await s.updateOutboundSubscription('sub-cas', {
            expect: { disabledBy: null },
            patch: { disabledBy: null },
          }),
        ).toBe(false);
        // undefined = unchecked
        expect(
          await s.updateOutboundSubscription('sub-cas', {
            expect: { disabledBy: 'auto' },
            patch: { disabled: false, disabledBy: null, disabledAt: null, enabledAt: at },
          }),
        ).toBe(true);
        expect((await s.getOutboundSubscription('sub-cas'))!.enabledAt).toEqual(at);
        // unknown id → false
        expect(await s.updateOutboundSubscription('missing', { patch: { paused: true } })).toBe(false);
      });

      it('rotateOutboundSecret is CAS on the current secret: one of two racing rotations wins', async () => {
        const base = makeOutboundSubscription({ id: 'sub-rot', secret: 'whsec_old' });
        await s.upsertOutboundSubscription(base);
        const expires = new Date('2026-08-17T10:00:00Z');
        const at = new Date('2026-08-16T10:00:00Z');
        const [a, b] = await Promise.all([
          s.rotateOutboundSecret('sub-rot', {
            expectSecret: 'whsec_old',
            newSecret: 'whsec_new_a',
            previousSecret: 'whsec_old',
            previousSecretExpiresAt: expires,
            updatedAt: at,
          }),
          s.rotateOutboundSecret('sub-rot', {
            expectSecret: 'whsec_old',
            newSecret: 'whsec_new_b',
            previousSecret: 'whsec_old',
            previousSecretExpiresAt: expires,
            updatedAt: at,
          }),
        ]);
        expect([a, b].filter(Boolean)).toHaveLength(1);
        const stored = (await s.getOutboundSubscription('sub-rot'))!;
        expect(['whsec_new_a', 'whsec_new_b']).toContain(stored.secret);
        expect(stored.previousSecret).toBe('whsec_old');
        expect(stored.previousSecretExpiresAt).toEqual(expires);
        expect(stored.updatedAt).toEqual(at);
        // stale expectSecret no longer matches
        expect(
          await s.rotateOutboundSecret('sub-rot', {
            expectSecret: 'whsec_old',
            newSecret: 'whsec_new_c',
            previousSecret: 'whsec_old',
            previousSecretExpiresAt: expires,
            updatedAt: at,
          }),
        ).toBe(false);
      });
    });

    describe('outbound events', () => {
      it('appendOutboundEvent is create-if-absent by id and keeps the first payload', async () => {
        const ev = makeOutboundEvent({ id: 'evt_dup' });
        expect(await s.appendOutboundEvent(ev)).toEqual({ created: true });
        expect(await s.appendOutboundEvent({ ...ev, payload: { other: true }, fanoutDone: true })).toEqual({
          created: false,
        });
        expect(await s.getOutboundEvent('evt_dup')).toEqual(ev);
        expect(await s.getOutboundEvent('missing')).toBeNull();
      });

      it('updateOutboundEvent is CAS on fanoutDone/fanoutAttempts', async () => {
        await s.appendOutboundEvent(makeOutboundEvent({ id: 'evt-cas' }));
        expect(
          await s.updateOutboundEvent('evt-cas', { expect: { fanoutDone: false }, patch: { fanoutAttempts: 3 } }),
        ).toBe(true);
        expect((await s.getOutboundEvent('evt-cas'))!.fanoutAttempts).toBe(3);
        expect(
          await s.updateOutboundEvent('evt-cas', {
            expect: { fanoutDone: false, fanoutAttempts: 3 },
            patch: { fanoutDone: true },
          }),
        ).toBe(true);
        expect((await s.getOutboundEvent('evt-cas'))!.fanoutDone).toBe(true);
        // fanoutDone is now true — the false expectation loses
        expect(
          await s.updateOutboundEvent('evt-cas', { expect: { fanoutDone: false }, patch: { fanoutAttempts: 9 } }),
        ).toBe(false);
        expect(
          await s.updateOutboundEvent('evt-cas', { expect: { fanoutAttempts: 2 }, patch: { fanoutAttempts: 9 } }),
        ).toBe(false);
        expect((await s.getOutboundEvent('evt-cas'))!.fanoutAttempts).toBe(3);
        expect(await s.updateOutboundEvent('missing', { expect: {}, patch: { fanoutDone: true } })).toBe(false);
      });

      it('listOutboundEvents filters by type/taskName/scheduleId and since >= / until <', async () => {
        const at = (h: number) => new Date(`2026-08-16T${String(h).padStart(2, '0')}:00:00Z`);
        await s.appendOutboundEvent(makeOutboundEvent({ id: 'e1', type: 'run.failed', taskName: 'task-a', scheduleId: 's1', occurredAt: at(8) }));
        await s.appendOutboundEvent(makeOutboundEvent({ id: 'e2', type: 'run.failed', taskName: 'task-b', scheduleId: 's2', occurredAt: at(9) }));
        await s.appendOutboundEvent(makeOutboundEvent({ id: 'e3', type: 'run.succeeded', taskName: 'task-a', scheduleId: 's1', occurredAt: at(10) }));
        await s.appendOutboundEvent(makeOutboundEvent({ id: 'e4', type: 'run.failed', taskName: 'task-a', scheduleId: 's3', occurredAt: at(11) }));

        const all = await s.listOutboundEvents();
        expect(all.items.map((e) => e.id)).toEqual(['e4', 'e3', 'e2', 'e1']);
        expect(all.nextCursor).toBeNull();
        expect((await s.listOutboundEvents({ type: 'run.failed' })).items.map((e) => e.id)).toEqual(['e4', 'e2', 'e1']);
        expect((await s.listOutboundEvents({ type: 'RUN.FAILED' })).items).toEqual([]);
        expect((await s.listOutboundEvents({ taskName: 'task-a' })).items.map((e) => e.id)).toEqual(['e4', 'e3', 'e1']);
        expect((await s.listOutboundEvents({ scheduleId: 's1' })).items.map((e) => e.id)).toEqual(['e3', 'e1']);
        // since inclusive, until exclusive
        expect((await s.listOutboundEvents({ since: at(9), until: at(11) })).items.map((e) => e.id)).toEqual(['e3', 'e2']);
        expect(
          (await s.listOutboundEvents({ type: 'run.failed', taskName: 'task-a', scheduleId: 's1' })).items.map((e) => e.id),
        ).toEqual(['e1']);
      });

      it('listOutboundEvents keyset cursor walks equal timestamps without skips or duplicates and clamps limit', async () => {
        const same = new Date('2026-08-16T09:00:00Z');
        for (const id of ['evt_a', 'evt_b', 'evt_c', 'evt_d', 'evt_e']) {
          await s.appendOutboundEvent(makeOutboundEvent({ id, occurredAt: same, createdAt: same }));
        }
        const seen: string[] = [];
        let cursor: string | undefined;
        for (let guard = 0; guard < 10; guard++) {
          const page = await s.listOutboundEvents({ limit: 2, ...(cursor === undefined ? {} : { cursor }) });
          seen.push(...page.items.map((e) => e.id));
          if (page.nextCursor === null) break;
          cursor = page.nextCursor;
        }
        expect(seen).toEqual(['evt_e', 'evt_d', 'evt_c', 'evt_b', 'evt_a']);
        expect(new Set(seen).size).toBe(5);
        // limit clamp: 0 → 1, 500 → 200
        expect((await s.listOutboundEvents({ limit: 0 })).items).toHaveLength(1);
        expect((await s.listOutboundEvents({ limit: 500 })).items).toHaveLength(5);
        // cursor composes with filters: page 2 of a type-filtered list stays inside the filter
        await s.appendOutboundEvent(makeOutboundEvent({ id: 'evt_other_type', type: 'run.started', occurredAt: same }));
        const firstPage = await s.listOutboundEvents({ type: 'run.failed', limit: 2 });
        expect(firstPage.items.map((e) => e.id)).toEqual(['evt_e', 'evt_d']);
        const secondPage = await s.listOutboundEvents({
          type: 'run.failed',
          limit: 2,
          ...(firstPage.nextCursor === null ? {} : { cursor: firstPage.nextCursor }),
        });
        expect(secondPage.items.map((e) => e.id)).toEqual(['evt_c', 'evt_b']);
      });
    });

    describe('list limits (default 50, clamp 1..200)', () => {
      it('listOutboundEvents defaults to 50 and clamps an oversized limit to 200', async () => {
        const t = (i: number) => new Date(Date.UTC(2026, 7, 16, 9, 0, 0) + i * 1000);
        for (let i = 0; i < 205; i++) {
          await s.appendOutboundEvent(
            makeOutboundEvent({ id: `evt_l${String(i).padStart(3, '0')}`, occurredAt: t(i), createdAt: t(i) }),
          );
        }
        const def = await s.listOutboundEvents();
        expect(def.items).toHaveLength(50);
        expect(def.items[0]!.id).toBe('evt_l204');
        expect(def.nextCursor).not.toBeNull();
        const capped = await s.listOutboundEvents({ limit: 500 });
        expect(capped.items).toHaveLength(200);
        expect(capped.items[0]!.id).toBe('evt_l204');
        expect(capped.items[199]!.id).toBe('evt_l005');
        expect(capped.nextCursor).not.toBeNull();
      }, 120_000);

      it('listOutboundDeliveries defaults to 50 and clamps an oversized limit to 200', async () => {
        const t = (i: number) => new Date(Date.UTC(2026, 7, 16, 9, 0, 0) + i * 1000);
        for (let i = 0; i < 205; i++) {
          await s.createOutboundDelivery(
            makeOutboundDelivery({
              id: `dlv_l${String(i).padStart(3, '0')}`,
              eventId: `evt_l${i}`,
              subscriptionId: 'sub-1',
              createdAt: t(i),
            }),
          );
        }
        const def = await s.listOutboundDeliveries();
        expect(def.items).toHaveLength(50);
        expect(def.items[0]!.id).toBe('dlv_l204');
        expect(def.nextCursor).not.toBeNull();
        const capped = await s.listOutboundDeliveries({ limit: 999 });
        expect(capped.items).toHaveLength(200);
        expect(capped.items[0]!.id).toBe('dlv_l204');
        expect(capped.items[199]!.id).toBe('dlv_l005');
      }, 120_000);
    });

    describe('outbound deliveries', () => {
      it('createOutboundDelivery is create-if-absent on UNIQUE(event_id, subscription_id)', async () => {
        const d = makeOutboundDelivery({ id: 'dlv_u1', eventId: 'evt_u', subscriptionId: 'sub_u' });
        expect(await s.createOutboundDelivery(d)).toEqual({ created: true });
        expect(await s.createOutboundDelivery({ ...d, id: 'dlv_u2', status: 'dead' })).toEqual({ created: false });
        expect(await s.getOutboundDelivery('dlv_u1')).toEqual(d);
        expect(await s.getOutboundDelivery('dlv_u2')).toBeNull();
        // same event, another subscription → allowed
        expect(await s.createOutboundDelivery({ ...d, id: 'dlv_u3', subscriptionId: 'sub_other' })).toEqual({ created: true });
        // same subscription, another event → allowed
        expect(await s.createOutboundDelivery({ ...d, id: 'dlv_u4', eventId: 'evt_other' })).toEqual({ created: true });
        expect(await s.getOutboundDelivery('missing')).toBeNull();
      });

      it('updateOutboundDelivery is CAS on status and leaseToken (undefined skips, null demands null)', async () => {
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'dlv-cas', status: 'pending', leaseToken: null }));
        const at = new Date('2026-08-16T10:00:00Z');
        const log = [
          { n: 1, at, statusCode: 500, durationMs: 42, error: 'http-500', responseBody: 'oops' },
        ];
        expect(
          await s.updateOutboundDelivery('dlv-cas', {
            expect: { status: 'pending', leaseToken: null },
            patch: {
              status: 'inflight',
              attempts: 1,
              leaseToken: 'lease-1',
              leaseUntil: at,
              attemptLog: log,
              attemptLogSeq: 1,
              nextAttemptAt: at,
            },
          }),
        ).toBe(true);
        const stored = (await s.getOutboundDelivery('dlv-cas'))!;
        expect(stored.status).toBe('inflight');
        expect(stored.attempts).toBe(1);
        expect(stored.leaseToken).toBe('lease-1');
        expect(stored.attemptLog).toEqual(log);
        // wrong status / wrong lease / non-null expectation against null
        expect(
          await s.updateOutboundDelivery('dlv-cas', { expect: { status: 'pending' }, patch: { status: 'dead' } }),
        ).toBe(false);
        expect(
          await s.updateOutboundDelivery('dlv-cas', {
            expect: { status: 'inflight', leaseToken: 'lease-other' },
            patch: { status: 'dead' },
          }),
        ).toBe(false);
        expect(
          await s.updateOutboundDelivery('dlv-cas', {
            expect: { status: 'inflight', leaseToken: null },
            patch: { status: 'dead' },
          }),
        ).toBe(false);
        // matching leaseToken + richer terminal patch
        expect(
          await s.updateOutboundDelivery('dlv-cas', {
            expect: { status: 'inflight', leaseToken: 'lease-1' },
            patch: {
              status: 'delivered',
              reason: null,
              leaseToken: null,
              leaseUntil: null,
              lastStatusCode: 200,
              lastError: null,
              finishedAt: at,
              resubmittedAt: null,
              resubmitCount: 0,
            },
          }),
        ).toBe(true);
        const done = (await s.getOutboundDelivery('dlv-cas'))!;
        expect(done.status).toBe('delivered');
        expect(done.leaseToken).toBeNull();
        expect(done.lastStatusCode).toBe(200);
        expect(done.finishedAt).toEqual(at);
        expect(done.attemptLog).toEqual(log);
        expect(await s.updateOutboundDelivery('missing', { expect: {}, patch: { status: 'dead' } })).toBe(false);
      });

      it('listOutboundDeliveries filters and supports eventType exact match plus combination filters', async () => {
        await s.appendOutboundEvent(makeOutboundEvent({ id: 'evt-f', type: 'run.failed' }));
        await s.appendOutboundEvent(makeOutboundEvent({ id: 'evt-s', type: 'run.succeeded' }));
        const at = (m: number) => new Date(`2026-08-16T09:${String(m).padStart(2, '0')}:00Z`);
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'd1', eventId: 'evt-f', subscriptionId: 'sub-1', status: 'pending', createdAt: at(1) }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'd2', eventId: 'evt-s', subscriptionId: 'sub-1', status: 'dead', createdAt: at(2) }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'd3', eventId: 'evt-f', subscriptionId: 'sub-2', status: 'pending', createdAt: at(3) }));

        expect((await s.listOutboundDeliveries()).items.map((d) => d.id)).toEqual(['d3', 'd2', 'd1']);
        expect((await s.listOutboundDeliveries({ subscriptionId: 'sub-1' })).items.map((d) => d.id)).toEqual(['d2', 'd1']);
        expect((await s.listOutboundDeliveries({ status: 'pending' })).items.map((d) => d.id)).toEqual(['d3', 'd1']);
        expect((await s.listOutboundDeliveries({ eventId: 'evt-f' })).items.map((d) => d.id)).toEqual(['d3', 'd1']);
        expect((await s.listOutboundDeliveries({ eventType: 'run.failed' })).items.map((d) => d.id)).toEqual(['d3', 'd1']);
        expect((await s.listOutboundDeliveries({ eventType: 'RUN.FAILED' })).items).toEqual([]);
        expect(
          (await s.listOutboundDeliveries({ subscriptionId: 'sub-1', status: 'pending', eventType: 'run.failed' })).items.map(
            (d) => d.id,
          ),
        ).toEqual(['d1']);
      });

      it('listOutboundDeliveries keyset cursor walks equal timestamps without skips or duplicates and clamps limit', async () => {
        const same = new Date('2026-08-16T09:00:00Z');
        for (const [i, id] of ['dlv_a', 'dlv_b', 'dlv_c', 'dlv_d', 'dlv_e'].entries()) {
          await s.createOutboundDelivery(
            makeOutboundDelivery({ id, eventId: `evt_${i}`, subscriptionId: 'sub-1', createdAt: same }),
          );
        }
        const seen: string[] = [];
        let cursor: string | undefined;
        for (let guard = 0; guard < 10; guard++) {
          const page = await s.listOutboundDeliveries({ limit: 2, ...(cursor === undefined ? {} : { cursor }) });
          seen.push(...page.items.map((d) => d.id));
          if (page.nextCursor === null) break;
          cursor = page.nextCursor;
        }
        expect(seen).toEqual(['dlv_e', 'dlv_d', 'dlv_c', 'dlv_b', 'dlv_a']);
        expect(new Set(seen).size).toBe(5);
        expect((await s.listOutboundDeliveries({ limit: 0 })).items).toHaveLength(1);
        expect((await s.listOutboundDeliveries({ limit: 500 })).items).toHaveLength(5);
      });
    });

    describe('claimOutboundDeliveries', () => {
      const now = new Date('2026-08-16T10:00:00Z');

      it('claims a due pending row: inflight, attempts+1, lease stamped, attemptLogSeq untouched, resolvedTimeoutMs', async () => {
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-1', timeoutMs: 5000 }));
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'd1', subscriptionId: 'sub-1', nextAttemptAt: new Date('2026-08-16T09:59:00Z') }),
        );
        const claimed = await s.claimOutboundDeliveries({
          now,
          limit: 10,
          perSubscriptionLimit: 5,
          leaseToken: 'lease-1',
          leaseMs: 60_000,
        });
        expect(claimed).toHaveLength(1);
        const row = claimed[0]!;
        expect(row.id).toBe('d1');
        expect(row.status).toBe('inflight');
        expect(row.attempts).toBe(1);
        expect(row.attemptLogSeq).toBe(0);
        expect(row.attemptLog).toEqual([]);
        expect(row.leaseToken).toBe('lease-1');
        expect(row.leaseUntil).toEqual(new Date('2026-08-16T10:01:00Z'));
        expect(row.resolvedTimeoutMs).toBe(5000);
        const stored = (await s.getOutboundDelivery('d1'))!;
        const { resolvedTimeoutMs: _resolved, ...rest } = row;
        expect(stored).toEqual(rest);
        // a second claim while the lease is live picks nothing
        expect(
          await s.claimOutboundDeliveries({ now, limit: 10, perSubscriptionLimit: 5, leaseToken: 'lease-2', leaseMs: 60_000 }),
        ).toEqual([]);
      });

      it('resolvedTimeoutMs falls back to 15000 when subscription timeoutMs is null or the subscription is missing', async () => {
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-null', timeoutMs: null }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'd-null', subscriptionId: 'sub-null' }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'd-missing', eventId: 'evt_2', subscriptionId: 'ghost' }));
        const claimed = await s.claimOutboundDeliveries({
          now,
          limit: 10,
          perSubscriptionLimit: 5,
          leaseToken: 'l',
          leaseMs: 1000,
        });
        const byId = new Map(claimed.map((c) => [c.id, c]));
        expect(byId.get('d-null')!.resolvedTimeoutMs).toBe(15000);
        expect(byId.get('d-missing')!.resolvedTimeoutMs).toBe(15000);
      });

      it('does not claim future pending rows, paused subscriptions, or inflight rows with a live lease', async () => {
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-paused', paused: true }));
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'd-future', nextAttemptAt: new Date('2026-08-16T10:00:01Z') }),
        );
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'd-paused', eventId: 'evt_2', subscriptionId: 'sub-paused' }));
        await s.createOutboundDelivery(
          makeOutboundDelivery({
            id: 'd-inflight',
            eventId: 'evt_3',
            status: 'inflight',
            leaseToken: 'live',
            leaseUntil: new Date('2026-08-16T10:00:01Z'),
          }),
        );
        await s.createOutboundDelivery(
          makeOutboundDelivery({
            id: 'd-paused-inflight',
            eventId: 'evt_4',
            subscriptionId: 'sub-paused',
            status: 'inflight',
            leaseToken: 'live',
            leaseUntil: new Date('2026-08-16T09:00:00Z'),
          }),
        );
        expect(
          await s.claimOutboundDeliveries({ now, limit: 10, perSubscriptionLimit: 5, leaseToken: 'l', leaseMs: 1000 }),
        ).toEqual([]);
      });

      it('orders exempt rows (missing/disabled subscription) first, then by nextAttemptAt/createdAt/id', async () => {
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-off', disabled: true, timeoutMs: 4000 }));
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-ok' }));
        const due = (m: number) => new Date(`2026-08-16T09:${String(m).padStart(2, '0')}:00Z`);
        // exempt: disabled sub + two missing-sub rows
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'x-off', eventId: 'e1', subscriptionId: 'sub-off', nextAttemptAt: due(1) }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'x-ghost-2', eventId: 'e2', subscriptionId: 'ghost', nextAttemptAt: due(2) }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'x-ghost-1', eventId: 'e3', subscriptionId: 'ghost', nextAttemptAt: due(3) }));
        // cap-gated healthy rows: ordered nextAttemptAt ASC, then createdAt ASC, then id ASC
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'g-1', eventId: 'e4', subscriptionId: 'sub-ok', nextAttemptAt: due(4) }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'g-2', eventId: 'e5', subscriptionId: 'sub-ok', nextAttemptAt: due(5), createdAt: due(10) }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'g-3', eventId: 'e6', subscriptionId: 'sub-ok', nextAttemptAt: due(5), createdAt: due(11) }));
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'g-4b', eventId: 'e7', subscriptionId: 'sub-ok', nextAttemptAt: due(5), createdAt: due(11) }),
        );
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'g-4a', eventId: 'e8', subscriptionId: 'sub-ok', nextAttemptAt: due(5), createdAt: due(11) }),
        );

        const exempt = await s.claimOutboundDeliveries({ now, limit: 3, perSubscriptionLimit: 1, leaseToken: 'l1', leaseMs: 60_000 });
        expect(exempt.map((r) => r.id)).toEqual(['x-off', 'x-ghost-2', 'x-ghost-1']);
        expect(exempt.find((r) => r.id === 'x-off')!.resolvedTimeoutMs).toBe(4000);

        // global limit is hard; healthy rows are cap-gated and only come in the next call, in order
        const healthy = await s.claimOutboundDeliveries({ now, limit: 3, perSubscriptionLimit: 5, leaseToken: 'l2', leaseMs: 60_000 });
        expect(healthy.map((r) => r.id)).toEqual(['g-1', 'g-2', 'g-3']);
        // 3 inflight now → perSubscriptionLimit 5 leaves exactly 2 slots: the same-timestamp pair, id ASC
        const rest = await s.claimOutboundDeliveries({ now, limit: 5, perSubscriptionLimit: 5, leaseToken: 'l3', leaseMs: 60_000 });
        expect(rest.map((r) => r.id)).toEqual(['g-4a', 'g-4b']);
      });

      it('perSubscriptionLimit counts inflight rows in the snapshot before taking; reclaim works past an expired lease', async () => {
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-1', timeoutMs: null }));
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'p1', eventId: 'e1', nextAttemptAt: new Date('2026-08-16T09:58:00Z') }),
        );
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'p2', eventId: 'e2', nextAttemptAt: new Date('2026-08-16T09:59:00Z') }),
        );
        const first = await s.claimOutboundDeliveries({ now, limit: 5, perSubscriptionLimit: 1, leaseToken: 'l1', leaseMs: 1000 });
        expect(first.map((r) => r.id)).toEqual(['p1']);
        // p2 is still due, but the subscription already has 1 inflight → cap 0
        expect(
          await s.claimOutboundDeliveries({ now, limit: 5, perSubscriptionLimit: 1, leaseToken: 'l2', leaseMs: 1000 }),
        ).toEqual([]);

        // after the lease expires the inflight row is reclaimed atomically with a lease-expired log entry.
        // Deliberate: reclaim is NOT blocked by perSubscriptionLimit — it reuses the row's own inflight
        // slot; blocking it would leave a subscription parked at cap with a dead worker forever.
        const now2 = new Date('2026-08-16T10:01:00Z');
        const reclaimed = await s.claimOutboundDeliveries({
          now: now2,
          limit: 5,
          perSubscriptionLimit: 1,
          leaseToken: 'l3',
          leaseMs: 60_000,
        });
        expect(reclaimed.map((r) => r.id)).toEqual(['p1']);
        const row = reclaimed[0]!;
        expect(row.status).toBe('inflight');
        expect(row.attempts).toBe(2);
        expect(row.attemptLogSeq).toBe(1);
        expect(row.attemptLog).toEqual([
          { n: 1, at: now2, statusCode: null, durationMs: null, error: 'lease-expired', responseBody: null },
        ]);
        expect(row.leaseToken).toBe('l3');
        expect(row.leaseUntil).toEqual(new Date('2026-08-16T10:02:00Z'));
        expect(row.resolvedTimeoutMs).toBe(15000);
        expect((await s.getOutboundDelivery('p1'))!.attemptLogSeq).toBe(1);
      });

      it('exempt rows escape perSubscriptionLimit: N pending of a deleted subscription come back within the global limit', async () => {
        for (let i = 1; i <= 10; i++) {
          await s.createOutboundDelivery(
            makeOutboundDelivery({
              id: `ghost-${String(i).padStart(2, '0')}`,
              eventId: `e${i}`,
              subscriptionId: 'deleted-sub',
              nextAttemptAt: new Date(`2026-08-16T09:${String(i).padStart(2, '0')}:00Z`),
            }),
          );
        }
        const page = await s.claimOutboundDeliveries({ now, limit: 8, perSubscriptionLimit: 1, leaseToken: 'l', leaseMs: 1000 });
        expect(page).toHaveLength(8);
        expect(page.map((r) => r.id)).toEqual([
          'ghost-01',
          'ghost-02',
          'ghost-03',
          'ghost-04',
          'ghost-05',
          'ghost-06',
          'ghost-07',
          'ghost-08',
        ]);
      });

      it('8 concurrent claimers: no duplicates, attempts increments equal the number of returned rows', async () => {
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-1' }));
        for (let i = 1; i <= 12; i++) {
          await s.createOutboundDelivery(
            makeOutboundDelivery({
              id: `c-${String(i).padStart(2, '0')}`,
              eventId: `e${i}`,
              nextAttemptAt: new Date(`2026-08-16T09:${String(i).padStart(2, '0')}:00Z`),
            }),
          );
        }
        const results = await Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            s.claimOutboundDeliveries({
              now,
              limit: 2,
              perSubscriptionLimit: 20,
              leaseToken: `lease-${i}`,
              leaseMs: 60_000,
            }),
          ),
        );
        const ids = results.flat().map((r) => r.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.length).toBeGreaterThan(0);
        // every returned row was claimed exactly once: attempts === 1, increments sum === returned rows
        const stored = await Promise.all(ids.map((id) => s.getOutboundDelivery(id)));
        expect(stored.every((d) => d !== null && d.status === 'inflight' && d.attempts === 1)).toBe(true);
        const increments = stored.reduce((sum, d) => sum + (d?.attempts ?? 0), 0);
        expect(increments).toBe(ids.length);
        // and no unreturned row was touched
        const all = await s.listOutboundDeliveries({ limit: 200 });
        const totalAttempts = all.items.reduce((sum, d) => sum + d.attempts, 0);
        expect(totalAttempts).toBe(ids.length);
      });
    });

    describe('cancelPendingOutboundDeliveries', () => {
      it('cancels pending rows of one subscription with reason/finishedAt and leaves everything else alone', async () => {
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'p1', eventId: 'e1', subscriptionId: 'sub-1' }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'p2', eventId: 'e2', subscriptionId: 'sub-1' }));
        await s.createOutboundDelivery(
          makeOutboundDelivery({
            id: 'i1',
            eventId: 'e3',
            subscriptionId: 'sub-1',
            status: 'inflight',
            leaseToken: 'l',
            leaseUntil: new Date('2026-08-16T10:00:00Z'),
          }),
        );
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'd1', eventId: 'e4', subscriptionId: 'sub-1', status: 'delivered', finishedAt: T0 }),
        );
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'other', eventId: 'e5', subscriptionId: 'sub-2' }));

        const count = await s.cancelPendingOutboundDeliveries({
          subscriptionId: 'sub-1',
          now: new Date('2026-08-16T10:00:00Z'),
          reason: 'subscription-disabled',
        });
        expect(count).toBe(2);
        const cancelled = (await s.getOutboundDelivery('p1'))!;
        expect(cancelled.status).toBe('cancelled');
        expect(cancelled.reason).toBe('subscription-disabled');
        expect(cancelled.finishedAt).toEqual(new Date('2026-08-16T10:00:00Z'));
        expect(cancelled.leaseToken).toBeNull();
        expect(cancelled.leaseUntil).toBeNull();
        expect((await s.getOutboundDelivery('p2'))!.status).toBe('cancelled');
        expect((await s.getOutboundDelivery('i1'))!.status).toBe('inflight');
        expect((await s.getOutboundDelivery('d1'))!.status).toBe('delivered');
        expect((await s.getOutboundDelivery('other'))!.status).toBe('pending');
        expect(
          await s.cancelPendingOutboundDeliveries({
            subscriptionId: 'sub-1',
            now: new Date('2026-08-16T10:05:00Z'),
            reason: 'subscription-deleted',
          }),
        ).toBe(0);
      });
    });

    describe('outboundStats', () => {
      it('aggregates counts, oldest timestamps and per-subscription dead (dangling ids included)', async () => {
        expect(await s.outboundStats()).toEqual({
          pending: 0,
          inflight: 0,
          dead: 0,
          oldestPendingAt: null,
          oldestDeadAt: null,
          subscriptions: 0,
          deadBySubscription: {},
        });

        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-a' }));
        await s.upsertOutboundSubscription(makeOutboundSubscription({ id: 'sub-b' }));
        const t = (m: number) => new Date(`2026-08-16T09:${String(m).padStart(2, '0')}:00Z`);
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'p1', eventId: 'e1', subscriptionId: 'sub-a', status: 'pending', createdAt: t(5) }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'p2', eventId: 'e2', subscriptionId: 'sub-a', status: 'pending', createdAt: t(2) }));
        await s.createOutboundDelivery(makeOutboundDelivery({ id: 'f1', eventId: 'e3', subscriptionId: 'sub-a', status: 'inflight', createdAt: t(1) }));
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'x1', eventId: 'e4', subscriptionId: 'sub-b', status: 'dead', finishedAt: t(9) }),
        );
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'x2', eventId: 'e5', subscriptionId: 'ghost-sub', status: 'dead', finishedAt: t(3) }),
        );
        await s.createOutboundDelivery(
          makeOutboundDelivery({ id: 'd1', eventId: 'e6', subscriptionId: 'sub-a', status: 'delivered', finishedAt: t(4) }),
        );
        const stats = await s.outboundStats();
        expect(stats.pending).toBe(2);
        expect(stats.inflight).toBe(1);
        expect(stats.dead).toBe(2);
        expect(stats.oldestPendingAt).toEqual(t(2));
        expect(stats.oldestDeadAt).toEqual(t(3));
        expect(stats.subscriptions).toBe(2);
        // only non-zero keys — sub-a has dead=0 and must not appear; dangling ghost-sub must appear
        expect(stats.deadBySubscription).toEqual({ 'sub-b': 1, 'ghost-sub': 1 });
        expect('sub-a' in stats.deadBySubscription).toBe(false);
        const sum = Object.values(stats.deadBySubscription).reduce((acc, n) => acc + n, 0);
        expect(sum).toBe(stats.dead);
      });
    });

    describe('pruneOutbound', () => {
      it('prunes only terminal deliveries before the cutoff, then done events with no deliveries left', async () => {
        const before = new Date('2026-08-16T09:00:00Z');
        const old = new Date('2026-08-16T08:00:00Z');
        const fresh = new Date('2026-08-16T09:30:00Z');

        const ev = (id: string, over: Partial<OutboundEventRecord> = {}) =>
          makeOutboundEvent({ id, createdAt: old, fanoutDone: true, ...over });
        await s.appendOutboundEvent(ev('e-done')); // kept: still has a fresh delivered delivery
        await s.appendOutboundEvent(ev('e-notdone', { fanoutDone: false })); // kept: fanout not done
        await s.appendOutboundEvent(ev('e-dead')); // kept: has a dead delivery
        await s.appendOutboundEvent(ev('e-fresh', { createdAt: fresh })); // kept: event too new
        await s.appendOutboundEvent(ev('e-pruned-child')); // pruned after its terminal delivery goes
        await s.appendOutboundEvent(ev('e-empty')); // pruned: done, no deliveries

        const del = (id: string, eventId: string, over: Partial<OutboundDeliveryRecord> = {}) =>
          makeOutboundDelivery({ id, eventId, subscriptionId: 'sub-1', ...over });
        await s.createOutboundDelivery(del('d-old-delivered', 'e-pruned-child', { subscriptionId: 'sub-p1', status: 'delivered', finishedAt: old }));
        await s.createOutboundDelivery(
          del('d-old-cancelled', 'e-done', {
            subscriptionId: 'sub-p2',
            status: 'cancelled',
            reason: 'subscription-disabled',
            finishedAt: old,
          }),
        );
        await s.createOutboundDelivery(del('d-old-discarded', 'e-done', { subscriptionId: 'sub-p3', status: 'discarded', finishedAt: old }));
        await s.createOutboundDelivery(del('d-new-delivered', 'e-done', { subscriptionId: 'sub-p4', status: 'delivered', finishedAt: fresh }));
        await s.createOutboundDelivery(del('d-old-dead', 'e-dead', { subscriptionId: 'sub-p5', status: 'dead', finishedAt: old }));
        await s.createOutboundDelivery(del('d-old-pending', 'e-dead', { subscriptionId: 'sub-p6', status: 'pending', createdAt: old }));
        await s.createOutboundDelivery(
          del('d-old-inflight', 'e-dead', { subscriptionId: 'sub-p7', status: 'inflight', leaseToken: 'l', leaseUntil: fresh, createdAt: old }),
        );

        const result = await s.pruneOutbound({ eventsBefore: before, deliveriesBefore: before });
        expect(result).toEqual({ deliveries: 3, events: 2 });
        expect(await s.getOutboundDelivery('d-old-delivered')).toBeNull();
        expect(await s.getOutboundDelivery('d-old-cancelled')).toBeNull();
        expect(await s.getOutboundDelivery('d-old-discarded')).toBeNull();
        expect(await s.getOutboundDelivery('d-new-delivered')).not.toBeNull();
        expect(await s.getOutboundDelivery('d-old-dead')).not.toBeNull();
        expect(await s.getOutboundDelivery('d-old-pending')).not.toBeNull();
        expect(await s.getOutboundDelivery('d-old-inflight')).not.toBeNull();
        // e-done keeps a fresh delivered delivery → kept; e-empty and e-pruned-child are gone
        expect(await s.getOutboundEvent('e-done')).not.toBeNull();
        expect(await s.getOutboundEvent('e-pruned-child')).toBeNull();
        expect(await s.getOutboundEvent('e-empty')).toBeNull();
        expect(await s.getOutboundEvent('e-notdone')).not.toBeNull();
        expect(await s.getOutboundEvent('e-dead')).not.toBeNull();
        expect(await s.getOutboundEvent('e-fresh')).not.toBeNull();
      });
    });

    describe('listRuns({retryOf})', () => {
      it('filters runs by their retry parent and countRuns honours it too', async () => {
        await s.createRun(makeRun('r1', { retryOf: null }));
        await s.createRun(makeRun('r2', { retryOf: 'r1' }));
        await s.createRun(makeRun('r3', { retryOf: 'r1' }));
        await s.createRun(makeRun('r4', { retryOf: 'r0' }));
        const kids = await s.listRuns({ retryOf: 'r1' });
        expect(kids.map((r) => r.id).sort()).toEqual(['r2', 'r3']);
        expect(await s.countRuns({ retryOf: 'r1' })).toBe(2);
        expect(await s.listRuns({ retryOf: 'nope' })).toEqual([]);
        expect(await s.countRuns({ retryOf: 'nope' })).toBe(0);
      });
    });
  });
}
