import type {
  ApiKeyLookup,
  ApiKeyRecord,
  ApiKeyScope,
  ArtifactRef,
  DeliveryRecord,
  DeliveryStatus,
  RetryPolicy,
  RunRecord,
  RunStatus,
  ScheduleRecord,
  TaskRecord,
  TriggerToken,
  WebhookRecord,
  PolicyRecord,
  SecretRecord,
  SecretMeta,
  AuditEntry,
  AuditRecord,
  AuditFilter,
  SourceRecord,
  SourceTaskDriftRecord,
  SourceTokenRecord,
  SessionLookup,
  SessionRecord,
  UserRecord,
  DisabledBy,
  OutboundSubscriptionRecord,
  OutboundEventRecord,
  OutboundDeliveryRecord,
  OutboundDeliveryStatus,
  OutboundCancelReason,
} from './types.js';

export interface CompleteResult {
  /** Next planned run after this one (null = schedule exhausted, e.g. one-shot). */
  nextRunAt: Date | null;
  lastRunAt: Date;
  /** True → failCount is incremented by the storage. */
  failed: boolean;
  /**
   * Absolute retryCount to persist (engine passes 0 on success / final failure,
   * consumed+1 on a retry). Omitted → storage leaves the current value.
   */
  retryCount?: number;
  /**
   * Id of the finished run — stored on the task for engine auto-retry linking
   * (`retryOf = task.lastRunId`). Omitted → storage leaves the current value.
   */
  lastRunId?: string | null;
}

export interface RunUpdate {  /** Partial mid-flight update (poll loop, worker heartbeat). Never terminal. */
  status?: RunStatus;
  error?: string | null;
  result?: unknown | null;
  progress?: number | null;
  log?: string | null;
  artifacts?: ArtifactRef[] | null;
  workerRef?: string | null;
}

export interface RunFilter {
  taskName?: string;
  status?: RunStatus;
  /**
   * Start-time window, **inclusive** on both bounds (`since <= startedAt <= until`).
   * The window is anchored on `startedAt` — the same column `listRuns` sorts by —
   * so an unfinished run is never lost from a window. Price (accepted): a long run
   * that started before `since` and failed inside the window is not listed; widen
   * `since` when auditing long runners (docs/05.runs.md → Filtering).
   */
  since?: Date;
  /** Upper bound of the start-time window, inclusive. See {@link since}. */
  until?: Date;
  /** Exact schedule id match — projects a delivery's runs (K21; webhook derived slots). */
  scheduleId?: string;
  /** Exact runner match — 'docker', 'http', 'process'… (polyglot worker triage). */
  runner?: string;
  /** Exact retry-parent match (C2): listRuns({retryOf: runId}) tells whether a retry child exists. */
  retryOf?: string;
  limit?: number;
  offset?: number;
}

/** Retention sweep filter — deletes only terminal runs finished before `olderThan`. */
export interface PruneRunsFilter {
  /** Delete runs whose `finishedAt` is strictly before this moment. */
  olderThan: Date;
  /** Which retention class to prune: true = temporary (short TTL), false = regular (long TTL). */
  temporary: boolean;
}

/** Pagination for task lists (ordered by name ASC). */
export interface TaskListFilter {
  limit?: number;
  offset?: number;
}

/** Pagination for webhook lists (ordered by id ASC). */
export interface WebhookListFilter {
  limit?: number;
  offset?: number;
}

/** Pagination/filter for delivery lists (ordered by receivedAt DESC, id ASC). */
export interface DeliveryListFilter {
  webhookId?: string;
  status?: DeliveryStatus;
  limit?: number;
  offset?: number;
}

/** Retention sweep filter for deliveries (K10): delete terminal rows older than this without a derived slot. */
export interface PruneDeliveriesFilter {
  olderThan: Date;
}

/** Pagination for trigger-token lists (ordered by id ASC). */
export interface TriggerTokenListFilter {
  limit?: number;
  offset?: number;
}

/** Pagination for user lists (ordered by id ASC). */
export interface UserListFilter {
  limit?: number;
  offset?: number;
}

/** Filter/pagination for API-key lists (ordered by id ASC). */
export interface ApiKeyListFilter {
  scope?: ApiKeyScope;
  taskName?: string;
  subjectUserId?: string;
  limit?: number;
  offset?: number;
}

/** Filter/pagination for session lists (ordered by id ASC). */
export interface SessionListFilter {
  userId?: string;
  limit?: number;
  offset?: number;
}

