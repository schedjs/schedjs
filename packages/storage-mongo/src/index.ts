import type { Db } from 'mongodb';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { assertApiKeyInvariant, defaultScopeResolver, resolveScope } from '@schedjs/core';
import type {
  ScopeResolver,
  ApiKeyLookup,
  ApiKeyRecord,
  CompleteResult,
  PolicyRecord,
  AuditRecord,
  SecretRecord,
  SourceRecord,
  SourceTaskDriftRecord,
  SourceTokenRecord,
  DeliveryRecord,
  RunFilter,
  RunFinish,
  RunUpdate,
  ScheduleListFilter,
  ScheduleRecord,
  SessionLookup,
  SessionRecord,
  Storage,
  TaskListFilter,
  RunRecord,
  TaskRecord,
  TriggerToken,
  UserRecord,
  WebhookRecord,
  ClaimedOutboundDelivery,
  OutboundDeliveryListResult,
  OutboundDeliveryRecord,
  OutboundEventListResult,
  OutboundEventRecord,
  OutboundStats,
  OutboundSubscriptionRecord,
  PruneOutboundResult,
} from '@schedjs/core';

export interface MongoStorageOptions {
  /** Collection names. Default: 'sched_tasks' / 'sched_runs' / 'sched_schedules' / 'sched_webhooks' / 'sched_deliveries' / 'sched_trigger_tokens' (+ the scoped source/secret/policy/audit collections). */
  collections?: {
    tasks?: string;
    runs?: string;
    schedules?: string;
    webhooks?: string;
    deliveries?: string;
    triggerTokens?: string;
    users?: string;
    apiKeys?: string;
    sessions?: string;
    sources?: string;
    sourceTokens?: string;
    secrets?: string;
    policy?: string;
    sourceAudit?: string;
    sourceTaskDrift?: string;
    outboundSubscriptions?: string;
    outboundEvents?: string;
    outboundDeliveries?: string;
  };
  /** Scope resolver for the scope seam; OSS default resolves the constant 'default'. */
  scopeResolver?: ScopeResolver;
}

/**
 * Scope seam migration default (requirements:197 §16.3, task:5784): legacy docs
 * written before the seam are backfilled with this value on open.
 */
const SCOPE_DEFAULT = 'default';

/** True when `err` is a mongo duplicate-key error (code 11000). */
function isDuplicateKey(err: unknown): boolean {
  const e = err as { code?: number } | null;
  return e?.code === 11000;
}

/** Clamp a list limit: 1..200, default 50 (non-finite input falls back to the default). */
function clampOutboundLimit(limit: number | undefined): number {
  const raw = Math.trunc(limit ?? 50);
  return Math.min(200, Math.max(1, Number.isFinite(raw) ? raw : 50));
}

/** Binary id order (matches the C-locale SQL adapters, unlike localeCompare). */
function compareOutboundIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Keyset cursor: base64url JSON — events {a: occurredAt ISO, i: id}, deliveries {c: createdAt ISO, i: id}. */
function encodeOutboundCursor(payload: { a?: string; c?: string; i: string }): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeOutboundCursor(cursor: string): { a?: string; c?: string; i: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new Error('invalid-cursor');
  }
  if (typeof parsed !== 'object' || parsed === null) throw new Error('invalid-cursor');
  const { a, c, i } = parsed as { a?: unknown; c?: unknown; i?: unknown };
  if (typeof i !== 'string') throw new Error('invalid-cursor');
  if (a !== undefined && typeof a !== 'string') throw new Error('invalid-cursor');
  if (c !== undefined && typeof c !== 'string') throw new Error('invalid-cursor');
  return { ...(a === undefined ? {} : { a }), ...(c === undefined ? {} : { c }), i };
}

