import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Schedule } from './human.js';
import { defaultScopeResolver, resolveScope } from './scope.js';
import type { ScopeResolver } from './scope.js';
import { assertApiKeyInvariant } from './storage.js';
import { createTableNameRewriter } from './table-names.js';
import type {
  CancelPendingOutboundDeliveriesRequest,
  ClaimedOutboundDelivery,
  ClaimOutboundDeliveriesRequest,
  CompleteResult,
  OutboundDeliveryCas,
  OutboundDeliveryListFilter,
  OutboundDeliveryListResult,
  OutboundEventCas,
  OutboundEventListFilter,
  OutboundEventListResult,
  OutboundSecretRotation,
  OutboundStats,
  OutboundSubscriptionCas,
  PruneOutboundFilter,
  PruneOutboundResult,
  RunFilter,
  RunFinish,
  RunUpdate,
  ScheduleListFilter,
  Storage,
  TaskListFilter,
} from './storage.js';
import type {
  ApiKeyLookup,
  ApiKeyRecord,
  ApiKeyScope,
  ArtifactRef,
  AuditEntry,
  AuditFilter,
  AuditRecord,
  DeliveryRecord,
  DisabledBy,
  OverlapPolicy,
  RetryPolicy,
  RunRecord,
  RunStatus,
  ScheduleRecord,
  SecretRecord,
  SessionLookup,
  SessionRecord,
  SourceRecord,
  SourceTokenRecord,
  TaskRecord,
  TriggerToken,
  UserRecord,
  UserRole,
  WebhookRecord,
  OutboundAttemptLogEntry,
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundPreset,
  OutboundSubscriptionRecord,
} from './types.js';

interface TaskRow {
  name: string;
  runner: string;
  schedule_json: string;
  tz: string;
  config_json: string;
  input_schema: string | null;
  label: string | null;
  description: string | null;
  next_run_at: number | null;
  last_run_at: number | null;
  locked_at: number | null;
  fail_count: number;
  priority: number;
  retry_json: string | null;
  on_overlap: string | null;
  retry_count: number;
  last_run_id: string | null;
  timeout_ms: number | null;
  paused: number;
  disabled: number;
  disabled_by: string | null;
  file_managed: number;
  origin: string | null;
  meta_json?: string | null;
  created_at: number;
  updated_at: number;
}

interface ScheduleRow {
  id: string;
  task_name: string;
  schedule_json: string;
  tz: string;
  data: string | null;
  external_id: string | null;
  dedup_key: string | null;
  next_run_at: number | null;
  last_run_at: number | null;
  locked_at: number | null;
  fail_count: number;
  priority: number;
  retry_json: string | null;
  on_overlap: string | null;
  retry_count: number;
  last_run_id: string | null;
  paused: number;
  disabled: number;
  disabled_by: string | null;
  file_managed: number;
  owner?: string | null;
  created_at: number;
  updated_at: number;
}

interface RunRow {
  id: string;
  task_name: string;
  runner: string;
  started_at: number;
  finished_at: number | null;
  status: string;
  data: string | null;
  result: string | null;
  error: string | null;
  progress: number | null;
  log: string | null;
  artifacts: string | null;
  worker_ref: string | null;
  attempt: number;
  trigger: string;
  triggered_by: string | null;
  schedule_id: string | null;
  temporary: number;
  retry_of: string | null;
}

interface WebhookRow {
  id: string;
  task_name: string;
  provider: string;
  provider_config: string | null;
  secret: string;
  previous_secret: string | null;
  previous_secret_expires_at: number | null;
  filter_json: string | null;
  template_json: string | null;
  priority: number;
  retry_json: string | null;
  dedup_key: string | null;
  paused: number;
  disabled: number;
  disabled_by: string | null;
  file_managed: number;
  created_at: number;
  updated_at: number;
}

interface DeliveryRow {
  id: string;
  webhook_id: string;
  delivery_id: string;
  received_at: number;
  status: string;
  reason: string | null;
  reason_code: string | null;
  payload_digest: string;
  payload_size: number;
  payload: string;
  schedule_id: string | null;
  data: string | null;
}

interface TriggerTokenRow {
  id: string;
  task_name: string;
  label: string;
  token_hash: string;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
  last_used_at: number | null;
}

interface UserRow {
  id: string;
  login: string;
  password_hash: string;
  role: string;
  created_at: number;
  disabled_at: number | null;
  last_login_at: number | null;
}

interface ApiKeyRow {
  id: string;
  label: string;
  key_hash: string;
  prefix: string | null;
  key_scope: string;
  task_name: string | null;
  subject_user_id: string | null;
  created_by: string | null;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
  last_used_at: number | null;
  subject_disabled?: number | null;
}

interface SessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  revoked_at: number | null;
  ip: string | null;
  user_agent: string | null;
  u_login?: string | null;
  u_role?: string | null;
  u_disabled_at?: number | null;
}

/** Access mapper helpers (requirements:210/211). */
function rowToUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    login: row.login,
    passwordHash: row.password_hash,
    role: row.role as UserRole,
    createdAt: new Date(Number(row.created_at)),
    disabledAt: date(row.disabled_at === null || row.disabled_at === undefined ? null : Number(row.disabled_at)),
    lastLoginAt: date(row.last_login_at === null || row.last_login_at === undefined ? null : Number(row.last_login_at)),
  };
}

function rowToApiKey(row: ApiKeyRow): ApiKeyRecord {
  return {
    id: row.id,
    label: row.label,
    keyHash: row.key_hash,
    prefix: row.prefix,
    scope: row.key_scope as ApiKeyScope,
    taskName: row.task_name,
    subjectUserId: row.subject_user_id,
    createdBy: row.created_by,
    createdAt: new Date(Number(row.created_at)),
    expiresAt: date(row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at)),
    revokedAt: date(row.revoked_at === null || row.revoked_at === undefined ? null : Number(row.revoked_at)),
    lastUsedAt: date(row.last_used_at === null || row.last_used_at === undefined ? null : Number(row.last_used_at)),
  };
}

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

function rowToSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    createdAt: new Date(Number(row.created_at)),
    lastSeenAt: new Date(Number(row.last_seen_at)),
    expiresAt: new Date(Number(row.expires_at)),
    revokedAt: date(row.revoked_at === null || row.revoked_at === undefined ? null : Number(row.revoked_at)),
    ip: row.ip,
    userAgent: row.user_agent,
  };
}

