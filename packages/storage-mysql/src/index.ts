import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { createPool } from 'mysql2/promise';
import { randomUUID } from 'node:crypto';
import { assertApiKeyInvariant, createTableNameRewriter, defaultScopeResolver, resolveScope } from '@schedjs/core';
import type {
  ScopeResolver,
  ApiKeyLookup,
  ApiKeyRecord,
  ApiKeyScope,
  ArtifactRef,
  AuditRecord,
  SourceRecord,
  SourceTokenRecord,
  CompleteResult,
  DeliveryRecord,
  DisabledBy,
  OverlapPolicy,
  RetryPolicy,
  RunFilter,
  RunFinish,
  RunRecord,
  RunStatus,
  Schedule,
  ScheduleListFilter,
  ScheduleRecord,
  SessionLookup,
  SessionRecord,
  Storage,
  TaskListFilter,
  TaskRecord,
  TriggerToken,
  UserRecord,
  UserRole,
  RunUpdate,
  WebhookRecord,
  CancelPendingOutboundDeliveriesRequest,
  ClaimedOutboundDelivery,
  ClaimOutboundDeliveriesRequest,
  OutboundAttemptLogEntry,
  OutboundDeliveryCas,
  OutboundDeliveryListFilter,
  OutboundDeliveryListResult,
  OutboundDeliveryRecord,
  OutboundEventCas,
  OutboundEventListFilter,
  OutboundEventListResult,
  OutboundEventRecord,
  OutboundPreset,
  OutboundSecretRotation,
  OutboundStats,
  OutboundSubscriptionCas,
  OutboundSubscriptionRecord,
  PruneOutboundFilter,
  PruneOutboundResult,
} from '@schedjs/core';

/** DB name from a mysql URI path (`mysql://u:p@host:3306/mydb` → `mydb`). */
export function dbNameFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    return path || 'default';
  } catch {
    return 'default';
  }
}

/**
 * CLI-ready surface — the daemon's `--storage mysql` path and the BYO parity
 * contract (same `createStorage(env)` as any custom module). Reads `MYSQL_URL`,
 * creates the mysql2 pool, returns the adapter. The daemon never imports the
 * mysql driver — it only calls this function.
 */
export async function createStorage(env: NodeJS.ProcessEnv = process.env): Promise<Storage> {
  const url = env.MYSQL_URL;
  if (!url) throw new Error('MYSQL_URL is not set — export MYSQL_URL=<connstring>');
  return createMysqlStorage(createPool(url));
}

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
  origin?: string | null;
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

function rowToUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    login: row.login,
    passwordHash: row.password_hash,
    role: row.role as UserRole,
    createdAt: new Date(Number(row.created_at)),
    disabledAt: row.disabled_at === null || row.disabled_at === undefined ? null : new Date(Number(row.disabled_at)),
    lastLoginAt: row.last_login_at === null || row.last_login_at === undefined ? null : new Date(Number(row.last_login_at)),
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
    expiresAt: row.expires_at === null || row.expires_at === undefined ? null : new Date(Number(row.expires_at)),
    revokedAt: row.revoked_at === null || row.revoked_at === undefined ? null : new Date(Number(row.revoked_at)),
    lastUsedAt: row.last_used_at === null || row.last_used_at === undefined ? null : new Date(Number(row.last_used_at)),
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
    revokedAt: row.revoked_at === null || row.revoked_at === undefined ? null : new Date(Number(row.revoked_at)),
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
    onOverlap: (row.on_overlap as OverlapPolicy | null) ?? null,
    retryCount: row.retry_count,
    lastRunId: row.last_run_id,
    paused: row.paused === 1,
    disabled: row.disabled === 1,
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    fileManaged: row.file_managed === 1,
    ...(row.owner ? { owner: row.owner as NonNullable<ScheduleRecord['owner']> } : {}),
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

/** Schedule column values in upsert binding order — 20: id + 19 non-id (created_at/updated_at/scope bound by the caller). */
function scheduleValues(s: ScheduleRecord): Array<string | number | null> {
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
    allowPrivate: Number(row.allow_private) === 1,
    timeoutMs: row.timeout_ms === null ? null : Number(row.timeout_ms),
    paused: Number(row.paused) === 1,
    disabled: Number(row.disabled) === 1,
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    disabledAt: date(row.disabled_at),
    enabledAt: date(row.enabled_at),
    lastDeliveredAt: date(row.last_delivered_at),
    preset: (row.preset as OutboundPreset | null) ?? null,
    presetConfig: row.preset_config_json === null ? null : ((json(row.preset_config_json) as Record<string, unknown> | null) ?? null),
    fileManaged: Number(row.file_managed) === 1,
    dedupKey: row.dedup_key,
    createdAt: new Date(Number(row.created_at)),
    updatedAt: new Date(Number(row.updated_at)),
  };
}

function rowToOutboundEvent(row: OutboundEventRow): OutboundEventRecord {
  return {
    id: row.id,
    type: row.type,
    contractVersion: Number(row.contract_version),
    occurredAt: new Date(Number(row.occurred_at)),
    taskName: row.task_name,
    scheduleId: row.schedule_id,
    externalId: row.external_id,
    runId: row.run_id,
    payload: json(row.payload_json),
    fanoutDone: Number(row.fanout_done) === 1,
    fanoutAttempts: Number(row.fanout_attempts),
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
    attempts: Number(row.attempts),
    attemptLogSeq: Number(row.attempt_log_seq),
    nextAttemptAt: new Date(Number(row.next_attempt_at)),
    leaseToken: row.lease_token,
    leaseUntil: date(row.lease_until),
    lastStatusCode: row.last_status_code === null ? null : Number(row.last_status_code),
    lastError: row.last_error,
    attemptLog: attemptLogFromJson(row.attempt_log_json),
    createdAt: new Date(Number(row.created_at)),
    resubmittedAt: date(row.resubmitted_at),
    resubmitCount: Number(row.resubmit_count),
    finishedAt: date(row.finished_at),
  };
}

/** Non-id, non-scope subscription values (UPDATE SET order). */
function outboundSubValues(sub: OutboundSubscriptionRecord): OutboundSqlValue[] {
  return [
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
  ];
}

function outboundDeliveryValues(d: OutboundDeliveryRecord): OutboundSqlValue[] {
  return [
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
  ];
}

function webhookValues(w: WebhookRecord): Array<string | number | null> {
  return [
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
  ];
}

function deliveryValues(d: DeliveryRecord): Array<string | number | null> {
  return [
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
  ];
}

/** MySQL duplicate-key error (ER_DUP_ENTRY 1062) — create-if-absent returns {created:false}. */
function isDuplicateKey(err: unknown): boolean {
  const e = err as { code?: string; errno?: number } | null;
  return e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062;
}

/**
 * Versioned schema migrations, applied on open (idempotent). Mirrors the
 * SQLite adapter's "migrate on open" story: a deployed daemon brings its
 * MySQL/MariaDB schema up to the version this build knows, no external
 * migration tooling required. The list ships inside the adapter, so the
 * mechanism travels with the distribution (npm package / docker image).
 *
 * Concurrency note: migrations are NOT advisory-lock guarded (sqlite has the
 * same single-writer assumption). If a future HA story starts two daemons
 * against the same MySQL database at the same moment, add
 * `SELECT GET_LOCK('sched_migrate', 10)` on a dedicated connection first.
 */
/**
 * One migration step. Plain strings are executed verbatim; guarded steps
 * (`ADD COLUMN` ALTERs) run only when the column is missing — so a migration
 * that crashed halfway (some ALTERs applied, version row not bumped) re-runs
 * cleanly instead of failing with "duplicate column". MySQL has no
 * `ADD COLUMN IF NOT EXISTS` (MariaDB-only), hence the INFORMATION_SCHEMA guard.
 */
/** Migration steps only need query/execute — a PoolConnection satisfies this. */
type MigrationDb = Pick<Pool, 'query' | 'execute'>;
type MigrationStep = string | { sql: string; guard: { table: string; column: string } } | ((db: MigrationDb) => Promise<void>);