/**
 * API-key invariant (requirements:211): `scope=trigger` ⇔ a non-empty
 * `taskName`; role-scoped keys must not carry a taskName. Enforced by every
 * adapter on `createApiKey`.
 */
export function assertApiKeyInvariant(key: Pick<ApiKeyRecord, 'scope' | 'taskName'>): void {
  const isTrigger = key.scope === 'trigger';
  const taskName = typeof key.taskName === 'string' ? key.taskName.trim() : '';
  if (isTrigger && taskName === '') {
    throw new Error('api key invariant: scope=trigger requires a non-empty taskName');
  }
  if (!isTrigger && key.taskName !== null) {
    throw new Error('api key invariant: taskName is only allowed with scope=trigger');
  }
}


// --- outbound webhooks (intent:90, requirements:265; brainstorm:303 §23 C2) ---

/** CAS request for `updateOutboundSubscription`: undefined = don't check, null = must be null (C2). */
export interface OutboundSubscriptionCas {
  expect?: {
    disabled?: boolean;
    disabledBy?: DisabledBy | null;
    secret?: string;
  };
  patch: Partial<Omit<OutboundSubscriptionRecord, 'id' | 'createdAt'>>;
}

/** CAS request for `rotateOutboundSecret` (C2, C7): UPDATE WHERE id=? AND secret=expectSecret. */
export interface OutboundSecretRotation {
  expectSecret: string;
  newSecret: string;
  previousSecret: string;
  previousSecretExpiresAt: Date;
  updatedAt: Date;
}

/** CAS request for `updateOutboundEvent` (C2). */
export interface OutboundEventCas {
  expect: { fanoutDone?: boolean; fanoutAttempts?: number };
  patch: { fanoutDone?: boolean; fanoutAttempts?: number };
}

/** Filter for `listOutboundEvents` (C2): occurredAt DESC, id DESC; since >=, until <; limit clamp 1..200. */
export interface OutboundEventListFilter {
  type?: string;
  taskName?: string;
  scheduleId?: string;
  since?: Date;
  until?: Date;
  limit?: number;
  cursor?: string;
}

export interface OutboundEventListResult {
  items: OutboundEventRecord[];
  nextCursor: string | null;
}

/** Filter for `listOutboundDeliveries` (C2): createdAt DESC, id DESC; eventType is an exact case-sensitive match. */
export interface OutboundDeliveryListFilter {
  subscriptionId?: string;
  status?: OutboundDeliveryStatus;
  eventId?: string;
  eventType?: string;
  limit?: number;
  cursor?: string;
}

export interface OutboundDeliveryListResult {
  items: OutboundDeliveryRecord[];
  nextCursor: string | null;
}

export type OutboundDeliveryPatch = Partial<
  Pick<
    OutboundDeliveryRecord,
    | 'status'
    | 'reason'
    | 'attempts'
    | 'attemptLog'
    | 'attemptLogSeq'
    | 'nextAttemptAt'
    | 'leaseToken'
    | 'leaseUntil'
    | 'lastStatusCode'
    | 'lastError'
    | 'finishedAt'
    | 'resubmittedAt'
    | 'resubmitCount'
  >
>;

/** CAS request for `updateOutboundDelivery` (C2): undefined = don't check, null = must be null. */
export interface OutboundDeliveryCas {
  expect: { status?: OutboundDeliveryStatus; leaseToken?: string | null };
  patch: OutboundDeliveryPatch;
}

/** Claim request for `claimOutboundDeliveries` (C2). */
export interface ClaimOutboundDeliveriesRequest {
  now: Date;
  limit: number;
  perSubscriptionLimit: number;
  leaseToken: string;
  leaseMs: number;
}

/** A claimed delivery carries the subscription's resolved send timeout (C2/R3). */
export type ClaimedOutboundDelivery = OutboundDeliveryRecord & { resolvedTimeoutMs: number };

/** Cancel all pending deliveries of one subscription (C2, C8). */
export interface CancelPendingOutboundDeliveriesRequest {
  subscriptionId: string;
  now: Date;
  reason: OutboundCancelReason;
}

