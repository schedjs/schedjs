import type { Db } from 'mongodb';
import { MongoClient } from 'mongodb';
import type {
  CompleteResult,
  DeliveryRecord,
  RunFilter,
  RunFinish,
  RunUpdate,
  ScheduleListFilter,
  ScheduleRecord,
  Storage,
  TaskListFilter,
  RunRecord,
  TaskRecord,
  TriggerToken,
  WebhookRecord,
} from '@schedjs/core';

export interface MongoStorageOptions {
  /** Collection names. Default: 'sched_tasks' / 'sched_runs' / 'sched_schedules' / 'sched_webhooks' / 'sched_deliveries' / 'sched_trigger_tokens'. */
  collections?: {
    tasks?: string;
    runs?: string;
    schedules?: string;
    webhooks?: string;
    deliveries?: string;
    triggerTokens?: string;
  };
}

/** True when `err` is a mongo duplicate-key error (code 11000). */
function isDuplicateKey(err: unknown): boolean {
  const e = err as { code?: number } | null;
  return e?.code === 11000;
}

/** Webhook id embedded in a derived slot id `wh:<webhookId>:<deliveryId>`; null for non-derived ids. */
function derivedWebhookId(slotId: string): string | null {
  if (!slotId.startsWith('wh:')) return null;
  const rest = slotId.slice(3);
  const sep = rest.indexOf(':');
  return sep < 0 ? '' : rest.slice(0, sep);
}

const TERMINAL_DELIVERY: DeliveryRecord['status'][] = ['dispatched', 'filtered', 'rejected', 'skipped', 'failed'];

/**
 * Connection-class errors that a fresh topology (close + reconnect) can heal.
 * The mongo driver's SDAM is supposed to recover a dropped pool on its own,
 * but prod proved otherwise (books 2026-08-24: `connection 6 to … closed` for
 * hours after the mongo container was recreated). The adapter must own the
 * reconnect, not trust the driver's internals.
 */
const CONNECTION_ERROR_NAMES = new Set([
  'MongoNetworkError', // socket closed mid-op (the books prod failure mode)
  'MongoNetworkTimeoutError',
  'MongoNotConnectedError', // op on a client whose pool is dead
  'MongoServerSelectionError', // no server reachable (serverSelectionTimeoutMS)
  'MongoTopologyClosedError',
]);

/** True when `err` is a connection-class failure a reconnect can retry past. */
export function isConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (CONNECTION_ERROR_NAMES.has(err.name)) return true;
  // fallback: message sniffing for driver/OS-level connection failures
  return /connection .*closed|server selection timed out|ECONNREFUSED|ECONNRESET|topology was destroyed/i.test(err.message);
}

/** DB name from a mongo URI path (`mongodb://host:27017/mydb` → `mydb`; driver default `test`). */
export function dbNameFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    return path || 'test';
  } catch {
    return 'test';
  }
}

/**
 * CLI-ready surface — the daemon's `--storage mongo` path and the BYO parity
 * contract (same `createStorage(env)` as any custom module). Reads `MONGO_URL`
 * (default `mongodb://127.0.0.1:27017`) and `MONGO_DB` (fallback: the db name
 * from the URI path), creates the client + Db, and returns the adapter. The
 * daemon never imports the mongo driver — it only calls this function.
 *
 * Startup resilience (prod defect 1, books post-cutover 2026-08-22): the initial
 * `client.connect()` is retried with backoff for up to 30s — the *initial*
 * connect happens before the daemon starts, so a brief mongo restart must not
 * exit(1) the daemon into a crash-loop. `MONGO_RETRY_MS` overrides the budget
 * (default 30_000). Runtime drops (mongo recreated while the daemon is up) are
 * healed by {@link withConnectionRetry}, not by this budget — see the wrapper
 * on the returned storage.
 */