const MIGRATIONS: Array<{ version: number; up: MigrationStep[] }> = [
  {
    version: 1,
    up: [
      `CREATE TABLE IF NOT EXISTS scheduled_tasks (
        name          VARCHAR(255) PRIMARY KEY,
        runner        VARCHAR(64)  NOT NULL DEFAULT 'http',
        schedule_json TEXT         NOT NULL,
        tz            VARCHAR(64)  NOT NULL DEFAULT 'UTC',
        config_json   TEXT         NOT NULL,
        input_schema  TEXT,
        label         VARCHAR(255),
        description   TEXT,
        next_run_at   BIGINT,
        last_run_at   BIGINT,
        locked_at     BIGINT,
        fail_count    INT          NOT NULL DEFAULT 0,
        priority      INT          NOT NULL DEFAULT 0,
        retry_json    TEXT,
        on_overlap    VARCHAR(8),
        retry_count   INT          NOT NULL DEFAULT 0,
        timeout_ms    BIGINT,
        paused        TINYINT(1)   NOT NULL DEFAULT 0,
        disabled      TINYINT(1)   NOT NULL DEFAULT 0,
        created_at    BIGINT       NOT NULL,
        updated_at    BIGINT       NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS task_runs (
        id          VARCHAR(64) PRIMARY KEY,
        task_name   VARCHAR(255) NOT NULL,
        runner      VARCHAR(64)  NOT NULL DEFAULT 'http',
        started_at  BIGINT       NOT NULL,
        finished_at BIGINT,
        status      VARCHAR(32)  NOT NULL,
        data        TEXT,
        result      TEXT,
        error       TEXT,
        progress    INT,
        log         TEXT,
        artifacts   TEXT,
        worker_ref  TEXT,
        attempt     INT NOT NULL DEFAULT 1
      )`,
      `CREATE INDEX idx_due ON scheduled_tasks (next_run_at)`,
      `CREATE INDEX idx_runs_task ON task_runs (task_name, started_at)`,
    ],
  },
  {
    // v2 — run metadata parity: trigger/triggeredBy/temporary/retryOf on runs,
    // lastRunId on tasks. Backfill defaults (decision 9): trigger='schedule',
    // temporary=false, retryOf/triggeredBy NULL.
    version: 2,
    up: [
      { sql: `ALTER TABLE scheduled_tasks ADD COLUMN last_run_id VARCHAR(64)`, guard: { table: 'scheduled_tasks', column: 'last_run_id' } },
      { sql: `ALTER TABLE task_runs ADD COLUMN \`trigger\` VARCHAR(16) NOT NULL DEFAULT 'schedule'`, guard: { table: 'task_runs', column: 'trigger' } },
      { sql: `ALTER TABLE task_runs ADD COLUMN triggered_by VARCHAR(255)`, guard: { table: 'task_runs', column: 'triggered_by' } },
      { sql: `ALTER TABLE task_runs ADD COLUMN temporary TINYINT(1) NOT NULL DEFAULT 0`, guard: { table: 'task_runs', column: 'temporary' } },
      { sql: `ALTER TABLE task_runs ADD COLUMN retry_of VARCHAR(64)`, guard: { table: 'task_runs', column: 'retry_of' } },
    ],
  },
  {
    // v3 — runtime registration (r7 F1): fileManaged flag on tasks, default 1
    // (file-managed; backfill = historical behavior), runtime POST /tasks writes 0.
    version: 3,
    up: [{ sql: `ALTER TABLE scheduled_tasks ADD COLUMN file_managed TINYINT(1) NOT NULL DEFAULT 1`, guard: { table: 'scheduled_tasks', column: 'file_managed' } }],
  },
  {
    // v4 — schedule-as-entity (slice 1): schedules as first-class rows
    // (id PK, dedup_key UNIQUE — the idempotent upsert handle) and schedule_id
    // on runs (audit: which schedule fired). Fresh tables are created by the
    // guarded steps; an existing DB self-migrates on open, same as v1–v3.
    version: 4,
    up: [
      `CREATE TABLE IF NOT EXISTS schedules (
        id            VARCHAR(255) PRIMARY KEY,
        task_name     VARCHAR(255) NOT NULL,
        schedule_json TEXT         NOT NULL,
        tz            VARCHAR(64)  NOT NULL DEFAULT 'UTC',
        data          TEXT,
        external_id   VARCHAR(255),
        dedup_key     VARCHAR(255) UNIQUE,
        next_run_at   BIGINT,
        last_run_at   BIGINT,
        locked_at     BIGINT,
        fail_count    INT          NOT NULL DEFAULT 0,
        priority      INT          NOT NULL DEFAULT 0,
        retry_json    TEXT,
        on_overlap    VARCHAR(8),
        retry_count   INT          NOT NULL DEFAULT 0,
        last_run_id   VARCHAR(64),
        paused        TINYINT(1)   NOT NULL DEFAULT 0,
        disabled      TINYINT(1)   NOT NULL DEFAULT 0,
        file_managed  TINYINT(1)   NOT NULL DEFAULT 1,
        created_at    BIGINT       NOT NULL,
        updated_at    BIGINT       NOT NULL
      )`,
      `CREATE INDEX idx_schedules_task ON schedules (task_name)`,
      { sql: `ALTER TABLE task_runs ADD COLUMN schedule_id VARCHAR(64)`, guard: { table: 'task_runs', column: 'schedule_id' } },
    ],
  },
  {
    // v5 — F&F r8 F2: synthesize legacy task schedules into the schedules
    // table. v4 created the table but never copied `scheduled_tasks` rows, so
    // an upgraded DB silently stopped firing (the engine ticks only schedule
    // rows). Mirrors the sqlite adapter's one-shot synthesis: id = dedupKey =
    // task name, runtime state copied, data from config.data ?? config.body.
    // INSERT IGNORE (id/dedup_key UNIQUE) keeps re-runs idempotent.
    version: 5,
    up: [
      async (pool) => {
        const [legacy] = await pool.query(
          `SELECT * FROM scheduled_tasks WHERE schedule_json IS NOT NULL AND schedule_json != 'null'`,
        );
        for (const row of legacy as Array<Record<string, unknown>>) {
          const config = json(row.config_json as string | null) as Record<string, unknown> | null;
          const data = config?.data ?? config?.body ?? null;
          await pool.query(
            `INSERT IGNORE INTO schedules
              (id, task_name, schedule_json, tz, data, external_id, dedup_key, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, retry_count, last_run_id, paused, disabled, file_managed, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
            [
              row.name,
              row.name,
              row.schedule_json,
              row.tz,
              jsonString(data),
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
              Date.now(),
              Date.now(),
            ],
          );
        }
      },
    ],
  },
  {
    // v6 — run-deadline contract (2026-08-20): timeout_ms on tasks. NULL =
    // absent (legacy), -1 = never auto-terminate, >0 = force-fail deadline.
    version: 6,
    up: [{ sql: `ALTER TABLE scheduled_tasks ADD COLUMN timeout_ms BIGINT`, guard: { table: 'scheduled_tasks', column: 'timeout_ms' } }],
  },
  {
    // v7 — inputSchema (task:1658): input_schema on tasks. NULL = no schema.
    version: 7,
    up: [{ sql: `ALTER TABLE scheduled_tasks ADD COLUMN input_schema TEXT`, guard: { table: 'scheduled_tasks', column: 'input_schema' } }],
  },
  {
    // v8 — run filtering (R4, 2026-09-20): idx_runs_started (started_at) backs the
    // `since`/`until` window and `status + since` queries (idx_runs_task leads
    // with task_name, so it cannot serve them). Guarded by INFORMATION_SCHEMA.
    // STATISTICS instead of a plain CREATE INDEX — MySQL has no
    // `CREATE INDEX IF NOT EXISTS`, and a migration that crashed halfway
    // (index created, version row not bumped) must re-run cleanly.
    version: 8,
    up: [
      async (pool) => {
        const rows = (await pool.query(
          `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.STATISTICS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_runs' AND INDEX_NAME = 'idx_runs_started'`,
        ))[0] as RowDataPacket[];
        if (Number((rows[0] as { c: number | string }).c) === 0) {
          await pool.query(`CREATE INDEX idx_runs_started ON task_runs (started_at)`);
        }
      },
    ],
  },
  {
    // v9 — disable reason (task:4218): 'sync' = sync parked the row because the
    // rule left tasks.json (sync clears its OWN flag when the rule returns),
    // 'operator' = a hand-stop (never cleared). NULL = legacy row, read as
    // operator intent — the safe default.
    version: 9,
    up: [
      { sql: `ALTER TABLE scheduled_tasks ADD COLUMN disabled_by VARCHAR(16)`, guard: { table: 'scheduled_tasks', column: 'disabled_by' } },
      { sql: `ALTER TABLE schedules ADD COLUMN disabled_by VARCHAR(16)`, guard: { table: 'schedules', column: 'disabled_by' } },
    ],
  },
  {
    // v10 — overlap policy (task:4726): what to do when a slot comes due while a
    // run of the same task is alive. NULL = inherit (task default: skip).
    version: 10,
    up: [
      { sql: `ALTER TABLE scheduled_tasks ADD COLUMN on_overlap VARCHAR(8)`, guard: { table: 'scheduled_tasks', column: 'on_overlap' } },
      { sql: `ALTER TABLE schedules ADD COLUMN on_overlap VARCHAR(8)`, guard: { table: 'schedules', column: 'on_overlap' } },
    ],
  },
  {
    // v11 — incoming webhooks (requirements:160, tasks 5546–5548): webhooks,
    // deliveries, trigger_tokens + task_runs.schedule_id widened to VARCHAR(255)
    // for wh:<webhookId>:<deliveryId> derived slot ids (≤168 chars, K16/§22).
    // payload is MEDIUMTEXT: MySQL TEXT is capped at 64 KB, pre-terminal payloads
    // may be up to 1 MB (K5). Function step guards the index (no IF NOT EXISTS).
    version: 11,
    up: [
      `CREATE TABLE IF NOT EXISTS webhooks (
        id                        VARCHAR(255) PRIMARY KEY,
        task_name                 VARCHAR(255) NOT NULL,
        provider                  VARCHAR(32)  NOT NULL,
        provider_config           TEXT,
        secret                    TEXT         NOT NULL,
        previous_secret           TEXT,
        previous_secret_expires_at BIGINT,
        filter_json               MEDIUMTEXT,
        template_json             MEDIUMTEXT,
        priority                  INT          NOT NULL DEFAULT 0,
        retry_json                TEXT,
        dedup_key                 VARCHAR(255),
        paused                    TINYINT(1)   NOT NULL DEFAULT 0,
        disabled                  TINYINT(1)   NOT NULL DEFAULT 0,
        disabled_by               VARCHAR(16),
        file_managed              TINYINT(1)   NOT NULL DEFAULT 1,
        created_at                BIGINT       NOT NULL,
        updated_at                BIGINT       NOT NULL,
        UNIQUE KEY uq_webhooks_dedup_key (dedup_key),
        KEY idx_webhooks_task_name (task_name)
      )`,
      `CREATE TABLE IF NOT EXISTS deliveries (
        id             VARCHAR(255) PRIMARY KEY,
        webhook_id     VARCHAR(255) NOT NULL,
        delivery_id    VARCHAR(255) NOT NULL,
        received_at    BIGINT       NOT NULL,
        status         VARCHAR(32)  NOT NULL,
        reason         TEXT,
        reason_code    VARCHAR(32),
        payload_digest TEXT         NOT NULL,
        payload_size   INT          NOT NULL,
        payload        MEDIUMTEXT   NOT NULL,
        schedule_id    VARCHAR(255),
        data           MEDIUMTEXT,
        UNIQUE KEY uq_deliveries_webhook_delivery (webhook_id, delivery_id),
        KEY idx_deliveries_webhook_received (webhook_id, received_at),
        KEY idx_deliveries_schedule (schedule_id)
      )`,
      `CREATE TABLE IF NOT EXISTS trigger_tokens (
        id           VARCHAR(255) PRIMARY KEY,
        task_name    VARCHAR(255) NOT NULL,
        label        VARCHAR(255) NOT NULL,
        token_hash   VARCHAR(64)  NOT NULL UNIQUE,
        created_at   BIGINT       NOT NULL,
        expires_at   BIGINT,
        revoked_at   BIGINT,
        last_used_at BIGINT
      )`,
      async (pool) => {
        // Widening VARCHAR(64) -> VARCHAR(255) keeps the same 2-byte length
        // prefix on utf8mb4, so MySQL 8 / MariaDB can do it INPLACE without a
        // table copy; servers/versions that refuse the online ALTER fall back
        // to the plain copy. Skip entirely when the column is already wide
        // (a re-run after a partial migration).
        const [colRows] = await pool.query(
          `SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM INFORMATION_SCHEMA.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_runs' AND COLUMN_NAME = 'schedule_id'`,
        );
        const currentLen = Number((colRows as Array<{ len?: number | string }>)[0]?.len ?? 0);
        if (currentLen < 255) {
          try {
            await pool.query(
              `ALTER TABLE task_runs MODIFY COLUMN schedule_id VARCHAR(255), ALGORITHM=INPLACE, LOCK=NONE`,
            );
          } catch {
            await pool.query(`ALTER TABLE task_runs MODIFY COLUMN schedule_id VARCHAR(255)`);
          }
        }
        const rows = (await pool.query(
          `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.STATISTICS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_runs' AND INDEX_NAME = 'idx_runs_schedule'`,
        ))[0] as RowDataPacket[];
        if (Number((rows[0] as { c: number | string }).c) === 0) {
          await pool.query(`CREATE INDEX idx_runs_schedule ON task_runs (schedule_id)`);
        }
      },
    ],
  },
  {
    // v12 — scope seam (requirements:197 §16.3, task:5784): `scope` column
    // DEFAULT 'default' (never in a PK/unique key) on every scoped table, plus
    // the source/secret/policy/audit tables created already carrying it.
    // ADD COLUMN keeps every existing row (backfill = default); each guard
    // makes a re-run after a partial migration clean. `scope` is INSERT-only:
    // never add it to ON DUPLICATE KEY UPDATE or the *_COLUMNS patch maps —
    // scope is ownership and must not move on updates. utf8mb4 index budget:
    // source_task_drift PK (255+255+64)*4 = 2296 bytes < 3072 InnoDB limit.
    version: 12,
    up: [
      { sql: `ALTER TABLE scheduled_tasks ADD COLUMN scope VARCHAR(64) NOT NULL DEFAULT 'default'`, guard: { table: 'scheduled_tasks', column: 'scope' } },
      { sql: `ALTER TABLE schedules ADD COLUMN scope VARCHAR(64) NOT NULL DEFAULT 'default'`, guard: { table: 'schedules', column: 'scope' } },
      { sql: `ALTER TABLE task_runs ADD COLUMN scope VARCHAR(64) NOT NULL DEFAULT 'default'`, guard: { table: 'task_runs', column: 'scope' } },
      { sql: `ALTER TABLE webhooks ADD COLUMN scope VARCHAR(64) NOT NULL DEFAULT 'default'`, guard: { table: 'webhooks', column: 'scope' } },
      { sql: `ALTER TABLE deliveries ADD COLUMN scope VARCHAR(64) NOT NULL DEFAULT 'default'`, guard: { table: 'deliveries', column: 'scope' } },
      { sql: `ALTER TABLE trigger_tokens ADD COLUMN scope VARCHAR(64) NOT NULL DEFAULT 'default'`, guard: { table: 'trigger_tokens', column: 'scope' } },
      `CREATE TABLE IF NOT EXISTS sources (
        id          VARCHAR(255) PRIMARY KEY,
        scope       VARCHAR(64)  NOT NULL DEFAULT 'default',
        type        VARCHAR(32)  NOT NULL,
        state       VARCHAR(16)  NOT NULL DEFAULT 'ok',
        last_error  TEXT,
        data        MEDIUMTEXT   NOT NULL,
        created_at  BIGINT       NOT NULL,
        updated_at  BIGINT       NOT NULL,
        KEY idx_sources_scope (scope)
      )`,
      `CREATE TABLE IF NOT EXISTS source_tokens (
        id          VARCHAR(255) PRIMARY KEY,
        scope       VARCHAR(64)  NOT NULL DEFAULT 'default',
        source_id   VARCHAR(255) NOT NULL,
        label       VARCHAR(255) NOT NULL,
        token_hash  VARCHAR(64)  NOT NULL UNIQUE,
        created_at  BIGINT       NOT NULL,
        revoked_at  BIGINT,
        KEY idx_source_tokens_source (source_id),
        KEY idx_source_tokens_scope (scope)
      )`,
      `CREATE TABLE IF NOT EXISTS secrets (
        name         VARCHAR(255) PRIMARY KEY,
        scope        VARCHAR(64)  NOT NULL DEFAULT 'default',
        ciphertext   TEXT         NOT NULL,
        key_version  INT          NOT NULL DEFAULT 1,
        updated_by   VARCHAR(255),
        created_at   BIGINT       NOT NULL,
        updated_at   BIGINT       NOT NULL,
        KEY idx_secrets_scope (scope)
      )`,
      `CREATE TABLE IF NOT EXISTS policy (
        id          VARCHAR(255) PRIMARY KEY,
        scope       VARCHAR(64)  NOT NULL DEFAULT 'default',
        data        MEDIUMTEXT   NOT NULL,
        updated_at  BIGINT       NOT NULL,
        KEY idx_policy_scope (scope)
      )`,
      `CREATE TABLE IF NOT EXISTS source_audit (
        id           VARCHAR(255) PRIMARY KEY,
        scope        VARCHAR(64)  NOT NULL DEFAULT 'default',
        at           BIGINT       NOT NULL,
        actor        VARCHAR(255),
        action       VARCHAR(64)  NOT NULL,
        source_id    VARCHAR(255),
        task_name    VARCHAR(255),
        digest_from  VARCHAR(64),
        digest_to    VARCHAR(64),
        detail       MEDIUMTEXT,
        KEY idx_source_audit_source_at (source_id, at),
        KEY idx_source_audit_at (at),
        KEY idx_source_audit_scope (scope)
      )`,
      `CREATE TABLE IF NOT EXISTS source_task_drift (
        source_id    VARCHAR(255) NOT NULL,
        task_name    VARCHAR(255) NOT NULL,
        digest       VARCHAR(64)  NOT NULL,
        scope        VARCHAR(64)  NOT NULL DEFAULT 'default',
        rejected_at  BIGINT       NOT NULL,
        rejected_by  VARCHAR(255),
        PRIMARY KEY (source_id, task_name, digest),
        KEY idx_source_task_drift_scope (scope)
      )`,
    ],
  },
  {
    // v13 — task origin (task:5788): 'tasks.json' | 'api' | 'source:<id>',
    // NULL = legacy/manual row. Additive ADD COLUMN, existing rows keep NULL.
    version: 13,
    up: [
      { sql: `ALTER TABLE scheduled_tasks ADD COLUMN origin VARCHAR(255)`, guard: { table: 'scheduled_tasks', column: 'origin' } },
    ],
  },
  {
    // v14 — source ownership (task:5789): task meta JSON (orphaned/pinned/
    // lastAccepted) and schedule owner (manifest | operator).
    version: 14,
    up: [
      { sql: `ALTER TABLE scheduled_tasks ADD COLUMN meta_json MEDIUMTEXT`, guard: { table: 'scheduled_tasks', column: 'meta_json' } },
      { sql: `ALTER TABLE schedules ADD COLUMN owner VARCHAR(16)`, guard: { table: 'schedules', column: 'owner' } },
    ],
  },
  {
    // v15 — manageable access (intent:81, requirements:210/211): users, api_keys
    // (trigger tokens = scope=trigger; key_scope avoids colliding with the
    // tenant `scope` seam column), sessions. Additive CREATE TABLEs only.
    version: 15,
    up: [
      `CREATE TABLE IF NOT EXISTS users (
        id            VARCHAR(255) PRIMARY KEY,
        scope         VARCHAR(64)  NOT NULL DEFAULT 'default',
        login         VARCHAR(64)  NOT NULL UNIQUE,
        password_hash TEXT         NOT NULL,
        role          VARCHAR(16)  NOT NULL,
        created_at    BIGINT       NOT NULL,
        disabled_at   BIGINT,
        last_login_at BIGINT,
        KEY idx_users_scope (scope)
      )`,
      `CREATE TABLE IF NOT EXISTS api_keys (
        id              VARCHAR(255) PRIMARY KEY,
        scope           VARCHAR(64)  NOT NULL DEFAULT 'default',
        label           VARCHAR(255) NOT NULL,
        key_hash        VARCHAR(64)  NOT NULL UNIQUE,
        prefix          VARCHAR(64),
        key_scope       VARCHAR(16)  NOT NULL,
        task_name       VARCHAR(255),
        subject_user_id VARCHAR(255),
        created_by      VARCHAR(255),
        created_at      BIGINT       NOT NULL,
        expires_at      BIGINT,
        revoked_at      BIGINT,
        last_used_at    BIGINT,
        KEY idx_api_keys_scope (scope),
        KEY idx_api_keys_task_name (task_name),
        KEY idx_api_keys_subject (subject_user_id)
      )`,
      `CREATE TABLE IF NOT EXISTS sessions (
        id           VARCHAR(255) PRIMARY KEY,
        scope        VARCHAR(64)  NOT NULL DEFAULT 'default',
        user_id      VARCHAR(255) NOT NULL,
        token_hash   VARCHAR(64)  NOT NULL UNIQUE,
        created_at   BIGINT       NOT NULL,
        last_seen_at BIGINT       NOT NULL,
        expires_at   BIGINT       NOT NULL,
        revoked_at   BIGINT,
        ip           VARCHAR(64),
        user_agent   VARCHAR(512),
        KEY idx_sessions_scope (scope),
        KEY idx_sessions_user (user_id)
      )`,
    ],
  },
  {
    // v16 — trigger tokens migrated into api_keys (task:5827, requirements:211
    // AC7): legacy rows become scope=trigger, key_hash=token_hash, prefix/
    // subject_user_id/created_by NULL, every other field as-is. Idempotent:
    // rows already present in api_keys (same key_hash or id) are left untouched.
    // trigger_tokens is NOT dropped (next-major decision).
    version: 16,
    up: [
      `INSERT IGNORE INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by, created_at, expires_at, revoked_at, last_used_at)
       SELECT t.id, t.scope, t.label, t.token_hash, NULL, 'trigger', t.task_name, NULL, NULL, t.created_at, t.expires_at, t.revoked_at, t.last_used_at
       FROM trigger_tokens t
       WHERE NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.key_hash = t.token_hash)
         AND NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.id = t.id)`,
    ],
  },
  {
    // v17 — outbound webhooks (task:6067; brainstorm:303 §23 C1): subscriptions,
    // events, deliveries + the 9 C1 indexes. Timestamps follow this adapter's
    // BIGINT epoch-ms convention (same as every other table here) — millisecond
    // precision, matching the sqlite schema. CREATE TABLE IF NOT EXISTS is atomic
    // per table, so a crash halfway re-runs cleanly; re-open skips by version.
    version: 17,
    up: [
      `CREATE TABLE IF NOT EXISTS outbound_subscriptions (
        id                         VARCHAR(255) PRIMARY KEY,
        url                        VARCHAR(2048) NOT NULL,
        secret                     TEXT          NOT NULL,
        previous_secret            TEXT,
        previous_secret_expires_at BIGINT,
        types_json                 TEXT          NOT NULL,
        task_names_json            TEXT,
        external_ids_json          TEXT,
        headers_json               TEXT,
        allow_private              TINYINT(1)    NOT NULL DEFAULT 0,
        timeout_ms                 INT,
        paused                     TINYINT(1)    NOT NULL DEFAULT 0,
        disabled                   TINYINT(1)    NOT NULL DEFAULT 0,
        disabled_by                VARCHAR(16),
        disabled_at                BIGINT,
        enabled_at                 BIGINT,
        last_delivered_at          BIGINT,
        preset                     VARCHAR(32),
        preset_config_json         TEXT,
        file_managed               TINYINT(1)    NOT NULL DEFAULT 1,
        dedup_key                  VARCHAR(255),
        created_at                 BIGINT        NOT NULL,
        updated_at                 BIGINT        NOT NULL,
        scope                      VARCHAR(64)   NOT NULL DEFAULT 'default',
        UNIQUE KEY idx_outbound_subs_dedup (dedup_key)
      )`,
      `CREATE TABLE IF NOT EXISTS outbound_events (
        id               VARCHAR(255) PRIMARY KEY,
        type             VARCHAR(64)  NOT NULL,
        contract_version INT          NOT NULL DEFAULT 1,
        occurred_at      BIGINT       NOT NULL,
        task_name        VARCHAR(255),
        schedule_id      VARCHAR(255),
        external_id      VARCHAR(255),
        run_id           VARCHAR(255),
        payload_json     MEDIUMTEXT   NOT NULL,
        fanout_done      TINYINT(1)   NOT NULL DEFAULT 0,
        fanout_attempts  INT          NOT NULL DEFAULT 0,
        created_at       BIGINT       NOT NULL,
        scope            VARCHAR(64)  NOT NULL DEFAULT 'default',
        KEY idx_outbound_events_type_at (type, occurred_at),
        KEY idx_outbound_events_at (occurred_at),
        KEY idx_outbound_events_fanout (fanout_done)
      )`,
      `CREATE TABLE IF NOT EXISTS outbound_deliveries (
        id               VARCHAR(255) PRIMARY KEY,
        event_id         VARCHAR(255) NOT NULL,
        subscription_id  VARCHAR(255) NOT NULL,
        status           VARCHAR(32)  NOT NULL,
        reason           VARCHAR(32),
        attempts         INT          NOT NULL DEFAULT 0,
        attempt_log_seq  INT          NOT NULL DEFAULT 0,
        next_attempt_at  BIGINT       NOT NULL,
        lease_token      VARCHAR(255),
        lease_until      BIGINT,
        last_status_code INT,
        last_error       VARCHAR(64),
        attempt_log_json MEDIUMTEXT   NOT NULL,
        created_at       BIGINT       NOT NULL,
        resubmitted_at   BIGINT,
        resubmit_count   INT          NOT NULL DEFAULT 0,
        finished_at      BIGINT,
        scope            VARCHAR(64)  NOT NULL DEFAULT 'default',
        KEY idx_outbound_del_sub_at (subscription_id, created_at),
        KEY idx_outbound_del_claim (status, next_attempt_at, created_at, id),
        KEY idx_outbound_del_lease (status, lease_until),
        KEY idx_outbound_del_event (event_id),
        UNIQUE KEY idx_outbound_del_event_sub (event_id, subscription_id)
      )`,
    ],
  },
];

