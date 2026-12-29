# Memory storage

> A complete in-memory storage adapter — the reference implementation for the build-your-own storage story

The complete reference — a full in-memory storage adapter, from scratch to the last
method. The same code lives in `packages/core/test/helpers/memory-storage.ts`:

```ts
import { assertApiKeyInvariant } from '../../src/storage.js';
import type {
  CancelPendingOutboundDeliveriesRequest,
  ClaimOutboundDeliveriesRequest,
  CompleteResult,
  OutboundDeliveryCas,
  OutboundDeliveryListFilter,
  OutboundDeliveryListResult,
  OutboundEventCas,
  OutboundEventListFilter,
  OutboundEventListResult,
  OutboundSecretRotation,
  OutboundSubscriptionCas,
  OutboundStats,
  ClaimedOutboundDelivery,
  PruneOutboundFilter,
  PruneOutboundResult,
  RunFinish,
  RunUpdate,
  ScheduleListFilter,
  Storage,
} from '../../src/storage.js';
import type {
  ApiKeyLookup,
  ApiKeyRecord,
  AuditEntry,
  AuditFilter,
  AuditRecord,
  DeliveryRecord,
  PolicyRecord,
  RunRecord,
  ScheduleRecord,
  SecretRecord,
  SessionLookup,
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
} from '../../src/types.js';

const TERMINAL_DELIVERY = new Set(['dispatched', 'filtered', 'rejected', 'skipped', 'failed']);

function deliveryKey(webhookId: string, deliveryId: string): string {
  return `${webhookId}\u0000${deliveryId}`;
}


/** Binary id order (matches SQL collation, unlike localeCompare). */
function compareIds(a: string, b: string): number {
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

/** Clamp a list limit: 1..200, default 50 (non-finite input falls back to the default). */
function clampOutboundLimit(limit: number | undefined): number {
  const raw = Math.trunc(limit ?? 50);
  return Math.min(200, Math.max(1, Number.isFinite(raw) ? raw : 50));
}

/** Copy defined patch keys over a base record (undefined = leave alone). */
function applyOutboundPatch<T extends object>(base: T, patch: Partial<T>): T {
  const next = { ...base };
  for (const key of Object.keys(patch) as Array<keyof T>) {
    const value = patch[key];
    if (value !== undefined) next[key] = value as T[keyof T];
  }
  return next;
}

/** Legacy TriggerToken view of an api_keys row with scope=trigger (requirements:211). */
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

/** Webhook id embedded in a derived slot id `wh:<webhookId>:<deliveryId>` (K6); null for non-derived ids. */
function derivedWebhookId(slotId: string): string | null {
  if (!slotId.startsWith('wh:')) return null;
  const rest = slotId.slice(3);
  const sep = rest.indexOf(':');
  return sep < 0 ? '' : rest.slice(0, sep);
}

/**
 * In-memory Storage fake for engine tests. Mirrors the semantics pinned by the
 * shared contract suite (test/storage-contract.ts) — the engine tests exercise
 * state-machine logic against this, while adapter correctness is the contract's
 * job. Exposes the maps for direct inspection.
 */
export class MemoryStorage implements Storage {
  tasks = new Map<string, TaskRecord>();
  runs = new Map<string, RunRecord>();
  schedules = new Map<string, ScheduleRecord>();
  webhooks = new Map<string, WebhookRecord>();
  deliveries = new Map<string, DeliveryRecord>();
  deliveryKeys = new Map<string, string>();
  triggerTokens = new Map<string, TriggerToken>();
  users = new Map<string, UserRecord>();
  apiKeys = new Map<string, ApiKeyRecord>();
  sessions = new Map<string, SessionRecord>();
  policies = new Map<string, PolicyRecord>();
  secrets = new Map<string, SecretRecord>();
  audits: AuditRecord[] = [];
  sources = new Map<string, SourceRecord>();
  sourceDrifts = new Map<string, SourceTaskDriftRecord>();
  sourceTokens = new Map<string, SourceTokenRecord>();
  outboundSubscriptions = new Map<string, OutboundSubscriptionRecord>();
  outboundEvents = new Map<string, OutboundEventRecord>();
  outboundDeliveries = new Map<string, OutboundDeliveryRecord>();
  private auditSeq = 0;

  async upsertTask(task: TaskRecord): Promise<void> {
    this.tasks.set(task.name, { ...task });
  }

  async getTask(name: string): Promise<TaskRecord | null> {
    return this.tasks.get(name) ?? null;
  }

  async listTasks(filter: { limit?: number; offset?: number } = {}): Promise<TaskRecord[]> {
    const list = [...this.tasks.values()].sort((a, b) => a.name.localeCompare(b.name));
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? 100));
  }

  async deleteTask(name: string): Promise<void> {
    this.tasks.delete(name);
  }

  async createSchedule(schedule: ScheduleRecord): Promise<ScheduleRecord> {
    // dedupKey is the stable handle: a create whose dedupKey exists updates
    // that row (id preserved), never a duplicate — mirrors the SQL adapters.
    if (schedule.dedupKey !== null && schedule.dedupKey !== undefined) {
      for (const [id, s] of this.schedules) {
        if (s.dedupKey === schedule.dedupKey && id !== schedule.id) {
          const merged = { ...s, ...schedule, id };
          this.schedules.set(id, { ...merged, data: structuredClone(merged.data) });
          return merged;
        }
      }
    }
    const stored = { ...schedule, data: structuredClone(schedule.data) };
    this.schedules.set(schedule.id, stored);
    return stored;
  }

  async getSchedule(id: string): Promise<ScheduleRecord | null> {
    const s = this.schedules.get(id);
    return s ? { ...s, data: structuredClone(s.data) } : null;
  }

  async updateSchedule(id: string, patch: Partial<ScheduleRecord>): Promise<void> {
    const s = this.schedules.get(id);
    if (!s) return; // idempotent no-op
    const { id: _id, ...rest } = patch; // id is the identity, never patchable
    this.schedules.set(id, { ...s, ...rest, data: structuredClone(rest.data ?? s.data) });
  }

  async deleteSchedule(id: string): Promise<void> {
    this.schedules.delete(id);
  }

  async listSchedules(filter: ScheduleListFilter = {}): Promise<ScheduleRecord[]> {
    let list = [...this.schedules.values()];
    if (filter.taskName !== undefined) list = list.filter((s) => s.taskName === filter.taskName);
    list.sort((a, b) => a.id.localeCompare(b.id));
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? 100));
  }

  // --- schedule tick loop ---
  async listDueSchedules(now: Date): Promise<ScheduleRecord[]> {
    // per-task ceiling: a task's schedules are serialized — nothing is due while
    // any sibling schedule of the same task is locked.
    const lockedTasks = new Set(
      [...this.schedules.values()].filter((s) => s.lockedAt !== null).map((s) => s.taskName),
    );
    return [...this.schedules.values()]
      .filter(
        (s) =>
          s.nextRunAt !== null &&
          s.nextRunAt <= now &&
          s.lockedAt === null &&
          !s.paused &&
          !s.disabled &&
          !lockedTasks.has(s.taskName),
      )
      .sort((a, b) => b.priority - a.priority || a.nextRunAt!.getTime() - b.nextRunAt!.getTime());
  }

  async claimSchedule(id: string, now: Date): Promise<boolean> {
    const s = this.schedules.get(id);
    if (!s || s.lockedAt !== null || s.paused || s.disabled) return false;
    for (const other of this.schedules.values()) {
      if (other.taskName === s.taskName && other.lockedAt !== null) return false; // per-task ceiling 1
    }
    s.lockedAt = now;
    return true;
  }

  async completeSchedule(id: string, result: CompleteResult): Promise<void> {
    const s = this.schedules.get(id);
    if (!s) return;
    s.nextRunAt = result.nextRunAt;
    s.lastRunAt = result.lastRunAt;
    s.lockedAt = null;
    if (result.failed) s.failCount += 1;
    if (result.retryCount !== undefined) s.retryCount = result.retryCount;
    if (result.lastRunId !== undefined) s.lastRunId = result.lastRunId;
  }

  async reapZombieScheduleLocks(olderThan: Date): Promise<number> {
    let count = 0;
    for (const s of this.schedules.values()) {
      if (s.lockedAt !== null && s.lockedAt < olderThan) {
        s.lockedAt = null;
        s.failCount += 1;
        count += 1;
      }
    }
    return count;
  }

  async refreshScheduleLock(id: string, now: Date): Promise<boolean> {
    const s = this.schedules.get(id);
    if (!s || s.lockedAt === null) return false; // never re-locks a reaped/finished schedule
    s.lockedAt = now;
    return true;
  }

  async clearScheduleLocks(): Promise<number> {
    let count = 0;
    for (const s of this.schedules.values()) {
      if (s.lockedAt !== null) {
        s.lockedAt = null;
        count += 1;
      }
    }
    return count;
  }

  async listDueTasks(now: Date): Promise<TaskRecord[]> {
    return [...this.tasks.values()]
      .filter(
        (t) => t.nextRunAt !== null && t.nextRunAt <= now && t.lockedAt === null && !t.paused && !t.disabled,
      )
      .sort((a, b) => b.priority - a.priority || a.nextRunAt!.getTime() - b.nextRunAt!.getTime());
  }

  async claimTask(name: string, now: Date): Promise<boolean> {
    const t = this.tasks.get(name);
    if (!t || t.lockedAt !== null || t.paused || t.disabled) return false;
    t.lockedAt = now;
    return true;
  }

  async completeTask(name: string, result: CompleteResult): Promise<void> {
    const t = this.tasks.get(name);
    if (!t) return;
    t.nextRunAt = result.nextRunAt;
    t.lastRunAt = result.lastRunAt;
    t.lockedAt = null;
    if (result.failed) t.failCount += 1;
    if (result.retryCount !== undefined) t.retryCount = result.retryCount;
    if (result.lastRunId !== undefined) t.lastRunId = result.lastRunId;
  }

  async reapZombieLocks(olderThan: Date): Promise<number> {
    let count = 0;
    for (const t of this.tasks.values()) {
      if (t.lockedAt !== null && t.lockedAt < olderThan) {
        t.lockedAt = null;
        t.failCount += 1;
        count += 1;
      }
    }
    return count;
  }

  async refreshLock(name: string, now: Date): Promise<void> {
    const t = this.tasks.get(name);
    if (!t || t.lockedAt === null) return; // never re-locks a reaped/finished task
    t.lockedAt = now;
  }

  async clearLocks(): Promise<number> {
    let count = 0;
    for (const t of this.tasks.values()) {
      if (t.lockedAt !== null) {
        t.lockedAt = null;
        count += 1;
      }
    }
    return count;
  }

  async createRun(run: RunRecord): Promise<void> {
    this.runs.set(run.id, { ...run, data: structuredClone(run.data), result: structuredClone(run.result) });
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    return this.runs.get(runId) ?? null;
  }

  async updateRun(runId: string, patch: RunUpdate): Promise<void> {
    const r = this.runs.get(runId);
    if (!r) return;
    this.runs.set(runId, { ...r, ...patch });
  }

  async finishRun(runId: string, finish: RunFinish): Promise<void> {
    const r = this.runs.get(runId);
    if (!r) return;
    const { status, ...rest } = finish;
    this.runs.set(runId, { ...r, ...rest, status, finishedAt: new Date() });
  }

  async deleteRun(runId: string): Promise<void> {
    this.runs.delete(runId);
  }

  async pruneRuns(filter: { olderThan: Date; temporary: boolean }): Promise<number> {
    const terminal = new Set(['succeeded', 'failed', 'cancelled']);
    let count = 0;
    for (const [id, r] of [...this.runs]) {
      if (
        r.finishedAt !== null &&
        r.finishedAt < filter.olderThan &&
        r.temporary === filter.temporary &&
        terminal.has(r.status)
      ) {
        this.runs.delete(id);
        count += 1;
      }
    }
    return count;
  }

  async listRuns(
    filter: { taskName?: string; status?: string; scheduleId?: string; since?: Date; until?: Date; runner?: string; retryOf?: string; limit?: number; offset?: number } = {},
  ): Promise<RunRecord[]> {
    const list = this.filterRuns(filter);
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? 100));
  }

  async countRuns(
    filter: { taskName?: string; status?: string; scheduleId?: string; since?: Date; until?: Date; runner?: string; retryOf?: string; limit?: number; offset?: number } = {},
  ): Promise<number> {
    return this.filterRuns(filter).length;
  }

  private filterRuns(filter: {
    taskName?: string;
    status?: string;
    scheduleId?: string;
    since?: Date;
    until?: Date;
    runner?: string;
    retryOf?: string;
  }): RunRecord[] {
    let list = [...this.runs.values()];
    if (filter.taskName !== undefined) list = list.filter((r) => r.taskName === filter.taskName);
    if (filter.status !== undefined) list = list.filter((r) => r.status === filter.status);
    if (filter.scheduleId !== undefined) list = list.filter((r) => r.scheduleId === filter.scheduleId);
    if (filter.runner !== undefined) list = list.filter((r) => r.runner === filter.runner);
    if (filter.retryOf !== undefined) list = list.filter((r) => r.retryOf === filter.retryOf);
    // Start-time window, both bounds inclusive — anchored on startedAt, like the sort.
    const since = filter.since?.getTime();
    const until = filter.until?.getTime();
    if (since !== undefined) list = list.filter((r) => r.startedAt.getTime() >= since);
    if (until !== undefined) list = list.filter((r) => r.startedAt.getTime() <= until);
    list.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
    return list;
  }

  // --- incoming webhooks ---
  async createWebhook(webhook: WebhookRecord): Promise<void> {
    if (webhook.dedupKey !== null) {
      for (const [id, w] of this.webhooks) {
        if (id !== webhook.id && w.dedupKey === webhook.dedupKey) {
          throw new Error(`duplicate webhook dedupKey: ${webhook.dedupKey}`);
        }
      }
    }
    this.webhooks.set(webhook.id, structuredClone(webhook));
  }

  async getWebhook(id: string): Promise<WebhookRecord | null> {
    const w = this.webhooks.get(id);
    return w ? structuredClone(w) : null;
  }

  async updateWebhook(id: string, patch: Partial<WebhookRecord>): Promise<void> {
    const w = this.webhooks.get(id);
    if (!w) return; // idempotent no-op
    const { id: _id, ...rest } = patch; // id is the identity, never patchable
    this.webhooks.set(id, structuredClone({ ...w, ...rest, id }));
  }

  async deleteWebhook(id: string): Promise<void> {
    this.webhooks.delete(id);
  }

  async listWebhooks(filter: { limit?: number; offset?: number } = {}): Promise<WebhookRecord[]> {
    const list = [...this.webhooks.values()].sort((a, b) => a.id.localeCompare(b.id));
    const limit = Math.min(filter.limit ?? 100, 1000);
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + limit).map((w) => structuredClone(w));
  }

  // --- webhook deliveries ---
  async recordDelivery(delivery: DeliveryRecord): Promise<{ created: boolean }> {
    const key = deliveryKey(delivery.webhookId, delivery.deliveryId);
    if (this.deliveryKeys.has(key)) return { created: false };
    if (this.deliveries.has(delivery.id)) throw new Error(`duplicate delivery id: ${delivery.id}`);
    this.deliveries.set(delivery.id, structuredClone(delivery));
    this.deliveryKeys.set(key, delivery.id);
    return { created: true };
  }

  async getDeliveryByKey(webhookId: string, deliveryId: string): Promise<DeliveryRecord | null> {
    const id = this.deliveryKeys.get(deliveryKey(webhookId, deliveryId));
    return id === undefined ? null : this.getDelivery(id);
  }

  async getDelivery(id: string): Promise<DeliveryRecord | null> {
    const d = this.deliveries.get(id);
    return d ? structuredClone(d) : null;
  }

  async listDeliveries(
    filter: { webhookId?: string; status?: DeliveryRecord['status']; limit?: number; offset?: number } = {},
  ): Promise<DeliveryRecord[]> {
    let list = [...this.deliveries.values()];
    if (filter.webhookId !== undefined) list = list.filter((d) => d.webhookId === filter.webhookId);
    if (filter.status !== undefined) list = list.filter((d) => d.status === filter.status);
    list.sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime() || a.id.localeCompare(b.id));
    const limit = Math.min(filter.limit ?? 100, 1000);
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + limit).map((d) => structuredClone(d));
  }

  async updateDelivery(
    id: string,
    cas: { expect: DeliveryRecord['status']; patch: Partial<DeliveryRecord> },
  ): Promise<boolean> {
    const d = this.deliveries.get(id);
    if (!d || d.status !== cas.expect) return false;
    const { id: _id, ...rest } = cas.patch; // id is the identity, never patchable
    this.deliveries.set(id, structuredClone({ ...d, ...rest, id }));
    return true;
  }

  async pruneDeliveries(filter: { olderThan: Date }): Promise<number> {
    let count = 0;
    for (const [id, d] of [...this.deliveries]) {
      if (!TERMINAL_DELIVERY.has(d.status)) continue;
      if (d.receivedAt >= filter.olderThan) continue;
      if (d.scheduleId !== null && this.schedules.has(d.scheduleId)) continue;
      this.deliveries.delete(id);
      this.deliveryKeys.delete(deliveryKey(d.webhookId, d.deliveryId));
      count += 1;
    }
    return count;
  }

  // --- derived webhook slots ---
  async createDerivedSlot(schedule: ScheduleRecord): Promise<{ created: boolean }> {
    if (this.schedules.has(schedule.id)) return { created: false };
    this.schedules.set(schedule.id, { ...schedule, data: structuredClone(schedule.data) });
    return { created: true };
  }

  async pruneDerivedSlots(): Promise<number> {
    let count = 0;
    for (const [id, slot] of [...this.schedules]) {
      const webhookId = derivedWebhookId(id);
      if (webhookId === null) continue; // not a derived slot
      if (slot.lockedAt !== null) continue; // a run is in flight
      const delivery = [...this.deliveries.values()].find((d) => d.scheduleId === id);
      const orphan = webhookId === '' || !this.webhooks.has(webhookId) || delivery === undefined;
      const terminal = delivery !== undefined && TERMINAL_DELIVERY.has(delivery.status);
      if (orphan || terminal) {
        this.schedules.delete(id);
        count += 1;
      }
    }
    return count;
  }

  // --- users (access) ---
  async createUser(user: UserRecord): Promise<void> {
    if (this.users.has(user.id)) throw new Error(`duplicate user id: ${user.id}`);
    for (const existing of this.users.values()) {
      if (existing.login === user.login) throw new Error('duplicate login');
    }
    this.users.set(user.id, { ...user });
  }

  async getUserById(id: string): Promise<UserRecord | null> {
    const u = this.users.get(id);
    return u ? { ...u } : null;
  }

  async getUserByLogin(login: string): Promise<UserRecord | null> {
    for (const u of this.users.values()) if (u.login === login) return { ...u };
    return null;
  }

  async listUsers(filter: { limit?: number; offset?: number } = {}): Promise<UserRecord[]> {
    const limit = Math.min(filter.limit ?? 100, 1000);
    const list = [...this.users.values()].sort((a, b) => a.id.localeCompare(b.id));
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + limit).map((u) => ({ ...u }));
  }

  async updateUser(user: UserRecord): Promise<void> {
    const cur = this.users.get(user.id);
    if (!cur) return; // idempotent no-op
    // login/id are immutable: keep the stored login
    this.users.set(user.id, { ...user, login: cur.login });
  }

  // --- API keys (access; trigger tokens are scope=trigger) ---
  async createApiKey(key: ApiKeyRecord): Promise<void> {
    assertApiKeyInvariant(key);
    if (this.apiKeys.has(key.id)) throw new Error(`duplicate api key id: ${key.id}`);
    for (const existing of this.apiKeys.values()) {
      if (existing.keyHash === key.keyHash) throw new Error('duplicate api key hash');
    }
    this.apiKeys.set(key.id, { ...key });
  }

  async getApiKeyByHash(keyHash: string): Promise<ApiKeyLookup | null> {
    for (const key of this.apiKeys.values()) {
      if (key.keyHash !== keyHash) continue;
      const owner = key.subjectUserId === null ? undefined : this.users.get(key.subjectUserId);
      return { key: { ...key }, subjectDisabledAt: owner !== undefined && owner.disabledAt !== null };
    }
    return null;
  }

  async listApiKeys(
    filter: { scope?: ApiKeyRecord['scope']; taskName?: string; subjectUserId?: string; limit?: number; offset?: number } = {},
  ): Promise<ApiKeyRecord[]> {
    const limit = Math.min(filter.limit ?? 100, 1000);
    let list = [...this.apiKeys.values()];
    if (filter.scope !== undefined) list = list.filter((k) => k.scope === filter.scope);
    if (filter.taskName !== undefined) list = list.filter((k) => k.taskName === filter.taskName);
    if (filter.subjectUserId !== undefined) list = list.filter((k) => k.subjectUserId === filter.subjectUserId);
    list.sort((a, b) => a.id.localeCompare(b.id));
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + limit).map((k) => ({ ...k }));
  }

  async revokeApiKey(id: string, revokedAt: Date = new Date()): Promise<void> {
    const cur = this.apiKeys.get(id);
    if (cur && cur.revokedAt === null) this.apiKeys.set(id, { ...cur, revokedAt });
  }

  async touchApiKey(id: string, at: Date): Promise<void> {
    const cur = this.apiKeys.get(id);
    if (cur) this.apiKeys.set(id, { ...cur, lastUsedAt: at });
  }

  // --- sessions (access) ---
  async createSession(session: SessionRecord): Promise<void> {
    if (this.sessions.has(session.id)) throw new Error(`duplicate session id: ${session.id}`);
    for (const existing of this.sessions.values()) {
      if (existing.tokenHash === session.tokenHash) throw new Error('duplicate session hash');
    }
    this.sessions.set(session.id, { ...session });
  }

  async getSessionByHash(tokenHash: string): Promise<SessionLookup | null> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash !== tokenHash) continue;
      const owner = this.users.get(session.userId);
      if (!owner) return null;
      return {
        session: { ...session },
        login: owner.login,
        role: owner.role,
        subjectDisabledAt: owner.disabledAt !== null,
      };
    }
    return null;
  }

  async touchSession(id: string, at: Date): Promise<void> {
    const cur = this.sessions.get(id);
    if (cur) this.sessions.set(id, { ...cur, lastSeenAt: at });
  }

  async listSessions(filter: { userId?: string; limit?: number; offset?: number } = {}): Promise<SessionRecord[]> {
    const limit = Math.min(filter.limit ?? 100, 1000);
    let list = [...this.sessions.values()];
    if (filter.userId !== undefined) list = list.filter((x) => x.userId === filter.userId);
    list.sort((a, b) => a.id.localeCompare(b.id));
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + limit).map((x) => ({ ...x }));
  }

  async revokeSession(id: string, revokedAt: Date = new Date()): Promise<void> {
    const cur = this.sessions.get(id);
    if (cur && cur.revokedAt === null) this.sessions.set(id, { ...cur, revokedAt });
  }

  async revokeUserSessions(userId: string, revokedAt: Date = new Date()): Promise<number> {
    let count = 0;
    for (const [id, cur] of this.sessions) {
      if (cur.userId !== userId || cur.revokedAt !== null) continue;
      this.sessions.set(id, { ...cur, revokedAt });
      count += 1;
    }
    return count;
  }

  // --- trigger tokens (legacy aliases over api_keys scope=trigger) ---
  async createTriggerToken(token: TriggerToken): Promise<void> {
    // dual-write (task:5827): api_keys first (source of truth), trigger_tokens
    // second; an identical retry after a partial write converges, not throws.
    const existing = this.apiKeys.get(token.id);
    if (existing) {
      if (
        existing.keyHash !== token.tokenHash ||
        existing.scope !== 'trigger' ||
        existing.taskName !== token.taskName
      ) {
        throw new Error(`duplicate trigger token id: ${token.id}`);
      }
    } else {
      for (const other of this.apiKeys.values()) {
        if (other.keyHash === token.tokenHash) throw new Error('duplicate trigger token hash');
      }
      await this.createApiKey({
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
      });
    }
    const prev = this.triggerTokens.get(token.id);
    // never overwrite an existing trigger_tokens row's stored hash (source of truth: api_keys)
    this.triggerTokens.set(token.id, { ...token, tokenHash: prev ? prev.tokenHash : token.tokenHash });
  }

  async getTriggerTokenByHash(tokenHash: string): Promise<TriggerToken | null> {
    for (const key of this.apiKeys.values()) {
      if (key.keyHash === tokenHash && key.scope === 'trigger') return apiKeyToTriggerToken(key);
    }
    for (const token of this.triggerTokens.values()) {
      if (token.tokenHash === tokenHash) return { ...token };
    }
    return null;
  }

  async listTriggerTokens(filter: { limit?: number; offset?: number } = {}): Promise<TriggerToken[]> {
    const keys = [...this.apiKeys.values()].filter((k) => k.scope === 'trigger').map(apiKeyToTriggerToken);
    const known = new Set(keys.map((k) => k.id));
    for (const token of this.triggerTokens.values()) if (!known.has(token.id)) keys.push({ ...token });
    keys.sort((a, b) => a.id.localeCompare(b.id));
    const limit = Math.min(filter.limit ?? 100, 1000);
    return keys.slice(filter.offset ?? 0, (filter.offset ?? 0) + limit);
  }

  async revokeTriggerToken(id: string, revokedAt: Date = new Date()): Promise<void> {
    await this.revokeApiKey(id, revokedAt);
    const token = this.triggerTokens.get(id);
    if (token && token.revokedAt === null) this.triggerTokens.set(id, { ...token, revokedAt });
  }

  async touchTriggerToken(id: string, at: Date): Promise<void> {
    await this.touchApiKey(id, at);
    const token = this.triggerTokens.get(id);
    if (token) this.triggerTokens.set(id, { ...token, lastUsedAt: at });
  }

  // --- runtime policy ---
  async getPolicy(id: string): Promise<PolicyRecord | null> {
    const row = this.policies.get(id);
    return row ? { ...row, data: structuredClone(row.data), updatedAt: new Date(row.updatedAt) } : null;
  }

  async putPolicy(policy: { id: string; data: unknown }): Promise<void> {
    this.policies.set(policy.id, { id: policy.id, data: structuredClone(policy.data ?? null), updatedAt: new Date() });
  }

  // --- secret store ---
  async putSecret(secret: SecretRecord): Promise<void> {
    this.secrets.set(secret.name, { ...secret });
  }

  async getSecret(name: string): Promise<SecretRecord | null> {
    const row = this.secrets.get(name);
    return row ? { ...row } : null;
  }

  async listSecrets(): Promise<SecretRecord[]> {
    return [...this.secrets.values()].map((r) => ({ ...r })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async deleteSecret(name: string): Promise<void> {
    this.secrets.delete(name);
  }

  // --- audit journal ---
  async appendAudit(entry: AuditEntry): Promise<AuditRecord> {
    const record: AuditRecord = {
      id: `audit-${++this.auditSeq}`,
      at: entry.at ?? new Date(),
      actor: entry.actor ?? null,
      action: entry.action,
      sourceId: entry.sourceId ?? null,
      taskName: entry.taskName ?? null,
      digestFrom: entry.digestFrom ?? null,
      digestTo: entry.digestTo ?? null,
      detail: entry.detail ?? null,
    };
    this.audits.push(record);
    return { ...record };
  }

  async listAudit(filter: AuditFilter = {}): Promise<AuditRecord[]> {
    const limit = Math.min(filter.limit ?? 100, 1000);
    return this.audits
      .filter(
        (a) =>
          (filter.action === undefined || a.action === filter.action) &&
          (filter.taskName === undefined || a.taskName === filter.taskName) &&
          (filter.sourceId === undefined || a.sourceId === filter.sourceId) &&
          (filter.actor === undefined || a.actor === filter.actor) &&
          (filter.from === undefined || a.at.getTime() >= filter.from.getTime()) &&
          (filter.to === undefined || a.at.getTime() <= filter.to.getTime()),
      )
      .slice()
      .sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id))
      .slice(0, limit)
      .map((a) => ({ ...a }));
  }

  async pruneAudit(before: Date): Promise<number> {
    const kept = this.audits.filter((a) => a.at.getTime() >= before.getTime());
    const removed = this.audits.length - kept.length;
    this.audits = kept;
    return removed;
  }

  // --- sources ---
  async putSource(source: SourceRecord): Promise<void> {
    this.sources.set(source.id, { ...source, data: structuredClone(source.data ?? {}) });
  }

  async getSource(id: string): Promise<SourceRecord | null> {
    const row = this.sources.get(id);
    return row ? { ...row, data: structuredClone(row.data) } : null;
  }

  async listSources(): Promise<SourceRecord[]> {
    return [...this.sources.values()]
      .map((row) => ({ ...row, data: structuredClone(row.data) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async deleteSource(id: string): Promise<void> {
    this.sources.delete(id);
  }

  // --- source task drift ---
  private driftKey(sourceId: string, taskName: string, digest: string): string {
    return `${sourceId}\u0000${taskName}\u0000${digest}`;
  }

  async putSourceToken(token: SourceTokenRecord): Promise<void> {
    this.sourceTokens.set(token.id, { ...token });
  }

  async getSourceTokenByHash(tokenHash: string): Promise<SourceTokenRecord | null> {
    for (const t of this.sourceTokens.values()) if (t.tokenHash === tokenHash) return { ...t };
    return null;
  }

  async listSourceTokens(sourceId?: string): Promise<SourceTokenRecord[]> {
    return [...this.sourceTokens.values()]
      .filter((t) => sourceId === undefined || t.sourceId === sourceId)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((t) => ({ ...t }));
  }

  async revokeSourceToken(id: string, revokedAt: Date = new Date()): Promise<void> {
    const cur = this.sourceTokens.get(id);
    if (cur && cur.revokedAt === null) this.sourceTokens.set(id, { ...cur, revokedAt });
  }

  async putSourceTaskDrift(record: SourceTaskDriftRecord): Promise<void> {
    this.sourceDrifts.set(this.driftKey(record.sourceId, record.taskName, record.digest), { ...record });
  }

  async listSourceTaskDrift(sourceId?: string): Promise<SourceTaskDriftRecord[]> {
    return [...this.sourceDrifts.values()]
      .filter((r) => sourceId === undefined || r.sourceId === sourceId)
      .sort(
        (a, b) =>
          a.sourceId.localeCompare(b.sourceId) || a.taskName.localeCompare(b.taskName) || a.digest.localeCompare(b.digest),
      )
      .map((r) => ({ ...r }));
  }

  async deleteSourceTaskDrift(sourceId: string, taskName: string, digest: string): Promise<void> {
    this.sourceDrifts.delete(this.driftKey(sourceId, taskName, digest));
  }

  // --- outbound webhooks (intent:90, requirements:265; brainstorm:303 §23 C2) ---
  async upsertOutboundSubscription(subscription: OutboundSubscriptionRecord): Promise<{ created: boolean }> {
    const created = !this.outboundSubscriptions.has(subscription.id);
    this.outboundSubscriptions.set(subscription.id, structuredClone(subscription));
    return { created };
  }

  async getOutboundSubscription(id: string): Promise<OutboundSubscriptionRecord | null> {
    const row = this.outboundSubscriptions.get(id);
    return row ? structuredClone(row) : null;
  }

  async listOutboundSubscriptions(): Promise<OutboundSubscriptionRecord[]> {
    return [...this.outboundSubscriptions.values()]
      .sort((a, b) => compareIds(a.id, b.id))
      .map((row) => structuredClone(row));
  }

  async deleteOutboundSubscription(id: string): Promise<boolean> {
    return this.outboundSubscriptions.delete(id);
  }

  async updateOutboundSubscription(id: string, cas: OutboundSubscriptionCas): Promise<boolean> {
    const cur = this.outboundSubscriptions.get(id);
    if (!cur) return false;
    const expect = cas.expect ?? {};
    if (expect.disabled !== undefined && cur.disabled !== expect.disabled) return false;
    if (expect.disabledBy !== undefined && cur.disabledBy !== expect.disabledBy) return false;
    if (expect.secret !== undefined && cur.secret !== expect.secret) return false;
    // id/createdAt are immutable even if a caller sneaks them into the patch
    const next = { ...applyOutboundPatch(cur, cas.patch), id: cur.id, createdAt: cur.createdAt };
    this.outboundSubscriptions.set(id, structuredClone(next));
    return true;
  }

  async rotateOutboundSecret(id: string, rotation: OutboundSecretRotation): Promise<boolean> {
    const cur = this.outboundSubscriptions.get(id);
    if (!cur || cur.secret !== rotation.expectSecret) return false;
    this.outboundSubscriptions.set(
      id,
      structuredClone({
        ...cur,
        secret: rotation.newSecret,
        previousSecret: rotation.previousSecret,
        previousSecretExpiresAt: rotation.previousSecretExpiresAt,
        updatedAt: rotation.updatedAt,
      }),
    );
    return true;
  }

  async appendOutboundEvent(event: OutboundEventRecord): Promise<{ created: boolean }> {
    if (this.outboundEvents.has(event.id)) return { created: false };
    this.outboundEvents.set(event.id, structuredClone(event));
    return { created: true };
  }

  async updateOutboundEvent(id: string, cas: OutboundEventCas): Promise<boolean> {
    const cur = this.outboundEvents.get(id);
    if (!cur) return false;
    if (cas.expect.fanoutDone !== undefined && cur.fanoutDone !== cas.expect.fanoutDone) return false;
    if (cas.expect.fanoutAttempts !== undefined && cur.fanoutAttempts !== cas.expect.fanoutAttempts) return false;
    const next = { ...cur };
    if (cas.patch.fanoutDone !== undefined) next.fanoutDone = cas.patch.fanoutDone;
    if (cas.patch.fanoutAttempts !== undefined) next.fanoutAttempts = cas.patch.fanoutAttempts;
    this.outboundEvents.set(id, structuredClone(next));
    return true;
  }

  async getOutboundEvent(id: string): Promise<OutboundEventRecord | null> {
    const row = this.outboundEvents.get(id);
    return row ? structuredClone(row) : null;
  }

  async listOutboundEvents(filter: OutboundEventListFilter = {}): Promise<OutboundEventListResult> {
    const limit = clampOutboundLimit(filter.limit);
    const since = filter.since?.getTime();
    const until = filter.until?.getTime();
    let rows = [...this.outboundEvents.values()].filter(
      (e) =>
        (filter.type === undefined || e.type === filter.type) &&
        (filter.taskName === undefined || e.taskName === filter.taskName) &&
        (filter.scheduleId === undefined || e.scheduleId === filter.scheduleId) &&
        (since === undefined || e.occurredAt.getTime() >= since) &&
        (until === undefined || e.occurredAt.getTime() < until),
    );
    rows.sort(
      (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || compareIds(b.id, a.id),
    );
    if (filter.cursor !== undefined) {
      const { a, i } = decodeOutboundCursor(filter.cursor);
      if (a === undefined) throw new Error('invalid-cursor');
      const aMs = Date.parse(a);
      if (!Number.isFinite(aMs)) throw new Error('invalid-cursor');
      // keyset strictly after the cursor in (occurredAt DESC, id DESC) order
      rows = rows.filter(
        (e) => e.occurredAt.getTime() < aMs || (e.occurredAt.getTime() === aMs && compareIds(e.id, i) < 0),
      );
    }
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    const last = page[page.length - 1];
    return {
      items: page.map((row) => structuredClone(row)),
      nextCursor: hasMore && last ? encodeOutboundCursor({ a: last.occurredAt.toISOString(), i: last.id }) : null,
    };
  }

  async createOutboundDelivery(delivery: OutboundDeliveryRecord): Promise<{ created: boolean }> {
    if (this.outboundDeliveries.has(delivery.id)) return { created: false };
    for (const row of this.outboundDeliveries.values()) {
      if (row.eventId === delivery.eventId && row.subscriptionId === delivery.subscriptionId) {
        return { created: false };
      }
    }
    this.outboundDeliveries.set(delivery.id, structuredClone(delivery));
    return { created: true };
  }

  async getOutboundDelivery(id: string): Promise<OutboundDeliveryRecord | null> {
    const row = this.outboundDeliveries.get(id);
    return row ? structuredClone(row) : null;
  }

  async listOutboundDeliveries(filter: OutboundDeliveryListFilter = {}): Promise<OutboundDeliveryListResult> {
    const limit = clampOutboundLimit(filter.limit);
    let rows = [...this.outboundDeliveries.values()].filter((d) => {
      if (filter.subscriptionId !== undefined && d.subscriptionId !== filter.subscriptionId) return false;
      if (filter.status !== undefined && d.status !== filter.status) return false;
      if (filter.eventId !== undefined && d.eventId !== filter.eventId) return false;
      if (filter.eventType !== undefined) {
        const event = this.outboundEvents.get(d.eventId);
        if (!event || event.type !== filter.eventType) return false;
      }
      return true;
    });
    rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || compareIds(b.id, a.id));
    if (filter.cursor !== undefined) {
      const { c, i } = decodeOutboundCursor(filter.cursor);
      if (c === undefined) throw new Error('invalid-cursor');
      const cMs = Date.parse(c);
      if (!Number.isFinite(cMs)) throw new Error('invalid-cursor');
      rows = rows.filter(
        (d) => d.createdAt.getTime() < cMs || (d.createdAt.getTime() === cMs && compareIds(d.id, i) < 0),
      );
    }
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    const last = page[page.length - 1];
    return {
      items: page.map((row) => structuredClone(row)),
      nextCursor: hasMore && last ? encodeOutboundCursor({ c: last.createdAt.toISOString(), i: last.id }) : null,
    };
  }

  async updateOutboundDelivery(id: string, cas: OutboundDeliveryCas): Promise<boolean> {
    const cur = this.outboundDeliveries.get(id);
    if (!cur) return false;
    if (cas.expect.status !== undefined && cur.status !== cas.expect.status) return false;
    if (cas.expect.leaseToken !== undefined && cur.leaseToken !== cas.expect.leaseToken) return false;
    const next = {
      ...applyOutboundPatch(cur, cas.patch),
      id: cur.id,
      eventId: cur.eventId,
      subscriptionId: cur.subscriptionId,
      createdAt: cur.createdAt,
    };
    this.outboundDeliveries.set(id, structuredClone(next));
    return true;
  }

  async claimOutboundDeliveries(request: ClaimOutboundDeliveriesRequest): Promise<ClaimedOutboundDelivery[]> {
    const { now, limit, perSubscriptionLimit, leaseToken, leaseMs } = request;
    if (limit <= 0) return [];
    const nowMs = now.getTime();
    const isDue = (d: OutboundDeliveryRecord): boolean =>
      (d.status === 'pending' && d.nextAttemptAt.getTime() <= nowMs) ||
      (d.status === 'inflight' && d.leaseUntil !== null && d.leaseUntil.getTime() < nowMs);

    const candidates = [...this.outboundDeliveries.values()].filter((d) => {
      const sub = this.outboundSubscriptions.get(d.subscriptionId);
      if (sub?.paused === true) return false;
      return isDue(d);
    });
    const isExempt = (d: OutboundDeliveryRecord): boolean => {
      const sub = this.outboundSubscriptions.get(d.subscriptionId);
      return sub === undefined || sub.disabled;
    };
    candidates.sort(
      (a, b) =>
        Number(isExempt(b)) - Number(isExempt(a)) ||
        a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime() ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        compareIds(a.id, b.id),
    );

    // perSubscriptionLimit counts inflight rows of the subscription in the snapshot before taking
    const inflightBySub = new Map<string, number>();
    for (const d of this.outboundDeliveries.values()) {
      if (d.status === 'inflight') {
        inflightBySub.set(d.subscriptionId, (inflightBySub.get(d.subscriptionId) ?? 0) + 1);
      }
    }
    const newTaken = new Map<string, number>();
    const selected: OutboundDeliveryRecord[] = [];
    for (const d of candidates) {
      if (selected.length >= limit) break;
      if (isExempt(d)) {
        selected.push(d); // exempt from the per-subscription cap
        continue;
      }
      if (d.status === 'inflight') {
        // reclaim keeps its own inflight slot: it is already counted in inflightBySub, so it
        // neither consumes a new slot nor gets blocked by the cap (no stuck leases)
        selected.push(d);
        continue;
      }
      const taken = newTaken.get(d.subscriptionId) ?? 0;
      const cap = Math.max(0, perSubscriptionLimit - (inflightBySub.get(d.subscriptionId) ?? 0));
      if (taken >= cap) continue;
      newTaken.set(d.subscriptionId, taken + 1);
      selected.push(d);
    }

    const claimed: ClaimedOutboundDelivery[] = [];
    for (const candidate of selected) {
      const cur = this.outboundDeliveries.get(candidate.id);
      if (!cur || !isDue(cur)) continue; // CAS: the snapshot row stopped matching
      const reclaim = cur.status === 'inflight';
      const next: OutboundDeliveryRecord = {
        ...cur,
        status: 'inflight',
        attempts: cur.attempts + 1,
        leaseToken,
        leaseUntil: new Date(nowMs + leaseMs),
      };
      if (reclaim) {
        const seq = cur.attemptLogSeq + 1;
        next.attemptLogSeq = seq;
        next.attemptLog = [
          ...cur.attemptLog,
          { n: seq, at: now, statusCode: null, durationMs: null, error: 'lease-expired', responseBody: null },
        ];
      }
      this.outboundDeliveries.set(cur.id, structuredClone(next));
      const sub = this.outboundSubscriptions.get(cur.subscriptionId);
      const resolvedTimeoutMs = sub?.timeoutMs ?? 15000;
      claimed.push({ ...structuredClone(next), resolvedTimeoutMs });
    }
    return claimed;
  }

  async cancelPendingOutboundDeliveries(request: CancelPendingOutboundDeliveriesRequest): Promise<number> {
    let count = 0;
    for (const [id, cur] of this.outboundDeliveries) {
      if (cur.subscriptionId !== request.subscriptionId || cur.status !== 'pending') continue;
      this.outboundDeliveries.set(
        id,
        structuredClone({
          ...cur,
          status: 'cancelled',
          reason: request.reason,
          finishedAt: request.now,
          leaseToken: null,
          leaseUntil: null,
        }),
      );
      count += 1;
    }
    return count;
  }

  async outboundStats(): Promise<OutboundStats> {
    let pending = 0;
    let inflight = 0;
    let dead = 0;
    let oldestPendingAt: Date | null = null;
    let oldestDeadAt: Date | null = null;
    const deadBySubscription: Record<string, number> = {};
    for (const d of this.outboundDeliveries.values()) {
      if (d.status === 'pending') {
        pending += 1;
        if (oldestPendingAt === null || d.createdAt.getTime() < oldestPendingAt.getTime()) oldestPendingAt = d.createdAt;
      } else if (d.status === 'inflight') {
        inflight += 1;
      } else if (d.status === 'dead') {
        dead += 1;
        deadBySubscription[d.subscriptionId] = (deadBySubscription[d.subscriptionId] ?? 0) + 1;
        // oldestDeadAt is the oldest terminal transition (finished_at); a dead row without one is ignored
        if (d.finishedAt !== null && (oldestDeadAt === null || d.finishedAt.getTime() < oldestDeadAt.getTime())) {
          oldestDeadAt = d.finishedAt;
        }
      }
    }
    return {
      pending,
      inflight,
      dead,
      oldestPendingAt,
      oldestDeadAt,
      subscriptions: this.outboundSubscriptions.size,
      deadBySubscription,
    };
  }

  async pruneOutbound(filter: PruneOutboundFilter): Promise<PruneOutboundResult> {
    let deliveries = 0;
    let events = 0;
    const terminal = new Set(['delivered', 'cancelled', 'discarded']);
    for (const [id, d] of this.outboundDeliveries) {
      if (!terminal.has(d.status)) continue;
      if (d.finishedAt === null || d.finishedAt.getTime() >= filter.deliveriesBefore.getTime()) continue;
      this.outboundDeliveries.delete(id);
      deliveries += 1;
    }
    for (const [id, e] of this.outboundEvents) {
      if (e.createdAt.getTime() >= filter.eventsBefore.getTime()) continue;
      if (!e.fanoutDone) continue;
      let hasDelivery = false;
      for (const d of this.outboundDeliveries.values()) {
        if (d.eventId === id) {
          hasDelivery = true;
          break;
        }
      }
      if (hasDelivery) continue;
      this.outboundEvents.delete(id);
      events += 1;
    }
    return { deliveries, events };
  }
}
```
