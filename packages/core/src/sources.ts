/**
 * Source sync engine (requirements:197 §4, §5, §16.1, §16.2, §17; task:5788/5789).
 *
 * One manifest in → one validated, digest-checked, ceiling-checked, audited
 * state in storage:
 * - validation error → `state=invalid` + lastError, transport counter untouched,
 *   last good manifest/tasks stay (degraded/alert NOT raised);
 * - transport error → consecutive counter; after N (source ceiling
 *   `degradedAfter`, default 3) → `state=degraded` + lastError + alert event +
 *   WARN; success from any state → `state=ok`, counter 0, lastError cleared;
 * - same digest while healthy → no-op (zero writes);
 * - mapping: `<source-id>:<id>` tasks with `origin=source:<source-id>`,
 *   source ⊆ global ceiling checked at import (violating task is not imported,
 *   reported), name conflict with a foreign origin never overwrites;
 * - ownership (§5): manifest owns config/inputSchema/timeoutMs (unless pinned);
 *   schedule.owner=manifest → silent update, owner=operator → held + drift;
 *   pinned → config/params/timeout held + drift; drift is computed against the
 *   per-task last accepted definition and hidden for a rejected digest; tasks
 *   missing from the manifest become `meta.orphaned` (schedules untouched,
 *   enabled/paused/owner preserved, lastAccepted kept);
 * - audit: manifest change (digestFrom/digestTo + trigger) and per-task change.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { GLOBAL_POLICY_ID, ceilingViolation, effectiveManifestLimits, sourceCeilingOfData } from './policy-ceilings.js';
import type { GlobalCeiling, ManifestLimits, SourceCeiling } from './policy-ceilings.js';
import { validateManifest } from './manifest.js';
import type { ManifestIssue, ManifestSourceType, ManifestTask, NormalizedManifest } from './manifest.js';
import type {
  OverlapPolicy,
  RetryPolicy,
  ScheduleOwner,
  ScheduleRecord,
  SourceRecord,
  SourceState,
  SourceTokenRecord,
  SourceType,
  TaskMeta,
  TaskRecord,
} from './types.js';
import type { Storage } from './storage.js';
import type { SecretPolicy } from './secrets.js';
import { applySchedule, applyTask, toSchedules, toTasks } from './tasks-json.js';
import type { ScheduleEntry, TaskDefinition } from './tasks-json.js';

export type SourceSyncTrigger = 'pull' | 'refresh' | 'push';

/** 409-class conflict: a source with that id already exists. */
export class SourceConflictError extends Error {
  readonly status = 409;
  readonly code = 'conflict';
  constructor(message: string) {
    super(message);
    this.name = 'SourceConflictError';
  }
}

/** 400-class invalid source id (slug [a-z0-9._-], no ':'). */
export class SourceIdError extends Error {
  readonly status = 400;
  readonly code = 'invalid-source-id';
  constructor(message: string) {
    super(message);
    this.name = 'SourceIdError';
  }
}

const SOURCE_ID_RE = /^[a-z0-9._-]+$/;

/**
 * Register a new source (requirements:197 §8; task:5788/5789): id must be a
 * slug without ':'; a duplicate id is a 409-class conflict (never an
 * overwrite) — except an archived source: the same id re-registered revives it
 * and the next sync picks its tasks up again (orphaned=false).
 */
