# Memory storage

> A complete in-memory storage adapter — the reference implementation for the build-your-own storage story

The complete reference — a full in-memory storage adapter, from scratch to the last
method. The same code lives in `packages/core/test/helpers/memory-storage.ts`:

```ts
import type { CompleteResult, RunFinish, RunUpdate, ScheduleListFilter, Storage } from '../../src/storage.js';
import type {
  DeliveryRecord,
  RunRecord,
  ScheduleRecord,
  TaskRecord,
  TriggerToken,
  WebhookRecord,
} from '../../src/types.js';

const TERMINAL_DELIVERY = new Set(['dispatched', 'filtered', 'rejected', 'skipped', 'failed']);

function deliveryKey(webhookId: string, deliveryId: string): string {
  return `${webhookId}\u0000${deliveryId}`;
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
    filter: { taskName?: string; status?: string; scheduleId?: string; since?: Date; until?: Date; runner?: string; limit?: number; offset?: number } = {},
  ): Promise<RunRecord[]> {
    let list = [...this.runs.values()];
    if (filter.taskName !== undefined) list = list.filter((r) => r.taskName === filter.taskName);
    if (filter.status !== undefined) list = list.filter((r) => r.status === filter.status);
    if (filter.scheduleId !== undefined) list = list.filter((r) => r.scheduleId === filter.scheduleId);
    if (filter.runner !== undefined) list = list.filter((r) => r.runner === filter.runner);
    // Start-time window, both bounds inclusive — anchored on startedAt, like the sort.
    const since = filter.since?.getTime();
    const until = filter.until?.getTime();
    if (since !== undefined) list = list.filter((r) => r.startedAt.getTime() >= since);
    if (until !== undefined) list = list.filter((r) => r.startedAt.getTime() <= until);
    list.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? 100));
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

  // --- trigger tokens ---
  async createTriggerToken(token: TriggerToken): Promise<void> {
    if (this.triggerTokens.has(token.id)) throw new Error(`duplicate trigger token id: ${token.id}`);
    for (const existing of this.triggerTokens.values()) {
      if (existing.tokenHash === token.tokenHash) throw new Error('duplicate trigger token hash');
    }
    this.triggerTokens.set(token.id, { ...token });
  }

  async getTriggerTokenByHash(tokenHash: string): Promise<TriggerToken | null> {
    for (const token of this.triggerTokens.values()) {
      if (token.tokenHash === tokenHash) return { ...token };
    }
    return null;
  }

  async listTriggerTokens(filter: { limit?: number; offset?: number } = {}): Promise<TriggerToken[]> {
    const list = [...this.triggerTokens.values()].sort((a, b) => a.id.localeCompare(b.id));
    const limit = Math.min(filter.limit ?? 100, 1000);
    return list.slice(filter.offset ?? 0, (filter.offset ?? 0) + limit).map((t) => ({ ...t }));
  }

  async revokeTriggerToken(id: string, revokedAt: Date = new Date()): Promise<void> {
    const token = this.triggerTokens.get(id);
    if (!token) return; // idempotent no-op
    this.triggerTokens.set(id, { ...token, revokedAt });
  }

  async touchTriggerToken(id: string, at: Date): Promise<void> {
    const token = this.triggerTokens.get(id);
    if (!token) return; // idempotent no-op
    this.triggerTokens.set(id, { ...token, lastUsedAt: at });
  }
}
```
