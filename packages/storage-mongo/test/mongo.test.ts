import { describe, expect, it, beforeEach, afterAll } from 'vitest';
import { MongoClient } from 'mongodb';
import { createMongoStorage } from '../src/index.js';
import { storageContractTests, outboundStorageContractTests } from '@schedjs/core/storage-contract';
import type { Storage } from '@schedjs/core';

const MONGO_URL = process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017';

describe('mongo adapter', () => {
  const client = new MongoClient(MONGO_URL);
  const db = client.db('sched-test');
  let storage: Storage;

  beforeEach(async () => {
    // Per-test cleanup via plain deletes, NOT dropDatabase — dropping the whole
    // DB on every test is fsync-heavy on docker-on-Windows (mongo journal) and
    // times the suite out under parallel load. Same pattern as mysql-helper
    // (plain DML instead of atomic DDL).
    await Promise.all([
      db.collection('sched_tasks').deleteMany({}),
      db.collection('sched_runs').deleteMany({}),
      db.collection('sched_schedules').deleteMany({}),
      db.collection('sched_webhooks').deleteMany({}),
      db.collection('sched_deliveries').deleteMany({}),
      db.collection('sched_trigger_tokens').deleteMany({}),
      db.collection('sched_users').deleteMany({}),
      db.collection('sched_api_keys').deleteMany({}),
      db.collection('sched_sessions').deleteMany({}),
      db.collection('sched_sources').deleteMany({}),
      db.collection('sched_source_tokens').deleteMany({}),
      db.collection('sched_secrets').deleteMany({}),
      db.collection('sched_policy').deleteMany({}),
      db.collection('sched_source_audit').deleteMany({}),
      db.collection('sched_source_task_drift').deleteMany({}),
      db.collection('sched_outbound_subscriptions').deleteMany({}),
      db.collection('sched_outbound_events').deleteMany({}),
      db.collection('sched_outbound_deliveries').deleteMany({}),
    ]);
    storage = await createMongoStorage(db);
  });

  storageContractTests({ describe, it, expect, beforeEach }, 'mongo', () => storage);
  outboundStorageContractTests({ describe, it, expect, beforeEach }, 'mongo', () => storage);

  describe('outbound indexes (requirements:265 AC4, task:6069)', () => {
    const keysOf = async (coll: string) =>
      (await db.collection(coll).indexes()).map((i) => ({
        name: i.name,
        key: i.key,
        unique: i.unique === true,
        partial: !!i.partialFilterExpression,
      }));

    it('creates the three outbound collections with all C1 indexes at open', { timeout: 30_000 }, async () => {
      expect(await keysOf('sched_outbound_subscriptions')).toEqual(
        expect.arrayContaining([
          { name: 'idx_outbound_subs_id', key: { id: 1 }, unique: true, partial: false },
          { name: 'idx_outbound_subs_dedup', key: { dedupKey: 1 }, unique: true, partial: true },
        ]),
      );
      expect(await keysOf('sched_outbound_events')).toEqual(
        expect.arrayContaining([
          { name: 'idx_outbound_events_id', key: { id: 1 }, unique: true, partial: false },
          { name: 'idx_outbound_events_type_at', key: { type: 1, occurredAt: -1 }, unique: false, partial: false },
          { name: 'idx_outbound_events_at', key: { occurredAt: -1 }, unique: false, partial: false },
          { name: 'idx_outbound_events_fanout', key: { fanoutDone: 1 }, unique: false, partial: false },
        ]),
      );
      expect(await keysOf('sched_outbound_deliveries')).toEqual(
        expect.arrayContaining([
          { name: 'idx_outbound_del_id', key: { id: 1 }, unique: true, partial: false },
          { name: 'idx_outbound_del_sub_at', key: { subscriptionId: 1, createdAt: -1 }, unique: false, partial: false },
          {
            name: 'idx_outbound_del_claim',
            key: { status: 1, nextAttemptAt: 1, createdAt: 1, id: 1 },
            unique: false,
            partial: false,
          },
          { name: 'idx_outbound_del_lease', key: { status: 1, leaseUntil: 1 }, unique: false, partial: false },
          { name: 'idx_outbound_del_event', key: { eventId: 1 }, unique: false, partial: false },
          { name: 'idx_outbound_del_event_sub', key: { eventId: 1, subscriptionId: 1 }, unique: true, partial: false },
        ]),
      );
    });

    it('dedupKey partial unique allows many null dedupKeys but rejects duplicates', { timeout: 30_000 }, async () => {
      const base = {
        url: 'https://hooks.example.test/x',
        secret: 'whsec',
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
        enabledAt: new Date(1),
        lastDeliveredAt: null,
        preset: null,
        presetConfig: null,
        fileManaged: false,
        createdAt: new Date(1),
        updatedAt: new Date(1),
      };
      await storage.upsertOutboundSubscription({ ...base, id: 'sub-a', dedupKey: null } as never);
      await storage.upsertOutboundSubscription({ ...base, id: 'sub-b', dedupKey: null } as never);
      await storage.upsertOutboundSubscription({ ...base, id: 'sub-c', dedupKey: 'k1' } as never);
      await expect(
        storage.upsertOutboundSubscription({ ...base, id: 'sub-d', dedupKey: 'k1' } as never),
      ).rejects.toThrow();
    });
  });

  describe('legacy schedule synthesis (F2)', () => {
    // Legacy books/mongo DBs (storage-mongo 0.2.x) hold the schedule ON the task
    // document (TaskRecord verbatim — mongo is schemaless, no migrations). On
    // first open against such a DB, the adapter must synthesize one schedule
    // row per legacy task-with-schedule, or the engine (which ticks only
    // schedule rows) would silently stop firing them.
    const legacyTask = {
      name: 'seller-sync',
      runner: 'http',
      schedule: { kind: 'cron', cron: '* * * * *' },
      tz: 'UTC',
      config: { url: 'http://worker:3000/x', data: { idSeller: 2 } },
      label: null,
      description: null,
      nextRunAt: new Date(1_700_000_000_000),
      lastRunAt: null,
      lockedAt: null,
      failCount: 0,
      priority: 5,
      retry: { maxAttempts: 2, backoffMs: 1000 },
      retryCount: 0,
      lastRunId: null,
      paused: false,
      disabled: false,
    };

    it('synthesizes schedule rows from legacy tasks with a schedule on first open', { timeout: 60_000 }, async () => {
      const db = client.db('sched-test');
      await db.dropDatabase();
      await db.collection('sched_tasks').insertOne(legacyTask);
      const storage2 = await createMongoStorage(db);
      const scheds = await storage2.listSchedules();
      expect(scheds).toHaveLength(1);
      expect(scheds[0]!.id).toBe('seller-sync');
      expect(scheds[0]!.taskName).toBe('seller-sync');
      expect(scheds[0]!.dedupKey).toBe('seller-sync');
      expect(scheds[0]!.schedule).toEqual({ kind: 'cron', cron: '* * * * *' });
      expect(scheds[0]!.data).toEqual({ idSeller: 2 });
      expect(scheds[0]!.priority).toBe(5);
      expect(scheds[0]!.retry).toEqual({ maxAttempts: 2, backoffMs: 1000 });
      expect(scheds[0]!.nextRunAt?.getTime()).toBe(1_700_000_000_000);
      expect(scheds[0]!.fileManaged).toBe(true);
    });

    it('is idempotent across re-opens and skips DBs that already have schedules', { timeout: 90_000 }, async () => {
      const db = client.db('sched-test');
      await db.dropDatabase();
      await db.collection('sched_tasks').insertOne(legacyTask);
      await createMongoStorage(db);
      await createMongoStorage(db); // second open must not duplicate
      const count = await db.collection('sched_schedules').countDocuments({});
      expect(count).toBe(1);

      // a DB that already has schedule rows (e.g. runtime-created) — no synthesis
      const db2 = client.db('sched-test-2');
      await db2.dropDatabase();
      await db2.collection('sched_tasks').insertOne(legacyTask);
      await db2.collection('sched_schedules').insertOne({ id: 'runtime-1', taskName: 'x' });
      await createMongoStorage(db2);
      const scheds = await db2.collection('sched_schedules').countDocuments({});
      expect(scheds).toBe(1); // untouched — only the runtime row
    });
  });

  describe('trigger token migration (task:5827)', () => {
    const T0 = new Date(1_700_000_000_000);
    const legacyTokens = [
      {
        id: 'tok-1',
        taskName: 'task-a',
        label: 'ci',
        tokenHash: 'a'.repeat(64),
        createdAt: T0,
        expiresAt: new Date(T0.getTime() + 1000),
        revokedAt: null,
        lastUsedAt: null,
        scope: 'default',
      },
      {
        id: 'tok-2',
        taskName: 'task-b',
        label: 'ops',
        tokenHash: 'b'.repeat(64),
        createdAt: new Date(T0.getTime() + 1),
        expiresAt: null,
        revokedAt: new Date(T0.getTime() + 2),
        lastUsedAt: new Date(T0.getTime() + 3),
        scope: 'tenant-x',
      },
    ];

    it('migrates legacy trigger_tokens docs into api_keys (idempotent, concurrent-safe)', { timeout: 120_000 }, async () => {
      const db = client.db('sched-test');
      await db.dropDatabase();
      await db.collection('sched_trigger_tokens').insertMany(legacyTokens.map((t) => ({ ...t })));

      // two concurrent starts race the migration — upsert by keyHash dedupes
      const [s1, s2] = await Promise.all([createMongoStorage(db), createMongoStorage(db)]);
      const keys = await db.collection('sched_api_keys').find({}).sort({ id: 1 }).toArray();
      expect(
        keys.map((k) => ({
          id: k.id,
          scope: k.scope,
          label: k.label,
          keyHash: k.keyHash,
          prefix: k.prefix,
          taskName: k.taskName,
          subjectUserId: k.subjectUserId,
          createdBy: k.createdBy,
          createdAt: k.createdAt,
          expiresAt: k.expiresAt,
          revokedAt: k.revokedAt,
          lastUsedAt: k.lastUsedAt,
          tenantScope: k.tenantScope,
        })),
      ).toEqual([
        {
          id: 'tok-1',
          scope: 'trigger',
          label: 'ci',
          keyHash: 'a'.repeat(64),
          prefix: null,
          taskName: 'task-a',
          subjectUserId: null,
          createdBy: null,
          createdAt: T0,
          expiresAt: new Date(T0.getTime() + 1000),
          revokedAt: null,
          lastUsedAt: null,
          tenantScope: 'default',
        },
        {
          id: 'tok-2',
          scope: 'trigger',
          label: 'ops',
          keyHash: 'b'.repeat(64),
          prefix: null,
          taskName: 'task-b',
          subjectUserId: null,
          createdBy: null,
          createdAt: new Date(T0.getTime() + 1),
          expiresAt: null,
          revokedAt: new Date(T0.getTime() + 2),
          lastUsedAt: new Date(T0.getTime() + 3),
          tenantScope: 'tenant-x',
        },
      ]);
      // legacy collection is kept (drop is a next-major decision)
      expect(await db.collection('sched_trigger_tokens').countDocuments({})).toBe(2);
      // old plaintext hashes keep authenticating
      expect((await s1.getTriggerTokenByHash('a'.repeat(64)))?.id).toBe('tok-1');
      expect((await s2.getApiKeyByHash('b'.repeat(64)))?.key.revokedAt).toEqual(new Date(T0.getTime() + 2));

      // re-open: 0 changes, no duplicates
      await createMongoStorage(db);
      expect(await db.collection('sched_api_keys').countDocuments({})).toBe(2);
    });

    it('leaves a pre-existing api_keys doc with the same keyHash untouched', { timeout: 120_000 }, async () => {
      const db = client.db('sched-test');
      await db.dropDatabase();
      await db.collection('sched_trigger_tokens').insertOne({
        ...legacyTokens[0],
        tokenHash: 'c'.repeat(64),
        label: 'legacy',
      });
      await db.collection('sched_api_keys').insertOne({
        id: 'tok-1',
        label: 'operator-renamed',
        keyHash: 'c'.repeat(64),
        prefix: null,
        scope: 'trigger',
        taskName: 'task-a',
        subjectUserId: null,
        createdBy: null,
        createdAt: T0,
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
        tenantScope: 'default',
      });
      await createMongoStorage(db);
      const rows = await db.collection('sched_api_keys').find({}).toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.label).toBe('operator-renamed');
    });

    it('dual-write: retry after a partial write converges; tokenHash is never overwritten', { timeout: 120_000 }, async () => {
      const db = client.db('sched-test');
      await db.dropDatabase();
      const s = await createMongoStorage(db);
      const tok = {
        id: 'tok-9',
        taskName: 'task-a',
        label: 'ci',
        tokenHash: 'n'.repeat(64),
        createdAt: T0,
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
      };
      // partial failure: api_keys is the first (source-of-truth) write and has
      // landed, the trigger_tokens step never ran.
      await s.createApiKey({
        id: 'tok-9',
        label: 'ci',
        keyHash: 'n'.repeat(64),
        prefix: null,
        scope: 'trigger',
        taskName: 'task-a',
        subjectUserId: null,
        createdBy: null,
        createdAt: T0,
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
      });
      await expect(s.createTriggerToken(tok)).resolves.toBeUndefined();
      expect(await db.collection('sched_trigger_tokens').countDocuments({})).toBe(1);
      // a stale stored hash must never be overwritten by the dual-write update
      await db
        .collection('sched_trigger_tokens')
        .updateOne({ id: 'tok-9' }, { $set: { tokenHash: 'z'.repeat(64), label: 'stale' } });
      await s.createTriggerToken({ ...tok, label: 'ci-v2' });
      const row = await db.collection('sched_trigger_tokens').findOne({ id: 'tok-9' });
      expect(row!.tokenHash).toBe('z'.repeat(64));
      expect(row!.label).toBe('ci-v2');
    });
  });

  describe('sort indexes (prod defect 2: /api/tasks + /api/runs fall over at 55k runs)', () => {
    // books post-cutover 2026-08-22: listTasks sorts by {name:1}, listRuns by
    // {startedAt:-1}. Without dedicated indexes Mongo does an in-memory sort —
    // at 55k+ runs that exceeds the 32MB sort cap (MongoDB 4.2) and the admin
    // endpoints error. The adapter must create the indexes at open, so a fresh
    // deployment never hits the operator-manual-index step again.
    it('creates {name:1} on tasks and {startedAt:-1} on runs at open', { timeout: 120_000 }, async () => {
      const db = client.db('sched-test');
      await db.dropDatabase();
      const storage2 = await createMongoStorage(db);
      void storage2;
      const taskIdx = await db.collection('sched_tasks').indexes();
      const runIdx = await db.collection('sched_runs').indexes();
      const taskNames = taskIdx.map((i) => i.name);
      const runNames = runIdx.map((i) => i.name);
      // the sort indexes must exist (name on tasks, startedAt desc on runs)
      expect(taskNames).toContain('name_1');
      expect(runNames).toContain('startedAt_-1');
      // and they must actually serve the sort: 60k runs list without error
      const runs = db.collection('sched_runs');
      const bulk = runs.initializeUnorderedBulkOp();
      for (let i = 0; i < 60_000; i++) {
        bulk.insert({
          id: `r-${i}`,
          taskName: `t-${i % 10}`,
          runner: 'http',
          startedAt: new Date(1_700_000_000_000 + i),
          finishedAt: null,
          status: 'succeeded',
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
        });
      }
      await bulk.execute();
      const listed = await storage2.listRuns({ limit: 10 });
      expect(listed).toHaveLength(10);
      expect(listed[0]!.startedAt.getTime()).toBeGreaterThan(listed[9]!.startedAt.getTime());
    });
  });

  describe('webhook indexes (requirements:160 AC4)', () => {
    it('creates unique indexes at open and a taskRuns.scheduleId index', { timeout: 30_000 }, async () => {
      const db = client.db('sched-test');
      await db.dropDatabase();
      await createMongoStorage(db);
      const keysOf = async (coll: string) =>
        (await db.collection(coll).indexes()).map((i) => ({ key: i.key, unique: i.unique === true, partial: !!i.partialFilterExpression }));
      const schedulesIdx = await keysOf('sched_schedules');
      expect(schedulesIdx).toEqual(expect.arrayContaining([{ key: { id: 1 }, unique: true, partial: false }]));
      const webhooksIdx = await keysOf('sched_webhooks');
      expect(webhooksIdx).toEqual(
        expect.arrayContaining([
          { key: { id: 1 }, unique: true, partial: false },
          { key: { taskName: 1 }, unique: false, partial: false },
          { key: { dedupKey: 1 }, unique: true, partial: true },
        ]),
      );
      const deliveriesIdx = await keysOf('sched_deliveries');
      expect(deliveriesIdx).toEqual(
        expect.arrayContaining([
          { key: { webhookId: 1, deliveryId: 1 }, unique: true, partial: false },
          { key: { webhookId: 1, receivedAt: -1 }, unique: false, partial: false },
          { key: { scheduleId: 1 }, unique: false, partial: false },
        ]),
      );
      const tokensIdx = await keysOf('sched_trigger_tokens');
      expect(tokensIdx).toEqual(expect.arrayContaining([{ key: { tokenHash: 1 }, unique: true, partial: false }]));
      const runsIdx = await keysOf('sched_runs');
      expect(runsIdx).toEqual(expect.arrayContaining([{ key: { scheduleId: 1 }, unique: false, partial: false }]));
    });
  });

  describe('scope seam (requirements:197 §16.3, task:5784)', () => {
    const legacyDoc = {
      name: 'scope-task',
      runner: 'http',
      schedule: { kind: 'cron', cron: '* * * * *' },
      tz: 'UTC',
      config: {},
      label: null,
      description: null,
      nextRunAt: new Date(1_700_000_000_000),
      lastRunAt: null,
      lockedAt: null,
      failCount: 0,
      priority: 0,
      retry: null,
      retryCount: 0,
      lastRunId: null,
      paused: false,
      disabled: false,
    };

    it('backfills scope=default on legacy docs and creates the new scoped collections', { timeout: 60_000 }, async () => {
      // legacy docs written before the seam carry no scope field (beforeEach cleared the collections)
      await db.collection('sched_tasks').insertOne(legacyDoc);
      await db.collection('sched_trigger_tokens').insertOne({
        id: 'tok-1',
        taskName: 'scope-task',
        label: 'ci',
        tokenHash: 'a'.repeat(64),
        createdAt: new Date(),
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
      });

      const s = await createMongoStorage(db); // open again: migration backfills the legacy docs

      // old docs survive the migration and read scope='default'
      const taskDoc = await db.collection('sched_tasks').findOne({ name: 'scope-task' });
      expect(taskDoc?.scope).toBe('default');
      const tokenDoc = await db.collection('sched_trigger_tokens').findOne({ id: 'tok-1' });
      expect(tokenDoc?.scope).toBe('default');
      expect((await s.getTask('scope-task'))?.name).toBe('scope-task');

      // existing unique indexes are unchanged (not widened with scope)
      const keysOf = async (coll: string) =>
        (await db.collection(coll).indexes()).map((i) => ({
          key: i.key,
          unique: i.unique === true,
          partial: !!i.partialFilterExpression,
        }));
      expect(await keysOf('sched_trigger_tokens')).toEqual(
        expect.arrayContaining([{ key: { tokenHash: 1 }, unique: true, partial: false }]),
      );
      // new collections carry their composite indexes (idempotent on re-open)
      await createMongoStorage(db);
      expect(await keysOf('sched_sources')).toEqual(
        expect.arrayContaining([{ key: { id: 1 }, unique: true, partial: false }]),
      );
      expect(await keysOf('sched_source_task_drift')).toEqual(
        expect.arrayContaining([{ key: { sourceId: 1, taskName: 1, digest: 1 }, unique: true, partial: false }]),
      );
      expect(await keysOf('sched_secrets')).toEqual(
        expect.arrayContaining([{ key: { name: 1 }, unique: true, partial: false }]),
      );

      // explicit scope on a new-collection doc round-trips (scope is a plain field)
      await db.collection('sched_sources').insertOne({ id: 'src-a', scope: 'tenant-x', type: 'http' });
      await db.collection('sched_sources').insertOne({ id: 'src-b', scope: 'default', type: 'http' });
      const scoped = await db.collection('sched_sources').find({}, { projection: { _id: 0 } }).toArray();
      expect(scoped.map((d) => [d.id, d.scope])).toEqual([
        ['src-a', 'tenant-x'],
        ['src-b', 'default'],
      ]);
    });

    it('writes through the adapter carry scope=default and scope-less reads still see other scopes', { timeout: 30_000 }, async () => {
      await storage.upsertTask(legacyDoc as never);
      const written = await db.collection('sched_tasks').findOne({ name: 'scope-task' });
      expect(written?.scope).toBe('default');

      // a row under a foreign scope stays visible to the scope-less API
      await db.collection('sched_tasks').updateOne({ name: 'scope-task' }, { $set: { scope: 'tenant-x' } });
      expect((await storage.getTask('scope-task'))?.name).toBe('scope-task');
      expect((await storage.listTasks()).map((t) => t.name)).toContain('scope-task');

      // a re-upsert sets the record fields but never moves the stored scope
      await storage.upsertTask(legacyDoc as never);
      const after = await db.collection('sched_tasks').findOne({ name: 'scope-task' });
      expect(after?.scope).toBe('tenant-x');
    });

    it('writes go through the injected scope resolver', { timeout: 30_000 }, async () => {
      const s = await createMongoStorage(db, { scopeResolver: { resolve: () => 'tenant-7' } });
      await s.upsertTask(legacyDoc as never);
      const written = await db.collection('sched_tasks').findOne({ name: 'scope-task' });
      expect(written?.scope).toBe('tenant-7');
      expect((await s.getTask('scope-task'))?.name).toBe('scope-task');
    });
  });

  afterAll(async () => {
    await client.close();
  });
});