/** Visibility snapshot for the outbound layer (C2, C10). */
export interface OutboundStats {
  pending: number;
  inflight: number;
  dead: number;
  /** created_at of the oldest pending delivery; null when none. */
  oldestPendingAt: Date | null;
  /** finished_at of the oldest dead delivery; null when none. */
  oldestDeadAt: Date | null;
  subscriptions: number;
  /** Dead count per subscription id, dangling (deleted) ids included; sum === dead. */
  deadBySubscription: Record<string, number>;
}

/** Retention sweep filter for outbound rows (C2, C10). */
export interface PruneOutboundFilter {
  eventsBefore: Date;
  deliveriesBefore: Date;
}

export interface PruneOutboundResult {
  deliveries: number;
  events: number;
}

/** CAS transition request for a delivery (K22). */
export interface DeliveryCas {
  expect: DeliveryStatus;
  patch: Partial<DeliveryRecord>;
}

/** Pagination/filter for schedule lists (ordered by id ASC). */
export interface ScheduleListFilter {
  /** Restrict to one task's schedules. */
  taskName?: string;
  limit?: number;
  offset?: number;
}

/** Terminal update — storage sets `finishedAt` itself. */
export interface RunFinish {
  status: RunStatus;
  error?: string | null;
  result?: unknown | null;
  progress?: number | null;
  log?: string | null;
  artifacts?: ArtifactRef[] | null;
}

/**
 * Storage seam for the scheduler engine. The engine core (tick loop, watchdog,
 * state machine) depends only on this interface — adapters provide SQLite
 * (node:sqlite), and later MariaDB / Postgres. All methods are async so
 * network-backed adapters can be added without changing the core.
 *
 * Contract: `packages/core/test/storage-contract.ts` — every adapter must pass it.
 */
export interface Storage {
  // --- tasks ---
  upsertTask(task: TaskRecord): Promise<void>;
  getTask(name: string): Promise<TaskRecord | null>;
  /** List tasks, ordered by name ASC; paginated with limit/offset (limit capped at 1000). */
  listTasks(filter?: TaskListFilter): Promise<TaskRecord[]>;
  deleteTask(name: string): Promise<void>;

  // --- tick loop ---
  /** Tasks due at `now`: nextRunAt <= now, unlocked, unpaused, enabled. Ordered by nextRunAt ASC. */
  listDueTasks(now: Date): Promise<TaskRecord[]>;
  /** Atomically lock a task for execution. Returns false if already locked / paused / disabled. */
  claimTask(name: string, now: Date): Promise<boolean>;
  /** Clear the lock and advance next/last run; increments failCount when `failed`. */
  completeTask(name: string, result: CompleteResult): Promise<void>;
  /** Unlock tasks whose lock is older than `olderThan` (zombie sweep); increments their failCount. Returns count. */
  reapZombieLocks(olderThan: Date): Promise<number>;
  /**
   * Release every task lock immediately (startup recovery). Unlike
   * `reapZombieLocks` it does NOT touch failCount — an interrupted run is an
   * infrastructure event, not a task failure. Returns the number of locks cleared.
   */
  clearLocks(): Promise<number>;
  /**
   * Extend a claimed task's lock (heartbeat). A long in-flight run calls this
   * periodically so the zombie watchdog never reaps a live lock. No-op when the
   * task is not currently locked — never re-locks a reaped/finished task.
   */
  refreshLock(name: string, now: Date): Promise<void>;

  // --- schedules ---
  /**
   * Create a schedule, or — when `schedule.dedupKey` matches an existing row —
   * update that row in place (id preserved; the second create with the same
   * key is an update, never a duplicate). Returns the stored schedule; a
   * caller that needs created-vs-updated compares the returned id.
   */
  createSchedule(schedule: ScheduleRecord): Promise<ScheduleRecord>;
  getSchedule(id: string): Promise<ScheduleRecord | null>;
  /** Partial mid-life update (pause/resume, policy edits). Idempotent no-op for an unknown id. */
  updateSchedule(id: string, patch: Partial<ScheduleRecord>): Promise<void>;
  /** Delete a schedule. Idempotent no-op for an unknown id. */
  deleteSchedule(id: string): Promise<void>;
  /** List schedules, ordered by id ASC; optional taskName filter, paginated with limit/offset. */
  listSchedules(filter?: ScheduleListFilter): Promise<ScheduleRecord[]>;