/** Legacy TriggerToken view of an api_keys doc with scope=trigger (requirements:211). */
function apiKeyToTriggerToken(key: ApiKeyRecord): TriggerToken {
  return {
    id: key.id,
    taskName: key.taskName ?? '',
    label: key.label,
    tokenHash: key.keyHash,
    createdAt: key.createdAt,
    expiresAt: key.expiresAt,
    revokedAt: key.revokedAt,
    lastUsedAt: key.lastUsedAt,
  };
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
  const users = db.collection<UserRecord>(options.collections?.users ?? 'sched_users');
  const apiKeys = db.collection<ApiKeyRecord>(options.collections?.apiKeys ?? 'sched_api_keys');
  const sessions = db.collection<SessionRecord>(options.collections?.sessions ?? 'sched_sessions');
  const sources = db.collection(options.collections?.sources ?? 'sched_sources');
  const sourceTokens = db.collection(options.collections?.sourceTokens ?? 'sched_source_tokens');
  const secrets = db.collection(options.collections?.secrets ?? 'sched_secrets');
  const policy = db.collection(options.collections?.policy ?? 'sched_policy');
  const sourceAudit = db.collection(options.collections?.sourceAudit ?? 'sched_source_audit');
  const sourceTaskDrift = db.collection(options.collections?.sourceTaskDrift ?? 'sched_source_task_drift');
  const outboundSubscriptions = db.collection<OutboundSubscriptionRecord>(
    options.collections?.outboundSubscriptions ?? 'sched_outbound_subscriptions',
  );
  const outboundEvents = db.collection<OutboundEventRecord>(
    options.collections?.outboundEvents ?? 'sched_outbound_events',
  );
  const outboundDeliveries = db.collection<OutboundDeliveryRecord>(
    options.collections?.outboundDeliveries ?? 'sched_outbound_deliveries',
  );
  const legacyCollections = [tasks, runs, schedules, webhooks, deliveries, triggerTokens];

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
    users.createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { login: 1 }, unique: true },
      { key: { scope: 1 } },
    ]),
    apiKeys.createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { keyHash: 1 }, unique: true },
      { key: { taskName: 1 } },
      { key: { subjectUserId: 1 } },
      { key: { scope: 1 } },
    ]),
    sessions.createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { tokenHash: 1 }, unique: true },
      { key: { userId: 1 } },
      { key: { scope: 1 } },
    ]),
    sources.createIndexes([{ key: { id: 1 }, unique: true }, { key: { scope: 1 } }]),
    sourceTokens.createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { tokenHash: 1 }, unique: true },
      { key: { sourceId: 1 } },
      { key: { scope: 1 } },
    ]),
    secrets.createIndexes([{ key: { name: 1 }, unique: true }, { key: { scope: 1 } }]),
    policy.createIndexes([{ key: { id: 1 }, unique: true }, { key: { scope: 1 } }]),
    sourceAudit.createIndexes([{ key: { sourceId: 1, at: -1 } }, { key: { at: -1 } }, { key: { scope: 1 } }]),
    sourceTaskDrift.createIndexes([
      { key: { sourceId: 1, taskName: 1, digest: 1 }, unique: true },
      { key: { scope: 1 } },
    ]),
    // Outbound webhooks (requirements:265 AC4, task:6069) — collections + the C1
    // index set, created on every open (idempotent; names mirror the C1 names).
    outboundSubscriptions.createIndexes([
      { name: 'idx_outbound_subs_id', key: { id: 1 }, unique: true },
      {
        name: 'idx_outbound_subs_dedup',
        key: { dedupKey: 1 },
        unique: true,
        partialFilterExpression: { dedupKey: { $type: 'string' } },
      },
    ]),
    outboundEvents.createIndexes([
      { name: 'idx_outbound_events_id', key: { id: 1 }, unique: true },
      { name: 'idx_outbound_events_type_at', key: { type: 1, occurredAt: -1 } },
      { name: 'idx_outbound_events_at', key: { occurredAt: -1 } },
      { name: 'idx_outbound_events_fanout', key: { fanoutDone: 1 } },
    ]),
    outboundDeliveries.createIndexes([
      { name: 'idx_outbound_del_id', key: { id: 1 }, unique: true },
      { name: 'idx_outbound_del_sub_at', key: { subscriptionId: 1, createdAt: -1 } },
      { name: 'idx_outbound_del_claim', key: { status: 1, nextAttemptAt: 1, createdAt: 1, id: 1 } },
      { name: 'idx_outbound_del_lease', key: { status: 1, leaseUntil: 1 } },
      { name: 'idx_outbound_del_event', key: { eventId: 1 } },
      { name: 'idx_outbound_del_event_sub', key: { eventId: 1, subscriptionId: 1 }, unique: true },
    ]),
    // Scope backfill (task:5784): legacy docs written before the seam carry no
    // `scope` field — mongo has no column DEFAULT, so the one-shot updateMany is
    // the migration. Idempotent by filter; the new collections are created by
    // the seam itself (every write stamps scope), so only the 6 legacy ones run
    // it. Folded into the same parallel batch so an open costs no extra round trip.
    ...legacyCollections.map((c) =>
      c.updateMany({ scope: { $exists: false } }, { $set: { scope: SCOPE_DEFAULT } }),
    ),
  ]);

  // Existing unique indexes are deliberately unchanged (not widened with scope):
  // the seam does not promise cross-scope name independence (requirements:197 §16.3).
  const NO_ID = { projection: { _id: 0, scope: 0 } };
  // api_keys carries its OWN `scope` field (key scope: trigger|viewer|operator|admin —
  // requirements:211), so the tenant seam value lives in `tenantScope` instead.
  const API_KEY_NO_ID = { projection: { _id: 0, tenantScope: 0 } };
  // Writes stamp the resolved scope; OSS resolves the constant default.
  const scopeResolver = options.scopeResolver ?? defaultScopeResolver;
  const scoped = <T extends object>(doc: T): T & { scope: string } => ({
    scope: resolveScope(scopeResolver),
    ...doc,
  });
  /** mongo rejects undefined in $set — normalize to explicit null (contract null-parity). */
  const clean = (patch: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) out[k] = v;
    }
    return out;
  };
  /**
   * Scope-aware upsert: an INSERT stamps the resolved scope ($setOnInsert), an
   * update of an existing document only sets the record fields — scope is
   * ownership and never moves on re-upsert (same rule as the SQL adapters).
   */
  const upsertScoped = (doc: object) => ({
    $set: clean(doc as Record<string, unknown>),
    $setOnInsert: { scope: resolveScope(scopeResolver) },
  });

  // Schema step (task:5827, requirements:211 AC7): legacy trigger_tokens docs
  // (pre-api_keys deployments) move into api_keys scope=trigger. Upsert by
  // keyHash is both the idempotency and the concurrency gate: the unique
  // {keyHash:1} index dedupes two simultaneous starts (E11000 on the loser is
  // swallowed), and $setOnInsert leaves an existing api_keys doc untouched.
  // The legacy trigger_tokens collection is NOT dropped (next-major decision).
  // stream in batches instead of loading the whole legacy table into memory
  const legacyCursor = triggerTokens.find({}).batchSize(500);
  for await (const doc of legacyCursor) {
    const t = doc as unknown as TriggerToken & { scope?: string };
    try {
      await apiKeys.updateOne(
        { keyHash: t.tokenHash },
        {
          $setOnInsert: {
            id: t.id,
            label: t.label,
            keyHash: t.tokenHash,
            prefix: null,
            scope: 'trigger',
            taskName: t.taskName,
            subjectUserId: null,
            createdBy: null,
            createdAt: t.createdAt,
            expiresAt: t.expiresAt ?? null,
            revokedAt: t.revokedAt ?? null,
            lastUsedAt: t.lastUsedAt ?? null,
            tenantScope: t.scope ?? SCOPE_DEFAULT,
          },
        },
        { upsert: true },
      );
    } catch (err) {
      // concurrent starter inserted the same keyHash (or an id collision) — skip
      if (!isDuplicateKey(err)) throw err;
    }
  }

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
      await schedules.updateOne(
        { id: task.name },
        {
          $setOnInsert: scoped({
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
          }),
        },
        { upsert: true },
      );
    }
  }

  return withConnectionRetry(
    {
      // --- outbound webhooks (task:6069; brainstorm:303 §23 C2) ---
      async upsertOutboundSubscription(sub) {
        const res = await outboundSubscriptions.updateOne({ id: sub.id }, upsertScoped(sub), { upsert: true });
        return { created: res.upsertedCount > 0 };
      },

      async getOutboundSubscription(id) {
        return (await outboundSubscriptions.findOne({ id }, NO_ID));
      },

      async listOutboundSubscriptions() {
        return (await outboundSubscriptions.find({}, NO_ID).sort({ id: 1 }).toArray());
      },

      async deleteOutboundSubscription(id) {
        return (await outboundSubscriptions.deleteOne({ id })).deletedCount > 0;
      },

      async updateOutboundSubscription(id, cas) {
        const filter: Record<string, unknown> = { id };
        const expect = cas.expect ?? {};
        if (expect.disabled !== undefined) filter.disabled = expect.disabled;
        if (expect.disabledBy !== undefined) filter.disabledBy = expect.disabledBy;
        if (expect.secret !== undefined) filter.secret = expect.secret;
        const patch = clean(cas.patch as unknown as Record<string, unknown>);
        if (Object.keys(patch).length === 0) return (await outboundSubscriptions.countDocuments(filter)) > 0;
        const res = await outboundSubscriptions.updateOne(filter, { $set: patch });
        return res.matchedCount === 1;
      },

      async rotateOutboundSecret(id, rotation) {
        const res = await outboundSubscriptions.updateOne(
          { id, secret: rotation.expectSecret },
          {
            $set: {
              secret: rotation.newSecret,
              previousSecret: rotation.previousSecret,
              previousSecretExpiresAt: rotation.previousSecretExpiresAt,
              updatedAt: rotation.updatedAt,
            },
          },
        );
        return res.matchedCount === 1;
      },

      async appendOutboundEvent(event) {
        try {
          await outboundEvents.insertOne(scoped({ ...event }));
          return { created: true };
        } catch (err) {
          if (isDuplicateKey(err)) return { created: false };
          throw err;
        }
      },

      async updateOutboundEvent(id, cas) {
        const filter: Record<string, unknown> = { id };
        if (cas.expect.fanoutDone !== undefined) filter.fanoutDone = cas.expect.fanoutDone;
        if (cas.expect.fanoutAttempts !== undefined) filter.fanoutAttempts = cas.expect.fanoutAttempts;
        const patch = clean(cas.patch as unknown as Record<string, unknown>);
        if (Object.keys(patch).length === 0) return (await outboundEvents.countDocuments(filter)) > 0;
        const res = await outboundEvents.updateOne(filter, { $set: patch });
        return res.matchedCount === 1;
      },

      async getOutboundEvent(id) {
        return (await outboundEvents.findOne({ id }, NO_ID));
      },

      async listOutboundEvents(filter = {}) {
        const limit = clampOutboundLimit(filter.limit);
        const q: Record<string, unknown> = {};
        if (filter.type !== undefined) q.type = filter.type;
        if (filter.taskName !== undefined) q.taskName = filter.taskName;
        if (filter.scheduleId !== undefined) q.scheduleId = filter.scheduleId;
        if (filter.since !== undefined || filter.until !== undefined) {
          q.occurredAt = {
            ...(filter.since !== undefined ? { $gte: filter.since } : {}),
            ...(filter.until !== undefined ? { $lt: filter.until } : {}),
          };
        }
        if (filter.cursor !== undefined) {
          const { a, i } = decodeOutboundCursor(filter.cursor);
          if (a === undefined) throw new Error('invalid-cursor');
          const aDate = new Date(a);
          if (Number.isNaN(aDate.getTime())) throw new Error('invalid-cursor');
          q.$or = [{ occurredAt: { $lt: aDate } }, { occurredAt: aDate, id: { $lt: i } }];
        }
        const rows = (await outboundEvents
          .find(q, NO_ID)
          .sort({ occurredAt: -1, id: -1 })
          .limit(limit + 1)
          .toArray());
        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        const last = page[page.length - 1];
        const result: OutboundEventListResult = {
          items: page,
          nextCursor:
            hasMore && last
              ? encodeOutboundCursor({ a: last.occurredAt.toISOString(), i: last.id })
              : null,
        };
        return result;
      },

      async createOutboundDelivery(delivery) {
        try {
          await outboundDeliveries.insertOne(scoped({ ...delivery }));
          return { created: true };
        } catch (err) {
          if (isDuplicateKey(err)) return { created: false };
          throw err;
        }
      },

      async getOutboundDelivery(id) {
        return (await outboundDeliveries.findOne({ id }, NO_ID));
      },

      async listOutboundDeliveries(filter = {}) {
        const limit = clampOutboundLimit(filter.limit);
        const q: Record<string, unknown> = {};
        if (filter.subscriptionId !== undefined) q.subscriptionId = filter.subscriptionId;
        if (filter.status !== undefined) q.status = filter.status;
        if (filter.eventId !== undefined) q.eventId = filter.eventId;
        if (filter.eventType !== undefined) {
          const ids = (await outboundEvents.distinct('id', { type: filter.eventType })) as string[];
          // both filters given → intersect instead of letting eventType clobber eventId
          q.eventId =
            filter.eventId !== undefined
              ? { $in: ids.includes(filter.eventId) ? [filter.eventId] : [] }
              : { $in: ids };
        }
        if (filter.cursor !== undefined) {
          const { c, i } = decodeOutboundCursor(filter.cursor);
          if (c === undefined) throw new Error('invalid-cursor');
          const cDate = new Date(c);
          if (Number.isNaN(cDate.getTime())) throw new Error('invalid-cursor');
          q.$or = [{ createdAt: { $lt: cDate } }, { createdAt: cDate, id: { $lt: i } }];
        }
        const rows = (await outboundDeliveries
          .find(q, NO_ID)
          .sort({ createdAt: -1, id: -1 })
          .limit(limit + 1)
          .toArray());
        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        const last = page[page.length - 1];
        const result: OutboundDeliveryListResult = {
          items: page,
          nextCursor:
            hasMore && last
              ? encodeOutboundCursor({ c: last.createdAt.toISOString(), i: last.id })
              : null,
        };
        return result;
      },

      async updateOutboundDelivery(id, cas) {
        const filter: Record<string, unknown> = { id };
        if (cas.expect.status !== undefined) filter.status = cas.expect.status;
        if (cas.expect.leaseToken !== undefined) filter.leaseToken = cas.expect.leaseToken;
        const patch = clean(cas.patch as unknown as Record<string, unknown>);
        if (Object.keys(patch).length === 0) return (await outboundDeliveries.countDocuments(filter)) > 0;
        const res = await outboundDeliveries.updateOne(filter, { $set: patch });
        return res.matchedCount === 1;
      },

      async claimOutboundDeliveries(request) {
        const { now: nowDate, limit, perSubscriptionLimit, leaseToken, leaseMs } = request;
        if (limit <= 0) return [];
        const subs = new Map<string, { paused: boolean; disabled: boolean; timeoutMs: number | null }>();
        for (const row of await outboundSubscriptions
          .find({}, { projection: { _id: 0, id: 1, paused: 1, disabled: 1, timeoutMs: 1 } })
          .toArray()) {
          subs.set(row.id as string, {
            paused: row.paused === true,
            disabled: row.disabled === true,
            timeoutMs: (row.timeoutMs as number | null) ?? null,
          });
        }
        const pausedIds = [...subs.entries()].filter(([, s]) => s.paused).map(([id]) => id);
        const candidateQuery: Record<string, unknown> = {
          $or: [
            { status: 'pending', nextAttemptAt: { $lte: nowDate } },
            { status: 'inflight', leaseUntil: { $lt: nowDate } },
          ],
        };
        if (pausedIds.length > 0) candidateQuery.subscriptionId = { $nin: pausedIds };
        const candidates = (await outboundDeliveries.find(candidateQuery, NO_ID).toArray()) as Array<Record<string, any>>;
        const isExempt = (d: Record<string, any>): boolean => {
          const sub = subs.get(d.subscriptionId as string);
          return sub === undefined || sub.disabled;
        };
        candidates.sort(
          (a, b) =>
            Number(isExempt(b)) - Number(isExempt(a)) ||
            ((a.nextAttemptAt as Date | null)?.getTime?.() ?? 0) - ((b.nextAttemptAt as Date | null)?.getTime?.() ?? 0) ||
            (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime() ||
            compareOutboundIds(a.id as string, b.id as string),
        );
        // perSubscriptionLimit counts inflight rows of the subscription in the snapshot before taking
        const inflightBySub = new Map<string, number>();
        for (const row of await outboundDeliveries
          .aggregate([{ $match: { status: 'inflight' } }, { $group: { _id: '$subscriptionId', c: { $sum: 1 } } }])
          .toArray()) {
          inflightBySub.set(row._id as string, Number(row.c));
        }
        const newTaken = new Map<string, number>();
        const selected: Array<Record<string, any>> = [];
        for (const d of candidates) {
          if (selected.length >= limit) break;
          if (isExempt(d) || d.status === 'inflight') {
            // exempt rows skip the cap; a reclaim keeps its own inflight slot
            selected.push(d);
            continue;
          }
          const taken = newTaken.get(d.subscriptionId) ?? 0;
          const cap = Math.max(0, perSubscriptionLimit - (inflightBySub.get(d.subscriptionId) ?? 0));
          if (taken >= cap) continue;
          newTaken.set(d.subscriptionId, taken + 1);
          selected.push(d);
        }
        const leaseUntil = new Date(nowDate.getTime() + leaseMs);
        const claimed: Array<Record<string, unknown>> = [];
        for (const cur of selected) {
          let applied = false;
          if (cur.status === 'inflight') {
            const seq = Number(cur.attemptLogSeq ?? 0) + 1;
            const entry = { n: seq, at: nowDate, statusCode: null, durationMs: null, error: 'lease-expired', responseBody: null };
            // $push (not $set of a snapshot copy): a concurrent attemptLog write that did
            // not bump attemptLogSeq is preserved rather than clobbered.
            const res = await outboundDeliveries.updateOne(
              { id: cur.id, status: 'inflight', leaseUntil: { $lt: nowDate }, attemptLogSeq: cur.attemptLogSeq ?? null },
              {
                $set: { attemptLogSeq: seq, leaseToken, leaseUntil },
                $push: { attemptLog: entry },
                $inc: { attempts: 1 },
              },
            );
            applied = res.modifiedCount === 1;
          } else {
            const res = await outboundDeliveries.updateOne(
              { id: cur.id, status: 'pending', nextAttemptAt: { $lte: nowDate } },
              { $set: { status: 'inflight', leaseToken, leaseUntil }, $inc: { attempts: 1 } },
            );
            applied = res.modifiedCount === 1;
          }
          if (!applied) continue; // CAS lost to another claimer
          const row = await outboundDeliveries.findOne({ id: cur.id }, NO_ID);
          if (!row) continue;
          const sub = subs.get(cur.subscriptionId);
          claimed.push({ ...(row as object), resolvedTimeoutMs: sub?.timeoutMs ?? 15000 });
        }
        return claimed as unknown as ClaimedOutboundDelivery[];
      },

      async cancelPendingOutboundDeliveries(request) {
        const res = await outboundDeliveries.updateMany(
          { subscriptionId: request.subscriptionId, status: 'pending' },
          {
            $set: {
              status: 'cancelled',
              reason: request.reason,
              finishedAt: request.now,
              leaseToken: null,
              leaseUntil: null,
            },
          },
        );
        return res.modifiedCount;
      },

      async outboundStats() {
        const [pending, inflight, dead, subscriptions, oldestPendingDoc, oldestDeadDoc, deadBy] = await Promise.all([
          outboundDeliveries.countDocuments({ status: 'pending' }),
          outboundDeliveries.countDocuments({ status: 'inflight' }),
          outboundDeliveries.countDocuments({ status: 'dead' }),
          outboundSubscriptions.countDocuments({}),
          outboundDeliveries.findOne({ status: 'pending' }, { sort: { createdAt: 1 }, projection: { createdAt: 1 } }),
          outboundDeliveries.findOne(
            { status: 'dead', finishedAt: { $ne: null } },
            { sort: { finishedAt: 1 }, projection: { finishedAt: 1 } },
          ),
          outboundDeliveries
            .aggregate([{ $match: { status: 'dead' } }, { $group: { _id: '$subscriptionId', c: { $sum: 1 } } }])
            .toArray(),
        ]);
        const deadBySubscription: Record<string, number> = {};
        for (const row of deadBy) deadBySubscription[row._id as string] = Number(row.c);
        const stats: OutboundStats = {
          pending,
          inflight,
          dead,
          oldestPendingAt: (oldestPendingDoc?.createdAt as Date | undefined) ?? null,
          oldestDeadAt: (oldestDeadDoc?.finishedAt as Date | undefined) ?? null,
          subscriptions,
          deadBySubscription,
        };
        return stats;
      },

      async pruneOutbound(filter) {
        const delRes = await outboundDeliveries.deleteMany({
          status: { $in: ['delivered', 'cancelled', 'discarded'] },
          finishedAt: { $ne: null, $lt: filter.deliveriesBefore },
        });
        // Delivery rows go first (C2 order), so "no deliveries left" is read after the delete.
        const liveEventIds = await outboundDeliveries.distinct('eventId');
        const evRes = await outboundEvents.deleteMany({
          createdAt: { $lt: filter.eventsBefore },
          fanoutDone: true,
          id: { $nin: liveEventIds },
        });
        const result: PruneOutboundResult = { deliveries: delRes.deletedCount, events: evRes.deletedCount };
        return result;
      },
      // --- tasks ---
      async upsertTask(task) {
      await tasks.updateOne({ name: task.name }, upsertScoped(task), { upsert: true });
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
          await schedules.updateOne({ id: existing.id }, upsertScoped({ ...schedule, id: existing.id }), { upsert: true });
          return (await schedules.findOne({ id: existing.id }, NO_ID)) as ScheduleRecord;
        }
      }
      await schedules.updateOne({ id: schedule.id }, upsertScoped(schedule), { upsert: true });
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
      await runs.insertOne(scoped({ ...run }));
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
      if (filter.retryOf !== undefined) q.retryOf = filter.retryOf;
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

    async countRuns(filter: RunFilter = {}) {
      const q: Record<string, unknown> = {};
      if (filter.taskName !== undefined) q.taskName = filter.taskName;
      if (filter.status !== undefined) q.status = filter.status;
      if (filter.runner !== undefined) q.runner = filter.runner;
      if (filter.scheduleId !== undefined) q.scheduleId = filter.scheduleId;
      if (filter.retryOf !== undefined) q.retryOf = filter.retryOf;
      if (filter.since !== undefined || filter.until !== undefined) {
        q.startedAt = {
          ...(filter.since !== undefined ? { $gte: filter.since } : {}),
          ...(filter.until !== undefined ? { $lte: filter.until } : {}),
        };
      }
      return runs.countDocuments(q);
    },

    // --- incoming webhooks ---
    async createWebhook(webhook) {
      // replaceOne upsert by id: a dedupKey held by ANOTHER id trips the partial
      // unique index (11000) and rejects — never silently merges rows.
      await webhooks.updateOne({ id: webhook.id }, upsertScoped(webhook), { upsert: true });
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
        await deliveries.insertOne(scoped({ ...delivery }));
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
        await schedules.insertOne(scoped({ ...schedule }));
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

    // --- users (access, requirements:210) ---
    async createUser(user) {
      await users.insertOne(scoped({ ...user }));
    },

    async getUserById(id) {
      return users.findOne({ id }, NO_ID) as Promise<UserRecord | null>;
    },

    async getUserByLogin(login) {
      return users.findOne({ login }, NO_ID) as Promise<UserRecord | null>;
    },

    async listUsers(filter = {}) {
      return (await users
        .find({}, NO_ID)
        .sort({ id: 1 })
        .skip(filter.offset ?? 0)
        .limit(Math.min(filter.limit ?? 100, 1000))
        .toArray()) as unknown as UserRecord[];
    },

    async updateUser(user) {
      // login/id are immutable (login is never rewritten)
      await users.updateOne(
        { id: user.id },
        { $set: { passwordHash: user.passwordHash, role: user.role, disabledAt: user.disabledAt, lastLoginAt: user.lastLoginAt } },
      );
    },

    // --- API keys (access, requirements:211; trigger tokens = scope=trigger) ---
    async createApiKey(key) {
      assertApiKeyInvariant(key);
      await apiKeys.insertOne({ ...key, tenantScope: resolveScope(scopeResolver) } as never);
    },

    async getApiKeyByHash(keyHash) {
      const key = (await apiKeys.findOne({ keyHash }, API_KEY_NO_ID)) as unknown as ApiKeyRecord | null;
      if (!key) return null;
      let subjectDisabledAt = false;
      if (key.subjectUserId !== null) {
        const owner = (await users.findOne({ id: key.subjectUserId }, NO_ID)) as unknown as UserRecord | null;
        subjectDisabledAt = owner !== null && owner.disabledAt !== null && owner.disabledAt !== undefined;
      }
      return { key, subjectDisabledAt };
    },

    async listApiKeys(filter = {}) {
      const query: Record<string, unknown> = {};
      if (filter.scope !== undefined) query.scope = filter.scope;
      if (filter.taskName !== undefined) query.taskName = filter.taskName;
      if (filter.subjectUserId !== undefined) query.subjectUserId = filter.subjectUserId;
      return (await apiKeys
        .find(query, API_KEY_NO_ID)
        .sort({ id: 1 })
        .skip(filter.offset ?? 0)
        .limit(Math.min(filter.limit ?? 100, 1000))
        .toArray()) as unknown as ApiKeyRecord[];
    },

    async revokeApiKey(id, revokedAt = new Date()) {
      await apiKeys.updateOne({ id, revokedAt: null }, { $set: { revokedAt } });
    },

    async touchApiKey(id, at) {
      await apiKeys.updateOne({ id }, { $set: { lastUsedAt: at } });
    },

    // --- sessions (access, requirements:210) ---
    async createSession(session) {
      await sessions.insertOne(scoped({ ...session }));
    },

    async getSessionByHash(tokenHash) {
      const session = (await sessions.findOne({ tokenHash }, NO_ID)) as unknown as SessionRecord | null;
      if (!session) return null;
      const owner = (await users.findOne({ id: session.userId }, NO_ID)) as unknown as UserRecord | null;
      if (!owner) return null;
      return {
        session,
        login: owner.login,
        role: owner.role,
        subjectDisabledAt: owner.disabledAt !== null && owner.disabledAt !== undefined,
      };
    },

    async touchSession(id, at) {
      await sessions.updateOne({ id }, { $set: { lastSeenAt: at } });
    },

    async listSessions(filter = {}) {
      const query: Record<string, unknown> = {};
      if (filter.userId !== undefined) query.userId = filter.userId;
      return (await sessions
        .find(query, NO_ID)
        .sort({ id: 1 })
        .skip(filter.offset ?? 0)
        .limit(Math.min(filter.limit ?? 100, 1000))
        .toArray()) as unknown as SessionRecord[];
    },

    async revokeSession(id, revokedAt = new Date()) {
      await sessions.updateOne({ id, revokedAt: null }, { $set: { revokedAt } });
    },

    async revokeUserSessions(userId, revokedAt = new Date()) {
      const res = await sessions.updateMany({ userId, revokedAt: null }, { $set: { revokedAt } });
      return res.modifiedCount;
    },

    // --- trigger tokens (legacy aliases over api_keys scope=trigger; dual-write to trigger_tokens) ---
    async createTriggerToken(token) {
      assertApiKeyInvariant({ scope: 'trigger', taskName: token.taskName });
      try {
        await apiKeys.insertOne({
          id: token.id,
          label: token.label,
          keyHash: token.tokenHash,
          prefix: null,
          scope: 'trigger',
          taskName: token.taskName,
          subjectUserId: null,
          createdBy: null,
          createdAt: token.createdAt,
          expiresAt: token.expiresAt,
          revokedAt: token.revokedAt,
          lastUsedAt: token.lastUsedAt,
          tenantScope: resolveScope(scopeResolver),
        } as never);
      } catch (err) {
        // partial-failure retry (task:5827): the api_keys step may already have
        // landed for this exact token — continue to the trigger_tokens step.
        if (!isDuplicateKey(err)) throw err;
        const existing = (await apiKeys.findOne(
          { keyHash: token.tokenHash },
          API_KEY_NO_ID,
        )) as unknown as ApiKeyRecord | null;
        // the retry must be for the SAME trigger token — a divergent taskName is
        // a real conflict, not a partial-failure retry
        if (
          !existing ||
          existing.id !== token.id ||
          existing.scope !== 'trigger' ||
          existing.taskName !== token.taskName
        ) {
          throw err;
        }
      }
      // upsert on id — an update never overwrites the stored tokenHash
      await triggerTokens.updateOne(
        { id: token.id },
        {
          $set: {
            taskName: token.taskName,
            label: token.label,
            createdAt: token.createdAt,
            expiresAt: token.expiresAt ?? null,
            revokedAt: token.revokedAt ?? null,
            lastUsedAt: token.lastUsedAt ?? null,
          },
          $setOnInsert: {
            id: token.id,
            tokenHash: token.tokenHash,
            scope: resolveScope(scopeResolver),
          },
        },
        { upsert: true },
      );
    },

    async getTriggerTokenByHash(tokenHash) {
      const key = (await apiKeys.findOne(
        { keyHash: tokenHash, scope: 'trigger' },
        API_KEY_NO_ID,
      )) as unknown as ApiKeyRecord | null;
      if (key) return apiKeyToTriggerToken(key);
      return triggerTokens.findOne({ tokenHash }, NO_ID) as Promise<TriggerToken | null>;
    },

    async listTriggerTokens(filter = {}) {
      const keys = (await apiKeys
        .find({ scope: 'trigger' }, API_KEY_NO_ID)
        .sort({ id: 1 })
        .toArray()) as unknown as ApiKeyRecord[];
      const mapped = keys.map(apiKeyToTriggerToken);
      const known = new Set(mapped.map((k) => k.id));
      const legacy = ((await triggerTokens.find({}, NO_ID).sort({ id: 1 }).toArray()) as unknown as TriggerToken[]).filter(
        (t) => !known.has(t.id),
      );
      const all = [...mapped, ...legacy].sort((a, b) => a.id.localeCompare(b.id));
      return all.slice(filter.offset ?? 0, (filter.offset ?? 0) + Math.min(filter.limit ?? 100, 1000));
    },

    async revokeTriggerToken(id, revokedAt = new Date()) {
      await apiKeys.updateOne({ id, revokedAt: null }, { $set: { revokedAt } });
      await triggerTokens.updateOne({ id, revokedAt: null }, { $set: { revokedAt } });
    },

    async touchTriggerToken(id, at) {
      await apiKeys.updateOne({ id }, { $set: { lastUsedAt: at } });
      await triggerTokens.updateOne({ id }, { $set: { lastUsedAt: at } });
    },

    // --- runtime policy (task:5785) ---
    async getPolicy(id) {
      return policy.findOne({ id }, NO_ID) as Promise<PolicyRecord | null>;
    },

    async putPolicy(p) {
      await policy.updateOne(
        { id: p.id },
        { $set: { data: p.data ?? null, updatedAt: new Date() }, $setOnInsert: { scope: resolveScope(scopeResolver) } },
        { upsert: true },
      );
    },

    // --- secret store (task:5786) ---
    async putSecret(secret) {
      await secrets.updateOne(
        { name: secret.name },
        {
          $set: {
            ciphertext: secret.ciphertext,
            keyVersion: secret.keyVersion,
            updatedBy: secret.updatedBy,
            updatedAt: secret.updatedAt,
          },
          $setOnInsert: { scope: resolveScope(scopeResolver), createdAt: secret.createdAt },
        },
        { upsert: true },
      );
    },

    async getSecret(name) {
      const row = await secrets.findOne({ name }, NO_ID);
      return (row as unknown as SecretRecord | null) ?? null;
    },

    async listSecrets() {
      return (await secrets.find({}, NO_ID).sort({ name: 1 }).toArray()) as unknown as SecretRecord[];
    },

    async deleteSecret(name) {
      await secrets.deleteOne({ name });
    },

    // --- audit journal (task:5786) ---
    async appendAudit(entry) {
      const record: AuditRecord = {
        id: randomUUID(),
        at: entry.at ?? new Date(),
        actor: entry.actor ?? null,
        action: entry.action,
        sourceId: entry.sourceId ?? null,
        taskName: entry.taskName ?? null,
        digestFrom: entry.digestFrom ?? null,
        digestTo: entry.digestTo ?? null,
        detail: entry.detail ?? null,
      };
      await sourceAudit.insertOne({ ...record, scope: resolveScope(scopeResolver) });
      return record;
    },

    async listAudit(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const query: Record<string, unknown> = {};
      if (filter.action !== undefined) query.action = filter.action;
      if (filter.taskName !== undefined) query.taskName = filter.taskName;
      if (filter.sourceId !== undefined) query.sourceId = filter.sourceId;
      if (filter.actor !== undefined) query.actor = filter.actor;
      if (filter.from !== undefined || filter.to !== undefined) {
        const range: Record<string, Date> = {};
        if (filter.from !== undefined) range.$gte = filter.from;
        if (filter.to !== undefined) range.$lte = filter.to;
        query.at = range;
      }
      const rows = await sourceAudit
        .find(query, NO_ID)
        .sort({ at: -1, id: -1 })
        .limit(limit)
        .toArray();
      return rows as unknown as AuditRecord[];
    },

    async pruneAudit(before) {
      const res = await sourceAudit.deleteMany({ at: { $lt: before } });
      return res.deletedCount;
    },

    // --- sources (task:5788) ---
    async putSource(source) {
      await sources.updateOne(
        { id: source.id },
        {
          $set: {
            type: source.type,
            state: source.state,
            lastError: source.lastError,
            data: source.data ?? {},
            updatedAt: source.updatedAt,
          },
          $setOnInsert: { scope: resolveScope(scopeResolver), createdAt: source.createdAt },
        },
        { upsert: true },
      );
    },

    async getSource(id) {
      const row = await sources.findOne({ id }, NO_ID);
      return (row as unknown as SourceRecord | null) ?? null;
    },

    async listSources() {
      const rows = await sources.find({}, NO_ID).sort({ id: 1 }).toArray();
      return rows as unknown as SourceRecord[];
    },

    async deleteSource(id) {
      await sources.deleteOne({ id });
    },

    // --- source push tokens (task:5791) ---
    async putSourceToken(token) {
      await sourceTokens.updateOne(
        { id: token.id },
        {
          $set: {
            sourceId: token.sourceId,
            label: token.label,
            tokenHash: token.tokenHash,
            createdAt: token.createdAt,
            revokedAt: token.revokedAt,
          },
          $setOnInsert: { scope: resolveScope(scopeResolver) },
        },
        { upsert: true },
      );
    },

    async getSourceTokenByHash(tokenHash) {
      const row = await sourceTokens.findOne({ tokenHash }, NO_ID);
      return (row as unknown as SourceTokenRecord | null) ?? null;
    },

    async listSourceTokens(sourceId) {
      const query: Record<string, unknown> = sourceId === undefined ? {} : { sourceId };
      const rows = await sourceTokens.find(query, NO_ID).sort({ id: 1 }).toArray();
      return rows as unknown as SourceTokenRecord[];
    },

    async revokeSourceToken(id, revokedAt = new Date()) {
      await sourceTokens.updateOne({ id, revokedAt: null }, { $set: { revokedAt } });
    },

    // --- source task drift ---
    async putSourceTaskDrift(record) {
      await sourceTaskDrift.updateOne(
        { sourceId: record.sourceId, taskName: record.taskName, digest: record.digest },
        {
          $set: { rejectedAt: record.rejectedAt, rejectedBy: record.rejectedBy },
          $setOnInsert: { scope: resolveScope(scopeResolver) },
        },
        { upsert: true },
      );
    },

    async listSourceTaskDrift(sourceId) {
      const query: Record<string, unknown> = sourceId === undefined ? {} : { sourceId };
      const rows = await sourceTaskDrift
        .find(query, NO_ID)
        .sort({ sourceId: 1, taskName: 1, digest: 1 })
        .toArray();
      return rows as unknown as SourceTaskDriftRecord[];
    },

    async deleteSourceTaskDrift(sourceId, taskName, digest) {
      await sourceTaskDrift.deleteOne({ sourceId, taskName, digest });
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