async function migrate(pool: Pool, rename: (sql: string) => string): Promise<void> {
  const conn = await pool.getConnection();
  const query = (sql: string, params?: unknown[]) => conn.query(rename(sql), params);
  try {
    // Session-level advisory lock FIRST: MySQL DDL implicitly commits, which
    // would release a row lock mid-migration; GET_LOCK survives the implicit
    // commits for the whole session. The version row is also locked FOR UPDATE
    // inside the transaction (belt + braces, task:5827). Lock name is
    // per-database: one server hosts several sched DBs (tests, apps).
    const [lockRows] = (await query(
      `SELECT GET_LOCK(CONCAT('sched_schema_migration:', DATABASE()), 300) AS got`,
    )) as unknown as [Array<{ got: number | string | null }>, unknown];
    if (Number(lockRows[0]?.got) !== 1) {
      throw new Error(
        'sched: could not acquire the schema migration lock (timeout or server error) — another process may hold it',
      );
    }
    // Under the lock: create the version table + the single version row.
    await query(`CREATE TABLE IF NOT EXISTS sched_schema_version (version INT NOT NULL PRIMARY KEY)`);
    await query(
      `INSERT IGNORE INTO sched_schema_version (version)
       SELECT 0 FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM sched_schema_version)`,
    );
    await conn.beginTransaction();
    const rows = (await query(`SELECT version FROM sched_schema_version LIMIT 1 FOR UPDATE`))[0] as RowDataPacket[];
    const current = Number(rows[0]!.version);
    let version = current;
    for (const m of MIGRATIONS) {
      if (m.version <= version) continue;
      for (const step of m.up) {
        if (typeof step === 'function') {
          // pass the SAME locked connection (never a fresh pool connection)
          await step({ query: (sql: string, params?: unknown[]) => query(sql, params) } as unknown as MigrationDb);
          continue;
        }
        if (typeof step === 'string') {
          await query(step);
        } else {
          const cols = (await query(
            `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
            [rename(step.guard.table), step.guard.column],
          ))[0] as RowDataPacket[];
          if (Number((cols[0] as { c: number | string }).c) === 0) await query(step.sql);
        }
      }
      version = m.version; // track within the loop — a single UPDATE below, never one per migration
    }
    if (version > current) {
      await query(`UPDATE sched_schema_version SET version = ?`, [version]);
    }
    await conn.commit();
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      // transaction may already have been implicitly committed by DDL
    }
    throw err;
  } finally {
    try {
      await query(`SELECT RELEASE_LOCK(CONCAT('sched_schema_migration:', DATABASE()))`);
    } catch {
      // connection already gone — the lock dies with the session
    }
    conn.release();
  }
}

/**
 * MySQL / MariaDB storage adapter over the sched {@link Storage} seam, on the
 * `mysql2` driver — one driver covers both dialects (MariaDB 11 + MySQL 8).
 * Same contract as SQLite / Mongo: `storage-contract.ts` runs unchanged
 * against all of them, so adapter parity is test-pinned, not assumed.
 *
 * Timestamps are epoch milliseconds (BIGINT). Claim atomicity is a conditional
 * UPDATE whose affected-rows count must be exactly 1. JSON payloads
 * (config/data/result/artifacts) are stored as TEXT — dialect-agnostic, same
 * as SQLite.
 *
 * Migrations are applied on open from the versioned list above — the daemon
 * self-migrates an existing database (e.g. books' MariaDB) on first start.
 */
export interface MysqlStorageOptions {
  /** Scope resolver for the scope seam; OSS default resolves the constant 'default'. */
  scopeResolver?: ScopeResolver;
  /**
   * Prefix for every sched table/index name (task:6035) — for hosts whose
   * database already has tables named `secrets`/`sources`/`sessions`/….
   * Default: no prefix (existing databases unchanged).
   */
  tablePrefix?: string;
}

export async function createMysqlStorage(pool: Pool, options: MysqlStorageOptions = {}): Promise<Storage> {
  // task:6035: table naming seam — identity unless tablePrefix is set.
  const rename = createTableNameRewriter({ tablePrefix: options.tablePrefix });
  const query = (sql: string, params?: unknown[]) => pool.query(rename(sql), params);
  await migrate(pool, rename);
  const scopeResolver = options.scopeResolver ?? defaultScopeResolver;
  /** Resolved per write (a commercial resolver may vary per call). */
  const currentScope = (): string => resolveScope(scopeResolver);

  const now = () => Date.now();

  async function loadRun(runId: string): Promise<RunRecord | null> {
    const rows = (await query(`SELECT * FROM task_runs WHERE id = ?`, [runId]))[0] as RowDataPacket[];
    const row = rows[0] as RunRow | undefined;
    return row ? rowToRun(row) : null;
  }

  async function loadSchedule(id: string): Promise<ScheduleRecord | null> {
    const rows = (await query(`SELECT * FROM schedules WHERE id = ?`, [id]))[0] as RowDataPacket[];
    const row = rows[0] as ScheduleRow | undefined;
    return row ? rowToSchedule(row) : null;
  }

  async function loadWebhook(id: string): Promise<WebhookRecord | null> {
    const rows = (await query(`SELECT * FROM webhooks WHERE id = ?`, [id]))[0] as RowDataPacket[];
    const row = rows[0] as WebhookRow | undefined;
    return row ? rowToWebhook(row) : null;
  }

  /** Column map for patch-only UPDATEs (webhooks). */
  // NOTE: no `scope` entry here on purpose — patches must never move a row's scope.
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
  const OUTBOUND_SUB_COLUMNS: Record<string, { col: string; val: (v: unknown) => string | number | null }> = {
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
  const OUTBOUND_DELIVERY_COLUMNS: Record<string, { col: string; val: (v: unknown) => string | number | null }> = {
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
  async function loadOutboundDelivery(id: string): Promise<OutboundDeliveryRecord | null> {
    const [rows] = await query(`SELECT * FROM outbound_deliveries WHERE id = ?`, [id]);
    const row = (rows as OutboundDeliveryRow[])[0];
    return row ? rowToOutboundDelivery(row) : null;
  }
  function buildSets(
    map: Record<string, { col: string; val: (v: unknown) => string | number | null }>,
    patch: Record<string, unknown>,
  ): { sets: string[]; params: Array<string | number | null> } {
    const sets: string[] = [];
    const params: Array<string | number | null> = [];
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'id' || value === undefined) continue;
      const spec = map[key];
      if (!spec) continue;
      sets.push(`${spec.col} = ?`);
      params.push(spec.val(value));
    }
    return { sets, params };
  }
  function dupDedupKey(webhook: { dedupKey?: string | null }): Error {
    return new Error(`duplicate webhook dedupKey: ${webhook.dedupKey ?? ''}`);
  }
  async function insertWebhookRow(w: WebhookRecord): Promise<void> {
    await query(
      `INSERT INTO webhooks
        (id, task_name, provider, provider_config, secret, previous_secret, previous_secret_expires_at, filter_json, template_json, priority, retry_json, dedup_key, paused, disabled, disabled_by, file_managed, created_at, updated_at, scope)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...webhookValues(w), currentScope()],
    );
  }
  async function updateWebhookAll(w: WebhookRecord): Promise<void> {
    const { sets, params } = buildSets(WEBHOOK_COLUMNS, w as unknown as Record<string, unknown>);
    if (sets.length === 0) return;
    params.push(w.id);
    try {
      await query(`UPDATE webhooks SET ${sets.join(', ')} WHERE id = ?`, params);
    } catch (err) {
      if (isDuplicateKey(err)) throw dupDedupKey(w);
      throw err;
    }
  }

  async function loadDelivery(id: string): Promise<DeliveryRecord | null> {
    const rows = (await query(`SELECT * FROM deliveries WHERE id = ?`, [id]))[0] as RowDataPacket[];
    const row = rows[0] as DeliveryRow | undefined;
    return row ? rowToDelivery(row) : null;
  }

  async function upsertScheduleRow(s: ScheduleRecord): Promise<void> {
    await query(
      `INSERT INTO schedules
        (id, task_name, schedule_json, tz, data, external_id, dedup_key, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, on_overlap, retry_count, last_run_id, paused, disabled, disabled_by, file_managed, owner, created_at, updated_at, scope)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        task_name     = VALUES(task_name),
        schedule_json = VALUES(schedule_json),
        tz            = VALUES(tz),
        data          = VALUES(data),
        external_id   = VALUES(external_id),
        dedup_key     = VALUES(dedup_key),
        next_run_at   = VALUES(next_run_at),
        last_run_at   = VALUES(last_run_at),
        locked_at     = VALUES(locked_at),
        fail_count    = VALUES(fail_count),
        priority      = VALUES(priority),
        retry_json    = VALUES(retry_json),
        on_overlap    = VALUES(on_overlap),
        retry_count   = VALUES(retry_count),
        last_run_id   = VALUES(last_run_id),
        paused        = VALUES(paused),
        disabled      = VALUES(disabled),
        disabled_by   = VALUES(disabled_by),
        file_managed  = VALUES(file_managed),
        owner         = VALUES(owner),
        updated_at    = VALUES(updated_at)`,
      [...scheduleValues(s), Date.now(), Date.now(), currentScope()],
    );
  }

  async function updateRunRow(runId: string, merged: RunRecord): Promise<void> {
    await query(
      `UPDATE task_runs SET
        task_name = ?, runner = ?, started_at = ?, finished_at = ?, status = ?, data = ?, result = ?, error = ?,
        progress = ?, log = ?, artifacts = ?, worker_ref = ?, attempt = ?, \`trigger\` = ?, triggered_by = ?, schedule_id = ?, temporary = ?, retry_of = ?
      WHERE id = ?`,
      [...runValues(merged), runId],
    );
  }

  return {
    // --- outbound webhooks (task:6067; brainstorm:303 §23 C2) ---
    async upsertOutboundSubscription(subscription) {
      const values = outboundSubValues(subscription);
      try {
        await query(
          `INSERT INTO outbound_subscriptions
            (id, url, secret, previous_secret, previous_secret_expires_at, types_json, task_names_json, external_ids_json,
             headers_json, allow_private, timeout_ms, paused, disabled, disabled_by, disabled_at, enabled_at,
             last_delivered_at, preset, preset_config_json, file_managed, dedup_key, created_at, updated_at, scope)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [subscription.id, ...values, currentScope()],
        );
        return { created: true };
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
      }
      // existing row: write every non-id field verbatim (scope is INSERT-only ownership)
      await query(
        `UPDATE outbound_subscriptions SET
          url = ?, secret = ?, previous_secret = ?, previous_secret_expires_at = ?, types_json = ?,
          task_names_json = ?, external_ids_json = ?, headers_json = ?, allow_private = ?, timeout_ms = ?,
          paused = ?, disabled = ?, disabled_by = ?, disabled_at = ?, enabled_at = ?, last_delivered_at = ?,
          preset = ?, preset_config_json = ?, file_managed = ?, dedup_key = ?, created_at = ?, updated_at = ?
         WHERE id = ?`,
        [...values, subscription.id],
      );
      return { created: false };
    },

    async getOutboundSubscription(id) {
      const [rows] = await query(`SELECT * FROM outbound_subscriptions WHERE id = ?`, [id]);
      const row = (rows as OutboundSubscriptionRow[])[0];
      return row ? rowToOutboundSubscription(row) : null;
    },

    async listOutboundSubscriptions() {
      const [rows] = await query(`SELECT * FROM outbound_subscriptions ORDER BY id ASC`);
      return (rows as unknown as OutboundSubscriptionRow[]).map(rowToOutboundSubscription);
    },

    async deleteOutboundSubscription(id) {
      const [res] = await query(`DELETE FROM outbound_subscriptions WHERE id = ?`, [id]);
      return (res as ResultSetHeader).affectedRows > 0;
    },

    async updateOutboundSubscription(id, cas) {
      const { sets, params } = buildSets(OUTBOUND_SUB_COLUMNS, cas.patch as unknown as Record<string, unknown>);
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
          where.push('BINARY disabled_by = ?');
          wparams.push(expect.disabledBy);
        }
      }
      if (expect.secret !== undefined) {
        where.push('BINARY secret = ?');
        wparams.push(expect.secret);
      }
      if (sets.length === 0) {
        const [rows] = await query(`SELECT 1 FROM outbound_subscriptions WHERE ${where.join(' AND ')}`, wparams);
        return (rows as unknown[]).length > 0;
      }
      const [res] = await query(
        `UPDATE outbound_subscriptions SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`,
        [...params, ...wparams],
      );
      return (res as ResultSetHeader).affectedRows === 1;
    },

    async rotateOutboundSecret(id, rotation) {
      const [res] = await query(
        `UPDATE outbound_subscriptions
         SET secret = ?, previous_secret = ?, previous_secret_expires_at = ?, updated_at = ?
         WHERE id = ? AND BINARY secret = ?`,
        [
          rotation.newSecret,
          rotation.previousSecret,
          rotation.previousSecretExpiresAt.getTime(),
          rotation.updatedAt.getTime(),
          id,
          rotation.expectSecret,
        ],
      );
      return (res as ResultSetHeader).affectedRows === 1;
    },

    async appendOutboundEvent(event) {
      try {
        await query(
          `INSERT INTO outbound_events
            (id, type, contract_version, occurred_at, task_name, schedule_id, external_id, run_id, payload_json,
             fanout_done, fanout_attempts, created_at, scope)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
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
          ],
        );
        return { created: true };
      } catch (err) {
        if (isDuplicateKey(err)) return { created: false };
        throw err;
      }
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
        const [rows] = await query(`SELECT 1 FROM outbound_events WHERE ${where.join(' AND ')}`, wparams);
        return (rows as unknown[]).length > 0;
      }
      const [res] = await query(
        `UPDATE outbound_events SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`,
        [...params, ...wparams],
      );
      return (res as ResultSetHeader).affectedRows === 1;
    },

    async getOutboundEvent(id) {
      const [rows] = await query(`SELECT * FROM outbound_events WHERE id = ?`, [id]);
      const row = (rows as OutboundEventRow[])[0];
      return row ? rowToOutboundEvent(row) : null;
    },

    async listOutboundEvents(filter = {}) {
      const limit = clampOutboundLimit(filter.limit);
      const where: string[] = [];
      const params: OutboundSqlValue[] = [];
      if (filter.type !== undefined) {
        where.push('BINARY type = ?');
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
      const [rows] = await query(sql, [...params, limit + 1]);
      const all = rows as unknown as OutboundEventRow[];
      const hasMore = all.length > limit;
      const page = hasMore ? all.slice(0, limit) : all;
      const lastRow = page[page.length - 1];
      const result: OutboundEventListResult = {
        items: page.map(rowToOutboundEvent),
        nextCursor:
          hasMore && lastRow
            ? encodeOutboundCursor({ a: new Date(Number(lastRow.occurred_at)).toISOString(), i: lastRow.id })
            : null,
      };
      return result;
    },

    async createOutboundDelivery(delivery) {
      try {
        await query(
          `INSERT INTO outbound_deliveries
            (id, event_id, subscription_id, status, reason, attempts, attempt_log_seq, next_attempt_at, lease_token,
             lease_until, last_status_code, last_error, attempt_log_json, created_at, resubmitted_at, resubmit_count,
             finished_at, scope)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [...outboundDeliveryValues(delivery), currentScope()],
        );
        return { created: true };
      } catch (err) {
        if (isDuplicateKey(err)) return { created: false };
        throw err;
      }
    },

    async getOutboundDelivery(id) {
      return loadOutboundDelivery(id);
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
        where.push('event_id IN (SELECT id FROM outbound_events WHERE BINARY type = ?)');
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
      const [rows] = await query(sql, [...params, limit + 1]);
      const all = rows as unknown as OutboundDeliveryRow[];
      const hasMore = all.length > limit;
      const page = hasMore ? all.slice(0, limit) : all;
      const lastRow = page[page.length - 1];
      const result: OutboundDeliveryListResult = {
        items: page.map(rowToOutboundDelivery),
        nextCursor:
          hasMore && lastRow
            ? encodeOutboundCursor({ c: new Date(Number(lastRow.created_at)).toISOString(), i: lastRow.id })
            : null,
      };
      return result;
    },

    async updateOutboundDelivery(id, cas) {
      const { sets, params } = buildSets(OUTBOUND_DELIVERY_COLUMNS, cas.patch as unknown as Record<string, unknown>);
      const where = ['id = ?'];
      const wparams: OutboundSqlValue[] = [id];
      if (cas.expect.status !== undefined) {
        where.push('status = ?');
        wparams.push(cas.expect.status);
      }
      if (cas.expect.leaseToken !== undefined) {
        if (cas.expect.leaseToken === null) where.push('lease_token IS NULL');
        else {
          where.push('BINARY lease_token = ?');
          wparams.push(cas.expect.leaseToken);
        }
      }
      if (sets.length === 0) {
        const [rows] = await query(`SELECT 1 FROM outbound_deliveries WHERE ${where.join(' AND ')}`, wparams);
        return (rows as unknown[]).length > 0;
      }
      const [res] = await query(
        `UPDATE outbound_deliveries SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`,
        [...params, ...wparams],
      );
      return (res as ResultSetHeader).affectedRows === 1;
    },

    async claimOutboundDeliveries(request) {
      const { now: nowDate, limit, perSubscriptionLimit, leaseToken, leaseMs } = request;
      if (limit <= 0) return [];
      const nowMs = nowDate.getTime();
      const subs = new Map<string, { paused: boolean; disabled: boolean; timeoutMs: number | null }>();
      const [subRows] = await query(`SELECT * FROM outbound_subscriptions`);
      for (const row of subRows as OutboundSubscriptionRow[]) {
        subs.set(row.id, {
          paused: Number(row.paused) === 1,
          disabled: Number(row.disabled) === 1,
          timeoutMs: row.timeout_ms === null ? null : Number(row.timeout_ms),
        });
      }
      const [candidateRaw] = await query(
        `SELECT d.* FROM outbound_deliveries d
         LEFT JOIN outbound_subscriptions s ON s.id = d.subscription_id
         WHERE (s.id IS NULL OR s.paused = 0)
           AND (
             (d.status = 'pending' AND d.next_attempt_at <= ?)
             OR (d.status = 'inflight' AND d.lease_until IS NOT NULL AND d.lease_until < ?)
           )`,
        [nowMs, nowMs],
      );
      const candidates = (candidateRaw as unknown as OutboundDeliveryRow[]).map(rowToOutboundDelivery);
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
      const [countRows] = await query(
        `SELECT subscription_id, COUNT(*) AS c FROM outbound_deliveries WHERE status = 'inflight' GROUP BY subscription_id`,
      );
      for (const row of countRows as Array<{ subscription_id: string; c: number | string }>) {
        inflightBySub.set(row.subscription_id, Number(row.c));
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
          const [res] = await query(
            `UPDATE outbound_deliveries
             SET status = 'inflight', attempts = attempts + 1, attempt_log_seq = ?, attempt_log_json = ?,
                 lease_token = ?, lease_until = ?
             WHERE id = ? AND status = 'inflight' AND lease_until IS NOT NULL AND lease_until < ?
               AND attempt_log_seq = ?`,
            [seq, attemptLogToJson(log), leaseToken, leaseUntilMs, cur.id, nowMs, cur.attemptLogSeq],
          );
          applied = (res as ResultSetHeader).affectedRows === 1;
        } else {
          const [res] = await query(
            `UPDATE outbound_deliveries
             SET status = 'inflight', attempts = attempts + 1, lease_token = ?, lease_until = ?
             WHERE id = ? AND status = 'pending' AND next_attempt_at <= ?`,
            [leaseToken, leaseUntilMs, cur.id, nowMs],
          );
          applied = (res as ResultSetHeader).affectedRows === 1;
        }
        if (!applied) continue; // CAS lost to another claimer
        const row = await loadOutboundDelivery(cur.id);
        if (!row) continue;
        const sub = subs.get(cur.subscriptionId);
        claimed.push({ ...row, resolvedTimeoutMs: sub?.timeoutMs ?? 15000 });
      }
      return claimed;
    },

    async cancelPendingOutboundDeliveries(request) {
      const [res] = await query(
        `UPDATE outbound_deliveries
         SET status = 'cancelled', reason = ?, finished_at = ?, lease_token = NULL, lease_until = NULL
         WHERE subscription_id = ? AND status = 'pending'`,
        [request.reason, request.now.getTime(), request.subscriptionId],
      );
      return (res as ResultSetHeader).affectedRows;
    },

    async outboundStats() {
      let pending = 0;
      let inflight = 0;
      let dead = 0;
      const [countRows] = await query(
        `SELECT status, COUNT(*) AS c FROM outbound_deliveries WHERE status IN ('pending', 'inflight', 'dead') GROUP BY status`,
      );
      for (const row of countRows as Array<{ status: string; c: number | string }>) {
        if (row.status === 'pending') pending = Number(row.c);
        else if (row.status === 'inflight') inflight = Number(row.c);
        else if (row.status === 'dead') dead = Number(row.c);
      }
      const [oldestPendingRows] = await query(
        `SELECT MIN(created_at) AS m FROM outbound_deliveries WHERE status = 'pending'`,
      );
      const [oldestDeadRows] = await query(
        `SELECT MIN(finished_at) AS m FROM outbound_deliveries WHERE status = 'dead' AND finished_at IS NOT NULL`,
      );
      const [subsRows] = await query(`SELECT COUNT(*) AS c FROM outbound_subscriptions`);
      const [deadRows] = await query(
        `SELECT subscription_id, COUNT(*) AS c FROM outbound_deliveries WHERE status = 'dead' GROUP BY subscription_id`,
      );
      const deadBySubscription: Record<string, number> = {};
      for (const row of deadRows as Array<{ subscription_id: string; c: number | string }>) {
        deadBySubscription[row.subscription_id] = Number(row.c);
      }
      const pendingMs = (oldestPendingRows as Array<{ m: number | string | null }>)[0]?.m;
      const deadMs = (oldestDeadRows as Array<{ m: number | string | null }>)[0]?.m;
      const subscriptions = Number((subsRows as Array<{ c: number | string }>)[0]?.c ?? 0);
      const stats: OutboundStats = {
        pending,
        inflight,
        dead,
        oldestPendingAt: pendingMs === null || pendingMs === undefined ? null : new Date(Number(pendingMs)),
        oldestDeadAt: deadMs === null || deadMs === undefined ? null : new Date(Number(deadMs)),
        subscriptions,
        deadBySubscription,
      };
      return stats;
    },

    async pruneOutbound(filter) {
      const [delRes] = await query(
        `DELETE FROM outbound_deliveries
         WHERE status IN ('delivered', 'cancelled', 'discarded')
           AND finished_at IS NOT NULL AND finished_at < ?`,
        [filter.deliveriesBefore.getTime()],
      );
      const [evRes] = await query(
        `DELETE FROM outbound_events
         WHERE created_at < ? AND fanout_done = 1
           AND NOT EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.event_id = outbound_events.id)`,
        [filter.eventsBefore.getTime()],
      );
      const result: PruneOutboundResult = {
        deliveries: (delRes as ResultSetHeader).affectedRows,
        events: (evRes as ResultSetHeader).affectedRows,
      };
      return result;
    },

    // --- tasks ---
    async upsertTask(task) {
      await query(
        `INSERT INTO scheduled_tasks
          (name, runner, schedule_json, tz, config_json, input_schema, label, description, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, on_overlap, retry_count, last_run_id, timeout_ms, paused, disabled, disabled_by, file_managed, origin, meta_json, created_at, updated_at, scope)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          runner        = VALUES(runner),
          schedule_json = VALUES(schedule_json),
          tz            = VALUES(tz),
          config_json   = VALUES(config_json),
          input_schema  = VALUES(input_schema),
          label         = VALUES(label),
          description   = VALUES(description),
          next_run_at   = VALUES(next_run_at),
          last_run_at   = VALUES(last_run_at),
          locked_at     = VALUES(locked_at),
          fail_count    = VALUES(fail_count),
          priority      = VALUES(priority),
          retry_json    = VALUES(retry_json),
          on_overlap    = VALUES(on_overlap),
          retry_count   = VALUES(retry_count),
          last_run_id   = VALUES(last_run_id),
          timeout_ms    = VALUES(timeout_ms),
          paused        = VALUES(paused),
          disabled      = VALUES(disabled),
          disabled_by   = VALUES(disabled_by),
          file_managed  = VALUES(file_managed),
          origin        = VALUES(origin),
          meta_json     = VALUES(meta_json),
          updated_at    = VALUES(updated_at)`,
        [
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
        ],
      );
    },

    async getTask(name) {
      const rows = (await query(`SELECT * FROM scheduled_tasks WHERE name = ?`, [name]))[0] as RowDataPacket[];
      const row = rows[0] as TaskRow | undefined;
      return row ? rowToTask(row) : null;
    },

    async listTasks(filter: TaskListFilter = {}) {
      const rows = (await query(`SELECT * FROM scheduled_tasks ORDER BY name LIMIT ? OFFSET ?`, [
        Math.min(filter.limit ?? 100, 1000),
        filter.offset ?? 0,
      ]))[0] as RowDataPacket[];
      return (rows as unknown as TaskRow[]).map(rowToTask);
    },

    async deleteTask(name) {
      await query(`DELETE FROM scheduled_tasks WHERE name = ?`, [name]);
    },

    // --- schedules ---
    async createSchedule(schedule) {
      // dedupKey is the stable handle for imperative upserts: a create whose
      // dedupKey already exists updates that row (id preserved), never a dup.
      if (schedule.dedupKey !== null && schedule.dedupKey !== undefined) {
        const rows = (await query(`SELECT * FROM schedules WHERE dedup_key = ?`, [schedule.dedupKey]))[0] as RowDataPacket[];
        const existing = rows[0] as ScheduleRow | undefined;
        if (existing && existing.id !== schedule.id) {
          await upsertScheduleRow({ ...schedule, id: existing.id });
          return (await loadSchedule(existing.id))!;
        }
      }
      await upsertScheduleRow(schedule);
      return (await loadSchedule(schedule.id))!;
    },

    async getSchedule(id) {
      return loadSchedule(id);
    },

    async updateSchedule(id, patch) {
      const row = await loadSchedule(id);
      if (!row) return; // idempotent no-op
      const { id: _id, ...rest } = patch; // id is the identity, never patchable
      await upsertScheduleRow({ ...row, ...rest, id });
    },

    async deleteSchedule(id) {
      await query(`DELETE FROM schedules WHERE id = ?`, [id]);
    },

    async listSchedules(filter: ScheduleListFilter = {}) {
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
      const rows = (await query(sql, params))[0] as RowDataPacket[];
      return (rows as unknown as ScheduleRow[]).map(rowToSchedule);
    },

    // --- schedule tick loop ---
    async listDueSchedules(nowDate) {
      const rows = (await query(
        `SELECT * FROM schedules
         WHERE next_run_at IS NOT NULL AND next_run_at <= ?
           AND locked_at IS NULL AND paused = 0 AND disabled = 0
           AND NOT EXISTS (
             SELECT 1 FROM schedules s2 WHERE s2.task_name = schedules.task_name AND s2.locked_at IS NOT NULL
           )
         ORDER BY priority DESC, next_run_at ASC`,
        [nowDate.getTime()],
      ))[0] as RowDataPacket[];
      return (rows as unknown as ScheduleRow[]).map(rowToSchedule);
    },

    async claimSchedule(id, at) {
      const res = (await query(
        `UPDATE schedules SET locked_at = ?, updated_at = ?
         WHERE id = ? AND locked_at IS NULL AND paused = 0 AND disabled = 0
           AND NOT EXISTS (
             SELECT 1 FROM (SELECT task_name, locked_at FROM schedules) s2
             WHERE s2.task_name = schedules.task_name AND s2.locked_at IS NOT NULL
           )`,
        [at.getTime(), now(), id],
      ))[0] as ResultSetHeader;
      return res.affectedRows === 1;
    },

    async completeSchedule(id, result) {
      await query(
        `UPDATE schedules
         SET next_run_at = ?, last_run_at = ?, locked_at = NULL,
             fail_count = fail_count + ?, retry_count = ?, last_run_id = ?, updated_at = ?
         WHERE id = ?`,
        [epoch(result.nextRunAt), result.lastRunAt.getTime(), result.failed ? 1 : 0, result.retryCount ?? 0, result.lastRunId ?? null, now(), id],
      );
    },

    async reapZombieScheduleLocks(olderThan) {
      const res = (await query(
        `UPDATE schedules
         SET locked_at = NULL, fail_count = fail_count + 1, updated_at = ?
         WHERE locked_at IS NOT NULL AND locked_at < ?`,
        [now(), olderThan.getTime()],
      ))[0] as ResultSetHeader;
      return res.affectedRows;
    },

    async refreshScheduleLock(id, at) {
      const [res] = await query(
        `UPDATE schedules SET locked_at = ?, updated_at = ?
         WHERE id = ? AND locked_at IS NOT NULL`,
        [at.getTime(), now(), id],
      );
      // affectedRows (not changedRows): a same-millisecond refresh is still a
      // successful extension, and `changedRows` would call it a lost lock.
      return (res as { affectedRows?: number }).affectedRows! > 0;
    },

    async clearScheduleLocks() {
      const res = (await query(
        `UPDATE schedules SET locked_at = NULL, updated_at = ?
         WHERE locked_at IS NOT NULL`,
        [now()],
      ))[0] as ResultSetHeader;
      return res.affectedRows;
    },

    // --- tick loop ---
    async listDueTasks(nowDate) {
      const rows = (await query(
        `SELECT * FROM scheduled_tasks
         WHERE next_run_at IS NOT NULL AND next_run_at <= ?
           AND locked_at IS NULL AND paused = 0 AND disabled = 0
         ORDER BY priority DESC, next_run_at ASC`,
        [nowDate.getTime()],
      ))[0] as RowDataPacket[];
      return (rows as unknown as TaskRow[]).map(rowToTask);
    },

    async claimTask(name, at) {
      const res = (await query(
        `UPDATE scheduled_tasks SET locked_at = ?, updated_at = ?
         WHERE name = ? AND locked_at IS NULL AND paused = 0 AND disabled = 0`,
        [at.getTime(), now(), name],
      ))[0] as ResultSetHeader;
      return res.affectedRows === 1;
    },

    async completeTask(name, result) {
      await query(
        `UPDATE scheduled_tasks
         SET next_run_at = ?, last_run_at = ?, locked_at = NULL,
             fail_count = fail_count + ?, retry_count = ?, last_run_id = ?, updated_at = ?
         WHERE name = ?`,
        [epoch(result.nextRunAt), result.lastRunAt.getTime(), result.failed ? 1 : 0, result.retryCount ?? 0, result.lastRunId ?? null, now(), name],
      );
    },

    async reapZombieLocks(olderThan) {
      const res = (await query(
        `UPDATE scheduled_tasks
         SET locked_at = NULL, fail_count = fail_count + 1, updated_at = ?
         WHERE locked_at IS NOT NULL AND locked_at < ?`,
        [now(), olderThan.getTime()],
      ))[0] as ResultSetHeader;
      return res.affectedRows;
    },

    async refreshLock(name, at) {
      await query(
        `UPDATE scheduled_tasks SET locked_at = ?, updated_at = ?
         WHERE name = ? AND locked_at IS NOT NULL`,
        [at.getTime(), now(), name],
      );
    },

    async clearLocks() {
      const res = (await query(
        `UPDATE scheduled_tasks SET locked_at = NULL, updated_at = ?
         WHERE locked_at IS NOT NULL`,
        [now()],
      ))[0] as ResultSetHeader;
      return res.affectedRows;
    },

    // --- run history ---
    async createRun(run) {
      await query(
        `INSERT INTO task_runs
          (id, task_name, runner, started_at, finished_at, status, data, result, error, progress, log, artifacts, worker_ref, attempt, \`trigger\`, triggered_by, schedule_id, temporary, retry_of, scope)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [run.id, ...runValues(run), currentScope()],
      );
    },

    async getRun(runId) {
      return loadRun(runId);
    },

    async deleteRun(runId) {
      await query(`DELETE FROM task_runs WHERE id = ?`, [runId]);
    },

    async pruneRuns({ olderThan, temporary }) {
      const res = (await query(
        `DELETE FROM task_runs
         WHERE finished_at IS NOT NULL AND finished_at < ?
           AND temporary = ? AND status IN ('succeeded', 'failed', 'cancelled')`,
        [olderThan.getTime(), temporary ? 1 : 0],
      ))[0] as ResultSetHeader;
      return res.affectedRows;
    },

    async listRuns(filter: RunFilter = {}) {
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
      // Start-time window, both bounds inclusive (epoch ms) — served by idx_runs_started.
      if (filter.since !== undefined) {
        where.push('started_at >= ?');
        params.push(filter.since.getTime());
      }
      if (filter.until !== undefined) {
        where.push('started_at <= ?');
        params.push(filter.until.getTime());
      }
      const sql =
        `SELECT * FROM task_runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY started_at DESC LIMIT ? OFFSET ?`;
      params.push(Math.min(filter.limit ?? 100, 1000), filter.offset ?? 0);
      const rows = (await query(sql, params))[0] as RowDataPacket[];
      return (rows as unknown as RunRow[]).map(rowToRun);
    },

    async countRuns(filter: RunFilter = {}) {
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
      if (filter.since !== undefined) {
        where.push('started_at >= ?');
        params.push(filter.since.getTime());
      }
      if (filter.until !== undefined) {
        where.push('started_at <= ?');
        params.push(filter.until.getTime());
      }
      const sql = `SELECT COUNT(*) AS c FROM task_runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
      const rows = (await query(sql, params))[0] as Array<{ c?: number | string }>;
      return Number(rows[0]?.c ?? 0);
    },

    async updateRun(runId, patch: RunUpdate) {
      const row = await loadRun(runId);
      if (!row) return; // unknown run — idempotent no-op, same as finishRun
      await updateRunRow(runId, { ...row, ...patch });
    },

    async finishRun(runId, finish: RunFinish) {
      const row = await loadRun(runId);
      if (!row) return;
      const { status, ...rest } = finish;
      await updateRunRow(runId, { ...row, ...rest, status, finishedAt: new Date() });
    },

    // --- incoming webhooks ---
    async createWebhook(webhook) {
      // Insert, then classify a unique violation by what actually exists: same id
      // → upsert by id (K16); dedupKey held by another id → duplicate error. The
      // DB constraint is the arbiter, so concurrent creates cannot silently merge.
      try {
        await insertWebhookRow(webhook);
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
        // Classify by the constraint the driver names: PRIMARY means same-id
        // upsert (K16); the named dedupKey unique means a real duplicate.
        const msg = String((err as { message?: string } | null)?.message ?? '');
        if (/PRIMARY/i.test(msg)) {
          await updateWebhookAll(webhook);
          return;
        }
        if (/uq_webhooks_dedup_key|dedup_key/i.test(msg)) throw dupDedupKey(webhook);
        // Unknown driver wording: fall back to what exists now.
        const existing = await loadWebhook(webhook.id);
        if (!existing) throw dupDedupKey(webhook);
        await updateWebhookAll(webhook);
      }
    },

    async getWebhook(id) {
      return loadWebhook(id);
    },

    async updateWebhook(id, patch) {
      const { sets, params } = buildSets(WEBHOOK_COLUMNS, patch as Record<string, unknown>);
      if (sets.length === 0) return;
      params.push(id);
      try {
        await query(`UPDATE webhooks SET ${sets.join(', ')} WHERE id = ?`, params);
      } catch (err) {
        if (isDuplicateKey(err)) throw dupDedupKey(patch);
        throw err;
      }
    },

    async deleteWebhook(id) {
      await query(`DELETE FROM webhooks WHERE id = ?`, [id]);
    },

    async listWebhooks(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const offset = filter.offset ?? 0;
      const [rows] = await query(`SELECT * FROM webhooks ORDER BY id LIMIT ? OFFSET ?`, [limit, offset]);
      return (rows as unknown as WebhookRow[]).map(rowToWebhook);
    },

    // --- webhook deliveries ---
    async recordDelivery(delivery) {
      try {
        await query(
          `INSERT INTO deliveries
            (id, webhook_id, delivery_id, received_at, status, reason, reason_code, payload_digest, payload_size, payload, schedule_id, data, scope)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [delivery.id, ...deliveryValues(delivery), currentScope()],
        );
        return { created: true };
      } catch (err) {
        if (isDuplicateKey(err)) return { created: false };
        throw err;
      }
    },

    async getDeliveryByKey(webhookId, deliveryId) {
      const [rows] = await query(`SELECT * FROM deliveries WHERE webhook_id = ? AND delivery_id = ?`, [
        webhookId,
        deliveryId,
      ]);
      const row = (rows as DeliveryRow[])[0];
      return row ? rowToDelivery(row) : null;
    },

    async getDelivery(id) {
      const [rows] = await query(`SELECT * FROM deliveries WHERE id = ?`, [id]);
      const row = (rows as DeliveryRow[])[0];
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
      const [rows] = await query(sql, params);
      return (rows as unknown as DeliveryRow[]).map(rowToDelivery);
    },

    async updateDelivery(id, cas) {
      const { sets, params } = buildSets(DELIVERY_COLUMNS, cas.patch as Record<string, unknown>);
      if (sets.length === 0) {
        const [rows] = await query(`SELECT 1 FROM deliveries WHERE id = ? AND status = ?`, [id, cas.expect]);
        return (rows as unknown[]).length > 0;
      }
      params.push(id, cas.expect);
      const [res] = await query(
        `UPDATE deliveries SET ${sets.join(', ')} WHERE id = ? AND status = ?`,
        params,
      );
      return (res as ResultSetHeader).affectedRows === 1;
    },

    async pruneDeliveries({ olderThan }) {
      const [res] = await query(
        `DELETE FROM deliveries
         WHERE status IN ('dispatched', 'filtered', 'rejected', 'skipped', 'failed')
           AND received_at < ?
           AND (schedule_id IS NULL OR NOT EXISTS (SELECT 1 FROM schedules s WHERE s.id = deliveries.schedule_id))`,
        [olderThan.getTime()],
      );
      return (res as ResultSetHeader).affectedRows;
    },

    // --- derived webhook slots ---
    async createDerivedSlot(schedule) {
      try {
        await query(
          `INSERT INTO schedules
            (id, task_name, schedule_json, tz, data, external_id, dedup_key, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, on_overlap, retry_count, last_run_id, paused, disabled, disabled_by, file_managed, owner, created_at, updated_at, scope)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [...scheduleValues(schedule), Date.now(), Date.now(), currentScope()],
        );
        return { created: true };
      } catch (err) {
        if (isDuplicateKey(err)) return { created: false };
        throw err;
      }
    },

    async pruneDerivedSlots() {
      const [res] = await query(
        `DELETE FROM schedules
         WHERE LEFT(id, 3) = 'wh:' AND locked_at IS NULL
           AND NOT (
             EXISTS (SELECT 1 FROM deliveries d WHERE d.schedule_id = schedules.id AND d.status = 'scheduled')
             AND EXISTS (SELECT 1 FROM webhooks w WHERE w.id = SUBSTRING_INDEX(SUBSTRING(schedules.id, 4), ':', 1))
           )`,
      );
      return (res as ResultSetHeader).affectedRows;
    },

    // --- users (access, requirements:210) ---
    async createUser(user) {
      await query(
        `INSERT INTO users (id, scope, login, password_hash, role, created_at, disabled_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          user.id,
          currentScope(),
          user.login,
          user.passwordHash,
          user.role,
          user.createdAt.getTime(),
          epoch(user.disabledAt),
          epoch(user.lastLoginAt),
        ],
      );
    },

    async getUserById(id) {
      const [rows] = await query(`SELECT * FROM users WHERE id = ?`, [id]);
      const row = (rows as UserRow[])[0];
      return row ? rowToUser(row) : null;
    },

    async getUserByLogin(login) {
      const [rows] = await query(`SELECT * FROM users WHERE login = ?`, [login]);
      const row = (rows as UserRow[])[0];
      return row ? rowToUser(row) : null;
    },

    async listUsers(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const offset = filter.offset ?? 0;
      const [rows] = await query(`SELECT * FROM users ORDER BY id LIMIT ? OFFSET ?`, [limit, offset]);
      return (rows as unknown as UserRow[]).map(rowToUser);
    },

    async updateUser(user) {
      await query(
        `UPDATE users SET password_hash = ?, role = ?, disabled_at = ?, last_login_at = ? WHERE id = ?`,
        [user.passwordHash, user.role, epoch(user.disabledAt), epoch(user.lastLoginAt), user.id],
      );
    },

    // --- API keys (access, requirements:211; trigger tokens = scope=trigger) ---
    async createApiKey(key) {
      assertApiKeyInvariant(key);
      await query(
        `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by, created_at, expires_at, revoked_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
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
        ],
      );
    },

    async getApiKeyByHash(keyHash) {
      const [rows] = await query(
        `SELECT k.*, CASE WHEN k.subject_user_id IS NULL THEN 0 ELSE COALESCE((SELECT CASE WHEN u.disabled_at IS NOT NULL THEN 1 ELSE 0 END FROM users u WHERE u.id = k.subject_user_id), 0) END AS subject_disabled
         FROM api_keys k WHERE k.key_hash = ?`,
        [keyHash],
      );
      const row = (rows as ApiKeyRow[])[0];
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
      const [rows] = await query(
        `SELECT * FROM api_keys${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id LIMIT ? OFFSET ?`,
        [...params, limit, filter.offset ?? 0],
      );
      return (rows as unknown as ApiKeyRow[]).map(rowToApiKey);
    },

    async revokeApiKey(id, revokedAt = new Date()) {
      await query(`UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
    },

    async touchApiKey(id, at) {
      await query(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`, [at.getTime(), id]);
    },

    // --- sessions (access, requirements:210) ---
    async createSession(session) {
      await query(
        `INSERT INTO sessions (id, scope, user_id, token_hash, created_at, last_seen_at, expires_at, revoked_at, ip, user_agent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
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
        ],
      );
    },

    async getSessionByHash(tokenHash) {
      const [rows] = await query(
        `SELECT s.*, u.login AS u_login, u.role AS u_role, u.disabled_at AS u_disabled_at
         FROM sessions s LEFT JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
        [tokenHash],
      );
      const row = (rows as SessionRow[])[0];
      if (!row || row.u_login === null || row.u_login === undefined) return null;
      return {
        session: rowToSession(row),
        login: row.u_login,
        role: row.u_role as UserRole,
        subjectDisabledAt: row.u_disabled_at !== null && row.u_disabled_at !== undefined,
      };
    },

    async touchSession(id, at) {
      await query(`UPDATE sessions SET last_seen_at = ? WHERE id = ?`, [at.getTime(), id]);
    },

    async listSessions(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.userId !== undefined) {
        where.push('user_id = ?');
        params.push(filter.userId);
      }
      const [rows] = await query(
        `SELECT * FROM sessions${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id LIMIT ? OFFSET ?`,
        [...params, limit, filter.offset ?? 0],
      );
      return (rows as unknown as SessionRow[]).map(rowToSession);
    },

    async revokeSession(id, revokedAt = new Date()) {
      await query(`UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
    },

    async revokeUserSessions(userId, revokedAt = new Date()) {
      const [res] = await query(
        `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
        [revokedAt.getTime(), userId],
      );
      return Number((res as ResultSetHeader).affectedRows);
    },

    // --- trigger tokens (legacy aliases over api_keys scope=trigger; dual-write to trigger_tokens) ---
    async createTriggerToken(token) {
      assertApiKeyInvariant({ scope: 'trigger', taskName: token.taskName });
      try {
        await query(
          `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by, created_at, expires_at, revoked_at, last_used_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            token.id,
            currentScope(),
            token.label,
            token.tokenHash,
            null,
            'trigger',
            token.taskName,
            null,
            null,
            token.createdAt.getTime(),
            epoch(token.expiresAt),
            epoch(token.revokedAt),
            epoch(token.lastUsedAt),
          ],
        );
      } catch (err) {
        // partial-failure retry (task:5827): the api_keys step may already have
        // landed for this exact token — continue to the trigger_tokens step.
        if (!isDuplicateKey(err)) throw err;
        const [rows] = await query(`SELECT id, key_scope, task_name FROM api_keys WHERE key_hash = ?`, [
          token.tokenHash,
        ]);
        const existing = (rows as Array<{ id: string; key_scope: string; task_name: string | null }>)[0];
        // the retry must be for the SAME trigger token — a divergent taskName is
        // a real conflict, not a partial-failure retry
        if (
          !existing ||
          existing.id !== token.id ||
          existing.key_scope !== 'trigger' ||
          existing.task_name !== token.taskName
        ) {
          throw err;
        }
      }
      // upsert on id — an update never overwrites the stored token_hash;
      // a stale mirror hash is preserved (api_keys is the source of truth)
      await query(
        `INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at, expires_at, revoked_at, last_used_at, scope)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           task_name = VALUES(task_name),
           label = VALUES(label),
           expires_at = VALUES(expires_at),
           revoked_at = VALUES(revoked_at),
           last_used_at = VALUES(last_used_at)`,
        [
          token.id,
          token.taskName,
          token.label,
          token.tokenHash,
          token.createdAt.getTime(),
          epoch(token.expiresAt),
          epoch(token.revokedAt),
          epoch(token.lastUsedAt),
          currentScope(),
        ],
      );
    },

    async getTriggerTokenByHash(tokenHash) {
      const [keyRows] = await query(
        `SELECT * FROM api_keys WHERE key_hash = ? AND key_scope = 'trigger'`,
        [tokenHash],
      );
      const keyRow = (keyRows as ApiKeyRow[])[0];
      if (keyRow) return apiKeyToTriggerToken(rowToApiKey(keyRow));
      const [rows] = await query(`SELECT * FROM trigger_tokens WHERE token_hash = ?`, [tokenHash]);
      const row = (rows as TriggerTokenRow[])[0];
      return row ? rowToTriggerToken(row) : null;
    },

    async listTriggerTokens(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const offset = filter.offset ?? 0;
      const [keyRows] = await query(`SELECT * FROM api_keys WHERE key_scope = 'trigger' ORDER BY id`);
      const keys = (keyRows as ApiKeyRow[]).map((r) => apiKeyToTriggerToken(rowToApiKey(r)));
      const known = new Set(keys.map((k) => k.id));
      const [legacyRows] = await query(`SELECT * FROM trigger_tokens ORDER BY id`);
      const legacy = (legacyRows as unknown as TriggerTokenRow[]).map(rowToTriggerToken).filter((t) => !known.has(t.id));
      const all = [...keys, ...legacy].sort((a, b) => a.id.localeCompare(b.id));
      return all.slice(offset, offset + limit);
    },

    async revokeTriggerToken(id, revokedAt = new Date()) {
      await query(`UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
      await query(`UPDATE trigger_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
    },

    async touchTriggerToken(id, at) {
      await query(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`, [at.getTime(), id]);
      await query(`UPDATE trigger_tokens SET last_used_at = ? WHERE id = ?`, [at.getTime(), id]);
    },

    // --- runtime policy (task:5785) ---
    async getPolicy(id) {
      const [rows] = await query(`SELECT id, data, updated_at FROM policy WHERE id = ?`, [id]);
      const row = (rows as Array<{ id: string; data: string; updated_at: number }>)[0];
      if (!row) return null;
      return { id: row.id, data: json(row.data), updatedAt: new Date(Number(row.updated_at)) };
    },

    async putPolicy(policy) {
      await query(
        `INSERT INTO policy (id, data, updated_at, scope) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE data = VALUES(data), updated_at = VALUES(updated_at)`,
        [policy.id, JSON.stringify(policy.data ?? null), Date.now(), currentScope()],
      );
    },

    // --- secret store (task:5786) ---
    async putSecret(secret) {
      await query(
        `INSERT INTO secrets (name, scope, ciphertext, key_version, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE ciphertext = VALUES(ciphertext), key_version = VALUES(key_version),
           updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
        [
          secret.name,
          currentScope(),
          secret.ciphertext,
          secret.keyVersion,
          secret.updatedBy,
          secret.createdAt.getTime(),
          secret.updatedAt.getTime(),
        ],
      );
    },

    async getSecret(name) {
      const [rows] = await query(
        `SELECT name, ciphertext, key_version, updated_by, created_at, updated_at FROM secrets WHERE name = ?`,
        [name],
      );
      const row = (rows as Array<{
        name: string;
        ciphertext: string;
        key_version: number;
        updated_by: string | null;
        created_at: number;
        updated_at: number;
      }>)[0];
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
      const [rows] = await query(
        `SELECT name, ciphertext, key_version, updated_by, created_at, updated_at FROM secrets ORDER BY name`,
      );
      return (
        rows as Array<{
          name: string;
          ciphertext: string;
          key_version: number;
          updated_by: string | null;
          created_at: number;
          updated_at: number;
        }>
      ).map((row) => ({
        name: row.name,
        ciphertext: row.ciphertext,
        keyVersion: Number(row.key_version),
        updatedBy: row.updated_by,
        createdAt: new Date(Number(row.created_at)),
        updatedAt: new Date(Number(row.updated_at)),
      }));
    },

    async deleteSecret(name) {
      await query(`DELETE FROM secrets WHERE name = ?`, [name]);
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
      await query(
        `INSERT INTO source_audit (id, scope, at, actor, action, source_id, task_name, digest_from, digest_to, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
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
        ],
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
      const [rows] = await query(
        `SELECT id, at, actor, action, source_id, task_name, digest_from, digest_to, detail FROM source_audit${
          where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
        } ORDER BY at DESC, id DESC LIMIT ?`,
        [...params, limit],
      );
      return (rows as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id),
        at: new Date(Number(r.at)),
        actor: (r.actor as string | null) ?? null,
        action: String(r.action),
        sourceId: (r.source_id as string | null) ?? null,
        taskName: (r.task_name as string | null) ?? null,
        digestFrom: (r.digest_from as string | null) ?? null,
        digestTo: (r.digest_to as string | null) ?? null,
        detail: (r.detail as string | null) ?? null,
      }));
    },

    async pruneAudit(before) {
      const [res] = await query(`DELETE FROM source_audit WHERE at < ?`, [before.getTime()]);
      return Number((res as ResultSetHeader).affectedRows);
    },

    // --- sources (task:5788) ---
    async putSource(source) {
      await query(
        `INSERT INTO sources (id, scope, type, state, last_error, data, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE type = VALUES(type), state = VALUES(state),
           last_error = VALUES(last_error), data = VALUES(data), updated_at = VALUES(updated_at)`,
        [
          source.id,
          currentScope(),
          source.type,
          source.state,
          source.lastError,
          JSON.stringify(source.data ?? {}),
          source.createdAt.getTime(),
          source.updatedAt.getTime(),
        ],
      );
    },

    async getSource(id) {
      const [rows] = await query(
        `SELECT id, type, state, last_error, data, created_at, updated_at FROM sources WHERE id = ?`,
        [id],
      );
      const row = (rows as Array<Record<string, unknown>>)[0];
      return row ? rowToSource(row) : null;
    },

    async listSources() {
      const [rows] = await query(
        `SELECT id, type, state, last_error, data, created_at, updated_at FROM sources ORDER BY id`,
      );
      return (rows as Array<Record<string, unknown>>).map(rowToSource);
    },

    async deleteSource(id) {
      await query(`DELETE FROM sources WHERE id = ?`, [id]);
    },

    // --- source push tokens (task:5791) ---
    async putSourceToken(token) {
      await query(
        `INSERT INTO source_tokens (id, scope, source_id, label, token_hash, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE label = VALUES(label), revoked_at = VALUES(revoked_at)`,
        [
          token.id,
          currentScope(),
          token.sourceId,
          token.label,
          token.tokenHash,
          token.createdAt.getTime(),
          token.revokedAt === null ? null : token.revokedAt.getTime(),
        ],
      );
    },

    async getSourceTokenByHash(tokenHash) {
      const [rows] = await query(`SELECT * FROM source_tokens WHERE token_hash = ?`, [tokenHash]);
      const row = (rows as Array<Record<string, unknown>>)[0];
      return row ? rowToSourceToken(row) : null;
    },

    async listSourceTokens(sourceId) {
      const [rows] =
        sourceId === undefined
          ? await query(`SELECT * FROM source_tokens ORDER BY id`)
          : await query(`SELECT * FROM source_tokens WHERE source_id = ? ORDER BY id`, [sourceId]);
      return (rows as Array<Record<string, unknown>>).map(rowToSourceToken);
    },

    async revokeSourceToken(id, revokedAt = new Date()) {
      await query(`UPDATE source_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
    },

    // --- source task drift ---
    async putSourceTaskDrift(record) {
      await query(
        `INSERT INTO source_task_drift (source_id, task_name, digest, scope, rejected_at, rejected_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE rejected_at = VALUES(rejected_at), rejected_by = VALUES(rejected_by)`,
        [
          record.sourceId,
          record.taskName,
          record.digest,
          currentScope(),
          record.rejectedAt.getTime(),
          record.rejectedBy,
        ],
      );
    },

    async listSourceTaskDrift(sourceId) {
      const sql =
        sourceId === undefined
          ? `SELECT source_id, task_name, digest, rejected_at, rejected_by FROM source_task_drift ORDER BY source_id, task_name, digest`
          : `SELECT source_id, task_name, digest, rejected_at, rejected_by FROM source_task_drift WHERE source_id = ? ORDER BY task_name, digest`;
      const [rows] = await query(sql, sourceId === undefined ? [] : [sourceId]);
      return (rows as Array<Record<string, unknown>>).map((r) => ({
        sourceId: String(r.source_id),
        taskName: String(r.task_name),
        digest: String(r.digest),
        rejectedBy: (r.rejected_by as string | null) ?? null,
        rejectedAt: new Date(Number(r.rejected_at)),
      }));
    },

    async deleteSourceTaskDrift(sourceId, taskName, digest) {
      await query(`DELETE FROM source_task_drift WHERE source_id = ? AND task_name = ? AND digest = ?`, [
        sourceId,
        taskName,
        digest,
      ]);
    },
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

function rowToSource(row: Record<string, unknown>): SourceRecord {
  return {
    id: String(row.id),
    type: String(row.type) as SourceRecord['type'],
    state: String(row.state) as SourceRecord['state'],
    lastError: (row.last_error as string | null) ?? null,
    data: (json(row.data as string) as Record<string, unknown>) ?? {},
    createdAt: new Date(Number(row.created_at)),
    updatedAt: new Date(Number(row.updated_at)),
  };
}