export async function createSource(
  storage: Storage,
  input: { id: string; type: SourceType; data?: Record<string, unknown>; ceiling?: SourceCeiling },
  now: Date = new Date(),
): Promise<SourceRecord> {
  if (!SOURCE_ID_RE.test(input.id)) {
    throw new SourceIdError(`invalid source id '${input.id}' — expected slug [a-z0-9._-]+`);
  }
  const data: Record<string, unknown> = { ...(input.data ?? {}) };
  if (input.ceiling !== undefined) data.ceiling = input.ceiling;
  const existing = await storage.getSource(input.id);
  if (existing && existing.state !== 'archived') {
    throw new SourceConflictError(`source '${input.id}' already exists`);
  }
  const record: SourceRecord = {
    id: input.id,
    type: input.type,
    state: 'ok',
    lastError: null,
    data,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await storage.putSource(record);
  return record;
}

export type SourceSyncOutcome =
  | 'applied'
  | 'noop'
  | 'invalid'
  | 'transport-error'
  | 'degraded'
  | 'archived'
  | 'not-found';

/** Per-task problem on an otherwise-valid manifest (task not imported). */
export interface SourceSyncTaskError {
  taskId: string | null;
  reason: 'ceiling' | 'conflict' | 'mapping';
  message: string;
}

/** Visible ownership drift of one task (recommendation differs from last accepted). */
export interface SourceTaskDrift {
  taskName: string;
  taskId: string;
  digest: string;
  /** Pinned task fields (config/inputSchema/timeoutMs) differ from the recommendation. */
  pinned: boolean;
  /** Operator-owned schedule ids whose recommended rule differs. */
  schedules: string[];
}

export interface SourceSyncResult {
  ok: boolean;
  outcome: SourceSyncOutcome;
  state: SourceState | null;
  digest?: string;
  /** Manifest validation issues when outcome=invalid. */
  issues: ManifestIssue[];
  /** Per-task import problems (task skipped, rest of the manifest applied). */
  errors: SourceSyncTaskError[];
  applied: { created: string[]; updated: string[]; skipped: string[] };
  /** Tasks that left the manifest on this sync (now orphaned). */
  orphaned: string[];
  /** Tasks that returned to the manifest on this sync (orphaned cleared). */
  restored: string[];
  /** Tasks with visible (not rejected) ownership drift on this digest. */
  drifted: string[];
}

export interface SyncSourceOptions {
  /** Explicit manifest (push / tests). When absent `fetchManifest(source)` is called. */
  manifest?: unknown;
  /** Transport fetch (task:5790 provides the real ones); throws on transport failure. */
  fetchManifest?: (source: SourceRecord) => Promise<unknown>;
  trigger?: SourceSyncTrigger;
  /** Audit actor override; default = trigger. */
  actor?: string;
  /** Per-runner `validateConfig` lookup (runner seam; placeholders only). */
  validateConfigFor?: (runner: string) => ((task: { name: string; runner: string; config: Record<string, unknown> }) => void) | undefined;
  now?: () => Date;
  /** WARN sink for degraded transitions; default console.warn. */
  warn?: (message: string) => void;
  /** Existing alerts channel (sync-failed event); fires once on transition to degraded. */
  onAlert?: (event: { type: 'sync-failed'; error: string; consecutiveFailures: number }) => void | Promise<void>;
}

interface SourceSyncData {
  ceiling?: SourceCeiling;
  degradedAfter?: number;
  pullIntervalMs?: number;
  transportFailures?: number;
  lastDigest?: string;
  lastManifest?: NormalizedManifest;
  lastSyncAt?: string;
  lastApplyErrors?: number;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Page size for full-table task scans (listTasks pages). */
const TASK_PAGE = 1000;

/** Every task in storage, paged (listTasks caps one call at a page — orphan/purge sweeps need all). */
async function listAllTasks(storage: Storage): Promise<TaskRecord[]> {
  const all: TaskRecord[] = [];
  for (let offset = 0; ; offset += TASK_PAGE) {
    const page = await storage.listTasks({ limit: TASK_PAGE, offset });
    all.push(...page);
    if (page.length < TASK_PAGE) break;
  }
  return all;
}

function sourceData(source: SourceRecord): SourceSyncData {
  return isPlainObject(source.data) ? (source.data as SourceSyncData) : {};
}

function sourceCeilingOf(source: SourceRecord): SourceCeiling | undefined {
  return sourceCeilingOfData(source.data);
}

/** Manifest size/tasks limit check (global ceiling `manifest`); null = inside the limits. */
function manifestLimitIssue(raw: unknown, limits: ManifestLimits | undefined): ManifestIssue | null {
  if (!limits) return null;
  if (limits.maxBytes !== undefined) {
    const bytes = Buffer.byteLength(typeof raw === 'string' ? raw : JSON.stringify(raw), 'utf8');
    if (bytes > limits.maxBytes) {
      return {
        reason: 'limits',
        path: '',
        message: `manifest is ${bytes} bytes, above the ceiling maxBytes ${limits.maxBytes}`,
      };
    }
  }
  if (limits.maxTasks !== undefined && raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const tasks = (raw as { tasks?: unknown }).tasks;
    if (Array.isArray(tasks) && tasks.length > limits.maxTasks) {
      return {
        reason: 'limits',
        path: 'tasks',
        message: `manifest declares ${tasks.length} tasks, above the ceiling maxTasks ${limits.maxTasks}`,
      };
    }
  }
  return null;
}

function emptyResult(outcome: SourceSyncOutcome, state: SourceState | null, extra: Partial<SourceSyncResult> = {}): SourceSyncResult {
  return {
    ok: outcome === 'applied' || outcome === 'noop',
    outcome,
    state,
    issues: [],
    errors: [],
    applied: { created: [], updated: [], skipped: [] },
    orphaned: [],
    restored: [],
    drifted: [],
    ...extra,
  };
}

/** Deterministic JSON (sorted keys) for field-level equality checks. */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

function canon(v: unknown): string {
  return JSON.stringify(sortKeys(v ?? null));
}

/** Declarative (non-runtime) fields of a schedule — what the manifest recommends. */
function scheduleDecl(s: Pick<ScheduleRecord, 'schedule' | 'tz' | 'data' | 'priority' | 'retry' | 'onOverlap'>): string {
  return canon({
    schedule: s.schedule,
    tz: s.tz,
    data: s.data ?? null,
    priority: s.priority,
    retry: s.retry ?? null,
    onOverlap: s.onOverlap ?? null,
  });
}

/** Manifest task entry → TaskDefinition (with `<source>:<id>` name). */
function manifestTaskDef(sourceId: string, t: ManifestTask): TaskDefinition {
  return {
    name: `${sourceId}:${t.id}`,
    runner: t.runner,
    config: t.config,
    ...(t.inputSchema !== undefined ? { inputSchema: t.inputSchema } : {}),
    ...(t.schedules !== undefined ? { schedules: t.schedules as ScheduleEntry[] } : {}),
    ...(t.tz !== undefined ? { tz: t.tz } : {}),
    ...(t.priority !== undefined ? { priority: t.priority } : {}),
    ...(t.retry !== undefined ? { retry: t.retry as unknown as RetryPolicy } : {}),
    ...(t.onOverlap !== undefined ? { onOverlap: t.onOverlap as OverlapPolicy } : {}),
    ...(t.timeoutMs !== undefined ? { timeoutMs: t.timeoutMs } : {}),
    ...(t.label !== undefined ? { label: t.label } : {}),
    ...(t.description !== undefined ? { description: t.description } : {}),
  };
}

/** Pinned aspects drift: config / inputSchema / timeoutMs vs the accepted baseline. */
function pinnedAspectsDrift(
  def: TaskDefinition,
  baseline: { config?: Record<string, unknown>; inputSchema?: unknown; timeoutMs?: number | null },
): boolean {
  return (
    canon(def.config) !== canon(baseline.config ?? {}) ||
    canon(def.inputSchema ?? null) !== canon(baseline.inputSchema ?? null) ||
    (def.timeoutMs ?? null) !== (baseline.timeoutMs ?? null)
  );
}

/** Operator-owned schedule ids whose manifest recommendation differs from last accepted. */
function scheduleDriftIds(
  name: string,
  schedules: ScheduleRecord[],
  curById: Map<string, ScheduleRecord>,
  prevAccepted: TaskDefinition | undefined,
  at: Date,
): string[] {
  const accSchedules = prevAccepted ? toSchedules([prevAccepted], at, { allowColon: true }) : null;
  const out: string[] = [];
  for (const s of schedules) {
    const cur = curById.get(s.id);
    if ((cur?.owner ?? 'manifest') !== 'operator') continue;
    const acc = accSchedules?.find((x) => x.id === s.id);
    const differs = acc ? scheduleDecl(acc) !== scheduleDecl(s) : cur ? scheduleDecl(cur) !== scheduleDecl(s) : false;
    if (differs) out.push(s.id);
  }
  return out;
}

/** Per-storage, per-source serialization: one sync pass at a time per source. */
const syncChains = new WeakMap<Storage, Map<string, Promise<unknown>>>();

function serialize<T>(storage: Storage, key: string, fn: () => Promise<T>): Promise<T> {
  let map = syncChains.get(storage);
  if (!map) {
    map = new Map();
    syncChains.set(storage, map);
  }
  const prev = map.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  map.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

/**
 * Shared per-(storage, source) lock (requirements:197 §17): syncSource holds it
 * for the whole sync; admin API writes (source edit/delete) take the same lock
 * so a concurrent sync cannot overwrite an operator edit (or revive an
 * archived source) with a stale snapshot. NON-reentrant: never call something
 * that itself takes `source:<id>` (e.g. syncSource) from inside the callback.
 */
export function withSourceLock<T>(storage: Storage, sourceId: string, fn: () => Promise<T>): Promise<T> {
  return serialize(storage, `source:${sourceId}`, fn);
}

/**
 * Sync one source: validate the manifest, apply digest/ceiling/conflict rules,
 * update source state and audit. Serialized per (storage, sourceId) — manual
 * refresh, push and the pull loop all funnel here (task:5791 calls the same).
 */
export function syncSource(storage: Storage, sourceId: string, options: SyncSourceOptions = {}): Promise<SourceSyncResult> {
  return serialize(storage, `source:${sourceId}`, () => doSyncSource(storage, sourceId, options));
}

async function doSyncSource(storage: Storage, sourceId: string, options: SyncSourceOptions): Promise<SourceSyncResult> {
  const now = options.now ?? (() => new Date());
  const trigger = options.trigger ?? 'refresh';
  const actor = options.actor ?? trigger;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const at = now();

  const source = await storage.getSource(sourceId);
  if (!source) return emptyResult('not-found', null);
  if (source.state === 'archived') return emptyResult('archived', 'archived');

  const data = sourceData(source);

  /** Transport failure path (network/timeout/bad response/4xx/5xx). */
  const transportFailure = async (message: string): Promise<SourceSyncResult> => {
    const failures = Number(data.transportFailures ?? 0) + 1;
    const ceiling = sourceCeilingOf(source);
    const threshold = ceiling?.degradedAfter ?? data.degradedAfter ?? 3;
    const degraded = failures >= threshold;
    const state: SourceState = degraded ? 'degraded' : source.state;
    const nextData: SourceSyncData = { ...data, transportFailures: failures };
    await storage.putSource({ ...source, state, lastError: message, data: nextData as Record<string, unknown>, updatedAt: at });
    if (degraded) {
      warn(`source '${source.id}' degraded after ${failures} consecutive transport failures: ${message}`);
      if (source.state !== 'degraded') {
        // transition only — the alerts channel dedupes on consecutiveFailures=1
        await options.onAlert?.({
          type: 'sync-failed',
          error: `source '${source.id}': ${message}`,
          consecutiveFailures: 1,
        });
      }
    }
    return emptyResult(degraded ? 'degraded' : 'transport-error', state);
  };

  // 1. Obtain the raw manifest.
  let rawManifest: unknown;
  if (options.manifest !== undefined) {
    rawManifest = options.manifest;
  } else if (options.fetchManifest) {
    try {
      rawManifest = await options.fetchManifest(source);
    } catch (err) {
      return transportFailure(err instanceof Error ? err.message : String(err));
    }
    if (typeof rawManifest === 'string') {
      try {
        rawManifest = JSON.parse(rawManifest);
      } catch {
        return transportFailure('manifest transport returned non-JSON body');
      }
    }
  } else {
    return transportFailure('no manifest fetcher configured');
  }

  // 2. Policy context: global ceiling + source ceiling (secrets policy for refs).
  const globalRow = await storage.getPolicy(GLOBAL_POLICY_ID);
  const globalCeiling: GlobalCeiling =
    globalRow && isPlainObject(globalRow.data) ? (globalRow.data as GlobalCeiling) : {};
  const sourceCeiling = sourceCeilingOf(source);
  const secretPolicy: SecretPolicy = {
    ...(globalCeiling.secrets?.pattern !== undefined ? { pattern: globalCeiling.secrets.pattern } : {}),
    ...(globalCeiling.secrets?.deny !== undefined ? { deny: globalCeiling.secrets.deny } : {}),
    ...(sourceCeiling?.secretsAllowlist && sourceCeiling.secretsAllowlist.length > 0
      ? { allowlist: sourceCeiling.secretsAllowlist }
      : {}),
  };

  // 2b. Manifest limits (global ceiling `manifest.maxBytes` / `maxTasks`, §6).
  const limitIssue = manifestLimitIssue(
    rawManifest,
    effectiveManifestLimits(globalCeiling.manifest, sourceCeiling?.manifest),
  );
  if (limitIssue) {
    const lastError = `${limitIssue.reason}: ${limitIssue.path ? `${limitIssue.path}: ` : ''}${limitIssue.message}`;
    await storage.putSource({ ...source, state: 'invalid', lastError, data: source.data, updatedAt: at });
    return emptyResult('invalid', 'invalid', {
      ...(data.lastDigest !== undefined ? { digest: data.lastDigest } : {}),
      issues: [limitIssue],
    });
  }

  // 3. Validate (schema/field/runner/refs/duplicate-id/validate-config).
  const validation = validateManifest(rawManifest, {
    sourceType: source.type as ManifestSourceType,
    sourceId: source.id,
    ...(options.validateConfigFor
      ? {
          validateConfig: (task: { name: string; runner: string; config: Record<string, unknown> }) => {
            options.validateConfigFor!(task.runner)?.(task);
          },
        }
      : {}),
    secretPolicy,
  });

  if (!validation.ok || !validation.manifest || !validation.digest) {
    const first = validation.issues[0];
    const lastError = first ? `${first.reason}: ${first.path ? `${first.path}: ` : ''}${first.message}` : 'invalid manifest';
    // Validation error: state=invalid, lastError; transport counter untouched,
    // last good manifest/tasks stay, no degraded/alert.
    await storage.putSource({ ...source, state: 'invalid', lastError, data: source.data, updatedAt: at });
    return emptyResult('invalid', 'invalid', {
      ...(data.lastDigest !== undefined ? { digest: data.lastDigest } : {}),
      issues: validation.issues,
    });
  }

  const manifest = validation.manifest;
  const digest = validation.digest;
  const prevDigest = typeof data.lastDigest === 'string' ? data.lastDigest : null;
  const prevErrors = Number(data.lastApplyErrors ?? 0);
  const prevFailures = Number(data.transportFailures ?? 0);

  // 4. Same digest while healthy → no-op, zero storage writes.
  if (digest === prevDigest && source.state === 'ok' && prevErrors === 0 && prevFailures === 0) {
    return emptyResult('noop', 'ok', { digest });
  }

  // 5. Apply the manifest: per-task ceiling/conflict checks + mapping.
  const origin = `source:${source.id}`;
  const errors: SourceSyncTaskError[] = [];
  const created: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];
  const orphaned: string[] = [];
  const restored: string[] = [];
  const drifted: string[] = [];

  const ownedBefore = (await listAllTasks(storage)).filter((t) => t.origin === origin);
  const ownedMap = new Map(ownedBefore.map((t) => [t.name, t]));
  const driftRows = await storage.listSourceTaskDrift(source.id);
  const rejectedKeys = new Set(driftRows.map((r) => `${r.taskName}\u0000${r.digest}`));
  const declaredNames = new Set(manifest.tasks.map((t) => `${source.id}:${t.id}`));

  for (const t of manifest.tasks) {
    const name = `${source.id}:${t.id}`;
    // Ceiling: source ⊆ global; violating task is not imported.
    const violation = ceilingViolation(
      { name, runner: t.runner, config: t.config, timeoutMs: t.timeoutMs ?? null },
      globalCeiling,
      sourceCeiling,
    );
    if (violation) {
      errors.push({ taskId: t.id, reason: 'ceiling', message: `ceiling: ${violation}` });
      skipped.push(name);
      continue;
    }
    const existing = ownedMap.get(name) ?? (await storage.getTask(name));
    if (existing && existing.origin !== origin) {
      errors.push({
        taskId: t.id,
        reason: 'conflict',
        message: `task '${name}' already exists with origin ${existing.origin ?? 'manual'} — not overwritten`,
      });
      skipped.push(name);
      continue;
    }
    const def = manifestTaskDef(source.id, t);
    let task: ReturnType<typeof toTasks>[number];
    let schedules: ReturnType<typeof toSchedules>;
    try {
      task = toTasks([def], at, { allowColon: true })[0]!;
      schedules = toSchedules([def], at, { allowColon: true });
    } catch (err) {
      errors.push({ taskId: t.id, reason: 'mapping', message: err instanceof Error ? err.message : String(err) });
      skipped.push(name);
      continue;
    }
    task.origin = origin;
    task.fileManaged = false; // tasks.json sync never disables a source-owned task
    for (const s of schedules) s.fileManaged = false;

    if (!existing) {
      task.meta = { orphaned: false, pinned: false, lastAccepted: def };
      await storage.upsertTask(task);
      for (const s of schedules) await applySchedule(storage, { ...s, owner: 'manifest' });
      created.push(name);
      await storage.appendAudit({
        action: 'source.task.created',
        actor,
        sourceId: source.id,
        taskName: name,
        digestTo: digest,
        detail: JSON.stringify({ origin, runner: task.runner }),
      });
      continue;
    }

    const metaIn: TaskMeta = existing.meta ?? {};
    const prevAccepted = metaIn.lastAccepted as TaskDefinition | undefined;
    const pinned = metaIn.pinned === true;
    const wasOrphaned = metaIn.orphaned === true;

    const existingSchedules = await storage.listSchedules({ taskName: name, limit: 1000 });
    const curSchedById = new Map(existingSchedules.map((x) => [x.id, x]));

    // Drift: recommendation (this manifest) vs the per-task last accepted definition.
    const pinnedDrift = pinned && pinnedAspectsDrift(def, prevAccepted ?? existing);
    const driftSchedules = scheduleDriftIds(name, schedules, curSchedById, prevAccepted, at);
    if ((pinnedDrift || driftSchedules.length > 0) && !rejectedKeys.has(`${name}\u0000${digest}`)) {
      drifted.push(name);
    }

    // Apply schedules: manifest-owned update silently, operator-owned hold.
    let schedulesChanged = false;
    const desiredIds = new Set(schedules.map((s) => s.id));
    for (const s of schedules) {
      const cur = curSchedById.get(s.id);
      const owner: ScheduleOwner = cur?.owner ?? 'manifest';
      if (!cur) {
        await applySchedule(storage, { ...s, owner: 'manifest' });
        schedulesChanged = true;
      } else if (owner === 'operator') {
        // operator owns the firing rule — never written by sync
      } else if (scheduleDecl(cur) !== scheduleDecl(s)) {
        await applySchedule(storage, { ...s, owner: 'manifest' });
        schedulesChanged = true;
      } else if (cur.disabled && cur.disabledBy === 'sync') {
        // a manifest-owned schedule that left and returned revives like tasks.json sync
        await applySchedule(storage, { ...s, owner: 'manifest' });
        schedulesChanged = true;
      } else if (cur.owner !== 'manifest' || cur.fileManaged !== false) {
        await storage.updateSchedule(cur.id, { owner: 'manifest', fileManaged: false });
      }
    }
    for (const cur of existingSchedules) {
      if (desiredIds.has(cur.id)) continue;
      if ((cur.owner ?? 'manifest') !== 'manifest') continue; // operator-owned schedule stays
      if (cur.disabled && cur.disabledBy === 'sync') continue;
      await storage.updateSchedule(cur.id, { disabled: true, disabledBy: 'sync' });
      schedulesChanged = true;
    }

    // Primary schedule mirror on the task row (the engine ticks schedule rows).
    const primaryDesired = schedules[0] ?? null;
    const primaryOwner: ScheduleOwner = primaryDesired
      ? (curSchedById.get(primaryDesired.id)?.owner ?? 'manifest')
      : 'manifest';
    let primarySchedule: TaskRecord['schedule'] = task.schedule;
    let primaryNextRunAt = existing.nextRunAt;
    if (primaryDesired && primaryOwner === 'operator') {
      primarySchedule = existing.schedule;
    } else {
      const primaryChanged =
        canon(existing.schedule ?? null) !== canon(task.schedule ?? null) || existing.tz !== task.tz;
      if (primaryChanged) primaryNextRunAt = task.nextRunAt;
      primarySchedule = task.schedule;
    }

    // Accepted baseline: held aspects keep the previously accepted value.
    const acceptedDef: TaskDefinition = { ...def };
    if (pinned) {
      const baseline = prevAccepted ?? existing;
      acceptedDef.config = baseline.config;
      if (baseline.inputSchema === null || baseline.inputSchema === undefined) delete acceptedDef.inputSchema;
      else acceptedDef.inputSchema = baseline.inputSchema;
      if (baseline.timeoutMs === null || baseline.timeoutMs === undefined) delete acceptedDef.timeoutMs;
      else acceptedDef.timeoutMs = baseline.timeoutMs;
    }
    if (def.schedules) {
      // lastAccepted is id-keyed: a reordered/inserted schedule entry must not
      // borrow another schedule's previously accepted value.
      const prevEntries = new Map<string, ScheduleEntry>();
      if (prevAccepted?.schedules) {
        const cnt = prevAccepted.schedules.length;
        prevAccepted.schedules.forEach((entry, j) => prevEntries.set(cnt === 1 ? name : `${name}#${j}`, entry));
      }
      acceptedDef.schedules = def.schedules.map((entry, idx) => {
        const s = schedules[idx];
        const cur = s ? curSchedById.get(s.id) : undefined;
        if (s && (cur?.owner ?? 'manifest') === 'operator') {
          const prevEntry = prevEntries.get(s.id);
          return prevEntry !== undefined ? prevEntry : entry;
        }
        return entry;
      });
    }
    const nextMeta: TaskMeta = { ...metaIn, orphaned: false, lastAccepted: acceptedDef };
    if (metaIn.pinned === undefined) nextMeta.pinned = false;

    const nextConfig = pinned ? existing.config : task.config;
    const nextSchema = pinned ? existing.inputSchema : task.inputSchema;
    const nextTimeout = pinned ? existing.timeoutMs : task.timeoutMs;

    const fieldsChanged =
      existing.runner !== task.runner ||
      canon(existing.config) !== canon(nextConfig) ||
      canon(existing.inputSchema ?? null) !== canon(nextSchema ?? null) ||
      (existing.timeoutMs ?? null) !== (nextTimeout ?? null) ||
      existing.tz !== task.tz ||
      existing.priority !== task.priority ||
      canon(existing.retry ?? null) !== canon(task.retry ?? null) ||
      (existing.onOverlap ?? 'skip') !== (task.onOverlap ?? 'skip') ||
      (existing.label ?? null) !== (task.label ?? null) ||
      (existing.description ?? null) !== (task.description ?? null) ||
      canon(existing.schedule ?? null) !== canon(primarySchedule ?? null) ||
      existing.fileManaged !== false;
    const metaChanged =
      wasOrphaned ||
      metaIn.orphaned !== false ||
      metaIn.pinned === undefined ||
      canon(metaIn.lastAccepted ?? null) !== canon(acceptedDef);

    if (fieldsChanged || schedulesChanged || metaChanged) {
      const merged: TaskRecord = {
        ...existing,
        runner: task.runner,
        schedule: primarySchedule ?? null,
        tz: task.tz,
        config: nextConfig,
        inputSchema: nextSchema ?? null,
        label: task.label ?? null,
        description: task.description ?? null,
        priority: task.priority,
        retry: task.retry ?? null,
        onOverlap: task.onOverlap ?? 'skip',
        timeoutMs: nextTimeout ?? null,
        origin,
        fileManaged: false,
        meta: nextMeta,
        nextRunAt: primaryNextRunAt,
      };
      await storage.upsertTask(merged);
      if (fieldsChanged || schedulesChanged) {
        updated.push(name);
        await storage.appendAudit({
          action: 'source.task.updated',
          actor,
          sourceId: source.id,
          taskName: name,
          digestTo: digest,
          detail: JSON.stringify({ origin, runner: task.runner }),
        });
      }
      if (wasOrphaned) {
        restored.push(name);
        await storage.appendAudit({
          action: 'source.task.restored',
          actor,
          sourceId: source.id,
          taskName: name,
          digestTo: digest,
          detail: JSON.stringify({ origin }),
        });
      }
    }
  }

  // Orphaned lifecycle: tasks of this source no longer declared by the manifest.
  // Schedules are NOT touched (enabled/paused/owner stay as the operator left
  // them); the engine gates new runs on meta.orphaned.
  for (const old of ownedBefore) {
    if (declaredNames.has(old.name)) continue;
    if (old.meta?.orphaned === true) continue;
    const nextMeta: TaskMeta = { ...(old.meta ?? {}), orphaned: true };
    await storage.upsertTask({ ...old, meta: nextMeta });
    orphaned.push(old.name);
    await storage.appendAudit({
      action: 'source.task.orphaned',
      actor,
      sourceId: source.id,
      taskName: old.name,
      digestTo: digest,
      detail: JSON.stringify({ origin }),
    });
  }

  // 6. Manifest change audit (digest before/after + trigger/initiator).
  if (digest !== prevDigest) {
    await storage.appendAudit({
      action: 'source.manifest.changed',
      actor,
      sourceId: source.id,
      digestFrom: prevDigest,
      digestTo: digest,
      detail: JSON.stringify({ trigger, created, updated, skipped, errors, orphaned, restored, drifted }),
    });
  }

  // 7. Source state: success from any state → ok, counter 0, lastError cleared.
  const nextData: SourceSyncData = {
    ...data,
    lastDigest: digest,
    lastManifest: manifest,
    transportFailures: 0,
    lastSyncAt: at.toISOString(),
    lastApplyErrors: errors.length,
  };
  await storage.putSource({
    ...source,
    state: 'ok',
    lastError: null,
    data: nextData as Record<string, unknown>,
    updatedAt: at,
  });

  return {
    ok: true,
    outcome: 'applied',
    state: 'ok',
    digest,
    issues: [],
    errors,
    applied: { created, updated, skipped },
    orphaned,
    restored,
    drifted,
  };
}

// --- ownership actions (core seam; admin API/MCP endpoints land in task:5791) ---

export interface SourceActionOptions {
  actor?: string;
  now?: Date;
}

/** Thrown when an ownership action targets a task that does not belong to the source. */
export class SourceTaskNotFoundError extends Error {
  readonly status = 404;
  readonly code = 'not-found';
  constructor(message: string) {
    super(message);
    this.name = 'SourceTaskNotFoundError';
  }
}

function sourceTaskDefFromManifest(source: SourceRecord, taskName: string): { def: TaskDefinition; manifest: NormalizedManifest } | null {
  const manifest = sourceData(source).lastManifest;
  if (!manifest) return null;
  const prefix = `${source.id}:`;
  if (!taskName.startsWith(prefix)) return null;
  const id = taskName.slice(prefix.length);
  const t = manifest.tasks.find((x) => x.id === id);
  if (!t) return null;
  return { def: manifestTaskDef(source.id, t), manifest };
}

/**
 * Accept the source's recommendation for a task (requirements:197 §5, §16.1;
 * task:5789): applies the manifest values held by `pinned` and/or an
 * operator-owned schedule; `pinned` is cleared, schedule.owner stays operator.
 */
export async function acceptSourceTaskDrift(
  storage: Storage,
  sourceId: string,
  taskName: string,
  options: SourceActionOptions = {},
): Promise<TaskRecord> {
  const source = await storage.getSource(sourceId);
  if (!source) throw new SourceTaskNotFoundError(`source '${sourceId}' not found`);
  const task = await storage.getTask(taskName);
  if (!task || task.origin !== `source:${sourceId}`) {
    throw new SourceTaskNotFoundError(`task '${taskName}' does not belong to source '${sourceId}'`);
  }
  const found = sourceTaskDefFromManifest(source, taskName);
  if (!found) throw new SourceTaskNotFoundError(`source '${sourceId}' does not declare task '${taskName}'`);
  const at = options.now ?? new Date();
  const actor = options.actor ?? 'operator';
  const def = found.def;
  const desired = toTasks([def], at, { allowColon: true })[0]!;
  const schedules = toSchedules([def], at, { allowColon: true });
  for (const s of schedules) s.fileManaged = false;

  for (const s of schedules) {
    const cur = await storage.getSchedule(s.id);
    const owner: ScheduleOwner = cur?.owner === 'operator' ? 'operator' : 'manifest';
    if (!cur) {
      await applySchedule(storage, { ...s, owner: 'manifest' });
    } else if (scheduleDecl(cur) !== scheduleDecl(s)) {
      await applySchedule(storage, { ...s, owner, fileManaged: false });
      await storage.appendAudit({
        action: 'source.task.accepted',
        actor,
        sourceId,
        taskName,
        digestTo: sourceData(source).lastDigest ?? null,
        detail: JSON.stringify({ aspect: 'schedule', scheduleId: s.id, owner }),
      });
    }
  }

  const metaIn: TaskMeta = task.meta ?? {};
  const primaryDesired = schedules[0] ?? null;
  const primaryOwner: ScheduleOwner = primaryDesired
    ? ((await storage.getSchedule(primaryDesired.id))?.owner ?? 'manifest')
    : 'manifest';
  const scheduleMirror = primaryDesired && primaryOwner === 'operator' ? task.schedule : desired.schedule;

  const merged: TaskRecord = {
    ...task,
    runner: desired.runner,
    schedule: scheduleMirror ?? null,
    tz: desired.tz,
    config: desired.config,
    inputSchema: desired.inputSchema ?? null,
    label: desired.label ?? null,
    description: desired.description ?? null,
    priority: desired.priority,
    retry: desired.retry ?? null,
    onOverlap: desired.onOverlap ?? 'skip',
    timeoutMs: desired.timeoutMs ?? null,
    meta: { ...metaIn, pinned: false, lastAccepted: def },
  };
  await storage.upsertTask(merged);
  await storage.appendAudit({
    action: 'source.task.accepted',
    actor,
    sourceId,
    taskName,
    digestTo: sourceData(source).lastDigest ?? null,
    detail: JSON.stringify({ aspect: 'task', pinned: metaIn.pinned === true }),
  });
  return merged;
}

/**
 * Reject the source's recommendation for a task: records
 * `drift_rejected[digest]` (source_task_drift) — hidden until a new digest.
 */
export async function rejectSourceTaskDrift(
  storage: Storage,
  sourceId: string,
  taskName: string,
  options: SourceActionOptions = {},
): Promise<{ sourceId: string; taskName: string; digest: string }> {
  const source = await storage.getSource(sourceId);
  if (!source) throw new SourceTaskNotFoundError(`source '${sourceId}' not found`);
  const task = await storage.getTask(taskName);
  if (!task || task.origin !== `source:${sourceId}`) {
    throw new SourceTaskNotFoundError(`task '${taskName}' does not belong to source '${sourceId}'`);
  }
  const digest = sourceData(source).lastDigest;
  if (!digest) throw new SourceTaskNotFoundError(`source '${sourceId}' has no accepted manifest`);
  const at = options.now ?? new Date();
  const actor = options.actor ?? 'operator';
  await storage.putSourceTaskDrift({ sourceId, taskName, digest, rejectedBy: actor, rejectedAt: at });
  await storage.appendAudit({
    action: 'source.task.drift_rejected',
    actor,
    sourceId,
    taskName,
    digestTo: digest,
    detail: JSON.stringify({}),
  });
  return { sourceId, taskName, digest };
}

/** Pin a task: sync never changes config/inputSchema/timeoutMs (shows drift). */
export async function pinSourceTask(
  storage: Storage,
  sourceId: string,
  taskName: string,
  options: SourceActionOptions = {},
): Promise<TaskRecord> {
  const task = await requireSourceTask(storage, sourceId, taskName);
  const merged: TaskRecord = { ...task, meta: { ...(task.meta ?? {}), pinned: true } };
  await storage.upsertTask(merged);
  await storage.appendAudit({
    action: 'source.task.pinned',
    actor: options.actor ?? 'operator',
    sourceId,
    taskName,
    detail: JSON.stringify({}),
  });
  return merged;
}

/** Clear the pin flag (the pinned values stay until the next sync/accept). */
export async function unpinSourceTask(
  storage: Storage,
  sourceId: string,
  taskName: string,
  options: SourceActionOptions = {},
): Promise<TaskRecord> {
  const task = await requireSourceTask(storage, sourceId, taskName);
  const merged: TaskRecord = { ...task, meta: { ...(task.meta ?? {}), pinned: false } };
  await storage.upsertTask(merged);
  await storage.appendAudit({
    action: 'source.task.unpinned',
    actor: options.actor ?? 'operator',
    sourceId,
    taskName,
    detail: JSON.stringify({}),
  });
  return merged;
}

async function requireSourceTask(storage: Storage, sourceId: string, taskName: string): Promise<TaskRecord> {
  const task = await storage.getTask(taskName);
  if (!task || task.origin !== `source:${sourceId}`) {
    throw new SourceTaskNotFoundError(`task '${taskName}' does not belong to source '${sourceId}'`);
  }
  return task;
}

/** Delete source: soft (archived + tasks orphaned) unless `purgeTasks` is explicit. */
export async function deleteSource(
  storage: Storage,
  sourceId: string,
  options: SourceActionOptions & { purgeTasks?: boolean } = {},
): Promise<{ archived: boolean; orphaned: string[]; purged: string[] }> {
  const source = await storage.getSource(sourceId);
  if (!source) return { archived: false, orphaned: [], purged: [] };
  const at = options.now ?? new Date();
  const actor = options.actor ?? 'operator';
  const origin = `source:${sourceId}`;
  const tasks = (await listAllTasks(storage)).filter((t) => t.origin === origin);
  const orphanedNames: string[] = [];
  const purged: string[] = [];

  if (source.state !== 'archived') {
    await storage.putSource({ ...source, state: 'archived', updatedAt: at });
    await storage.appendAudit({
      action: 'source.archived',
      actor,
      sourceId,
      detail: JSON.stringify({ purgeTasks: options.purgeTasks === true }),
    });
  }
  for (const task of tasks) {
    if (options.purgeTasks) {
      await purgeTaskRows(storage, sourceId, task.name);
      purged.push(task.name);
      await storage.appendAudit({
        action: 'source.task.purged',
        actor,
        sourceId,
        taskName: task.name,
        detail: JSON.stringify({}),
      });
    } else if (task.meta?.orphaned !== true) {
      await storage.upsertTask({ ...task, meta: { ...(task.meta ?? {}), orphaned: true } });
      orphanedNames.push(task.name);
      await storage.appendAudit({
        action: 'source.task.orphaned',
        actor,
        sourceId,
        taskName: task.name,
        detail: JSON.stringify({ trigger: 'source-deleted' }),
      });
    }
  }
  return { archived: true, orphaned: orphanedNames, purged };
}

/** Purge one task of a source explicitly (task rows + schedules; run history stays). */
export async function purgeSourceTask(
  storage: Storage,
  sourceId: string,
  taskName: string,
  options: SourceActionOptions = {},
): Promise<boolean> {
  const task = await storage.getTask(taskName);
  if (!task || task.origin !== `source:${sourceId}`) return false;
  await purgeTaskRows(storage, sourceId, taskName);
  await storage.appendAudit({
    action: 'source.task.purged',
    actor: options.actor ?? 'operator',
    sourceId,
    taskName,
    detail: JSON.stringify({}),
  });
  return true;
}

async function purgeTaskRows(storage: Storage, sourceId: string, taskName: string): Promise<void> {
  const schedules = await storage.listSchedules({ taskName, limit: 1000 });
  for (const s of schedules) await storage.deleteSchedule(s.id);
  await storage.deleteTask(taskName);
  // stale rejections for a purged task must not hide drift of a re-created one
  for (const row of await storage.listSourceTaskDrift(sourceId)) {
    if (row.taskName === taskName) await storage.deleteSourceTaskDrift(sourceId, taskName, row.digest);
  }
}

/** Pending (visible) ownership drift of a source's tasks, without re-syncing. */
export async function getSourceDrifts(storage: Storage, sourceId: string): Promise<SourceTaskDrift[]> {
  const source = await storage.getSource(sourceId);
  if (!source) return [];
  const data = sourceData(source);
  const manifest = data.lastManifest;
  const digest = data.lastDigest;
  if (!manifest || !digest) return [];
  const rejectedKeys = new Set(
    (await storage.listSourceTaskDrift(sourceId)).map((r) => `${r.taskName}\u0000${r.digest}`),
  );
  const at = new Date();
  const out: SourceTaskDrift[] = [];
  for (const t of manifest.tasks) {
    const name = `${sourceId}:${t.id}`;
    const task = await storage.getTask(name);
    if (!task || task.origin !== `source:${sourceId}`) continue;
    const meta = task.meta ?? {};
    if (meta.orphaned === true) continue;
    const def = manifestTaskDef(sourceId, t);
    const prevAccepted = meta.lastAccepted as TaskDefinition | undefined;
    const pinnedDrift = meta.pinned === true && pinnedAspectsDrift(def, prevAccepted ?? task);
    const schedules = toSchedules([def], at, { allowColon: true });
    const existingSchedules = await storage.listSchedules({ taskName: name, limit: 1000 });
    const curMap = new Map(existingSchedules.map((x) => [x.id, x]));
    const driftSchedules = scheduleDriftIds(name, schedules, curMap, prevAccepted, at);
    if ((pinnedDrift || driftSchedules.length > 0) && !rejectedKeys.has(`${name}\u0000${digest}`)) {
      out.push({ taskName: name, taskId: t.id, digest, pinned: pinnedDrift, schedules: driftSchedules });
    }
  }
  return out;
}

// --- source push tokens (task:5791) ---

/** sha256 hex of a push token plaintext (storage keeps only the hash). */
export function hashSourceToken(plaintext: string): string {
  return createHash('sha256').update(plaintext).digest('hex');
}

/** Create a push token for a source; the plaintext is returned ONCE (never stored). */
export async function createSourceToken(
  storage: Storage,
  sourceId: string,
  input: { label?: string } = {},
  options: SourceActionOptions = {},
): Promise<{ token: string; record: SourceTokenRecord }> {
  const source = await storage.getSource(sourceId);
  if (!source) throw new SourceTaskNotFoundError(`source '${sourceId}' not found`);
  const at = options.now ?? new Date();
  const plaintext = randomBytes(32).toString('base64url');
  const label = typeof input.label === 'string' && input.label.trim().length > 0 ? input.label.trim() : 'default';
  const record: SourceTokenRecord = {
    id: randomUUID(),
    sourceId,
    label,
    tokenHash: hashSourceToken(plaintext),
    createdAt: at,
    revokedAt: null,
  };
  await storage.putSourceToken(record);
  await storage.appendAudit({
    action: 'source.token.created',
    actor: options.actor ?? 'operator',
    sourceId,
    detail: JSON.stringify({ tokenId: record.id, label }),
  });
  return { token: plaintext, record };
}

/** Revoke one push token of a source; false when the token is not of that source. */
export async function revokeSourceToken(
  storage: Storage,
  sourceId: string,
  tokenId: string,
  options: SourceActionOptions = {},
): Promise<boolean> {
  const tokens = await storage.listSourceTokens(sourceId);
  const hit = tokens.find((t) => t.id === tokenId);
  if (!hit) return false;
  await storage.revokeSourceToken(tokenId, options.now ?? new Date());
  await storage.appendAudit({
    action: 'source.token.revoked',
    actor: options.actor ?? 'operator',
    sourceId,
    detail: JSON.stringify({ tokenId }),
  });
  return true;
}

/** Resolve a push-token plaintext for a source; null when unknown, foreign or revoked. */
export async function resolveSourceToken(
  storage: Storage,
  sourceId: string,
  plaintext: string,
): Promise<SourceTokenRecord | null> {
  if (!plaintext) return null;
  const record = await storage.getSourceTokenByHash(hashSourceToken(plaintext));
  if (!record || record.sourceId !== sourceId || record.revokedAt !== null) return null;
  return record;
}

export interface SourceSyncServiceOptions extends Omit<SyncSourceOptions, 'manifest' | 'trigger' | 'actor'> {
  storage: Storage;
  /** Background tick cadence (ms); default 60 s. */
  tickIntervalMs?: number;
  /** Default per-source pull interval (ms); default 5 min. */
  defaultPullIntervalMs?: number;
}

export interface SourceSyncService {
  /** Sync one source (refresh/push/pull share the same serialized path). */
  sync(sourceId: string, opts?: { trigger?: SourceSyncTrigger; manifest?: unknown; actor?: string }): Promise<SourceSyncResult>;
  /** One pull pass: sync every non-archived source whose interval elapsed (in-memory due map). */
  tick(now?: Date): Promise<void>;
  start(): void;
  stop(): void;
}

export const DEFAULT_SOURCE_PULL_INTERVAL_MS = 5 * 60 * 1000;

/** Pull-loop + manual sync service over one storage (one instance per daemon). */
export function createSourceSyncService(options: SourceSyncServiceOptions): SourceSyncService {
  const { storage, tickIntervalMs = 60_000, defaultPullIntervalMs = DEFAULT_SOURCE_PULL_INTERVAL_MS, ...base } = options;
  const now = base.now ?? (() => new Date());
  const warn = base.warn ?? ((message: string) => console.warn(message));
  const lastAttempt = new Map<string, number>();
  const inFlight = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const service: SourceSyncService = {
    sync(sourceId, opts = {}) {
      return syncSource(storage, sourceId, {
        ...base,
        ...(opts.trigger !== undefined ? { trigger: opts.trigger } : {}),
        ...(opts.manifest !== undefined ? { manifest: opts.manifest } : {}),
        ...(opts.actor !== undefined ? { actor: opts.actor } : {}),
        now,
        warn,
      });
    },

    async tick(at) {
      const time = at ?? now();
      let sources: SourceRecord[];
      try {
        sources = await storage.listSources();
      } catch (err) {
        warn(`source pull pass skipped: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      for (const source of sources) {
        if (source.state === 'archived') continue;
        if (inFlight.has(source.id)) continue;
        const interval = sourceCeilingOf(source)?.pullIntervalMs ?? defaultPullIntervalMs;
        const last = lastAttempt.get(source.id);
        if (last !== undefined && time.getTime() - last < interval) continue;
        lastAttempt.set(source.id, time.getTime());
        inFlight.add(source.id);
        try {
          await service.sync(source.id, { trigger: 'pull' });
        } catch (err) {
          warn(`source '${source.id}' pull failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          inFlight.delete(source.id);
        }
      }
    },

    start() {
      if (timer || tickIntervalMs <= 0) return;
      timer = setInterval(() => {
        void service.tick();
      }, tickIntervalMs);
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
  return service;
}

/** Source type guard for callers parsing untrusted ids. */
export function isSourceType(value: unknown): value is SourceType {
  return (
    value === 'http' ||
    value === 'docker' ||
    value === 'process' ||
    value === 'ssh' ||
    value === 'mcp' ||
    value === 'internal'
  );
}