const epoch = (d: Date | null): number | null => (d ? d.getTime() : null);
const date = (n: number | null): Date | null => (n === null ? null : new Date(n));
/** Safe JSON read: a corrupt row (foreign writer, manual edit) must never crash the tick. */
const json = (s: string | null): unknown => {
  if (s === null || s === undefined) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const jsonString = (v: unknown): string | null => (v === null || v === undefined ? null : JSON.stringify(v));

function rowToTask(row: TaskRow): TaskRecord {
  return {
    name: row.name,
    runner: row.runner,
    schedule: json(row.schedule_json) as Schedule | null,
    tz: row.tz,
    config: json(row.config_json) as Record<string, unknown>,
    inputSchema: row.input_schema === null ? null : (json(row.input_schema) as unknown),
    label: row.label,
    description: row.description,
    nextRunAt: date(row.next_run_at),
    lastRunAt: date(row.last_run_at),
    lockedAt: date(row.locked_at),
    failCount: row.fail_count,
    priority: row.priority,
    retry: row.retry_json === null ? null : (json(row.retry_json) as RetryPolicy),
    onOverlap: (row.on_overlap as OverlapPolicy | null) ?? 'skip',
    retryCount: row.retry_count,
    lastRunId: row.last_run_id,
    timeoutMs: row.timeout_ms,
    paused: row.paused === 1,
    disabled: row.disabled === 1,
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    fileManaged: row.file_managed === 1,
    origin: row.origin ?? null,
    ...(row.meta_json ? { meta: (json(row.meta_json) as TaskRecord['meta']) ?? null } : {}),
  };
}

function rowToRun(row: RunRow): RunRecord {
  return {
    id: row.id,
    taskName: row.task_name,
    runner: row.runner,
    startedAt: new Date(row.started_at),
    finishedAt: date(row.finished_at),
    status: row.status as RunStatus,
    data: json(row.data),
    result: json(row.result),
    error: row.error,
    progress: row.progress,
    log: row.log,
    artifacts: row.artifacts === null ? null : (json(row.artifacts) as ArtifactRef[]),
    workerRef: row.worker_ref,
    attempt: row.attempt,
    trigger: row.trigger as RunRecord['trigger'],
    triggeredBy: row.triggered_by,
    scheduleId: row.schedule_id,
    temporary: row.temporary === 1,
    retryOf: row.retry_of,
  };
}

function parseSchedule(s: string | null): Schedule | null {
  const parsed = json(s) as Schedule | null;
  // JSON has no Date: revive a one-shot's `at` so ScheduleRecord.schedule keeps its type.
  if (parsed && parsed.kind === 'once' && typeof parsed.at === 'string') {
    return { kind: 'once', at: new Date(parsed.at) };
  }
  return parsed;
}

function rowToSchedule(row: ScheduleRow): ScheduleRecord {
  return {
    id: row.id,
    taskName: row.task_name,
    schedule: parseSchedule(row.schedule_json) as Schedule,
    tz: row.tz,
    data: json(row.data),
    externalId: row.external_id,
    dedupKey: row.dedup_key,
    nextRunAt: date(row.next_run_at),
    lastRunAt: date(row.last_run_at),
    lockedAt: date(row.locked_at),
    failCount: row.fail_count,
    priority: row.priority,
    retry: row.retry_json === null ? null : (json(row.retry_json) as RetryPolicy),
    onOverlap: (row.on_overlap as OverlapPolicy | null),
    retryCount: row.retry_count,
    lastRunId: row.last_run_id,
    paused: row.paused === 1,
    disabled: row.disabled === 1,
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    fileManaged: row.file_managed === 1,
    ...(row.owner ? { owner: row.owner as NonNullable<ScheduleRecord['owner']> } : {}),
  };
}

/** Non-id run column values in UPDATE binding order (18). */
function runValues(r: RunRecord): Array<string | number | null> {
  return [
    r.taskName,
    r.runner,
    r.startedAt.getTime(),
    epoch(r.finishedAt),
    r.status,
    jsonString(r.data),
    jsonString(r.result),
    r.error,
    r.progress,
    r.log,
    jsonString(r.artifacts),
    r.workerRef,
    r.attempt,
    r.trigger,
    r.triggeredBy,
    r.scheduleId,
    r.temporary ? 1 : 0,
    r.retryOf,
  ];
}

function rowToWebhook(row: WebhookRow): WebhookRecord {
  return {
    id: row.id,
    taskName: row.task_name,
    provider: row.provider as WebhookRecord['provider'],
    providerConfig: (json(row.provider_config) as WebhookRecord['providerConfig']) ?? {},
    secret: row.secret,
    previousSecret: row.previous_secret,
    previousSecretExpiresAt: date(row.previous_secret_expires_at),
    filter: json(row.filter_json),
    template: json(row.template_json),
    priority: row.priority,
    retry: row.retry_json === null ? null : (json(row.retry_json) as RetryPolicy),
    dedupKey: row.dedup_key,
    paused: row.paused === 1,
    disabled: row.disabled === 1,
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    fileManaged: row.file_managed === 1,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function rowToDelivery(row: DeliveryRow): DeliveryRecord {
  return {
    id: row.id,
    webhookId: row.webhook_id,
    deliveryId: row.delivery_id,
    receivedAt: new Date(row.received_at),
    status: row.status as DeliveryRecord['status'],
    reason: row.reason,
    reasonCode: row.reason_code as DeliveryRecord['reasonCode'],
    payloadDigest: row.payload_digest,
    payloadSize: row.payload_size,
    payload: row.payload,
    scheduleId: row.schedule_id,
    data: json(row.data),
  };
}

function rowToTriggerToken(row: TriggerTokenRow): TriggerToken {
  return {
    id: row.id,
    taskName: row.task_name,
    label: row.label,
    tokenHash: row.token_hash,
    createdAt: new Date(row.created_at),
    expiresAt: date(row.expires_at),
    revokedAt: date(row.revoked_at),
    lastUsedAt: date(row.last_used_at),
  };
}

/** sources row shape. */
interface SourceRow {
  id: string;
  type: string;
  state: string;
  last_error: string | null;
  data: string;
  created_at: number;
  updated_at: number;
}

function rowToSource(row: SourceRow): SourceRecord {
  return {
    id: row.id,
    type: row.type as SourceRecord['type'],
    state: row.state as SourceRecord['state'],
    lastError: row.last_error,
    data: json(row.data) as Record<string, unknown>,
    createdAt: new Date(Number(row.created_at)),
    updatedAt: new Date(Number(row.updated_at)),
  };
}

/** source_audit row → AuditRecord. */
function rowToAudit(row: {
  id: string;
  at: number;
  actor: string | null;
  action: string;
  source_id: string | null;
  task_name: string | null;
  digest_from: string | null;
  digest_to: string | null;
  detail: string | null;
}): AuditRecord {
  return {
    id: row.id,
    at: new Date(Number(row.at)),
    actor: row.actor,
    action: row.action,
    sourceId: row.source_id,
    taskName: row.task_name,
    digestFrom: row.digest_from,
    digestTo: row.digest_to,
    detail: row.detail,
  };
}

function rowToSourceToken(row: Record<string, unknown>): SourceTokenRecord {
  return {
    id: String(row.id),
    sourceId: String(row.source_id),
    label: String(row.label),
    tokenHash: String(row.token_hash),
    createdAt: new Date(Number(row.created_at)),
    revokedAt: row.revoked_at === null || row.revoked_at === undefined ? null : new Date(Number(row.revoked_at)),
  };
}

/** Non-id schedule column values in upsert binding order (20 — id included first). */
function scheduleValues(s: ScheduleRecord, scope: string): Array<string | number | null> {
  return [
    s.id,
    s.taskName,
    JSON.stringify(s.schedule),
    s.tz,
    jsonString(s.data),
    s.externalId ?? null,
    s.dedupKey ?? null,
    epoch(s.nextRunAt),
    epoch(s.lastRunAt),
    epoch(s.lockedAt),
    s.failCount,
    s.priority,
    s.retry === null ? null : JSON.stringify(s.retry),
    s.onOverlap ?? null,
    s.retryCount,
    s.lastRunId,
    s.paused ? 1 : 0,
    s.disabled ? 1 : 0,
    s.disabledBy ?? null,
    s.fileManaged === false ? 0 : 1,
    s.owner ?? null,
    Date.now(),
    Date.now(),
    scope,
  ];
}

/**
 * SQLite storage adapter over `node:sqlite` (built into Node ≥ 22.5 — zero
 * native dependencies, which is the "install in 60 seconds" product promise).
 *
 * Timestamps are stored as epoch milliseconds (INTEGER). Claim atomicity is a
 * conditional UPDATE whose `changes` count must be exactly 1 — safe on
 * single-replica, and the same shape scales to `SKIP LOCKED` when HA lands.
 */

interface OutboundSubscriptionRow {
  id: string;
  url: string;
  secret: string;
  previous_secret: string | null;
  previous_secret_expires_at: number | null;
  types_json: string;
  task_names_json: string | null;
  external_ids_json: string | null;
  headers_json: string | null;
  allow_private: number;
  timeout_ms: number | null;
  paused: number;
  disabled: number;
  disabled_by: string | null;
  disabled_at: number | null;
  enabled_at: number | null;
  last_delivered_at: number | null;
  preset: string | null;
  preset_config_json: string | null;
  file_managed: number;
  dedup_key: string | null;
  created_at: number;
  updated_at: number;
}

interface OutboundEventRow {
  id: string;
  type: string;
  contract_version: number;
  occurred_at: number;
  task_name: string | null;
  schedule_id: string | null;
  external_id: string | null;
  run_id: string | null;
  payload_json: string;
  fanout_done: number;
  fanout_attempts: number;
  created_at: number;
}

interface OutboundDeliveryRow {
  id: string;
  event_id: string;
  subscription_id: string;
  status: string;
  reason: string | null;
  attempts: number;
  attempt_log_seq: number;
  next_attempt_at: number;
  lease_token: string | null;
  lease_until: number | null;
  last_status_code: number | null;
  last_error: string | null;
  attempt_log_json: string;
  created_at: number;
  resubmitted_at: number | null;
  resubmit_count: number;
  finished_at: number | null;
}

type OutboundSqlValue = string | number | null;

/** Clamp a list limit: 1..200, default 50 (non-finite input falls back to the default). */
function clampOutboundLimit(limit: number | undefined): number {
  const raw = Math.trunc(limit ?? 50);
  return Math.min(200, Math.max(1, Number.isFinite(raw) ? raw : 50));
}

/** Binary id order (matches SQL collation, unlike localeCompare). */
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

/** attemptLog round-trips through JSON with ISO dates for entry.at (C1). */
function attemptLogToJson(log: OutboundAttemptLogEntry[]): string {
  return JSON.stringify(log.map((entry) => ({ ...entry, at: entry.at.toISOString() })));
}

function attemptLogFromJson(raw: string | null): OutboundAttemptLogEntry[] {
  const list = json(raw);
  if (!Array.isArray(list)) return [];
  return list.map((value) => {
    const entry = value as Omit<OutboundAttemptLogEntry, 'at'> & { at: string };
    return { ...entry, at: new Date(entry.at) };
  });
}

function rowToOutboundSubscription(row: OutboundSubscriptionRow): OutboundSubscriptionRecord {
  return {
    id: row.id,
    url: row.url,
    secret: row.secret,
    previousSecret: row.previous_secret,
    previousSecretExpiresAt: date(row.previous_secret_expires_at),
    types: (json(row.types_json) as string[] | null) ?? [],
    taskNames: row.task_names_json === null ? null : ((json(row.task_names_json) as string[] | null) ?? null),
    externalIds: row.external_ids_json === null ? null : ((json(row.external_ids_json) as string[] | null) ?? null),
    headers: row.headers_json === null ? null : ((json(row.headers_json) as Record<string, string> | null) ?? null),
    allowPrivate: row.allow_private === 1,
    timeoutMs: row.timeout_ms,
    paused: row.paused === 1,
    disabled: row.disabled === 1,
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    disabledAt: date(row.disabled_at),
    enabledAt: date(row.enabled_at),
    lastDeliveredAt: date(row.last_delivered_at),
    preset: (row.preset as OutboundPreset | null) ?? null,
    presetConfig: row.preset_config_json === null ? null : ((json(row.preset_config_json) as Record<string, unknown> | null) ?? null),
    fileManaged: row.file_managed === 1,
    dedupKey: row.dedup_key,
    createdAt: new Date(Number(row.created_at)),
    updatedAt: new Date(Number(row.updated_at)),
  };
}

function rowToOutboundEvent(row: OutboundEventRow): OutboundEventRecord {
  return {
    id: row.id,
    type: row.type,
    contractVersion: row.contract_version,
    occurredAt: new Date(Number(row.occurred_at)),
    taskName: row.task_name,
    scheduleId: row.schedule_id,
    externalId: row.external_id,
    runId: row.run_id,
    payload: json(row.payload_json),
    fanoutDone: row.fanout_done === 1,
    fanoutAttempts: row.fanout_attempts,
    createdAt: new Date(Number(row.created_at)),
  };
}

function rowToOutboundDelivery(row: OutboundDeliveryRow): OutboundDeliveryRecord {
  return {
    id: row.id,
    eventId: row.event_id,
    subscriptionId: row.subscription_id,
    status: row.status as OutboundDeliveryRecord['status'],
    reason: row.reason as OutboundDeliveryRecord['reason'],
    attempts: row.attempts,
    attemptLogSeq: row.attempt_log_seq,
    nextAttemptAt: new Date(Number(row.next_attempt_at)),
    leaseToken: row.lease_token,
    leaseUntil: date(row.lease_until),
    lastStatusCode: row.last_status_code,
    lastError: row.last_error,
    attemptLog: attemptLogFromJson(row.attempt_log_json),
    createdAt: new Date(Number(row.created_at)),
    resubmittedAt: date(row.resubmitted_at),
    resubmitCount: row.resubmit_count,
    finishedAt: date(row.finished_at),
  };
}

const OUTBOUND_SUB_COLUMNS: Record<string, { col: string; val: (v: unknown) => OutboundSqlValue }> = {
  url: { col: 'url', val: (v) => v as string },
  secret: { col: 'secret', val: (v) => v as string },
  previousSecret: { col: 'previous_secret', val: (v) => (v as string | null) ?? null },
  previousSecretExpiresAt: { col: 'previous_secret_expires_at', val: (v) => epoch((v as Date | null) ?? null) },
  types: { col: 'types_json', val: (v) => JSON.stringify(v ?? []) },
  taskNames: { col: 'task_names_json', val: (v) => jsonString(v) },
  externalIds: { col: 'external_ids_json', val: (v) => jsonString(v) },
  headers: { col: 'headers_json', val: (v) => jsonString(v) },
  allowPrivate: { col: 'allow_private', val: (v) => (v ? 1 : 0) },
  timeoutMs: { col: 'timeout_ms', val: (v) => (v as number | null) ?? null },
  paused: { col: 'paused', val: (v) => (v ? 1 : 0) },
  disabled: { col: 'disabled', val: (v) => (v ? 1 : 0) },
  disabledBy: { col: 'disabled_by', val: (v) => (v as string | null) ?? null },
  disabledAt: { col: 'disabled_at', val: (v) => epoch((v as Date | null) ?? null) },
  enabledAt: { col: 'enabled_at', val: (v) => epoch((v as Date | null) ?? null) },
  lastDeliveredAt: { col: 'last_delivered_at', val: (v) => epoch((v as Date | null) ?? null) },
  preset: { col: 'preset', val: (v) => (v as string | null) ?? null },
  presetConfig: { col: 'preset_config_json', val: (v) => jsonString(v) },
  fileManaged: { col: 'file_managed', val: (v) => (v ? 1 : 0) },
  dedupKey: { col: 'dedup_key', val: (v) => (v as string | null) ?? null },
  updatedAt: { col: 'updated_at', val: (v) => (v as Date).getTime() },
};

const OUTBOUND_DELIVERY_COLUMNS: Record<string, { col: string; val: (v: unknown) => OutboundSqlValue }> = {
  status: { col: 'status', val: (v) => v as string },
  reason: { col: 'reason', val: (v) => (v as string | null) ?? null },
  attempts: { col: 'attempts', val: (v) => v as number },
  attemptLog: { col: 'attempt_log_json', val: (v) => attemptLogToJson((v as OutboundAttemptLogEntry[] | undefined) ?? []) },
  attemptLogSeq: { col: 'attempt_log_seq', val: (v) => v as number },
  nextAttemptAt: { col: 'next_attempt_at', val: (v) => (v as Date).getTime() },
  leaseToken: { col: 'lease_token', val: (v) => (v as string | null) ?? null },
  leaseUntil: { col: 'lease_until', val: (v) => epoch((v as Date | null) ?? null) },
  lastStatusCode: { col: 'last_status_code', val: (v) => (v as number | null) ?? null },
  lastError: { col: 'last_error', val: (v) => (v as string | null) ?? null },
  finishedAt: { col: 'finished_at', val: (v) => epoch((v as Date | null) ?? null) },
  resubmittedAt: { col: 'resubmitted_at', val: (v) => epoch((v as Date | null) ?? null) },
  resubmitCount: { col: 'resubmit_count', val: (v) => v as number },
};

export interface SqliteStorageOptions {
  /** Scope resolver for the scope seam; OSS default resolves the constant 'default'. */
  scopeResolver?: ScopeResolver;
  /**
   * Prefix for every sched table/index name (task:6035) — for hosts whose
   * database already has tables named `secrets`/`sources`/`sessions`/….
   * Default: no prefix (existing databases unchanged).
   */
  tablePrefix?: string;
}

/** Latest SQLite schema version (task:5827). */
const SQLITE_SCHEMA_VERSION = 17;

/**
 * Schema step (task:5827, requirements:211 AC7): record schema_version and move
 * legacy trigger_tokens rows into api_keys (scope=trigger, keyHash=token_hash,
 * prefix=NULL, subjectUserId=NULL, createdBy=NULL, every other field as-is).
 * Runs inside the caller's BEGIN IMMEDIATE transaction, so schema_version and
 * the data move commit together. Idempotent: rows whose keyHash/id already
 * exist in api_keys are left untouched, a re-run makes 0 changes. The legacy
 * trigger_tokens table is NOT dropped (next-major decision).
 */
function migrateAccessSchema(exec: (sql: string) => void, prepare: (sql: string) => ReturnType<DatabaseSync['prepare']>): void {
  exec(`CREATE TABLE IF NOT EXISTS sched_schema_version (version INTEGER NOT NULL PRIMARY KEY)`);
  exec(
    `INSERT INTO sched_schema_version (version) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM sched_schema_version)`,
  );
  const row = prepare(`SELECT version FROM sched_schema_version LIMIT 1`).get() as { version: number } | undefined;
  const parsed = Number(row?.version ?? 0);
  const current = Number.isFinite(parsed) ? parsed : 0;
  if (current >= SQLITE_SCHEMA_VERSION) return;
  if (current < 16) {
    exec(`
      INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by, created_at, expires_at, revoked_at, last_used_at)
      SELECT t.id, t.scope, t.label, t.token_hash, NULL, 'trigger', t.task_name, NULL, NULL, t.created_at, t.expires_at, t.revoked_at, t.last_used_at
      FROM trigger_tokens t
      WHERE NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.key_hash = t.token_hash)
        AND NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.id = t.id)
    `);
  }
  prepare(`UPDATE sched_schema_version SET version = ?`).run(SQLITE_SCHEMA_VERSION);
}

export function createSqliteStorage(db: DatabaseSync, options: SqliteStorageOptions = {}): Storage {
  const scopeResolver = options.scopeResolver ?? defaultScopeResolver;
  /** Resolved per write (a commercial resolver may vary per call). */
  const currentScope = (): string => resolveScope(scopeResolver);
  // task:6035: table naming seam — identity unless tablePrefix is set.
  const rename = createTableNameRewriter({ tablePrefix: options.tablePrefix });
  const exec = (sql: string) => db.exec(rename(sql));
  const prepare = (sql: string) => db.prepare(rename(sql));
  // One BEGIN IMMEDIATE transaction for the whole schema step (task:5827):
  // concurrent opens of the same database file serialize on SQLite's write
  // lock, and the recorded schema_version makes the loser skip the migration.
  exec('BEGIN IMMEDIATE');
  try {
    // v0.6 → v0.7 (schedule-as-entity, slice 1): schedules become first-class
    // rows. Detect whether the table exists BEFORE the CREATE below — the
    // synthesis of legacy task schedules must run exactly once (only when the
    // table is brand new), never on re-open of a v0.7 database. Detected inside
    // the lock so a concurrent first open cannot synthesize twice.
    const hadSchedules =
      prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schedules'`).get() !== undefined;

    exec(`
    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      name          TEXT PRIMARY KEY,
      runner        TEXT NOT NULL DEFAULT 'http',
      schedule_json TEXT NOT NULL,
      tz            TEXT NOT NULL DEFAULT 'UTC',
      config_json   TEXT NOT NULL DEFAULT '{}',
      input_schema  TEXT,
      label         TEXT,
      description   TEXT,
      next_run_at   INTEGER,
      last_run_at   INTEGER,
      locked_at     INTEGER,
      fail_count    INTEGER NOT NULL DEFAULT 0,
      priority      INTEGER NOT NULL DEFAULT 0,
      retry_json    TEXT,
      on_overlap    TEXT,
      retry_count   INTEGER NOT NULL DEFAULT 0,
      last_run_id   TEXT,
      timeout_ms    INTEGER,
      paused        INTEGER NOT NULL DEFAULT 0,
      disabled      INTEGER NOT NULL DEFAULT 0,
      disabled_by   TEXT,
      meta_json     TEXT,
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schedules (
      id            TEXT PRIMARY KEY,
      task_name     TEXT NOT NULL,
      schedule_json TEXT NOT NULL,
      tz            TEXT NOT NULL DEFAULT 'UTC',
      data          TEXT,
      external_id   TEXT,
      dedup_key     TEXT UNIQUE,
      next_run_at   INTEGER,
      last_run_at   INTEGER,
      locked_at     INTEGER,
      fail_count    INTEGER NOT NULL DEFAULT 0,
      priority      INTEGER NOT NULL DEFAULT 0,
      retry_json    TEXT,
      on_overlap    TEXT,
      retry_count   INTEGER NOT NULL DEFAULT 0,
      last_run_id   TEXT,
      paused        INTEGER NOT NULL DEFAULT 0,
      disabled      INTEGER NOT NULL DEFAULT 0,
      disabled_by   TEXT,
      file_managed  INTEGER NOT NULL DEFAULT 1,
      owner         TEXT,
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_runs (
      id          TEXT PRIMARY KEY,
      task_name   TEXT NOT NULL,
      runner      TEXT NOT NULL DEFAULT 'http',
      started_at  INTEGER NOT NULL,
      finished_at INTEGER,
      status      TEXT NOT NULL,
      data        TEXT,
      result      TEXT,
      error       TEXT,
      progress    INTEGER,
      log         TEXT,
      artifacts   TEXT,
      worker_ref  TEXT,
      attempt     INTEGER NOT NULL DEFAULT 1,
      trigger     TEXT NOT NULL DEFAULT 'schedule',
      triggered_by TEXT,
      schedule_id TEXT,
      temporary   INTEGER NOT NULL DEFAULT 0,
      retry_of    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_due ON scheduled_tasks (next_run_at);
    CREATE INDEX IF NOT EXISTS idx_runs_task ON task_runs (task_name, started_at);
    -- indexes below reference only base-CREATE columns: this block runs before the
    -- v0.1→v0.2 ALTERs, so an index on an ALTER-added column would not exist yet
    CREATE INDEX IF NOT EXISTS idx_runs_started ON task_runs (started_at);
    CREATE INDEX IF NOT EXISTS idx_schedules_task ON schedules (task_name);
    CREATE TABLE IF NOT EXISTS webhooks (
      id                        TEXT PRIMARY KEY,
      task_name                 TEXT NOT NULL,
      provider                  TEXT NOT NULL,
      provider_config           TEXT,
      secret                    TEXT NOT NULL,
      previous_secret           TEXT,
      previous_secret_expires_at INTEGER,
      filter_json               TEXT,
      template_json             TEXT,
      priority                  INTEGER NOT NULL DEFAULT 0,
      retry_json                TEXT,
      dedup_key                 TEXT UNIQUE,
      paused                    INTEGER NOT NULL DEFAULT 0,
      disabled                  INTEGER NOT NULL DEFAULT 0,
      disabled_by               TEXT,
      file_managed              INTEGER NOT NULL DEFAULT 1,
      created_at                INTEGER NOT NULL,
      updated_at                INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      id             TEXT PRIMARY KEY,
      webhook_id     TEXT NOT NULL,
      delivery_id    TEXT NOT NULL,
      received_at    INTEGER NOT NULL,
      status         TEXT NOT NULL,
      reason         TEXT,
      reason_code    TEXT,
      payload_digest TEXT NOT NULL,
      payload_size   INTEGER NOT NULL,
      payload        TEXT NOT NULL,
      schedule_id    TEXT,
      data           TEXT,
      UNIQUE (webhook_id, delivery_id)
    );
    CREATE TABLE IF NOT EXISTS trigger_tokens (
      id           TEXT PRIMARY KEY,
      task_name    TEXT NOT NULL,
      label        TEXT NOT NULL,
      token_hash   TEXT NOT NULL UNIQUE,
      created_at   INTEGER NOT NULL,
      expires_at   INTEGER,
      revoked_at   INTEGER,
      last_used_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_webhooks_task_name ON webhooks (task_name);
    CREATE INDEX IF NOT EXISTS idx_deliveries_webhook_received ON deliveries (webhook_id, received_at);
    CREATE INDEX IF NOT EXISTS idx_deliveries_schedule ON deliveries (schedule_id);
  `);

  // v0.1 → v0.2 (format parity): add runner/label/description to existing DBs.
  const cols = prepare(`PRAGMA table_info(scheduled_tasks)`).all() as Array<{ name: string }>;
  const have = new Set(cols.map((c) => c.name));
  if (!have.has('runner')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN runner TEXT NOT NULL DEFAULT 'http'`);
  if (!have.has('label')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN label TEXT`);
  if (!have.has('description')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN description TEXT`);

  // v0.2 → v0.3 (runner protocol): add v2 run columns to existing DBs.
  const runCols = prepare(`PRAGMA table_info(task_runs)`).all() as Array<{ name: string }>;
  const haveRun = new Set(runCols.map((c) => c.name));
  if (!haveRun.has('runner')) exec(`ALTER TABLE task_runs ADD COLUMN runner TEXT NOT NULL DEFAULT 'http'`);
  if (!haveRun.has('data')) exec(`ALTER TABLE task_runs ADD COLUMN data TEXT`);
  if (!haveRun.has('result')) exec(`ALTER TABLE task_runs ADD COLUMN result TEXT`);
  if (!haveRun.has('progress')) exec(`ALTER TABLE task_runs ADD COLUMN progress INTEGER`);
  if (!haveRun.has('log')) exec(`ALTER TABLE task_runs ADD COLUMN log TEXT`);
  if (!haveRun.has('artifacts')) exec(`ALTER TABLE task_runs ADD COLUMN artifacts TEXT`);
  if (!haveRun.has('worker_ref')) exec(`ALTER TABLE task_runs ADD COLUMN worker_ref TEXT`);

  // v0.3 → v0.4 (embedded mode): priority/retry on tasks, attempt on runs.
  if (!have.has('priority')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 0`);
  if (!have.has('retry_json')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN retry_json TEXT`);
  if (!have.has('retry_count')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0`);
  if (!haveRun.has('attempt')) exec(`ALTER TABLE task_runs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1`);

  // v0.4 → v0.5 (run metadata parity): trigger/triggeredBy/temporary/retryOf on
  // runs, lastRunId on tasks. Backfill defaults (decision 9): trigger='schedule',
  // temporary=false, retryOf/triggeredBy NULL — history is not reconstructed.
  if (!have.has('last_run_id')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN last_run_id TEXT`);
  if (!haveRun.has('trigger')) exec(`ALTER TABLE task_runs ADD COLUMN trigger TEXT NOT NULL DEFAULT 'schedule'`);
  if (!haveRun.has('triggered_by')) exec(`ALTER TABLE task_runs ADD COLUMN triggered_by TEXT`);
  if (!haveRun.has('temporary')) exec(`ALTER TABLE task_runs ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0`);
  if (!haveRun.has('retry_of')) exec(`ALTER TABLE task_runs ADD COLUMN retry_of TEXT`);

  // v0.5 → v0.6 (runtime registration, r7 F1): fileManaged flag — default 1
  // (file-managed; backfill = historical behavior), runtime POST /tasks writes 0.
  if (!have.has('file_managed')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN file_managed INTEGER NOT NULL DEFAULT 1`);
  // v0.11 → v0.12 (task:5788): task origin ('tasks.json' | 'api' | 'source:<id>'), NULL = legacy/manual.
  if (!have.has('origin')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN origin TEXT`);
  // v0.12 → v0.13 (task:5789): source-ownership meta on tasks (orphaned/pinned/
  // lastAccepted JSON) and schedule owner (manifest | operator).
  if (!have.has('meta_json')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN meta_json TEXT`);
  {
    const sc = prepare(`PRAGMA table_info(schedules)`).all() as Array<{ name: string }>;
    if (!sc.some((c) => c.name === 'owner')) exec(`ALTER TABLE schedules ADD COLUMN owner TEXT`);
  }

  // v0.6 → v0.7 (schedule-as-entity, slice 1): schedule_id on runs.
  if (!haveRun.has('schedule_id')) exec(`ALTER TABLE task_runs ADD COLUMN schedule_id TEXT`);
  // runs.schedule_id index — after the ALTER (an index in the base CREATE block
  // would fail on a pre-v0.7 task_runs table that lacks the column).
  exec(`CREATE INDEX IF NOT EXISTS idx_runs_schedule ON task_runs (schedule_id)`);

  // v0.7 → v0.8 (run-deadline contract, 2026-08-20): timeout_ms on tasks —
  // NULL = absent (legacy behavior), -1 = never auto-terminate, >0 = force-fail
  // deadline. Backfill NULL: existing tasks keep legacy semantics.
  if (!have.has('timeout_ms')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN timeout_ms INTEGER`);

  // v0.8 → v0.9 (inputSchema, task:1658): input_schema on tasks — NULL = no
  // schema (any data). Backfill NULL: existing tasks keep legacy behavior.
  if (!have.has('input_schema')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN input_schema TEXT`);

  // v0.9 → v0.10 (task:4218): disabled reason — 'sync' (parked by removal from
  // tasks.json, cleared by sync when the rule returns) vs 'operator' (a
  // hand-stop, never cleared). NULL backfill = the safe default: legacy rows
  // count as operator intent.
  if (!have.has('disabled_by')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN disabled_by TEXT`);
  const schedCols = prepare(`PRAGMA table_info(schedules)`).all() as Array<{ name: string }>;
  if (!schedCols.some((c) => c.name === 'disabled_by')) exec(`ALTER TABLE schedules ADD COLUMN disabled_by TEXT`);
  // overlap policy (task:4726) — additive, NULL = inherit the task's (default skip)
  if (!have.has('on_overlap')) exec(`ALTER TABLE scheduled_tasks ADD COLUMN on_overlap TEXT`);
  if (!schedCols.some((c) => c.name === 'on_overlap')) exec(`ALTER TABLE schedules ADD COLUMN on_overlap TEXT`);

  // v0.10 → v0.11 (requirements:197 §16.3, task:5784): scope seam — every
  // scoped table gains `scope` (DEFAULT 'default', never in a PK/unique key);
  // the source/secret/policy/audit tables are created already carrying it.
  // Additive ADD COLUMN on existing DBs keeps every row (backfill = default).
  for (const table of [
    'scheduled_tasks',
    'schedules',
    'task_runs',
    'webhooks',
    'deliveries',
    'trigger_tokens',
  ]) {
    const tableCols = prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!tableCols.some((c) => c.name === 'scope')) {
      exec(`ALTER TABLE ${table} ADD COLUMN scope TEXT NOT NULL DEFAULT 'default'`);
    }
  }
  exec(`
    CREATE TABLE IF NOT EXISTS sources (
      id          TEXT PRIMARY KEY,
      scope       TEXT NOT NULL DEFAULT 'default',
      type        TEXT NOT NULL,
      state       TEXT NOT NULL DEFAULT 'ok',
      last_error  TEXT,
      data        TEXT NOT NULL DEFAULT '{}',
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sources_scope ON sources (scope);
    CREATE TABLE IF NOT EXISTS source_tokens (
      id          TEXT PRIMARY KEY,
      scope       TEXT NOT NULL DEFAULT 'default',
      source_id   TEXT NOT NULL,
      label       TEXT NOT NULL,
      token_hash  TEXT NOT NULL UNIQUE,
      created_at  INTEGER NOT NULL,
      revoked_at  INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_source_tokens_source ON source_tokens (source_id);
    CREATE INDEX IF NOT EXISTS idx_source_tokens_scope ON source_tokens (scope);
    CREATE TABLE IF NOT EXISTS secrets (
      name         TEXT PRIMARY KEY,
      scope        TEXT NOT NULL DEFAULT 'default',
      ciphertext   TEXT NOT NULL,
      key_version  INTEGER NOT NULL DEFAULT 1,
      updated_by   TEXT,
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_secrets_scope ON secrets (scope);
    CREATE TABLE IF NOT EXISTS policy (
      id          TEXT PRIMARY KEY,
      scope       TEXT NOT NULL DEFAULT 'default',
      data        TEXT NOT NULL DEFAULT '{}',
      updated_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_policy_scope ON policy (scope);
    CREATE TABLE IF NOT EXISTS source_audit (
      id           TEXT PRIMARY KEY,
      scope        TEXT NOT NULL DEFAULT 'default',
      at           INTEGER NOT NULL,
      actor        TEXT,
      action       TEXT NOT NULL,
      source_id    TEXT,
      task_name    TEXT,
      digest_from  TEXT,
      digest_to    TEXT,
      detail       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_source_audit_source_at ON source_audit (source_id, at);
    CREATE INDEX IF NOT EXISTS idx_source_audit_at ON source_audit (at);
    CREATE INDEX IF NOT EXISTS idx_source_audit_scope ON source_audit (scope);
    CREATE TABLE IF NOT EXISTS source_task_drift (
      source_id    TEXT NOT NULL,
      task_name    TEXT NOT NULL,
      digest       TEXT NOT NULL,
      scope        TEXT NOT NULL DEFAULT 'default',
      rejected_at  INTEGER NOT NULL,
      rejected_by  TEXT,
      PRIMARY KEY (source_id, task_name, digest)
    );
    CREATE INDEX IF NOT EXISTS idx_source_task_drift_scope ON source_task_drift (scope);
    CREATE TABLE IF NOT EXISTS users (
      id            TEXT PRIMARY KEY,
      scope         TEXT NOT NULL DEFAULT 'default',
      login         TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL,
      created_at    INTEGER NOT NULL,
      disabled_at   INTEGER,
      last_login_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_users_scope ON users (scope);
    CREATE TABLE IF NOT EXISTS api_keys (
      id              TEXT PRIMARY KEY,
      scope           TEXT NOT NULL DEFAULT 'default',
      label           TEXT NOT NULL,
      key_hash        TEXT NOT NULL UNIQUE,
      prefix          TEXT,
      key_scope       TEXT NOT NULL,
      task_name       TEXT,
      subject_user_id TEXT,
      created_by      TEXT,
      created_at      INTEGER NOT NULL,
      expires_at      INTEGER,
      revoked_at      INTEGER,
      last_used_at    INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_api_keys_scope ON api_keys (scope);
    CREATE INDEX IF NOT EXISTS idx_api_keys_task_name ON api_keys (task_name);
    CREATE INDEX IF NOT EXISTS idx_api_keys_subject ON api_keys (subject_user_id);
    CREATE TABLE IF NOT EXISTS sessions (
      id           TEXT PRIMARY KEY,
      scope        TEXT NOT NULL DEFAULT 'default',
      user_id      TEXT NOT NULL,
      token_hash   TEXT NOT NULL UNIQUE,
      created_at   INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      expires_at   INTEGER NOT NULL,
      revoked_at   INTEGER,
      ip           TEXT,
      user_agent   TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_scope ON sessions (scope);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
  `);


    // Outbound webhooks (task:6066; brainstorm:303 §23 C1) — idempotent DDL, no down migration.
    // SQLite stores timestamps as INTEGER epoch ms (ms precision, like every other table here).
    exec(`
    CREATE TABLE IF NOT EXISTS outbound_subscriptions (
      id                          TEXT PRIMARY KEY,
      url                         TEXT NOT NULL,
      secret                      TEXT NOT NULL,
      previous_secret             TEXT,
      previous_secret_expires_at  INTEGER,
      types_json                  TEXT NOT NULL DEFAULT '[]',
      task_names_json             TEXT,
      external_ids_json           TEXT,
      headers_json                TEXT,
      allow_private               INTEGER NOT NULL DEFAULT 0,
      timeout_ms                  INTEGER,
      paused                      INTEGER NOT NULL DEFAULT 0,
      disabled                    INTEGER NOT NULL DEFAULT 0,
      disabled_by                 TEXT,
      disabled_at                 INTEGER,
      enabled_at                  INTEGER,
      last_delivered_at           INTEGER,
      preset                      TEXT,
      preset_config_json          TEXT,
      file_managed                INTEGER NOT NULL DEFAULT 1,
      dedup_key                   TEXT,
      created_at                  INTEGER NOT NULL,
      updated_at                  INTEGER NOT NULL,
      scope                       TEXT NOT NULL DEFAULT 'default'
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_outbound_subs_dedup ON outbound_subscriptions (dedup_key);
    CREATE TABLE IF NOT EXISTS outbound_events (
      id                TEXT PRIMARY KEY,
      type              TEXT NOT NULL,
      contract_version  INTEGER NOT NULL DEFAULT 1,
      occurred_at       INTEGER NOT NULL,
      task_name         TEXT,
      schedule_id       TEXT,
      external_id       TEXT,
      run_id            TEXT,
      payload_json      TEXT NOT NULL,
      fanout_done       INTEGER NOT NULL DEFAULT 0,
      fanout_attempts   INTEGER NOT NULL DEFAULT 0,
      created_at        INTEGER NOT NULL,
      scope             TEXT NOT NULL DEFAULT 'default'
    );
    CREATE INDEX IF NOT EXISTS idx_outbound_events_type_at ON outbound_events (type, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_events_at ON outbound_events (occurred_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_events_fanout ON outbound_events (fanout_done);
    CREATE TABLE IF NOT EXISTS outbound_deliveries (
      id                TEXT PRIMARY KEY,
      event_id          TEXT NOT NULL,
      subscription_id   TEXT NOT NULL,
      status            TEXT NOT NULL,
      reason            TEXT,
      attempts          INTEGER NOT NULL DEFAULT 0,
      attempt_log_seq   INTEGER NOT NULL DEFAULT 0,
      next_attempt_at   INTEGER NOT NULL,
      lease_token       TEXT,
      lease_until       INTEGER,
      last_status_code  INTEGER,
      last_error        TEXT,
      attempt_log_json  TEXT NOT NULL DEFAULT '[]',
      created_at        INTEGER NOT NULL,
      resubmitted_at    INTEGER,
      resubmit_count    INTEGER NOT NULL DEFAULT 0,
      finished_at       INTEGER,
      scope             TEXT NOT NULL DEFAULT 'default'
    );
    CREATE INDEX IF NOT EXISTS idx_outbound_del_sub_at ON outbound_deliveries (subscription_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_del_claim ON outbound_deliveries (status, next_attempt_at, created_at, id);
    CREATE INDEX IF NOT EXISTS idx_outbound_del_lease ON outbound_deliveries (status, lease_until);
    CREATE INDEX IF NOT EXISTS idx_outbound_del_event ON outbound_deliveries (event_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_outbound_del_event_sub ON outbound_deliveries (event_id, subscription_id);
  `);

    // Schema step (task:5827): schema_version + legacy trigger_tokens → api_keys.
    migrateAccessSchema(exec, prepare);

  // v0.6 → v0.7 one-shot synthesis: legacy task rows with a schedule become
  // schedule rows — id = task name, dedupKey = task name (deterministic, so a
  // re-synthesis is an idempotent upsert and runtime state transfers by name).
  // Runtime state (nextRunAt/lastRunAt/lockedAt/failCount/retryCount/lastRunId)
  // is COPIED, not moved: the engine keeps reading task rows until slice 2, so
  // task rows stay authoritative and behavior is bit-identical to v1. `data`
  // carries what a v1 schedule run actually sent (config.data ?? config.body).
  if (!hadSchedules) {
    const legacy = prepare(`SELECT * FROM scheduled_tasks WHERE schedule_json IS NOT NULL AND schedule_json != 'null'`)
      .all() as unknown as TaskRow[];
    // one logical migration event → one resolved scope for the whole batch;
    // resolved lazily so an empty legacy set never consumes a resolver call
    let synthScope: string | null = null;
    const synth = prepare(`
      INSERT INTO schedules
        (id, task_name, schedule_json, tz, data, external_id, dedup_key, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, retry_count, last_run_id, paused, disabled, file_managed, created_at, updated_at, scope)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of legacy) {
      const config = json(row.config_json) as Record<string, unknown> | null;
      const data = config?.data ?? config?.body ?? null;
      synth.run(
        row.name,
        row.name,
        row.schedule_json,
        row.tz,
        jsonString(data),
        null,
        row.name,
        row.next_run_at,
        row.last_run_at,
        row.locked_at,
        row.fail_count,
        row.priority,
        row.retry_json,
        row.retry_count,
        row.last_run_id,
        row.paused,
        row.disabled,
        1,
        Date.now(),
        Date.now(),
        (synthScope ??= currentScope()),
      );
    }
  }
    exec('COMMIT');
  } catch (err) {
    try {
      exec('ROLLBACK');
    } catch {
      // BEGIN itself may have failed (nested tx / lock timeout) — keep the original error
    }
    throw err;
  }

  const upsertTask = prepare(`
    INSERT INTO scheduled_tasks
      (name, runner, schedule_json, tz, config_json, input_schema, label, description, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, on_overlap, retry_count, last_run_id, timeout_ms, paused, disabled, disabled_by, file_managed, origin, meta_json, created_at, updated_at, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET
      runner        = excluded.runner,
      schedule_json = excluded.schedule_json,
      tz            = excluded.tz,
      config_json   = excluded.config_json,
      input_schema  = excluded.input_schema,
      label         = excluded.label,
      description   = excluded.description,
      next_run_at   = excluded.next_run_at,
      last_run_at   = excluded.last_run_at,
      locked_at     = excluded.locked_at,
      fail_count    = excluded.fail_count,
      priority      = excluded.priority,
      retry_json    = excluded.retry_json,
      on_overlap    = excluded.on_overlap,
      retry_count   = excluded.retry_count,
      last_run_id   = excluded.last_run_id,
      timeout_ms    = excluded.timeout_ms,
      paused        = excluded.paused,
      disabled      = excluded.disabled,
      disabled_by   = excluded.disabled_by,
      file_managed  = excluded.file_managed,
      origin        = excluded.origin,
      meta_json     = excluded.meta_json,
      updated_at    = excluded.updated_at
  `);

  const upsertSchedule = prepare(`
    INSERT INTO schedules
      (id, task_name, schedule_json, tz, data, external_id, dedup_key, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, on_overlap, retry_count, last_run_id, paused, disabled, disabled_by, file_managed, owner, created_at, updated_at, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      task_name     = excluded.task_name,
      schedule_json = excluded.schedule_json,
      tz            = excluded.tz,
      data          = excluded.data,
      external_id   = excluded.external_id,
      dedup_key     = excluded.dedup_key,
      next_run_at   = excluded.next_run_at,
      last_run_at   = excluded.last_run_at,
      locked_at     = excluded.locked_at,
      fail_count    = excluded.fail_count,
      priority      = excluded.priority,
      retry_json    = excluded.retry_json,
      on_overlap    = excluded.on_overlap,
      retry_count   = excluded.retry_count,
      last_run_id   = excluded.last_run_id,
      paused        = excluded.paused,
      disabled      = excluded.disabled,
      disabled_by   = excluded.disabled_by,
      file_managed  = excluded.file_managed,
      owner         = excluded.owner,
      updated_at    = excluded.updated_at
  `);

  const getSchedule = prepare('SELECT * FROM schedules WHERE id = ?');
  const getScheduleByDedup = prepare('SELECT * FROM schedules WHERE dedup_key = ?');
  // Due selection with the per-task ceiling (a task's schedules are serialized:
  // nothing is due while any sibling schedule is locked). Effective priority is
  // materialized on the schedule row at sync (entry ?? task default), so the
  // sort needs no JOIN and behaves identically on every adapter.
  const listDueSchedules = prepare(`
    SELECT * FROM schedules
    WHERE next_run_at IS NOT NULL AND next_run_at <= ?
      AND locked_at IS NULL AND paused = 0 AND disabled = 0
      AND NOT EXISTS (
        SELECT 1 FROM schedules s2 WHERE s2.task_name = schedules.task_name AND s2.locked_at IS NOT NULL
      )
    ORDER BY priority DESC, next_run_at ASC
  `);
  const claimSchedule = prepare(`
    UPDATE schedules SET locked_at = ?, updated_at = ?
    WHERE id = ? AND locked_at IS NULL AND paused = 0 AND disabled = 0
      AND NOT EXISTS (
        SELECT 1 FROM schedules s2 WHERE s2.task_name = schedules.task_name AND s2.locked_at IS NOT NULL
      )
  `);
  const completeSchedule = prepare(`
    UPDATE schedules
    SET next_run_at = ?, last_run_at = ?, locked_at = NULL,
        fail_count = fail_count + ?, retry_count = ?, last_run_id = ?, updated_at = ?
    WHERE id = ?
  `);
  const reapScheduleLocks = prepare(`
    UPDATE schedules
    SET locked_at = NULL, fail_count = fail_count + 1, updated_at = ?
    WHERE locked_at IS NOT NULL AND locked_at < ?
  `);
  const refreshSchedule = prepare(`
    UPDATE schedules SET locked_at = ?, updated_at = ?
    WHERE id = ? AND locked_at IS NOT NULL
  `);
  const clearScheduleLocks = prepare(`
    UPDATE schedules SET locked_at = NULL, updated_at = ?
    WHERE locked_at IS NOT NULL
  `);
  const listSchedules = (filter: ScheduleListFilter = {}): ScheduleRow[] => {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filter.taskName !== undefined) {
      where.push('task_name = ?');
      params.push(filter.taskName);
    }
    const sql =
      `SELECT * FROM schedules ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
      `ORDER BY id LIMIT ? OFFSET ?`;
    params.push(Math.min(filter.limit ?? 100, 1000), filter.offset ?? 0);
    return prepare(sql).all(...params) as unknown as ScheduleRow[];
  };
  const deleteSchedule = prepare('DELETE FROM schedules WHERE id = ?');

  const getTask = prepare('SELECT * FROM scheduled_tasks WHERE name = ?');
  const listTasks = (filter: TaskListFilter = {}): TaskRow[] => {
    const sql = `SELECT * FROM scheduled_tasks ORDER BY name LIMIT ? OFFSET ?`;
    const limit = Math.min(filter.limit ?? 100, 1000);
    const offset = filter.offset ?? 0;
    return prepare(sql).all(limit, offset) as unknown as TaskRow[];
  };
  const deleteTask = prepare('DELETE FROM scheduled_tasks WHERE name = ?');
  const listDue = prepare(`
    SELECT * FROM scheduled_tasks
    WHERE next_run_at IS NOT NULL AND next_run_at <= ?
      AND locked_at IS NULL AND paused = 0 AND disabled = 0
    ORDER BY priority DESC, next_run_at ASC
  `);
  const claim = prepare(`
    UPDATE scheduled_tasks SET locked_at = ?, updated_at = ?
    WHERE name = ? AND locked_at IS NULL AND paused = 0 AND disabled = 0
  `);
  const complete = prepare(`
    UPDATE scheduled_tasks
    SET next_run_at = ?, last_run_at = ?, locked_at = NULL,
        fail_count = fail_count + ?, retry_count = ?, last_run_id = ?, updated_at = ?
    WHERE name = ?
  `);
  const reap = prepare(`
    UPDATE scheduled_tasks
    SET locked_at = NULL, fail_count = fail_count + 1, updated_at = ?
    WHERE locked_at IS NOT NULL AND locked_at < ?
  `);
  const refresh = prepare(`
    UPDATE scheduled_tasks SET locked_at = ?, updated_at = ?
    WHERE name = ? AND locked_at IS NOT NULL
  `);
  const clearAllLocks = prepare(`
    UPDATE scheduled_tasks SET locked_at = NULL, updated_at = ?
    WHERE locked_at IS NOT NULL
  `);
  const createRun = prepare(`
    INSERT INTO task_runs
      (id, task_name, runner, started_at, finished_at, status, data, result, error, progress, log, artifacts, worker_ref, attempt, trigger, triggered_by, schedule_id, temporary, retry_of, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const getRun = prepare('SELECT * FROM task_runs WHERE id = ?');
  const deleteRun = prepare('DELETE FROM task_runs WHERE id = ?');

  const runsWhere = (filter: RunFilter): { clause: string; params: Array<string | number> } => {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filter.taskName !== undefined) {
      where.push('task_name = ?');
      params.push(filter.taskName);
    }
    if (filter.status !== undefined) {
      where.push('status = ?');
      params.push(filter.status);
    }
    if (filter.runner !== undefined) {
      where.push('runner = ?');
      params.push(filter.runner);
    }
    if (filter.scheduleId !== undefined) {
      where.push('schedule_id = ?');
      params.push(filter.scheduleId);
    }
    if (filter.retryOf !== undefined) {
      where.push('retry_of = ?');
      params.push(filter.retryOf);
    }
    // Start-time window, both bounds inclusive (epoch ms column) — served by idx_runs_started.
    if (filter.since !== undefined) {
      where.push('started_at >= ?');
      params.push(filter.since.getTime());
    }
    if (filter.until !== undefined) {
      where.push('started_at <= ?');
      params.push(filter.until.getTime());
    }
    return { clause: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  };
  const listRuns = (filter: RunFilter = {}): RunRow[] => {
    const { clause, params } = runsWhere(filter);
    const sql = `SELECT * FROM task_runs ${clause} ORDER BY started_at DESC LIMIT ? OFFSET ?`;
    params.push(Math.min(filter.limit ?? 100, 1000), filter.offset ?? 0);
    return prepare(sql).all(...params) as unknown as RunRow[];
  };
  const countRunsRows = (filter: RunFilter = {}): number => {
    const { clause, params } = runsWhere(filter);
    const row = prepare(`SELECT COUNT(*) AS c FROM task_runs ${clause}`).get(...params) as { c: number } | undefined;
    return Number(row?.c ?? 0);
  };
  const updateRun = prepare(`
    UPDATE task_runs SET
      task_name = ?, runner = ?, started_at = ?, finished_at = ?, status = ?, data = ?, result = ?, error = ?,
      progress = ?, log = ?, artifacts = ?, worker_ref = ?, attempt = ?, trigger = ?, triggered_by = ?, schedule_id = ?, temporary = ?, retry_of = ?
    WHERE id = ?
  `);

  // --- incoming webhooks ---
  const upsertWebhook = prepare(`
    INSERT INTO webhooks
      (id, task_name, provider, provider_config, secret, previous_secret, previous_secret_expires_at, filter_json, template_json, priority, retry_json, dedup_key, paused, disabled, disabled_by, file_managed, created_at, updated_at, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      task_name = excluded.task_name,
      provider = excluded.provider,
      provider_config = excluded.provider_config,
      secret = excluded.secret,
      previous_secret = excluded.previous_secret,
      previous_secret_expires_at = excluded.previous_secret_expires_at,
      filter_json = excluded.filter_json,
      template_json = excluded.template_json,
      priority = excluded.priority,
      retry_json = excluded.retry_json,
      dedup_key = excluded.dedup_key,
      paused = excluded.paused,
      disabled = excluded.disabled,
      disabled_by = excluded.disabled_by,
      file_managed = excluded.file_managed,
      updated_at = excluded.updated_at
  `);
  const getWebhookStmt = prepare('SELECT * FROM webhooks WHERE id = ?');
  const deleteWebhookStmt = prepare('DELETE FROM webhooks WHERE id = ?');
  const webhookValues = (w: WebhookRecord, scope: string): Array<string | number | null> => [
    w.id,
    w.taskName,
    w.provider,
    JSON.stringify(w.providerConfig ?? {}),
    w.secret,
    w.previousSecret,
    epoch(w.previousSecretExpiresAt),
    jsonString(w.filter),
    jsonString(w.template),
    w.priority,
    w.retry === null ? null : JSON.stringify(w.retry),
    w.dedupKey,
    w.paused ? 1 : 0,
    w.disabled ? 1 : 0,
    w.disabledBy,
    w.fileManaged ? 1 : 0,
    w.createdAt.getTime(),
    w.updatedAt.getTime(),
    scope,
  ];

  const recordDeliveryStmt = prepare(`
    INSERT INTO deliveries
      (id, webhook_id, delivery_id, received_at, status, reason, reason_code, payload_digest, payload_size, payload, schedule_id, data, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(webhook_id, delivery_id) DO NOTHING
  `);
  const getDeliveryStmt = prepare('SELECT * FROM deliveries WHERE id = ?');
  const getDeliveryByKeyStmt = prepare('SELECT * FROM deliveries WHERE webhook_id = ? AND delivery_id = ?');
  // CAS / patch updates write ONLY the patched columns (K22): a read-merge-write
  // snapshot could clobber a concurrent writer's fields between SELECT and UPDATE.
  const DELIVERY_COLUMNS: Record<string, { col: string; val: (v: unknown) => string | number | null }> = {
    webhookId: { col: 'webhook_id', val: (v) => v as string },
    deliveryId: { col: 'delivery_id', val: (v) => v as string },
    receivedAt: { col: 'received_at', val: (v) => (v as Date).getTime() },
    status: { col: 'status', val: (v) => v as string },
    reason: { col: 'reason', val: (v) => (v as string | null) ?? null },
    reasonCode: { col: 'reason_code', val: (v) => (v as string | null) ?? null },
    payloadDigest: { col: 'payload_digest', val: (v) => v as string },
    payloadSize: { col: 'payload_size', val: (v) => v as number },
    payload: { col: 'payload', val: (v) => v as string },
    scheduleId: { col: 'schedule_id', val: (v) => (v as string | null) ?? null },
    data: { col: 'data', val: (v) => jsonString(v) },
  };
  const WEBHOOK_COLUMNS: Record<string, { col: string; val: (v: unknown) => string | number | null }> = {
    taskName: { col: 'task_name', val: (v) => v as string },
    provider: { col: 'provider', val: (v) => v as string },
    providerConfig: { col: 'provider_config', val: (v) => JSON.stringify(v ?? {}) },
    secret: { col: 'secret', val: (v) => v as string },
    previousSecret: { col: 'previous_secret', val: (v) => (v as string | null) ?? null },
    previousSecretExpiresAt: { col: 'previous_secret_expires_at', val: (v) => epoch(v as Date | null) },
    filter: { col: 'filter_json', val: (v) => jsonString(v) },
    template: { col: 'template_json', val: (v) => jsonString(v) },
    priority: { col: 'priority', val: (v) => v as number },
    retry: { col: 'retry_json', val: (v) => (v === null || v === undefined ? null : JSON.stringify(v)) },
    dedupKey: { col: 'dedup_key', val: (v) => (v as string | null) ?? null },
    paused: { col: 'paused', val: (v) => (v ? 1 : 0) },
    disabled: { col: 'disabled', val: (v) => (v ? 1 : 0) },
    disabledBy: { col: 'disabled_by', val: (v) => (v as string | null) ?? null },
    fileManaged: { col: 'file_managed', val: (v) => (v ? 1 : 0) },
    updatedAt: { col: 'updated_at', val: (v) => (v as Date).getTime() },
  };
  const deliveryValues = (d: DeliveryRecord, scope: string): Array<string | number | null> => [
    d.webhookId,
    d.deliveryId,
    d.receivedAt.getTime(),
    d.status,
    d.reason,
    d.reasonCode,
    d.payloadDigest,
    d.payloadSize,
    d.payload,
    d.scheduleId,
    jsonString(d.data),
    scope,
  ];
  const pruneDeliveriesStmt = prepare(`
    DELETE FROM deliveries
    WHERE status IN ('dispatched', 'filtered', 'rejected', 'skipped', 'failed')
      AND received_at < ?
      AND (schedule_id IS NULL OR NOT EXISTS (SELECT 1 FROM schedules s WHERE s.id = deliveries.schedule_id))
  `);

  const createDerivedSlotStmt = prepare(`
    INSERT INTO schedules
      (id, task_name, schedule_json, tz, data, external_id, dedup_key, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, on_overlap, retry_count, last_run_id, paused, disabled, disabled_by, file_managed, owner, created_at, updated_at, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `);
  const pruneDerivedSlotsStmt = prepare(`
    DELETE FROM schedules
    WHERE substr(id, 1, 3) = 'wh:' AND locked_at IS NULL
      AND NOT (
        EXISTS (SELECT 1 FROM deliveries d WHERE d.schedule_id = schedules.id AND d.status = 'scheduled')
        AND EXISTS (
          SELECT 1 FROM webhooks w
          WHERE w.id = CASE
            WHEN instr(substr(schedules.id, 4), ':') > 0
              THEN substr(schedules.id, 4, instr(substr(schedules.id, 4), ':') - 1)
            ELSE ''
          END
        )
      )
  `);

  const createTriggerTokenStmt = prepare(`
    INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at, expires_at, revoked_at, last_used_at, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      task_name   = excluded.task_name,
      label       = excluded.label,
      expires_at  = excluded.expires_at,
      revoked_at  = excluded.revoked_at,
      last_used_at = excluded.last_used_at
  `);
  const getTriggerTokenByHashStmt = prepare('SELECT * FROM trigger_tokens WHERE token_hash = ?');

  // --- outbound webhooks (task:6066; brainstorm:303 §23 C1/C2) ---
  // Insert-or-ignore + update (not ON CONFLICT DO UPDATE): changes on the INSERT tells
  // {created} atomically — a second connection upserting the same id sees 0 and updates.
  const insertOutboundSubStmt = prepare(`
    INSERT INTO outbound_subscriptions
      (id, url, secret, previous_secret, previous_secret_expires_at, types_json, task_names_json, external_ids_json,
       headers_json, allow_private, timeout_ms, paused, disabled, disabled_by, disabled_at, enabled_at,
       last_delivered_at, preset, preset_config_json, file_managed, dedup_key, created_at, updated_at, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `);
  const updateOutboundSubStmt = prepare(`
    UPDATE outbound_subscriptions SET
      url = ?, secret = ?, previous_secret = ?, previous_secret_expires_at = ?, types_json = ?,
      task_names_json = ?, external_ids_json = ?, headers_json = ?, allow_private = ?, timeout_ms = ?,
      paused = ?, disabled = ?, disabled_by = ?, disabled_at = ?, enabled_at = ?, last_delivered_at = ?,
      preset = ?, preset_config_json = ?, file_managed = ?, dedup_key = ?, created_at = ?, updated_at = ?,
      scope = ?
    WHERE id = ?
  `);
  const getOutboundSubStmt = prepare('SELECT * FROM outbound_subscriptions WHERE id = ?');
  const listOutboundSubsStmt = prepare('SELECT * FROM outbound_subscriptions ORDER BY id ASC');
  const deleteOutboundSubStmt = prepare('DELETE FROM outbound_subscriptions WHERE id = ?');
  const appendOutboundEventStmt = prepare(`
    INSERT INTO outbound_events
      (id, type, contract_version, occurred_at, task_name, schedule_id, external_id, run_id, payload_json,
       fanout_done, fanout_attempts, created_at, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `);
  const getOutboundEventStmt = prepare('SELECT * FROM outbound_events WHERE id = ?');
  const createOutboundDeliveryStmt = prepare(`
    INSERT INTO outbound_deliveries
      (id, event_id, subscription_id, status, reason, attempts, attempt_log_seq, next_attempt_at, lease_token,
       lease_until, last_status_code, last_error, attempt_log_json, created_at, resubmitted_at, resubmit_count,
       finished_at, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING
  `);
  const getOutboundDeliveryStmt = prepare('SELECT * FROM outbound_deliveries WHERE id = ?');
  const cancelPendingOutboundStmt = prepare(`
    UPDATE outbound_deliveries
    SET status = 'cancelled', reason = ?, finished_at = ?, lease_token = NULL, lease_until = NULL
    WHERE subscription_id = ? AND status = 'pending'
  `);
  const outboundSubValues = (sub: OutboundSubscriptionRecord, scope: string): OutboundSqlValue[] => [
    sub.id,
    sub.url,
    sub.secret,
    sub.previousSecret,
    epoch(sub.previousSecretExpiresAt),
    JSON.stringify(sub.types ?? []),
    jsonString(sub.taskNames),
    jsonString(sub.externalIds),
    jsonString(sub.headers),
    sub.allowPrivate ? 1 : 0,
    sub.timeoutMs,
    sub.paused ? 1 : 0,
    sub.disabled ? 1 : 0,
    sub.disabledBy,
    epoch(sub.disabledAt),
    epoch(sub.enabledAt),
    epoch(sub.lastDeliveredAt),
    sub.preset,
    jsonString(sub.presetConfig),
    sub.fileManaged ? 1 : 0,
    sub.dedupKey,
    sub.createdAt.getTime(),
    sub.updatedAt.getTime(),
    scope,
  ];
  const outboundDeliveryValues = (d: OutboundDeliveryRecord, scope: string): OutboundSqlValue[] => [
    d.id,
    d.eventId,
    d.subscriptionId,
    d.status,
    d.reason,
    d.attempts,
    d.attemptLogSeq,
    d.nextAttemptAt.getTime(),
    d.leaseToken,
    epoch(d.leaseUntil),
    d.lastStatusCode,
    d.lastError,
    attemptLogToJson(d.attemptLog ?? []),
    d.createdAt.getTime(),
    epoch(d.resubmittedAt),
    d.resubmitCount,
    epoch(d.finishedAt),
    scope,
  ];

  const now = () => Date.now();

  return {
    // --- outbound webhooks (task:6066; brainstorm:303 §23 C2) ---
    async upsertOutboundSubscription(subscription) {
      const values = outboundSubValues(subscription, currentScope());
      const inserted = Number(insertOutboundSubStmt.run(...values).changes) === 1;
      if (!inserted) {
        updateOutboundSubStmt.run(...values.slice(1), subscription.id);
      }
      return { created: inserted };
    },

    async getOutboundSubscription(id) {
      const row = getOutboundSubStmt.get(id) as unknown as OutboundSubscriptionRow | undefined;
      return row ? rowToOutboundSubscription(row) : null;
    },

    async listOutboundSubscriptions() {
      return (listOutboundSubsStmt.all() as unknown as OutboundSubscriptionRow[]).map(rowToOutboundSubscription);
    },

    async deleteOutboundSubscription(id) {
      return Number(deleteOutboundSubStmt.run(id).changes) > 0;
    },

    async updateOutboundSubscription(id, cas) {
      const sets: string[] = [];
      const params: OutboundSqlValue[] = [];
      for (const [key, value] of Object.entries(cas.patch ?? {})) {
        if (value === undefined) continue;
        const spec = OUTBOUND_SUB_COLUMNS[key];
        if (!spec) continue; // id/createdAt (and unknown keys) are never patchable
        sets.push(`${spec.col} = ?`);
        params.push(spec.val(value));
      }
      const where = ['id = ?'];
      const wparams: OutboundSqlValue[] = [id];
      const expect = cas.expect ?? {};
      if (expect.disabled !== undefined) {
        where.push('disabled = ?');
        wparams.push(expect.disabled ? 1 : 0);
      }
      if (expect.disabledBy !== undefined) {
        if (expect.disabledBy === null) where.push('disabled_by IS NULL');
        else {
          where.push('disabled_by = ?');
          wparams.push(expect.disabledBy);
        }
      }
      if (expect.secret !== undefined) {
        where.push('secret = ?');
        wparams.push(expect.secret);
      }
      if (sets.length === 0) {
        return prepare(`SELECT 1 FROM outbound_subscriptions WHERE ${where.join(' AND ')}`).get(...wparams) !== undefined;
      }
      const res = prepare(`UPDATE outbound_subscriptions SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`).run(
        ...params,
        ...wparams,
      );
      return Number(res.changes) > 0;
    },

    async rotateOutboundSecret(id, rotation) {
      const res = prepare(`
        UPDATE outbound_subscriptions
        SET secret = ?, previous_secret = ?, previous_secret_expires_at = ?, updated_at = ?
        WHERE id = ? AND secret = ?
      `).run(
        rotation.newSecret,
        rotation.previousSecret,
        rotation.previousSecretExpiresAt.getTime(),
        rotation.updatedAt.getTime(),
        id,
        rotation.expectSecret,
      );
      return Number(res.changes) > 0;
    },

    async appendOutboundEvent(event) {
      const res = appendOutboundEventStmt.run(
        event.id,
        event.type,
        event.contractVersion,
        event.occurredAt.getTime(),
        event.taskName,
        event.scheduleId,
        event.externalId,
        event.runId,
        jsonString(event.payload) ?? 'null',
        event.fanoutDone ? 1 : 0,
        event.fanoutAttempts,
        event.createdAt.getTime(),
        currentScope(),
      );
      return { created: Number(res.changes) > 0 };
    },

    async updateOutboundEvent(id, cas) {
      const sets: string[] = [];
      const params: OutboundSqlValue[] = [];
      if (cas.patch.fanoutDone !== undefined) {
        sets.push('fanout_done = ?');
        params.push(cas.patch.fanoutDone ? 1 : 0);
      }
      if (cas.patch.fanoutAttempts !== undefined) {
        sets.push('fanout_attempts = ?');
        params.push(cas.patch.fanoutAttempts);
      }
      const where = ['id = ?'];
      const wparams: OutboundSqlValue[] = [id];
      if (cas.expect.fanoutDone !== undefined) {
        where.push('fanout_done = ?');
        wparams.push(cas.expect.fanoutDone ? 1 : 0);
      }
      if (cas.expect.fanoutAttempts !== undefined) {
        where.push('fanout_attempts = ?');
        wparams.push(cas.expect.fanoutAttempts);
      }
      if (sets.length === 0) {
        return prepare(`SELECT 1 FROM outbound_events WHERE ${where.join(' AND ')}`).get(...wparams) !== undefined;
      }
      const res = prepare(`UPDATE outbound_events SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`).run(
        ...params,
        ...wparams,
      );
      return Number(res.changes) > 0;
    },

    async getOutboundEvent(id) {
      const row = getOutboundEventStmt.get(id) as unknown as OutboundEventRow | undefined;
      return row ? rowToOutboundEvent(row) : null;
    },

    async listOutboundEvents(filter = {}) {
      const limit = clampOutboundLimit(filter.limit);
      const where: string[] = [];
      const params: OutboundSqlValue[] = [];
      if (filter.type !== undefined) {
        where.push('type = ?');
        params.push(filter.type);
      }
      if (filter.taskName !== undefined) {
        where.push('task_name = ?');
        params.push(filter.taskName);
      }
      if (filter.scheduleId !== undefined) {
        where.push('schedule_id = ?');
        params.push(filter.scheduleId);
      }
      if (filter.since !== undefined) {
        where.push('occurred_at >= ?');
        params.push(filter.since.getTime());
      }
      if (filter.until !== undefined) {
        where.push('occurred_at < ?');
        params.push(filter.until.getTime());
      }
      if (filter.cursor !== undefined) {
        const { a, i } = decodeOutboundCursor(filter.cursor);
        if (a === undefined) throw new Error('invalid-cursor');
        const aMs = Date.parse(a);
        if (!Number.isFinite(aMs)) throw new Error('invalid-cursor');
        where.push('(occurred_at < ? OR (occurred_at = ? AND id < ?))');
        params.push(aMs, aMs, i);
      }
      const sql =
        `SELECT * FROM outbound_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY occurred_at DESC, id DESC LIMIT ?`;
      const rows = prepare(sql).all(...params, limit + 1) as unknown as OutboundEventRow[];
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const lastRow = page[page.length - 1];
      return {
        items: page.map(rowToOutboundEvent),
        nextCursor:
          hasMore && lastRow
            ? encodeOutboundCursor({ a: new Date(Number(lastRow.occurred_at)).toISOString(), i: lastRow.id })
            : null,
      };
    },

    async createOutboundDelivery(delivery) {
      const res = createOutboundDeliveryStmt.run(...outboundDeliveryValues(delivery, currentScope()));
      return { created: Number(res.changes) > 0 };
    },

    async getOutboundDelivery(id) {
      const row = getOutboundDeliveryStmt.get(id) as unknown as OutboundDeliveryRow | undefined;
      return row ? rowToOutboundDelivery(row) : null;
    },

    async listOutboundDeliveries(filter = {}) {
      const limit = clampOutboundLimit(filter.limit);
      const where: string[] = [];
      const params: OutboundSqlValue[] = [];
      if (filter.subscriptionId !== undefined) {
        where.push('subscription_id = ?');
        params.push(filter.subscriptionId);
      }
      if (filter.status !== undefined) {
        where.push('status = ?');
        params.push(filter.status);
      }
      if (filter.eventId !== undefined) {
        where.push('event_id = ?');
        params.push(filter.eventId);
      }
      if (filter.eventType !== undefined) {
        where.push('event_id IN (SELECT id FROM outbound_events WHERE type = ?)');
        params.push(filter.eventType);
      }
      if (filter.cursor !== undefined) {
        const { c, i } = decodeOutboundCursor(filter.cursor);
        if (c === undefined) throw new Error('invalid-cursor');
        const cMs = Date.parse(c);
        if (!Number.isFinite(cMs)) throw new Error('invalid-cursor');
        where.push('(created_at < ? OR (created_at = ? AND id < ?))');
        params.push(cMs, cMs, i);
      }
      const sql =
        `SELECT * FROM outbound_deliveries ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY created_at DESC, id DESC LIMIT ?`;
      const rows = prepare(sql).all(...params, limit + 1) as unknown as OutboundDeliveryRow[];
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const lastRow = page[page.length - 1];
      return {
        items: page.map(rowToOutboundDelivery),
        nextCursor:
          hasMore && lastRow
            ? encodeOutboundCursor({ c: new Date(Number(lastRow.created_at)).toISOString(), i: lastRow.id })
            : null,
      };
    },

    async updateOutboundDelivery(id, cas) {
      const sets: string[] = [];
      const params: OutboundSqlValue[] = [];
      for (const [key, value] of Object.entries(cas.patch ?? {})) {
        if (value === undefined) continue;
        const spec = OUTBOUND_DELIVERY_COLUMNS[key];
        if (!spec) continue;
        sets.push(`${spec.col} = ?`);
        params.push(spec.val(value));
      }
      const where = ['id = ?'];
      const wparams: OutboundSqlValue[] = [id];
      if (cas.expect.status !== undefined) {
        where.push('status = ?');
        wparams.push(cas.expect.status);
      }
      if (cas.expect.leaseToken !== undefined) {
        if (cas.expect.leaseToken === null) where.push('lease_token IS NULL');
        else {
          where.push('lease_token = ?');
          wparams.push(cas.expect.leaseToken);
        }
      }
      if (sets.length === 0) {
        return prepare(`SELECT 1 FROM outbound_deliveries WHERE ${where.join(' AND ')}`).get(...wparams) !== undefined;
      }
      const res = prepare(`UPDATE outbound_deliveries SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`).run(
        ...params,
        ...wparams,
      );
      return Number(res.changes) > 0;
    },

    async claimOutboundDeliveries(request) {
      const { now: nowDate, limit, perSubscriptionLimit, leaseToken, leaseMs } = request;
      if (limit <= 0) return [];
      const nowMs = nowDate.getTime();
      const subs = new Map<string, { paused: boolean; disabled: boolean; timeoutMs: number | null }>();
      for (const row of prepare('SELECT * FROM outbound_subscriptions').all() as unknown as OutboundSubscriptionRow[]) {
        subs.set(row.id, { paused: row.paused === 1, disabled: row.disabled === 1, timeoutMs: row.timeout_ms });
      }
      const candidateRows = prepare(`
        SELECT d.* FROM outbound_deliveries d
        LEFT JOIN outbound_subscriptions s ON s.id = d.subscription_id
        WHERE (s.id IS NULL OR s.paused = 0)
          AND (
            (d.status = 'pending' AND d.next_attempt_at <= ?)
            OR (d.status = 'inflight' AND d.lease_until IS NOT NULL AND d.lease_until < ?)
          )
      `).all(nowMs, nowMs) as unknown as OutboundDeliveryRow[];
      const candidates = candidateRows.map(rowToOutboundDelivery);
      const isExempt = (d: OutboundDeliveryRecord): boolean => {
        const sub = subs.get(d.subscriptionId);
        return sub === undefined || sub.disabled;
      };
      candidates.sort(
        (a, b) =>
          Number(isExempt(b)) - Number(isExempt(a)) ||
          a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime() ||
          a.createdAt.getTime() - b.createdAt.getTime() ||
          compareOutboundIds(a.id, b.id),
      );
      // perSubscriptionLimit counts inflight rows of the subscription in the snapshot before taking
      const inflightBySub = new Map<string, number>();
      const counts = prepare(
        `SELECT subscription_id, COUNT(*) AS c FROM outbound_deliveries WHERE status = 'inflight' GROUP BY subscription_id`,
      ).all() as unknown as Array<{ subscription_id: string; c: number }>;
      for (const row of counts) inflightBySub.set(row.subscription_id, Number(row.c));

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

      const leaseUntilMs = nowMs + leaseMs;
      const claimed: ClaimedOutboundDelivery[] = [];
      for (const cur of selected) {
        let applied = false;
        if (cur.status === 'inflight') {
          const seq = cur.attemptLogSeq + 1;
          const log: OutboundAttemptLogEntry[] = [
            ...cur.attemptLog,
            { n: seq, at: nowDate, statusCode: null, durationMs: null, error: 'lease-expired', responseBody: null },
          ];
          const res = prepare(`
            UPDATE outbound_deliveries
            SET status = 'inflight', attempts = attempts + 1, attempt_log_seq = ?, attempt_log_json = ?,
                lease_token = ?, lease_until = ?
            WHERE id = ? AND status = 'inflight' AND lease_until IS NOT NULL AND lease_until < ?
              AND attempt_log_seq = ?
          `).run(seq, attemptLogToJson(log), leaseToken, leaseUntilMs, cur.id, nowMs, cur.attemptLogSeq);
          applied = Number(res.changes) === 1;
        } else {
          const res = prepare(`
            UPDATE outbound_deliveries
            SET status = 'inflight', attempts = attempts + 1, lease_token = ?, lease_until = ?
            WHERE id = ? AND status = 'pending' AND next_attempt_at <= ?
          `).run(leaseToken, leaseUntilMs, cur.id, nowMs);
          applied = Number(res.changes) === 1;
        }
        if (!applied) continue; // CAS lost to another claimer
        const row = getOutboundDeliveryStmt.get(cur.id) as unknown as OutboundDeliveryRow | undefined;
        if (!row) continue;
        const sub = subs.get(cur.subscriptionId);
        claimed.push({ ...rowToOutboundDelivery(row), resolvedTimeoutMs: sub?.timeoutMs ?? 15000 });
      }
      return claimed;
    },

    async cancelPendingOutboundDeliveries(request) {
      const res = cancelPendingOutboundStmt.run(request.reason, request.now.getTime(), request.subscriptionId);
      return Number(res.changes);
    },

    async outboundStats() {
      let pending = 0;
      let inflight = 0;
      let dead = 0;
      const counts = prepare(
        `SELECT status, COUNT(*) AS c FROM outbound_deliveries WHERE status IN ('pending', 'inflight', 'dead') GROUP BY status`,
      ).all() as unknown as Array<{ status: string; c: number }>;
      for (const row of counts) {
        if (row.status === 'pending') pending = Number(row.c);
        else if (row.status === 'inflight') inflight = Number(row.c);
        else if (row.status === 'dead') dead = Number(row.c);
      }
      const oldestPending = prepare(
        `SELECT MIN(created_at) AS m FROM outbound_deliveries WHERE status = 'pending'`,
      ).get() as { m: number | null } | undefined;
      const oldestDead = prepare(
        `SELECT MIN(finished_at) AS m FROM outbound_deliveries WHERE status = 'dead' AND finished_at IS NOT NULL`,
      ).get() as { m: number | null } | undefined;
      const subsRow = prepare(`SELECT COUNT(*) AS c FROM outbound_subscriptions`).get() as { c: number } | undefined;
      const deadBySubscription: Record<string, number> = {};
      const deadRows = prepare(
        `SELECT subscription_id, COUNT(*) AS c FROM outbound_deliveries WHERE status = 'dead' GROUP BY subscription_id`,
      ).all() as unknown as Array<{ subscription_id: string; c: number }>;
      for (const row of deadRows) deadBySubscription[row.subscription_id] = Number(row.c);
      return {
        pending,
        inflight,
        dead,
        oldestPendingAt: oldestPending?.m === null || oldestPending?.m === undefined ? null : new Date(Number(oldestPending.m)),
        oldestDeadAt: oldestDead?.m === null || oldestDead?.m === undefined ? null : new Date(Number(oldestDead.m)),
        subscriptions: Number(subsRow?.c ?? 0),
        deadBySubscription,
      };
    },

    async pruneOutbound(filter) {
      const deliveries = prepare(`
        DELETE FROM outbound_deliveries
        WHERE status IN ('delivered', 'cancelled', 'discarded')
          AND finished_at IS NOT NULL AND finished_at < ?
      `).run(filter.deliveriesBefore.getTime());
      const events = prepare(`
        DELETE FROM outbound_events
        WHERE created_at < ? AND fanout_done = 1
          AND NOT EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.event_id = outbound_events.id)
      `).run(filter.eventsBefore.getTime());
      return { deliveries: Number(deliveries.changes), events: Number(events.changes) };
    },

    async upsertTask(task) {
      upsertTask.run(
        task.name,
        task.runner,
        JSON.stringify(task.schedule),
        task.tz,
        JSON.stringify(task.config),
        jsonString(task.inputSchema),
        task.label,
        task.description,
        epoch(task.nextRunAt),
        epoch(task.lastRunAt),
        epoch(task.lockedAt),
        task.failCount,
        task.priority,
        task.retry === null ? null : JSON.stringify(task.retry),
        task.onOverlap ?? 'skip',
        task.retryCount,
        task.lastRunId,
        task.timeoutMs ?? null,
        task.paused ? 1 : 0,
        task.disabled ? 1 : 0,
        task.disabledBy ?? null,
        task.fileManaged === false ? 0 : 1,
        task.origin ?? null,
        jsonString(task.meta ?? null),
        now(),
        now(),
        currentScope(),
      );
    },

    async completeTask(name, result) {
      complete.run(
        epoch(result.nextRunAt),
        result.lastRunAt.getTime(),
        result.failed ? 1 : 0,
        result.retryCount ?? 0,
        result.lastRunId ?? null,
        now(),
        name,
      );
    },

    async createSchedule(schedule) {
      // dedupKey is the stable handle for imperative upserts: a create whose
      // dedupKey already exists updates that row (id preserved), never a dup.
      if (schedule.dedupKey !== null && schedule.dedupKey !== undefined) {
        const existing = getScheduleByDedup.get(schedule.dedupKey) as ScheduleRow | undefined;
        if (existing && existing.id !== schedule.id) {
          upsertSchedule.run(...scheduleValues({ ...schedule, id: existing.id }, currentScope()));
          return rowToSchedule(getSchedule.get(existing.id) as unknown as ScheduleRow);
        }
      }
      upsertSchedule.run(...scheduleValues(schedule, currentScope()));
      return rowToSchedule(getSchedule.get(schedule.id) as unknown as ScheduleRow);
    },

    async getSchedule(id) {
      const row = getSchedule.get(id) as ScheduleRow | undefined;
      return row ? rowToSchedule(row) : null;
    },

    async updateSchedule(id, patch) {
      const row = getSchedule.get(id) as ScheduleRow | undefined;
      if (!row) return; // idempotent no-op, same as updateRun on an unknown run
      const { id: _id, ...rest } = patch; // id is the identity, never patchable
      upsertSchedule.run(...scheduleValues({ ...rowToSchedule(row), ...rest, id }, currentScope()));
    },

    async deleteSchedule(id) {
      deleteSchedule.run(id);
    },

    async listSchedules(filter: ScheduleListFilter = {}) {
      return listSchedules(filter).map(rowToSchedule);
    },

    async listDueSchedules(nowDate) {
      return (listDueSchedules.all(nowDate.getTime()) as unknown as ScheduleRow[]).map(rowToSchedule);
    },

    async claimSchedule(id, at) {
      return claimSchedule.run(at.getTime(), now(), id).changes === 1;
    },

    async completeSchedule(id, result) {
      completeSchedule.run(
        epoch(result.nextRunAt),
        result.lastRunAt.getTime(),
        result.failed ? 1 : 0,
        result.retryCount ?? 0,
        result.lastRunId ?? null,
        now(),
        id,
      );
    },

    async reapZombieScheduleLocks(olderThan) {
      return Number(reapScheduleLocks.run(now(), olderThan.getTime()).changes);
    },

    async refreshScheduleLock(id, at) {
      return Number(refreshSchedule.run(at.getTime(), now(), id).changes) > 0;
    },

    async clearScheduleLocks() {
      return Number(clearScheduleLocks.run(now()).changes);
    },

    async getTask(name) {
      const row = getTask.get(name) as TaskRow | undefined;
      return row ? rowToTask(row) : null;
    },

    async listTasks(filter: TaskListFilter = {}) {
      return listTasks(filter).map(rowToTask);
    },

    async deleteTask(name) {
      deleteTask.run(name);
    },

    async listDueTasks(nowDate) {
      return (listDue.all(nowDate.getTime()) as unknown as TaskRow[]).map(rowToTask);
    },

    async claimTask(name, at) {
      return claim.run(at.getTime(), now(), name).changes === 1;
    },

    async reapZombieLocks(olderThan) {
      return Number(reap.run(now(), olderThan.getTime()).changes);
    },

    async refreshLock(name, at) {
      refresh.run(at.getTime(), now(), name);
    },

    async clearLocks() {
      return Number(clearAllLocks.run(now()).changes);
    },

    async createRun(run) {
      createRun.run(run.id, ...runValues(run), currentScope());
    },

    async getRun(runId) {
      const row = getRun.get(runId) as RunRow | undefined;
      return row ? rowToRun(row) : null;
    },

    async deleteRun(runId) {
      deleteRun.run(runId);
    },

    async pruneRuns({ olderThan, temporary }) {
      const res = prepare(
        `DELETE FROM task_runs
         WHERE finished_at IS NOT NULL AND finished_at < ?
           AND temporary = ? AND status IN ('succeeded', 'failed', 'cancelled')`,
      ).run(olderThan.getTime(), temporary ? 1 : 0);
      return Number(res.changes);
    },

    async listRuns(filter) {
      return listRuns(filter).map(rowToRun);
    },

    async countRuns(filter) {
      return countRunsRows(filter);
    },

    async updateRun(runId, patch) {
      const row = getRun.get(runId) as RunRow | undefined;
      if (!row) return; // unknown run — idempotent no-op, same as finishRun
      updateRun.run(...runValues({ ...rowToRun(row), ...patch }), runId);
    },

    async finishRun(runId, finish) {
      const row = getRun.get(runId) as RunRow | undefined;
      if (!row) return;
      const { status, ...rest } = finish;
      updateRun.run(...runValues({ ...rowToRun(row), ...rest, status, finishedAt: new Date() }), runId);
    },

    // --- incoming webhooks ---
    async createWebhook(webhook) {
      upsertWebhook.run(...webhookValues(webhook, currentScope()));
    },

    async getWebhook(id) {
      const row = getWebhookStmt.get(id) as WebhookRow | undefined;
      return row ? rowToWebhook(row) : null;
    },

    async updateWebhook(id, patch) {
      // Plain UPDATE of the given fields only: no upsert (a concurrent delete
      // must not be resurrected) and no stale read-merge-write of other columns.
      const sets: string[] = [];
      const params: Array<string | number | null> = [];
      for (const [key, value] of Object.entries(patch)) {
        if (key === 'id' || value === undefined) continue;
        const spec = WEBHOOK_COLUMNS[key];
        if (!spec) continue;
        sets.push(`${spec.col} = ?`);
        params.push(spec.val(value));
      }
      if (sets.length === 0) return;
      params.push(id);
      prepare(`UPDATE webhooks SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    },

    async deleteWebhook(id) {
      deleteWebhookStmt.run(id);
    },

    async listWebhooks(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const offset = filter.offset ?? 0;
      const rows = prepare('SELECT * FROM webhooks ORDER BY id LIMIT ? OFFSET ?').all(limit, offset) as unknown as WebhookRow[];
      return rows.map(rowToWebhook);
    },

    // --- webhook deliveries ---
    async recordDelivery(delivery) {
      const res = recordDeliveryStmt.run(delivery.id, ...deliveryValues(delivery, currentScope()));
      return { created: Number(res.changes) === 1 };
    },

    async getDeliveryByKey(webhookId, deliveryId) {
      const row = getDeliveryByKeyStmt.get(webhookId, deliveryId) as DeliveryRow | undefined;
      return row ? rowToDelivery(row) : null;
    },

    async getDelivery(id) {
      const row = getDeliveryStmt.get(id) as DeliveryRow | undefined;
      return row ? rowToDelivery(row) : null;
    },

    async listDeliveries(filter = {}) {
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (filter.webhookId !== undefined) {
        where.push('webhook_id = ?');
        params.push(filter.webhookId);
      }
      if (filter.status !== undefined) {
        where.push('status = ?');
        params.push(filter.status);
      }
      const sql =
        `SELECT * FROM deliveries ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY received_at DESC, id ASC LIMIT ? OFFSET ?`;
      params.push(Math.min(filter.limit ?? 100, 1000), filter.offset ?? 0);
      const rows = prepare(sql).all(...params) as unknown as DeliveryRow[];
      return rows.map(rowToDelivery);
    },

    async updateDelivery(id, cas) {
      const sets: string[] = [];
      const params: Array<string | number | null> = [];
      for (const [key, value] of Object.entries(cas.patch)) {
        if (key === 'id' || value === undefined) continue;
        const spec = DELIVERY_COLUMNS[key];
        if (!spec) continue;
        sets.push(`${spec.col} = ?`);
        params.push(spec.val(value));
      }
      if (sets.length === 0) {
        return prepare('SELECT 1 FROM deliveries WHERE id = ? AND status = ?').get(id, cas.expect) !== undefined;
      }
      params.push(id, cas.expect);
      const res = prepare(`UPDATE deliveries SET ${sets.join(', ')} WHERE id = ? AND status = ?`).run(...params);
      return Number(res.changes) === 1;
    },

    async pruneDeliveries({ olderThan }) {
      return Number(pruneDeliveriesStmt.run(olderThan.getTime()).changes);
    },

    // --- derived webhook slots ---
    async createDerivedSlot(schedule) {
      const res = createDerivedSlotStmt.run(...scheduleValues(schedule, currentScope()));
      return { created: Number(res.changes) === 1 };
    },

    async pruneDerivedSlots() {
      return Number(pruneDerivedSlotsStmt.run().changes);
    },

    // --- users (access, requirements:210) ---
    async createUser(user) {
      prepare(
        `INSERT INTO users (id, scope, login, password_hash, role, created_at, disabled_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        user.id,
        currentScope(),
        user.login,
        user.passwordHash,
        user.role,
        user.createdAt.getTime(),
        epoch(user.disabledAt),
        epoch(user.lastLoginAt),
      );
    },

    async getUserById(id) {
      const row = prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
      return row ? rowToUser(row) : null;
    },

    async getUserByLogin(login) {
      const row = prepare('SELECT * FROM users WHERE login = ?').get(login) as UserRow | undefined;
      return row ? rowToUser(row) : null;
    },

    async listUsers(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const rows = prepare('SELECT * FROM users ORDER BY id LIMIT ? OFFSET ?')
        .all(limit, filter.offset ?? 0) as unknown as UserRow[];
      return rows.map(rowToUser);
    },

    async updateUser(user) {
      // login/id are immutable (the login column is never rewritten)
      prepare('UPDATE users SET password_hash = ?, role = ?, disabled_at = ?, last_login_at = ? WHERE id = ?').run(
        user.passwordHash,
        user.role,
        epoch(user.disabledAt),
        epoch(user.lastLoginAt),
        user.id,
      );
    },

    // --- API keys (access, requirements:211; trigger tokens are scope=trigger) ---
    async createApiKey(key) {
      assertApiKeyInvariant(key);
      prepare(
        `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by, created_at, expires_at, revoked_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        key.id,
        currentScope(),
        key.label,
        key.keyHash,
        key.prefix,
        key.scope,
        key.taskName,
        key.subjectUserId,
        key.createdBy,
        key.createdAt.getTime(),
        epoch(key.expiresAt),
        epoch(key.revokedAt),
        epoch(key.lastUsedAt),
      );
    },

    async getApiKeyByHash(keyHash) {
      const row = prepare(
          `SELECT k.*, CASE WHEN k.subject_user_id IS NULL THEN 0 ELSE COALESCE((SELECT CASE WHEN u.disabled_at IS NOT NULL THEN 1 ELSE 0 END FROM users u WHERE u.id = k.subject_user_id), 0) END AS subject_disabled
           FROM api_keys k WHERE k.key_hash = ?`,
        )
        .get(keyHash) as ApiKeyRow | undefined;
      if (!row) return null;
      return { key: rowToApiKey(row), subjectDisabledAt: Number(row.subject_disabled ?? 0) === 1 };
    },

    async listApiKeys(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.scope !== undefined) {
        where.push('key_scope = ?');
        params.push(filter.scope);
      }
      if (filter.taskName !== undefined) {
        where.push('task_name = ?');
        params.push(filter.taskName);
      }
      if (filter.subjectUserId !== undefined) {
        where.push('subject_user_id = ?');
        params.push(filter.subjectUserId);
      }
      const rows = prepare(
          `SELECT * FROM api_keys${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id LIMIT ? OFFSET ?`,
        )
        .all(...(params as never[]), limit, filter.offset ?? 0) as unknown as ApiKeyRow[];
      return rows.map(rowToApiKey);
    },

    async revokeApiKey(id, revokedAt = new Date()) {
      prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(revokedAt.getTime(), id);
    },

    async touchApiKey(id, at) {
      prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(at.getTime(), id);
    },

    // --- sessions (access, requirements:210) ---
    async createSession(session) {
      prepare(
        `INSERT INTO sessions (id, scope, user_id, token_hash, created_at, last_seen_at, expires_at, revoked_at, ip, user_agent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        session.id,
        currentScope(),
        session.userId,
        session.tokenHash,
        session.createdAt.getTime(),
        session.lastSeenAt.getTime(),
        session.expiresAt.getTime(),
        epoch(session.revokedAt),
        session.ip,
        session.userAgent,
      );
    },

    async getSessionByHash(tokenHash) {
      const row = prepare(
          `SELECT s.*, u.login AS u_login, u.role AS u_role, u.disabled_at AS u_disabled_at
           FROM sessions s LEFT JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
        )
        .get(tokenHash) as SessionRow | undefined;
      if (!row || row.u_login === null || row.u_login === undefined) return null;
      return {
        session: rowToSession(row),
        login: row.u_login,
        role: row.u_role as UserRole,
        subjectDisabledAt: row.u_disabled_at !== null && row.u_disabled_at !== undefined,
      };
    },

    async touchSession(id, at) {
      prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(at.getTime(), id);
    },

    async listSessions(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.userId !== undefined) {
        where.push('user_id = ?');
        params.push(filter.userId);
      }
      const rows = prepare(
          `SELECT * FROM sessions${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id LIMIT ? OFFSET ?`,
        )
        .all(...(params as never[]), limit, filter.offset ?? 0) as unknown as SessionRow[];
      return rows.map(rowToSession);
    },

    async revokeSession(id, revokedAt = new Date()) {
      prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(revokedAt.getTime(), id);
    },

    async revokeUserSessions(userId, revokedAt = new Date()) {
      return Number(
        prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(
          revokedAt.getTime(),
          userId,
        ).changes,
      );
    },

    // --- trigger tokens (legacy aliases over api_keys scope=trigger; dual-write to trigger_tokens) ---
    async createTriggerToken(token) {
      try {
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
      } catch (err) {
        // partial-failure retry (task:5827): the api_keys step may already have
        // landed for this exact token — continue to the trigger_tokens step.
        const existing = prepare('SELECT * FROM api_keys WHERE key_hash = ?').get(token.tokenHash) as
          | ApiKeyRow
          | undefined;
        if (
          !existing ||
          existing.id !== token.id ||
          existing.key_scope !== 'trigger' ||
          existing.task_name !== token.taskName
        ) {
          throw err;
        }
      }
      createTriggerTokenStmt.run(
        token.id,
        token.taskName,
        token.label,
        token.tokenHash,
        token.createdAt.getTime(),
        epoch(token.expiresAt),
        epoch(token.revokedAt),
        epoch(token.lastUsedAt),
        currentScope(),
      );
    },

    async getTriggerTokenByHash(tokenHash) {
      const keyRow = prepare(`SELECT * FROM api_keys WHERE key_hash = ? AND key_scope = 'trigger'`)
        .get(tokenHash) as ApiKeyRow | undefined;
      if (keyRow) return apiKeyToTriggerToken(rowToApiKey(keyRow));
      // legacy read fallback: pre-migration rows live only in trigger_tokens
      const row = getTriggerTokenByHashStmt.get(tokenHash) as TriggerTokenRow | undefined;
      return row ? rowToTriggerToken(row) : null;
    },

    async listTriggerTokens(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const keys = (
        prepare(`SELECT * FROM api_keys WHERE key_scope = 'trigger' ORDER BY id`).all() as unknown as ApiKeyRow[]
      ).map((r) => apiKeyToTriggerToken(rowToApiKey(r)));
      const known = new Set(keys.map((k) => k.id));
      const legacy = (prepare('SELECT * FROM trigger_tokens ORDER BY id').all() as unknown as TriggerTokenRow[]).map(
        rowToTriggerToken,
      );
      const all = [...keys, ...legacy.filter((t) => !known.has(t.id))].sort((a, b) => a.id.localeCompare(b.id));
      return all.slice(filter.offset ?? 0, (filter.offset ?? 0) + limit);
    },

    async revokeTriggerToken(id, revokedAt = new Date()) {
      await this.revokeApiKey(id, revokedAt);
      prepare('UPDATE trigger_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(
        revokedAt.getTime(),
        id,
      );
    },

    async touchTriggerToken(id, at) {
      await this.touchApiKey(id, at);
      prepare('UPDATE trigger_tokens SET last_used_at = ? WHERE id = ?').run(at.getTime(), id);
    },

    // --- runtime policy (task:5785) ---
    async getPolicy(id) {
      const row = prepare(`SELECT id, data, updated_at FROM policy WHERE id = ?`).get(id) as
        | { id: string; data: string; updated_at: number }
        | undefined;
      if (!row) return null;
      return { id: row.id, data: json(row.data), updatedAt: new Date(row.updated_at) };
    },

    async putPolicy(policy) {
      prepare(
        `INSERT INTO policy (id, data, updated_at, scope) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      ).run(policy.id, JSON.stringify(policy.data ?? null), Date.now(), currentScope());
    },

    // --- secret store (task:5786) ---
    async putSecret(secret) {
      prepare(
        `INSERT INTO secrets (name, scope, ciphertext, key_version, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET ciphertext = excluded.ciphertext, key_version = excluded.key_version,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      ).run(
        secret.name,
        currentScope(),
        secret.ciphertext,
        secret.keyVersion,
        secret.updatedBy,
        secret.createdAt.getTime(),
        secret.updatedAt.getTime(),
      );
    },

    async getSecret(name) {
      const row = prepare(`SELECT name, ciphertext, key_version, updated_by, created_at, updated_at FROM secrets WHERE name = ?`)
        .get(name) as
        | { name: string; ciphertext: string; key_version: number; updated_by: string | null; created_at: number; updated_at: number }
        | undefined;
      if (!row) return null;
      return {
        name: row.name,
        ciphertext: row.ciphertext,
        keyVersion: Number(row.key_version),
        updatedBy: row.updated_by,
        createdAt: new Date(Number(row.created_at)),
        updatedAt: new Date(Number(row.updated_at)),
      };
    },

    async listSecrets() {
      const rows = prepare(`SELECT name, ciphertext, key_version, updated_by, created_at, updated_at FROM secrets ORDER BY name`)
        .all() as unknown as Array<{
        name: string;
        ciphertext: string;
        key_version: number;
        updated_by: string | null;
        created_at: number;
        updated_at: number;
      }>;
      return rows.map((row) => ({
        name: row.name,
        ciphertext: row.ciphertext,
        keyVersion: Number(row.key_version),
        updatedBy: row.updated_by,
        createdAt: new Date(Number(row.created_at)),
        updatedAt: new Date(Number(row.updated_at)),
      }));
    },

    async deleteSecret(name) {
      prepare(`DELETE FROM secrets WHERE name = ?`).run(name);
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
      prepare(
        `INSERT INTO source_audit (id, scope, at, actor, action, source_id, task_name, digest_from, digest_to, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.id,
        currentScope(),
        record.at.getTime(),
        record.actor,
        record.action,
        record.sourceId,
        record.taskName,
        record.digestFrom,
        record.digestTo,
        record.detail,
      );
      return record;
    },

    async listAudit(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.action !== undefined) {
        where.push('action = ?');
        params.push(filter.action);
      }
      if (filter.taskName !== undefined) {
        where.push('task_name = ?');
        params.push(filter.taskName);
      }
      if (filter.sourceId !== undefined) {
        where.push('source_id = ?');
        params.push(filter.sourceId);
      }
      if (filter.actor !== undefined) {
        where.push('actor = ?');
        params.push(filter.actor);
      }
      if (filter.from !== undefined) {
        where.push('at >= ?');
        params.push(filter.from.getTime());
      }
      if (filter.to !== undefined) {
        where.push('at <= ?');
        params.push(filter.to.getTime());
      }
      const sql = `SELECT id, at, actor, action, source_id, task_name, digest_from, digest_to, detail FROM source_audit${
        where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
      } ORDER BY at DESC, id DESC LIMIT ?`;
      const rows = prepare(sql)
        .all(...(params as never[]), limit) as unknown as Array<{
        id: string;
        at: number;
        actor: string | null;
        action: string;
        source_id: string | null;
        task_name: string | null;
        digest_from: string | null;
        digest_to: string | null;
        detail: string | null;
      }>;
      return rows.map((r) => rowToAudit(r));
    },

    async pruneAudit(before) {
      return Number(prepare('DELETE FROM source_audit WHERE at < ?').run(before.getTime()).changes);
    },

    // --- sources (task:5788) ---
    async putSource(source) {
      prepare(
        `INSERT INTO sources (id, scope, type, state, last_error, data, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET type = excluded.type, state = excluded.state,
           last_error = excluded.last_error, data = excluded.data, updated_at = excluded.updated_at`,
      ).run(
        source.id,
        currentScope(),
        source.type,
        source.state,
        source.lastError,
        JSON.stringify(source.data ?? {}),
        source.createdAt.getTime(),
        source.updatedAt.getTime(),
      );
    },

    async getSource(id) {
      const row = prepare(`SELECT id, type, state, last_error, data, created_at, updated_at FROM sources WHERE id = ?`)
        .get(id) as SourceRow | undefined;
      return row ? rowToSource(row) : null;
    },

    async listSources() {
      const rows = prepare(`SELECT id, type, state, last_error, data, created_at, updated_at FROM sources ORDER BY id`)
        .all() as unknown as SourceRow[];
      return rows.map(rowToSource);
    },

    async deleteSource(id) {
      prepare(`DELETE FROM sources WHERE id = ?`).run(id);
    },

    // --- source push tokens (task:5791) ---
    async putSourceToken(token) {
      prepare(
        `INSERT INTO source_tokens (id, scope, source_id, label, token_hash, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET label = excluded.label, revoked_at = excluded.revoked_at`,
      ).run(
        token.id,
        currentScope(),
        token.sourceId,
        token.label,
        token.tokenHash,
        token.createdAt.getTime(),
        token.revokedAt === null ? null : token.revokedAt.getTime(),
      );
    },

    async getSourceTokenByHash(tokenHash) {
      const row = prepare(`SELECT * FROM source_tokens WHERE token_hash = ?`).get(tokenHash) as
        | Record<string, unknown>
        | undefined;
      return row ? rowToSourceToken(row) : null;
    },

    async listSourceTokens(sourceId) {
      const rows = (
        sourceId === undefined
          ? prepare(`SELECT * FROM source_tokens ORDER BY id`).all()
          : prepare(`SELECT * FROM source_tokens WHERE source_id = ? ORDER BY id`).all(sourceId)
      ) as unknown as Array<Record<string, unknown>>;
      return rows.map(rowToSourceToken);
    },

    async revokeSourceToken(id, revokedAt = new Date()) {
      prepare(`UPDATE source_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(
        revokedAt.getTime(),
        id,
      );
    },

    // --- source task drift (task:5788/5789) ---
    async putSourceTaskDrift(record) {
      prepare(
        `INSERT INTO source_task_drift (source_id, task_name, digest, scope, rejected_at, rejected_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, task_name, digest) DO UPDATE SET rejected_at = excluded.rejected_at,
           rejected_by = excluded.rejected_by`,
      ).run(
        record.sourceId,
        record.taskName,
        record.digest,
        currentScope(),
        record.rejectedAt.getTime(),
        record.rejectedBy,
      );
    },

    async listSourceTaskDrift(sourceId) {
      const sql =
        sourceId === undefined
          ? `SELECT source_id, task_name, digest, rejected_at, rejected_by FROM source_task_drift ORDER BY source_id, task_name, digest`
          : `SELECT source_id, task_name, digest, rejected_at, rejected_by FROM source_task_drift WHERE source_id = ? ORDER BY task_name, digest`;
      const rows = (
        sourceId === undefined ? prepare(sql).all() : prepare(sql).all(sourceId)
      ) as unknown as Array<{
        source_id: string;
        task_name: string;
        digest: string;
        rejected_at: number;
        rejected_by: string | null;
      }>;
      return rows.map((r) => ({
        sourceId: r.source_id,
        taskName: r.task_name,
        digest: r.digest,
        rejectedBy: r.rejected_by,
        rejectedAt: new Date(Number(r.rejected_at)),
      }));
    },

    async deleteSourceTaskDrift(sourceId, taskName, digest) {
      prepare(`DELETE FROM source_task_drift WHERE source_id = ? AND task_name = ? AND digest = ?`).run(
        sourceId,
        taskName,
        digest,
      );
    },
  };
}