export async function createStorage(env: NodeJS.ProcessEnv = process.env): Promise<Storage> {
  const url = env.MONGO_URL ?? 'mongodb://127.0.0.1:27017';
  const client = new MongoClient(url, { serverSelectionTimeoutMS: 2_000 });
  const retryBudgetMs = Number(env.MONGO_RETRY_MS) > 0 ? Number(env.MONGO_RETRY_MS) : 30_000;
  const deadline = Date.now() + retryBudgetMs;
  for (;;) {
    try {
      await client.connect();
      break;
    } catch (err) {
      if (Date.now() >= deadline) throw err; // budget exhausted — fail fast as before
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return createMongoStorage(client.db(env.MONGO_DB ?? dbNameFromUrl(url)));
}

/**
 * Mongo storage adapter over the sched {@link Storage} seam — the "bring your
 * own history" path (vision open-question #2 answered: books keeps run history
 * in mongo). Same contract as the SQLite adapter: `storage-contract.ts` runs
 * unchanged against both, so adapter parity is test-pinned, not assumed.
 *
 * Documents use the TaskRecord/RunRecord field names verbatim (mongo is
 * schemaless — no snake_case or JSON-stringify mapping). Dates are native BSON
 * dates, JSON payloads (config/data/result/artifacts) are native BSON objects.
 * `_id` is projected out everywhere so reads match the seam types exactly.
 *
 * Claim atomicity: `findOneAndUpdate` with a `{ lockedAt: null }` filter —
 * exactly-once claim, same semantics as the SQLite conditional UPDATE.
 */
export async function createMongoStorage(db: Db, options: MongoStorageOptions = {}): Promise<Storage> {
  const client = db.client; // the owning client — the reconnect seam (Db.client is public API)
  const tasks = db.collection<TaskRecord>(options.collections?.tasks ?? 'sched_tasks');
  const runs = db.collection<RunRecord>(options.collections?.runs ?? 'sched_runs');
  const schedules = db.collection<ScheduleRecord>(options.collections?.schedules ?? 'sched_schedules');
  const webhooks = db.collection<WebhookRecord>(options.collections?.webhooks ?? 'sched_webhooks');
  const deliveries = db.collection<DeliveryRecord>(options.collections?.deliveries ?? 'sched_deliveries');
  const triggerTokens = db.collection<TriggerToken>(options.collections?.triggerTokens ?? 'sched_trigger_tokens');

  // Retention/query indexes — matches the SQLite adapter's (idx_due, idx_runs_task,
  // idx_runs_started) plus the admin-API sort indexes (prod defect 2, books
  // post-cutover 2026-08-22): listTasks sorts by {name:1} and listRuns by
  // {startedAt:-1} — without dedicated indexes Mongo falls back to an in-memory
  // sort, which at 55k+ runs exceeds the 32MB sort cap (MongoDB 4.2) and makes
  // /api/tasks + /api/runs error out. {startedAt:-1} doubles as the SQL adapters'
  // idx_runs_started for the RunFilter since/until window (R4) — MongoDB walks a
  // descending index in reverse, so no second index is needed.
  // One createIndexes command per collection (in parallel): a per-index await
  // would be 14 round trips on every open — noticeable under docker-on-Windows.
  await Promise.all([
    tasks.createIndexes([{ key: { nextRunAt: 1 } }, { key: { name: 1 } }]),
    runs.createIndexes([
      { key: { taskName: 1, startedAt: 1 } },
      { key: { startedAt: -1 } },
      { key: { scheduleId: 1 } },
    ]),
    schedules.createIndexes([
      { key: { taskName: 1 } },
      // K16/AC4 unique indexes (created in init, before any inserts — create-if-absent
      // and token uniqueness depend on them; a plain find-then-insert would race).
      { key: { id: 1 }, unique: true },
    ]),
    webhooks.createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { taskName: 1 } },
      { key: { dedupKey: 1 }, unique: true, partialFilterExpression: { dedupKey: { $type: 'string' } } },
    ]),
    deliveries.createIndexes([
      { key: { webhookId: 1, deliveryId: 1 }, unique: true },
      { key: { webhookId: 1, receivedAt: -1 } },
      { key: { scheduleId: 1 } },
    ]),
    triggerTokens.createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { tokenHash: 1 }, unique: true },
    ]),
  ]);

  const NO_ID = { projection: { _id: 0 } };

  // F&F r8 F2: legacy DBs (storage-mongo 0.2.x, e.g. books) hold the schedule
  // ON the task document (TaskRecord verbatim — mongo is schemaless, no schema
  // version to pin). The engine ticks only schedule rows, so on first open
  // against such a DB we synthesize one schedule per task-with-schedule —
  // id = dedupKey = task name, runtime state copied, data from config.data ??
  // config.body (mirrors the sqlite adapter). Idempotent guard: only when the
  // schedules collection is empty; replaceOne upsert adds a second safety net.
  if ((await schedules.countDocuments({})) === 0) {
    const legacy = (await tasks.find({ schedule: { $ne: null } }, NO_ID).toArray()) as TaskRecord[];
    for (const task of legacy) {
      const config = task.config ?? {};
      await schedules.replaceOne(
        { id: task.name },
        {
          id: task.name,
          taskName: task.name,
          schedule: task.schedule!,
          tz: task.tz,
          data: (config.data as unknown) ?? (config.body as unknown) ?? null,
          externalId: null,
          dedupKey: task.name,
          nextRunAt: task.nextRunAt,
          lastRunAt: task.lastRunAt,
          lockedAt: task.lockedAt,
          failCount: task.failCount,
          priority: task.priority,
          retry: task.retry,
          onOverlap: task.onOverlap ?? null,
          retryCount: task.retryCount,
          lastRunId: task.lastRunId,
          paused: task.paused,
          disabled: task.disabled,
          fileManaged: true,
        },
        { upsert: true },
      );
    }
  }

  /** mongo rejects undefined in $set — normalize to explicit null (contract null-parity). */
  const clean = (patch: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) out[k] = v;
    }
    return out;
  };

  return withConnectionRetry(
    {
      // --- tasks ---
      async upsertTask(task) {
      await tasks.replaceOne({ name: task.name }, task, { upsert: true });
    },

    async getTask(name) {
      return tasks.findOne({ name }, NO_ID);
    },

    async listTasks(filter: TaskListFilter = {}) {
      return tasks
        .find({}, NO_ID)
        .sort({ name: 1 })
        .skip(filter.offset ?? 0)
        .limit(Math.min(filter.limit ?? 100, 1000))
        .toArray();
    },

    async deleteTask(name) {
      await tasks.deleteOne({ name });
    },

    // --- schedules ---
    async createSchedule(schedule) {
      // dedupKey is the stable handle for imperative upserts: a create whose
      // dedupKey already exists updates that row (id preserved), never a dup.
      if (schedule.dedupKey !== null && schedule.dedupKey !== undefined) {
        const existing = await schedules.findOne({ dedupKey: schedule.dedupKey }, NO_ID);
        if (existing && existing.id !== schedule.id) {
          await schedules.replaceOne({ id: existing.id }, { ...schedule, id: existing.id }, { upsert: true });
          return (await schedules.findOne({ id: existing.id }, NO_ID)) as ScheduleRecord;
        }
      }
      await schedules.replaceOne({ id: schedule.id }, schedule, { upsert: true });
      return (await schedules.findOne({ id: schedule.id }, NO_ID)) as ScheduleRecord;
    },

    async getSchedule(id) {
      return schedules.findOne({ id }, NO_ID) as Promise<ScheduleRecord | null>;
    },

    async updateSchedule(id, patch) {
      const { id: _id, ...rest } = patch; // id is the identity, never patchable
      await schedules.updateOne({ id }, { $set: clean(rest as Record<string, unknown>) });
    },

    async deleteSchedule(id) {
      await schedules.deleteOne({ id });
    },

    async listSchedules(filter: ScheduleListFilter = {}) {
      const q: Record<string, unknown> = {};
      if (filter.taskName !== undefined) q.taskName = filter.taskName;
      return schedules
        .find(q, NO_ID)
        .sort({ id: 1 })
        .skip(filter.offset ?? 0)
        .limit(Math.min(filter.limit ?? 100, 1000))
        .toArray();
    },

    // --- schedule tick loop ---
    async listDueSchedules(now) {
      // per-task ceiling: a task's schedules are serialized — nothing is due
      // while any sibling schedule of the same task is locked.
      const locked = await schedules.find({ lockedAt: { $ne: null } }, { projection: { taskName: 1 } }).toArray();
      const lockedTasks = locked.map((d) => d.taskName as string);
      const ceiling = lockedTasks.length > 0 ? { taskName: { $nin: lockedTasks } } : {};
      return schedules
        .find({ nextRunAt: { $lte: now }, lockedAt: null, paused: false, disabled: false, ...ceiling }, NO_ID)
        .sort({ priority: -1, nextRunAt: 1 })
        .toArray();
    },

    async claimSchedule(id, now) {
      const claimed = await schedules.findOneAndUpdate(
        // per-task ceiling in the same atomic op: no sibling schedule locked
        {
          id,
          lockedAt: null,
          paused: false,
          disabled: false,
          taskName: { $nin: (await schedules.find({ lockedAt: { $ne: null } }, { projection: { taskName: 1 } }).toArray()).map((d) => d.taskName as string) },
        },
        { $set: { lockedAt: now } },
        { includeResultMetadata: false },
      );
      return claimed !== null;
    },

    async completeSchedule(id, result: CompleteResult) {
      await schedules.updateOne(
        { id },
        {
          $set: {
            nextRunAt: result.nextRunAt,
            lastRunAt: result.lastRunAt,
            lockedAt: null,
            ...(result.retryCount !== undefined ? { retryCount: result.retryCount } : {}),
            ...(result.lastRunId !== undefined ? { lastRunId: result.lastRunId } : {}),
          },
          $inc: { failCount: result.failed ? 1 : 0 },
        },
      );
    },

    async reapZombieScheduleLocks(olderThan) {
      const res = await schedules.updateMany(
        { lockedAt: { $lt: olderThan } },
        { $set: { lockedAt: null }, $inc: { failCount: 1 } },
      );
      return res.modifiedCount;
    },

    async refreshScheduleLock(id, now) {
      // matchedCount, not modifiedCount: a refresh landing in the same
      // millisecond writes an identical value and must still count as refreshed.
      const res = await schedules.updateOne({ id, lockedAt: { $ne: null } }, { $set: { lockedAt: now } });
      return res.matchedCount > 0;
    },

    async clearScheduleLocks() {
      const res = await schedules.updateMany({ lockedAt: { $ne: null } }, { $set: { lockedAt: null } });
      return res.modifiedCount;
    },

    // --- tick loop ---
    async listDueTasks(now) {
      return tasks
        .find({ nextRunAt: { $lte: now }, lockedAt: null, paused: false, disabled: false }, NO_ID)
        .sort({ priority: -1, nextRunAt: 1 })
        .toArray();
    },

    async claimTask(name, now) {
      const claimed = await tasks.findOneAndUpdate(
        { name, lockedAt: null, paused: false, disabled: false },
        { $set: { lockedAt: now } },
        { includeResultMetadata: false },
      );
      return claimed !== null;
    },

    async completeTask(name, result: CompleteResult) {
      await tasks.updateOne(
        { name },
        {
          $set: {
            nextRunAt: result.nextRunAt,
            lastRunAt: result.lastRunAt,
            lockedAt: null,
            ...(result.retryCount !== undefined ? { retryCount: result.retryCount } : {}),
            ...(result.lastRunId !== undefined ? { lastRunId: result.lastRunId } : {}),
          },
          $inc: { failCount: result.failed ? 1 : 0 },
        },
      );
    },

    async reapZombieLocks(olderThan) {
      const res = await tasks.updateMany(
        { lockedAt: { $lt: olderThan } },
        { $set: { lockedAt: null }, $inc: { failCount: 1 } },
      );
      return res.modifiedCount;
    },

    async refreshLock(name, now) {
      await tasks.updateOne({ name, lockedAt: { $ne: null } }, { $set: { lockedAt: now } });
    },

    async clearLocks() {
      const res = await tasks.updateMany({ lockedAt: { $ne: null } }, { $set: { lockedAt: null } });
      return res.modifiedCount;
    },

    // --- run history ---
    async createRun(run) {
      // insertOne mutates its argument (adds _id in-place) — insert a copy so
      // the caller's object stays pristine (the contract suite asserts against
      // its own shared fixtures, which must not gain a stray _id).
      await runs.insertOne({ ...run });
    },

    async getRun(runId) {
      // projection {_id: 0} strips _id at runtime — the cast is honest
      return runs.findOne({ id: runId }, NO_ID) as Promise<RunRecord | null>;
    },

    async updateRun(runId, patch: RunUpdate) {
      await runs.updateOne({ id: runId }, { $set: patch });
    },

    async finishRun(runId, finish: RunFinish) {
      await runs.updateOne(
        { id: runId },
        { $set: { ...finish, finishedAt: new Date() } },
      );
    },

    async deleteRun(runId) {
      await runs.deleteOne({ id: runId });
    },

    async pruneRuns({ olderThan, temporary }) {
      const res = await runs.deleteMany({
        finishedAt: { $lt: olderThan },
        temporary,
        status: { $in: ['succeeded', 'failed', 'cancelled'] },
      });
      return res.deletedCount;
    },

    async listRuns(filter: RunFilter = {}) {
      const q: Record<string, unknown> = {};
      if (filter.taskName !== undefined) q.taskName = filter.taskName;
      if (filter.status !== undefined) q.status = filter.status;
      if (filter.runner !== undefined) q.runner = filter.runner;
      if (filter.scheduleId !== undefined) q.scheduleId = filter.scheduleId;
      // Start-time window, both bounds inclusive — served by the {startedAt:-1} index.
      // Raw Dates (not epoch ms like the SQL adapters): RunRecord.startedAt is a
      // Date and documents are stored verbatim, so startedAt is a BSON Date and
      // the same {startedAt:-1} index serves the range scan.
      if (filter.since !== undefined || filter.until !== undefined) {
        q.startedAt = {
          ...(filter.since !== undefined ? { $gte: filter.since } : {}),
          ...(filter.until !== undefined ? { $lte: filter.until } : {}),
        };
      }
      return runs
        .find(q, NO_ID)
        .sort({ startedAt: -1 })
        .skip(filter.offset ?? 0)
        .limit(Math.min(filter.limit ?? 100, 1000))
        .toArray();
    },

    // --- incoming webhooks ---
    async createWebhook(webhook) {
      // replaceOne upsert by id: a dedupKey held by ANOTHER id trips the partial
      // unique index (11000) and rejects — never silently merges rows.
      await webhooks.replaceOne({ id: webhook.id }, { ...webhook }, { upsert: true });
    },

    async getWebhook(id) {
      return webhooks.findOne({ id }, NO_ID) as Promise<WebhookRecord | null>;
    },

    async updateWebhook(id, patch) {
      const { id: _id, ...rest } = patch; // id is the identity, never patchable
      await webhooks.updateOne({ id }, { $set: clean(rest) });
    },

    async deleteWebhook(id) {
      await webhooks.deleteOne({ id });
    },

    async listWebhooks(filter = {}) {
      return webhooks
        .find({}, NO_ID)
        .sort({ id: 1 })
        .skip(filter.offset ?? 0)
        .limit(Math.min(filter.limit ?? 100, 1000))
        .toArray();
    },

    // --- webhook deliveries ---
    async recordDelivery(delivery) {
      try {
        await deliveries.insertOne({ ...delivery });
        return { created: true };
      } catch (err) {
        if (isDuplicateKey(err)) return { created: false };
        throw err;
      }
    },

    async getDeliveryByKey(webhookId, deliveryId) {
      return deliveries.findOne({ webhookId, deliveryId }, NO_ID) as Promise<DeliveryRecord | null>;
    },

    async getDelivery(id) {
      return deliveries.findOne({ id }, NO_ID) as Promise<DeliveryRecord | null>;
    },

    async listDeliveries(filter = {}) {
      const q: Record<string, unknown> = {};
      if (filter.webhookId !== undefined) q.webhookId = filter.webhookId;
      if (filter.status !== undefined) q.status = filter.status;
      return deliveries
        .find(q, NO_ID)
        .sort({ receivedAt: -1, id: 1 })
        .skip(filter.offset ?? 0)
        .limit(Math.min(filter.limit ?? 100, 1000))
        .toArray();
    },

    async updateDelivery(id, cas) {
      const { id: _id, ...rest } = cas.patch; // id is the identity, never patchable
      const updated = await deliveries.findOneAndUpdate(
        { id, status: cas.expect },
        { $set: clean(rest as Record<string, unknown>) },
        { includeResultMetadata: false },
      );
      return updated !== null;
    },

    async pruneDeliveries({ olderThan }) {
      const candidates = await deliveries
        .find(
          { status: { $in: TERMINAL_DELIVERY }, receivedAt: { $lt: olderThan } },
          { projection: { _id: 1, scheduleId: 1 } },
        )
        .toArray();
      if (candidates.length === 0) return 0;
      const scheduleIds = [
        ...new Set(candidates.map((c) => c.scheduleId as string | null).filter((x): x is string => x !== null)),
      ];
      const existing = new Set<string>(
        scheduleIds.length === 0
          ? []
          : (
              await schedules
                .find({ id: { $in: scheduleIds } }, { projection: { _id: 0, id: 1 } })
                .toArray()
            ).map((s) => s.id as string),
      );
      const toDelete = candidates
        .filter((c) => {
          const sid = c.scheduleId as string | null;
          return sid === null || !existing.has(sid);
        })
        .map((c) => c._id);
      if (toDelete.length === 0) return 0;
      // Re-assert the K10 predicate in the delete itself (narrows the window
      // against a concurrent delivery transition / slot creation).
      const res = await deliveries.deleteMany({
        _id: { $in: toDelete },
        status: { $in: TERMINAL_DELIVERY },
        receivedAt: { $lt: olderThan },
      } as Record<string, unknown>);
      return res.deletedCount;
    },

    // --- derived webhook slots ---
    async createDerivedSlot(schedule) {
      try {
        await schedules.insertOne({ ...schedule });
        return { created: true };
      } catch (err) {
        if (isDuplicateKey(err)) return { created: false };
        throw err;
      }
    },

    async pruneDerivedSlots() {
      const slots = await schedules
        .find({ id: { $regex: '^wh:' }, lockedAt: null }, { projection: { _id: 1, id: 1 } })
        .toArray();
      if (slots.length === 0) return 0;
      const slotIds = slots.map((s) => s.id as string);
      const webhookIds = [...new Set(slotIds.map((id) => derivedWebhookId(id)).filter((x): x is string => x !== null && x !== ''))];
      const [liveDeliveries, existingWebhooks] = await Promise.all([
        deliveries
          .find(
            { scheduleId: { $in: slotIds }, status: 'scheduled' },
            { projection: { _id: 0, scheduleId: 1 } },
          )
          .toArray(),
        webhookIds.length === 0
          ? Promise.resolve([])
          : webhooks
              .find({ id: { $in: webhookIds } }, { projection: { _id: 0, id: 1 } })
              .toArray(),
      ]);
      const liveSlots = new Set(liveDeliveries.map((d) => d.scheduleId as string));
      const liveWebhooks = new Set(existingWebhooks.map((w) => w.id as string));
      const toDelete = slots
        .filter((s) => {
          const id = s.id as string;
          const webhookId = derivedWebhookId(id);
          const live = webhookId !== null && webhookId !== '' && liveWebhooks.has(webhookId) && liveSlots.has(id);
          return !live;
        })
        .map((s) => s._id);
      if (toDelete.length === 0) return 0;
      // Re-assert lockedAt: null in the delete so a slot locked in between is kept.
      const res = await schedules.deleteMany({
        _id: { $in: toDelete },
        lockedAt: null,
      } as Record<string, unknown>);
      return res.deletedCount;
    },

    // --- trigger tokens ---
    async createTriggerToken(token) {
      await triggerTokens.insertOne({ ...token });
    },

    async getTriggerTokenByHash(tokenHash) {
      return triggerTokens.findOne({ tokenHash }, NO_ID) as Promise<TriggerToken | null>;
    },

    async listTriggerTokens(filter = {}) {
      return triggerTokens
        .find({}, NO_ID)
        .sort({ id: 1 })
        .skip(filter.offset ?? 0)
        .limit(Math.min(filter.limit ?? 100, 1000))
        .toArray();
    },

    async revokeTriggerToken(id, revokedAt = new Date()) {
      await triggerTokens.updateOne({ id }, { $set: { revokedAt } });
    },

    async touchTriggerToken(id, at) {
      await triggerTokens.updateOne({ id }, { $set: { lastUsedAt: at } });
    },
    },
    client,
  );
}