  // --- schedule tick loop (slice 2: the engine drives schedules, not task rows) ---
  /**
   * Schedules due at `now`: nextRunAt <= now, unlocked, unpaused, enabled — and
   * PER-TASK CEILING: no other schedule of the same task may be locked (a task
   * never runs twice; its schedules are serialized). Ordered by effective
   * priority DESC (schedule priority, falling back to the task's), then
   * nextRunAt ASC.
   */
  listDueSchedules(now: Date): Promise<ScheduleRecord[]>;
  /**
   * Atomically lock a schedule for execution. Returns false when already
   * locked / paused / disabled — or when another schedule of the same task is
   * locked (per-task ceiling 1, atomic — the race-safe twin of listDueSchedules).
   */
  claimSchedule(id: string, now: Date): Promise<boolean>;
  /** Clear the schedule lock and advance its next/last run; increments failCount when `failed`. */
  completeSchedule(id: string, result: CompleteResult): Promise<void>;
  /** Unlock stale schedule locks (zombie sweep); increments their failCount. Returns count. */
  reapZombieScheduleLocks(olderThan: Date): Promise<number>;
  /**
   * Extend a claimed schedule's lock (heartbeat). Returns **true** when the
   * lock was held and is now extended, **false** when there was nothing to
   * extend (never locked, already completed or reaped, unknown id) — the
   * difference is what lets the engine report a run that lost its lock
   * (task:4727). The schedule twin of `refreshLock`.
   */
  refreshScheduleLock(id: string, now: Date): Promise<boolean>;
  /** Release every schedule lock immediately (startup recovery). Returns count. */
  clearScheduleLocks(): Promise<number>;

  // --- run history ---
  createRun(run: RunRecord): Promise<void>;
  getRun(runId: string): Promise<RunRecord | null>;
  /** Partial update during a run: poll progress/log, workerRef, result as it arrives. */
  updateRun(runId: string, patch: RunUpdate): Promise<void>;
  /** Terminal update: sets status + finishedAt, optionally carrying result/log/progress/artifacts. */
  finishRun(runId: string, finish: RunFinish): Promise<void>;
  /** Delete a run record (admin cleanup / retention). No-op for unknown run. */
  deleteRun(runId: string): Promise<void>;
  /** List runs, newest first; filters by task/status, paginated with limit/offset. */
  listRuns(filter?: RunFilter): Promise<RunRecord[]>;
  /** Count runs matching the same filters as listRuns (limit/offset ignored). */
  countRuns(filter?: RunFilter): Promise<number>;
  /**
   * Retention sweep: delete terminal runs (`succeeded|failed|cancelled`) of one
   * retention class (`temporary` true/false) finished before `olderThan`.
   * Non-terminal runs are the watchdog's job, not the sweeper's. Returns count.
   */
  pruneRuns(filter: PruneRunsFilter): Promise<number>;

  // --- incoming webhooks (K1, K16) ---
  /** Upsert by id. Rejects when another webhook already holds the same non-null dedupKey. */
  createWebhook(webhook: WebhookRecord): Promise<void>;
  getWebhook(id: string): Promise<WebhookRecord | null>;
  /** Partial update; id is never patchable. Idempotent no-op for an unknown id. */
  updateWebhook(id: string, patch: Partial<WebhookRecord>): Promise<void>;
  deleteWebhook(id: string): Promise<void>;
  /** Ordered by id ASC; paginated (default limit 100, capped at 1000). */
  listWebhooks(filter?: WebhookListFilter): Promise<WebhookRecord[]>;

  // --- webhook deliveries (K5, K16, K22) ---
  /** Create-if-absent by UNIQUE (webhookId, deliveryId): an existing row is untouched → {created:false}. */
  recordDelivery(delivery: DeliveryRecord): Promise<{ created: boolean }>;
  getDeliveryByKey(webhookId: string, deliveryId: string): Promise<DeliveryRecord | null>;
  getDelivery(id: string): Promise<DeliveryRecord | null>;
  /** Ordered by receivedAt DESC, id ASC; filters by webhookId/status, paginated. */
  listDeliveries(filter?: DeliveryListFilter): Promise<DeliveryRecord[]>;
  /** CAS transition: patch applies only when the current status equals `expect`. false = no match. */
  updateDelivery(id: string, cas: DeliveryCas): Promise<boolean>;
  /** Delete terminal deliveries received before olderThan that have no derived slot (K10). Returns count. */
  pruneDeliveries(filter: PruneDeliveriesFilter): Promise<number>;

  // --- derived webhook slots (K6, K10, K16) ---
  /** create-if-absent by id: an existing slot is untouched (lockedAt/nextRunAt survive) → {created:false}. */
  createDerivedSlot(schedule: ScheduleRecord): Promise<{ created: boolean }>;
  /** Delete unlocked derived (`wh:`) slots that are orphans or whose delivery is terminal (K10). Returns count. */
  pruneDerivedSlots(): Promise<number>;

  // --- users (access, requirements:210) ---
  createUser(user: UserRecord): Promise<void>;
  getUserById(id: string): Promise<UserRecord | null>;
  /** Returns disabled users too — the auth service layer rejects them. */
  getUserByLogin(login: string): Promise<UserRecord | null>;
  /** Ordered by id ASC; paginated (default limit 100, capped at 1000). */
  listUsers(filter?: UserListFilter): Promise<UserRecord[]>;
  /** Full-record replace (id/login immutable: unknown id is a no-op). */
  updateUser(user: UserRecord): Promise<void>;

  // --- API keys (access, requirements:211) — trigger tokens are scope=trigger ---
  /** Rejects a duplicate keyHash and violates-invariant keys (assertApiKeyInvariant). */
  createApiKey(key: ApiKeyRecord): Promise<void>;
  /** Lookup by sha256 hash with the owner-disabled join flag. */
  getApiKeyByHash(keyHash: string): Promise<ApiKeyLookup | null>;
  /** Ordered by id ASC; optional scope/taskName/subjectUserId filters; paginated (default 100, cap 1000). */
  listApiKeys(filter?: ApiKeyListFilter): Promise<ApiKeyRecord[]>;
  /** Set revokedAt once (first revoke wins); idempotent no-op for an unknown id. */
  revokeApiKey(id: string, revokedAt?: Date): Promise<void>;
  /** Best-effort lastUsedAt touch (auth throttles); no-op for an unknown id. */
  touchApiKey(id: string, at: Date): Promise<void>;

  // --- sessions (access, requirements:210) ---
  createSession(session: SessionRecord): Promise<void>;
  /** Lookup by sha256 hash joined with login/role/subjectDisabledAt. */
  getSessionByHash(tokenHash: string): Promise<SessionLookup | null>;
  /** Updates lastSeenAt only (auth throttles); no-op for an unknown id. */
  touchSession(id: string, at: Date): Promise<void>;
  /** Ordered by id ASC; optional userId filter; paginated (default 100, cap 1000). */
  listSessions(filter?: SessionListFilter): Promise<SessionRecord[]>;
  /** Set revokedAt once; idempotent no-op for an unknown id. */
  revokeSession(id: string, revokedAt?: Date): Promise<void>;
  /** Revoke every live session of one user; returns the number revoked. */
  revokeUserSessions(userId: string, revokedAt?: Date): Promise<number>;

  // --- trigger tokens (K12, K16) — legacy aliases over api_keys scope=trigger ---
  createTriggerToken(token: TriggerToken): Promise<void>;
  getTriggerTokenByHash(tokenHash: string): Promise<TriggerToken | null>;
  /** Ordered by id ASC; paginated (default limit 100, capped at 1000). */
  listTriggerTokens(filter?: TriggerTokenListFilter): Promise<TriggerToken[]>;
  /** Set revokedAt (default now); idempotent no-op for an unknown id. */
  revokeTriggerToken(id: string, revokedAt?: Date): Promise<void>;
  /** Best-effort atomic lastUsedAt touch; no-op for an unknown id. */
  touchTriggerToken(id: string, at: Date): Promise<void>;

  // --- runtime policy (task:5785): ceilings in storage, no restart to edit ---
  /** Read one policy row by id ('global'); null when absent. */
  getPolicy(id: string): Promise<PolicyRecord | null>;
  /** Upsert a policy row; `updatedAt` is stamped by storage. */
  putPolicy(policy: { id: string; data: unknown }): Promise<void>;

  // --- secret store (requirements:197 §7, §16.2; task:5786) ---
  /** Upsert a secret row by name (ciphertext only — plaintext never stored). */
  putSecret(secret: SecretRecord): Promise<void>;
  /** Read one secret row (ciphertext + meta) by name; null when absent. */
  getSecret(name: string): Promise<SecretRecord | null>;
  /** All secret rows (ciphertext + meta), ordered by name ASC — for rotation/decrypt. */
  listSecrets(): Promise<SecretRecord[]>;
  /** Delete a secret row by name; idempotent no-op for an unknown name. */
  deleteSecret(name: string): Promise<void>;