/**
 * Wrap every storage op so a connection-class failure (dead pool, dropped
 * socket, recreated server) forces a fresh topology and retries — the daemon's
 * sync/tick/poll loops must not run against a stale connection for hours
 * (books prod 2026-08-24: `connection 6 to … closed`, tasks not scheduled,
 * no alerts — the driver's SDAM never rebuilt the pool). Non-connection errors
 * propagate unchanged. Retry is bounded (maxRetries) so a genuinely-down mongo
 * still surfaces as an op failure, not an infinite hang.
 */
function withConnectionRetry<T extends object>(
  storage: T,
  client: MongoClient,
  maxRetries = 2,
): T {
  const src = storage as Record<string, unknown>;
  const wrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(src)) {
    if (typeof value === 'function') {
      const fn = value as (...args: unknown[]) => unknown;
      wrapped[key] = async (...args: unknown[]) => {
        let lastErr: unknown;
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          try {
            return await fn(...args);
          } catch (err) {
            lastErr = err;
            if (!isConnectionError(err) || attempt >= maxRetries) throw err;
            // close() drops the dead pool (idempotent — safe when already
            // closed); connect() rebuilds the topology and re-resolves DNS
            // (the container-recreate case). Verified on mongodb 6.21: connect
            // after close is supported — it creates a fresh Topology.
            await client.close().catch(() => {});
            await client.connect();
          }
        }
        throw lastErr;
      };
    } else {
      wrapped[key] = value;
    }
  }
  return wrapped as T;
}