  // --- audit journal (`source_audit` table; task:5786) ---
  /** Append one audit row; `id`/`at` are assigned by storage when absent. */
  appendAudit(entry: AuditEntry): Promise<AuditRecord>;
  /**
   * Audit rows, newest first; optional action/taskName/sourceId/actor filters
   * and an inclusive from/to time window, limit (default 100, cap 1000).
   */
  listAudit(filter?: AuditFilter): Promise<AuditRecord[]>;
  /** Delete audit rows with `at` strictly before `before`; returns the count (requirements:210). */
  pruneAudit(before: Date): Promise<number>;

  // --- sources (requirements:197 §2, §16.1; task:5788) ---
  /** Upsert a source row by id (createdAt preserved on update). */
  putSource(source: SourceRecord): Promise<void>;
  /** Read one source by id; null when absent. */
  getSource(id: string): Promise<SourceRecord | null>;
  /** All sources, ordered by id ASC. */
  listSources(): Promise<SourceRecord[]>;
  /** Delete a source row by id; idempotent no-op for an unknown id. */
  deleteSource(id: string): Promise<void>;

  // --- source push tokens (`source_tokens` table; task:5791) ---
  /** Upsert a source push token row by id. */
  putSourceToken(token: SourceTokenRecord): Promise<void>;
  /** Look up a push token by its sha256 hash; null when absent. */
  getSourceTokenByHash(tokenHash: string): Promise<SourceTokenRecord | null>;
  /** Tokens of one source (or all), ordered by id ASC. */
  listSourceTokens(sourceId?: string): Promise<SourceTokenRecord[]>;
  /** Revoke a token (sets revokedAt, default now); idempotent no-op for unknown id. */
  revokeSourceToken(id: string, revokedAt?: Date): Promise<void>;

  // --- source task drift (rejected drift digests; task:5788/5789) ---
  /** Upsert a rejected-drift row by (sourceId, taskName, digest). */
  putSourceTaskDrift(record: SourceTaskDriftRecord): Promise<void>;
  /** Drift rows, optional sourceId filter, ordered by sourceId, taskName, digest. */
  listSourceTaskDrift(sourceId?: string): Promise<SourceTaskDriftRecord[]>;
  /** Delete one rejected-drift row; idempotent no-op when absent. */
  deleteSourceTaskDrift(sourceId: string, taskName: string, digest: string): Promise<void>;

  // --- outbound webhooks (intent:90, requirements:265; brainstorm:303 §23 C2) ---
  /** Insert or update by id; every field is written verbatim (callers compose). */
  upsertOutboundSubscription(subscription: OutboundSubscriptionRecord): Promise<{ created: boolean }>;
  getOutboundSubscription(id: string): Promise<OutboundSubscriptionRecord | null>;
  /** All subscriptions, ordered by id ASC (no pagination). */
  listOutboundSubscriptions(): Promise<OutboundSubscriptionRecord[]>;
  deleteOutboundSubscription(id: string): Promise<boolean>;
  /** CAS update (expect: undefined = skip, null = must be null); patch covers any field except id/createdAt. */
  updateOutboundSubscription(id: string, cas: OutboundSubscriptionCas): Promise<boolean>;
  /** CAS secret rotation: UPDATE WHERE id=? AND secret=expectSecret. false = CAS conflict. */
  rotateOutboundSecret(id: string, rotation: OutboundSecretRotation): Promise<boolean>;
  /** Create-if-absent by id: an existing event is untouched → {created:false}. */
  appendOutboundEvent(event: OutboundEventRecord): Promise<{ created: boolean }>;
  updateOutboundEvent(id: string, cas: OutboundEventCas): Promise<boolean>;
  getOutboundEvent(id: string): Promise<OutboundEventRecord | null>;
  /** occurredAt DESC, id DESC; since >=, until <; keyset cursor {a,i}; limit clamp 1..200 default 50. */
  listOutboundEvents(filter?: OutboundEventListFilter): Promise<OutboundEventListResult>;
  /** Create-if-absent by UNIQUE(event_id, subscription_id): existing row untouched → {created:false}. */
  createOutboundDelivery(delivery: OutboundDeliveryRecord): Promise<{ created: boolean }>;
  getOutboundDelivery(id: string): Promise<OutboundDeliveryRecord | null>;
  /** createdAt DESC, id DESC; cursor {c,i}; eventType exact match; limit clamp 1..200 default 50. */
  listOutboundDeliveries(filter?: OutboundDeliveryListFilter): Promise<OutboundDeliveryListResult>;
  updateOutboundDelivery(id: string, cas: OutboundDeliveryCas): Promise<boolean>;
  /**
   * Claim due work: candidates are (pending && nextAttemptAt<=now) OR (inflight && leaseUntil<now),
   * except rows of paused subscriptions. Exempt rows (missing/disabled subscription) first, then
   * cap-gated; within a group nextAttemptAt ASC, createdAt ASC, id ASC. perSubscriptionLimit binds
   * only cap-gated rows and counts the subscription's inflight rows in the snapshot before taking.
   * Returns only rows whose CAS transition was actually applied. On claim: status=inflight,
   * attempts+1, leaseToken/leaseUntil stamped; a reclaim (expired lease) also appends a
   * `lease-expired` attemptLog entry and bumps attemptLogSeq atomically. resolvedTimeoutMs =
   * subscription.timeoutMs ?? 15000 (missing → 15000).
   */
  claimOutboundDeliveries(request: ClaimOutboundDeliveriesRequest): Promise<ClaimedOutboundDelivery[]>;
  /** pending → cancelled (reason, finishedAt=now, lease cleared) for one subscription; returns count. */
  cancelPendingOutboundDeliveries(request: CancelPendingOutboundDeliveriesRequest): Promise<number>;
  outboundStats(): Promise<OutboundStats>;
  /**
   * Delete terminal (delivered|cancelled|discarded) deliveries finished before deliveriesBefore
   * (dead/pending/inflight never), then events created before eventsBefore whose fanout is done
   * and that have no delivery rows left.
   */
  pruneOutbound(filter: PruneOutboundFilter): Promise<PruneOutboundResult>;
}


/** The outbound-webhook half of {@link Storage} (C2). */
export type OutboundStorageMethods = Pick<
  Storage,
  | 'upsertOutboundSubscription'
  | 'getOutboundSubscription'
  | 'listOutboundSubscriptions'
  | 'deleteOutboundSubscription'
  | 'updateOutboundSubscription'
  | 'rotateOutboundSecret'
  | 'appendOutboundEvent'
  | 'updateOutboundEvent'
  | 'getOutboundEvent'
  | 'listOutboundEvents'
  | 'createOutboundDelivery'
  | 'getOutboundDelivery'
  | 'listOutboundDeliveries'
  | 'updateOutboundDelivery'
  | 'claimOutboundDeliveries'
  | 'cancelPendingOutboundDeliveries'
  | 'outboundStats'
  | 'pruneOutbound'
>;

/**
 * Loud placeholder for adapters that have not implemented the outbound layer
 * yet (tasks 6066-6069 replace this spread with the real implementation).
 */
export function createUnimplementedOutboundStorage(): OutboundStorageMethods {
  const fail = (method: string): never => {
    throw new Error(`storage: ${method} is not implemented by this adapter (outbound webhooks, tasks 6066-6069)`);
  };
  return {
    upsertOutboundSubscription: async () => fail('upsertOutboundSubscription'),
    getOutboundSubscription: async () => fail('getOutboundSubscription'),
    listOutboundSubscriptions: async () => fail('listOutboundSubscriptions'),
    deleteOutboundSubscription: async () => fail('deleteOutboundSubscription'),
    updateOutboundSubscription: async () => fail('updateOutboundSubscription'),
    rotateOutboundSecret: async () => fail('rotateOutboundSecret'),
    appendOutboundEvent: async () => fail('appendOutboundEvent'),
    updateOutboundEvent: async () => fail('updateOutboundEvent'),
    getOutboundEvent: async () => fail('getOutboundEvent'),
    listOutboundEvents: async () => fail('listOutboundEvents'),
    createOutboundDelivery: async () => fail('createOutboundDelivery'),
    getOutboundDelivery: async () => fail('getOutboundDelivery'),
    listOutboundDeliveries: async () => fail('listOutboundDeliveries'),
    updateOutboundDelivery: async () => fail('updateOutboundDelivery'),
    claimOutboundDeliveries: async () => fail('claimOutboundDeliveries'),
    cancelPendingOutboundDeliveries: async () => fail('cancelPendingOutboundDeliveries'),
    outboundStats: async () => fail('outboundStats'),
    pruneOutbound: async () => fail('pruneOutbound'),
  };
}
