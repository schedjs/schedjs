import pg from 'pg';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { assertApiKeyInvariant, createTableNameRewriter, defaultScopeResolver, resolveScope } from '@schedjs/core';
import type {
  ScopeResolver,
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
  OutboundDeliveryListResult,
  OutboundDeliveryRecord,
  OutboundEventListResult,
  OutboundEventRecord,
  OutboundPreset,
  OutboundStats,
  OutboundSubscriptionRecord,
  PruneOutboundResult,
} from '@schedjs/core';

/** DB name from a postgres URI path (`postgres://u:p@host:5432/mydb` → `mydb`). */
export function dbNameFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    return path || 'default';
  } catch {
    return 'default';
  }
}

/**
 * CLI-ready surface — the daemon's `--storage postgres` path and the BYO parity
 * contract (same `createStorage(env)` as any custom module). Reads `PG_URL`,
 * creates the pg pool, returns the adapter. The daemon never imports the pg
 * driver — it only calls this function.
 */
export async function createStorage(env: NodeJS.ProcessEnv = process.env): Promise<Storage> {
  const url = env.PG_URL;
  if (!url) throw new Error('PG_URL is not set — export PG_URL=<connstring>');
  return createPostgresStorage(new pg.Pool({ connectionString: url }));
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
  next_run_at: string | null;
  last_run_at: string | null;
  locked_at: string | null;
  fail_count: number;
  priority: number;
  retry_json: string | null;
  on_overlap: string | null;
  retry_count: number;
  last_run_id: string | null;
  timeout_ms: number | null;
  paused: boolean;
  disabled: boolean;
  disabled_by: string | null;
  file_managed: boolean;
  origin?: string | null;
  meta_json?: string | null;
  created_at: string;
  updated_at: string;
}

interface ScheduleRow {
  id: string;
  task_name: string;
  schedule_json: string;
  tz: string;
  data: string | null;
  external_id: string | null;
  dedup_key: string | null;
  next_run_at: string | null;
  last_run_at: string | null;
  locked_at: string | null;
  fail_count: number;
  priority: number;
  retry_json: string | null;
  on_overlap: string | null;
  retry_count: number;
  last_run_id: string | null;
  paused: boolean;
  disabled: boolean;
  disabled_by: string | null;
  file_managed: boolean;
  owner?: string | null;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  task_name: string;
  runner: string;
  started_at: string;
  finished_at: string | null;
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
  temporary: boolean;
  retry_of: string | null;
}

interface WebhookRow {
  id: string;
  task_name: string;
  provider: string;
  provider_config: string | null;
  secret: string;
  previous_secret: string | null;
  previous_secret_expires_at: string | null;
  filter_json: string | null;
  template_json: string | null;
  priority: number;
  retry_json: string | null;
  dedup_key: string | null;
  paused: boolean;
  disabled: boolean;
  disabled_by: string | null;
  file_managed: boolean;
  created_at: string;
  updated_at: string;
}

interface DeliveryRow {
  id: string;
  webhook_id: string;
  delivery_id: string;
  received_at: string;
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
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

interface UserRow {
  id: string;
  login: string;
  password_hash: string;
  role: string;
  created_at: string | number;
  disabled_at: string | null;
  last_login_at: string | null;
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
  created_at: string | number;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  subject_disabled?: boolean | number | null;
}

interface SessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  created_at: string | number;
  last_seen_at: string | number;
  expires_at: string | number;
  revoked_at: string | null;
  ip: string | null;
  user_agent: string | null;
  u_login?: string | null;
  u_role?: string | null;
  u_disabled_at?: string | null;
}

function rowToUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    login: row.login,
    passwordHash: row.password_hash,
    role: row.role as UserRole,
    createdAt: new Date(Number(row.created_at)),
    disabledAt: date(num(row.disabled_at)),
    lastLoginAt: date(num(row.last_login_at)),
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
    expiresAt: date(num(row.expires_at)),
    revokedAt: date(num(row.revoked_at)),
    lastUsedAt: date(num(row.last_used_at)),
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
    revokedAt: date(num(row.revoked_at)),
    ip: row.ip,
    userAgent: row.user_agent,
  };
}

const epoch = (d: Date | null): number | null => (d ? d.getTime() : null);
/**
 * Postgres returns BIGINT (int8) columns as strings — convert explicitly
 * instead of mutating the global pg type parser (the host app may rely on
 * string bigints elsewhere).
 */
const num = (v: string | number | null): number | null => (v === null || v === undefined ? null : Number(v));
const date = (n: number | null): Date | null => (n === null ? null : new Date(n));
const json = (s: string | null): unknown => {
  if (s === null || s === undefined) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null; // corrupt row (foreign writer) — degrade, never crash the tick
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
    nextRunAt: date(num(row.next_run_at)),
    lastRunAt: date(num(row.last_run_at)),
    lockedAt: date(num(row.locked_at)),
    failCount: row.fail_count,
    priority: row.priority,
    retry: row.retry_json === null ? null : (json(row.retry_json) as RetryPolicy),
    onOverlap: (row.on_overlap as OverlapPolicy | null) ?? 'skip',
    retryCount: row.retry_count,
    lastRunId: row.last_run_id,
    timeoutMs: row.timeout_ms,
    paused: row.paused,
    disabled: row.disabled,
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    fileManaged: row.file_managed,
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
    nextRunAt: date(num(row.next_run_at)),
    lastRunAt: date(num(row.last_run_at)),
    lockedAt: date(num(row.locked_at)),
    failCount: row.fail_count,
    priority: row.priority,
    retry: row.retry_json === null ? null : (json(row.retry_json) as RetryPolicy),
    onOverlap: (row.on_overlap as OverlapPolicy | null) ?? null,
    retryCount: row.retry_count,
    lastRunId: row.last_run_id,
    paused: row.paused,
    disabled: row.disabled,
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    fileManaged: row.file_managed,
    ...(row.owner ? { owner: row.owner as NonNullable<ScheduleRecord['owner']> } : {}),
  };
}

function rowToRun(row: RunRow): RunRecord {
  return {
    id: row.id,
    taskName: row.task_name,
    runner: row.runner,
    startedAt: new Date(Number(row.started_at)),
    finishedAt: date(num(row.finished_at)),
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
    temporary: row.temporary,
    retryOf: row.retry_of,
  };
}

/** Non-id run column values in UPDATE binding order (18). */
function runValues(r: RunRecord): Array<string | number | null | boolean> {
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
    r.temporary,
    r.retryOf,
  ];
}

/** Schedule column values in upsert binding order — 19: id + 18 non-id. */
function scheduleValues(s: ScheduleRecord): Array<string | number | null | boolean> {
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
    s.paused,
    s.disabled,
    s.disabledBy ?? null,
    s.fileManaged === false ? false : true,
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
    previousSecretExpiresAt: date(num(row.previous_secret_expires_at)),
    filter: json(row.filter_json),
    template: json(row.template_json),
    priority: row.priority,
    retry: row.retry_json === null ? null : (json(row.retry_json) as RetryPolicy),
    dedupKey: row.dedup_key,
    paused: row.paused,
    disabled: row.disabled,
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    fileManaged: row.file_managed,
    createdAt: new Date(Number(row.created_at)),
    updatedAt: new Date(Number(row.updated_at)),
  };
}

function rowToDelivery(row: DeliveryRow): DeliveryRecord {
  return {
    id: row.id,
    webhookId: row.webhook_id,
    deliveryId: row.delivery_id,
    receivedAt: new Date(Number(row.received_at)),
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
    createdAt: new Date(Number(row.created_at)),
    expiresAt: date(num(row.expires_at)),
    revokedAt: date(num(row.revoked_at)),
    lastUsedAt: date(num(row.last_used_at)),
  };
}

interface OutboundSubscriptionRow {
  id: string;
  url: string;
  secret: string;
  previous_secret: string | null;
  previous_secret_expires_at: string | number | null;
  types_json: string;
  task_names_json: string | null;
  external_ids_json: string | null;
  headers_json: string | null;
  allow_private: boolean;
  timeout_ms: string | number | null;
  paused: boolean;
  disabled: boolean;
  disabled_by: string | null;
  disabled_at: string | number | null;
  enabled_at: string | number | null;
  last_delivered_at: string | number | null;
  preset: string | null;
  preset_config_json: string | null;
  file_managed: boolean;
  dedup_key: string | null;
  created_at: string | number;
  updated_at: string | number;
}

interface OutboundEventRow {
  id: string;
  type: string;
  contract_version: string | number;
  occurred_at: string | number;
  task_name: string | null;
  schedule_id: string | null;
  external_id: string | null;
  run_id: string | null;
  payload_json: string;
  fanout_done: boolean;
  fanout_attempts: string | number;
  created_at: string | number;
}

interface OutboundDeliveryRow {
  id: string;
  event_id: string;
  subscription_id: string;
  status: string;
  reason: string | null;
  attempts: string | number;
  attempt_log_seq: string | number;
  next_attempt_at: string | number;
  lease_token: string | null;
  lease_until: string | number | null;
  last_status_code: string | number | null;
  last_error: string | null;
  attempt_log_json: string;
  created_at: string | number;
  resubmitted_at: string | number | null;
  resubmit_count: string | number;
  finished_at: string | number | null;
}

type OutboundSqlValue = string | number | boolean | null;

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
    previousSecretExpiresAt: date(num(row.previous_secret_expires_at)),
    types: (json(row.types_json) as string[] | null) ?? [],
    taskNames: row.task_names_json === null ? null : ((json(row.task_names_json) as string[] | null) ?? null),
    externalIds: row.external_ids_json === null ? null : ((json(row.external_ids_json) as string[] | null) ?? null),
    headers: row.headers_json === null ? null : ((json(row.headers_json) as Record<string, string> | null) ?? null),
    allowPrivate: Boolean(row.allow_private),
    timeoutMs: num(row.timeout_ms),
    paused: Boolean(row.paused),
    disabled: Boolean(row.disabled),
    disabledBy: (row.disabled_by as DisabledBy | null) ?? null,
    disabledAt: date(num(row.disabled_at)),
    enabledAt: date(num(row.enabled_at)),
    lastDeliveredAt: date(num(row.last_delivered_at)),
    preset: (row.preset as OutboundPreset | null) ?? null,
    presetConfig:
      row.preset_config_json === null
        ? null
        : ((json(row.preset_config_json) as Record<string, unknown> | null) ?? null),
    fileManaged: Boolean(row.file_managed),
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
    payload: (json(row.payload_json) as Record<string, unknown>) ?? {},
    fanoutDone: Boolean(row.fanout_done),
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
    reason: (row.reason as OutboundDeliveryRecord['reason']) ?? null,
    attempts: Number(row.attempts),
    attemptLogSeq: Number(row.attempt_log_seq),
    nextAttemptAt: new Date(Number(row.next_attempt_at)),
    leaseToken: row.lease_token,
    leaseUntil: date(num(row.lease_until)),
    lastStatusCode: num(row.last_status_code),
    lastError: row.last_error,
    attemptLog: attemptLogFromJson(row.attempt_log_json),
    createdAt: new Date(Number(row.created_at)),
    resubmittedAt: date(num(row.resubmitted_at)),
    resubmitCount: Number(row.resubmit_count),
    finishedAt: date(num(row.finished_at)),
  };
}

/** Non-id subscription column values in INSERT/UPDATE binding order (22). */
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
    sub.allowPrivate,
    sub.timeoutMs,
    sub.paused,
    sub.disabled,
    sub.disabledBy,
    epoch(sub.disabledAt),
    epoch(sub.enabledAt),
    epoch(sub.lastDeliveredAt),
    sub.preset,
    jsonString(sub.presetConfig),
    sub.fileManaged,
    sub.dedupKey,
    sub.createdAt.getTime(),
    sub.updatedAt.getTime(),
  ];
}

/** Non-id delivery column values in INSERT binding order (16). */
function outboundDeliveryValues(d: OutboundDeliveryRecord): OutboundSqlValue[] {
  return [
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

function webhookValues(w: WebhookRecord): Array<string | number | null | boolean> {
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
    w.paused,
    w.disabled,
    w.disabledBy,
    w.fileManaged,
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

/**
 * Versioned schema migrations, applied on open (idempotent) — same mechanism
 * as the MySQL adapter: a versioned list inside the adapter, tracked in
 * `sched_schema_version`, so the npm package / docker image carry the
 * migration story with no external tooling.
 *
 * Concurrency note: migrations are NOT advisory-lock guarded (sqlite has the
 * same single-writer assumption). If a future HA story starts two daemons
 * against the same Postgres at the same moment, wrap `up` in
 * `SELECT pg_advisory_lock(...)` first.
 */
const MIGRATIONS: Array<{ version: number; up: Array<string | ((pool: Pool) => Promise<void>)> }> = [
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
        paused        BOOLEAN      NOT NULL DEFAULT false,
        disabled      BOOLEAN      NOT NULL DEFAULT false,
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
    // temporary=false, retryOf/triggeredBy NULL. IF NOT EXISTS keeps the steps
    // idempotent — a migration that crashed halfway re-runs cleanly.
    version: 2,
    up: [
      `ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS last_run_id VARCHAR(64)`,
      `ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS "trigger" VARCHAR(16) NOT NULL DEFAULT 'schedule'`,
      `ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS triggered_by VARCHAR(255)`,
      `ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS temporary BOOLEAN NOT NULL DEFAULT false`,
      `ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS retry_of VARCHAR(64)`,
    ],
  },
  {
    // v3 — runtime registration (r7 F1): fileManaged flag on tasks, default true
    // (file-managed; backfill = historical behavior), runtime POST /tasks writes false.
    version: 3,
    up: [`ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS file_managed BOOLEAN NOT NULL DEFAULT true`],
  },
  {
    // v4 — schedule-as-entity (slice 1): schedules as first-class rows
    // (id PK, dedup_key UNIQUE — the idempotent upsert handle) and schedule_id
    // on runs (audit: which schedule fired). An existing DB self-migrates on
    // open, same as v1–v3.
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
        paused        BOOLEAN      NOT NULL DEFAULT false,
        disabled      BOOLEAN      NOT NULL DEFAULT false,
        file_managed  BOOLEAN      NOT NULL DEFAULT true,
        created_at    BIGINT       NOT NULL,
        updated_at    BIGINT       NOT NULL
      )`,
      `CREATE INDEX idx_schedules_task ON schedules (task_name)`,
      `ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS schedule_id VARCHAR(64)`,
    ],
  },
  {
    // v5 — F&F r8 F2: synthesize legacy task schedules into the schedules
    // table. v4 created the table but never copied `scheduled_tasks` rows, so
    // an upgraded DB silently stopped firing (the engine ticks only schedule
    // rows). Mirrors the sqlite adapter's one-shot synthesis: id = dedupKey =
    // task name, runtime state copied, data from config.data ?? config.body.
    // ON CONFLICT DO NOTHING (id/dedup_key unique) keeps re-runs idempotent.
    version: 5,
    up: [
      async (pool) => {
        const legacy = await pool.query(
          `SELECT * FROM scheduled_tasks WHERE schedule_json IS NOT NULL AND schedule_json != 'null'`,
        );
        for (const row of legacy.rows as Array<Record<string, unknown>>) {
          const config = json(row.config_json as string | null) as Record<string, unknown> | null;
          const data = config?.data ?? config?.body ?? null;
          await pool.query(
            `INSERT INTO schedules
              (id, task_name, schedule_json, tz, data, external_id, dedup_key, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, retry_count, last_run_id, paused, disabled, file_managed, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, true, $17, $18)
             ON CONFLICT (id) DO NOTHING`,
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
    up: [`ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS timeout_ms BIGINT`],
  },
  {
    // v7 — inputSchema (task:1658): input_schema on tasks. NULL = no schema.
    version: 7,
    up: [`ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS input_schema TEXT`],
  },
  {
    // v8 — run filtering (R4, 2026-09-20): idx_runs_started (started_at) backs the
    // `since`/`until` window and `status + since` queries (idx_runs_task leads
    // with task_name, so it cannot serve them). IF NOT EXISTS keeps the step
    // idempotent — a migration that crashed halfway re-runs cleanly.
    version: 8,
    up: [`CREATE INDEX IF NOT EXISTS idx_runs_started ON task_runs (started_at)`],
  },
  {
    // v9 — disable reason (task:4218): 'sync' = sync parked the row because the
    // rule left tasks.json (sync clears its OWN flag when the rule returns),
    // 'operator' = a hand-stop (never cleared). NULL = legacy row, read as
    // operator intent — the safe default.
    version: 9,
    up: [
      `ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS disabled_by VARCHAR(16)`,
      `ALTER TABLE schedules ADD COLUMN IF NOT EXISTS disabled_by VARCHAR(16)`,
    ],
  },
  {
    // v10 — overlap policy (task:4726): what to do when a slot comes due while a
    // run of the same task is alive. NULL = inherit (task default: skip).
    version: 10,
    up: [
      `ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS on_overlap VARCHAR(8)`,
      `ALTER TABLE schedules ADD COLUMN IF NOT EXISTS on_overlap VARCHAR(8)`,
    ],
  },
  {
    // v11 — incoming webhooks (requirements:160, tasks 5546–5548): webhooks,
    // deliveries, trigger_tokens + task_runs.schedule_id widened to VARCHAR(255)
    // for wh:<webhookId>:<deliveryId> derived slot ids (≤168 chars, K16/§22).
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
        filter_json               TEXT,
        template_json             TEXT,
        priority                  INT          NOT NULL DEFAULT 0,
        retry_json                TEXT,
        dedup_key                 VARCHAR(255) CONSTRAINT uq_webhooks_dedup_key UNIQUE,
        paused                    BOOLEAN      NOT NULL DEFAULT false,
        disabled                  BOOLEAN      NOT NULL DEFAULT false,
        disabled_by               VARCHAR(16),
        file_managed              BOOLEAN      NOT NULL DEFAULT true,
        created_at                BIGINT       NOT NULL,
        updated_at                BIGINT       NOT NULL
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
        payload        TEXT         NOT NULL,
        schedule_id    VARCHAR(255),
        data           TEXT,
        UNIQUE (webhook_id, delivery_id)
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
      `ALTER TABLE task_runs ALTER COLUMN schedule_id TYPE VARCHAR(255)`,
      `CREATE INDEX IF NOT EXISTS idx_runs_schedule ON task_runs (schedule_id)`,
      `CREATE INDEX IF NOT EXISTS idx_webhooks_task_name ON webhooks (task_name)`,
      `CREATE INDEX IF NOT EXISTS idx_deliveries_webhook_received ON deliveries (webhook_id, received_at)`,
      `CREATE INDEX IF NOT EXISTS idx_deliveries_schedule ON deliveries (schedule_id)`,
    ],
  },
  {
    // v12 — scope seam (requirements:197 §16.3, task:5784): `scope` column
    // DEFAULT 'default' (never in a PK/unique key) on every scoped table, plus
    // the source/secret/policy/audit tables created already carrying it.
    // ADD COLUMN keeps every existing row (backfill = default).
    version: 12,
    up: [
      `ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS scope VARCHAR(64) NOT NULL DEFAULT 'default'`,
      `ALTER TABLE schedules ADD COLUMN IF NOT EXISTS scope VARCHAR(64) NOT NULL DEFAULT 'default'`,
      `ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS scope VARCHAR(64) NOT NULL DEFAULT 'default'`,
      `ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS scope VARCHAR(64) NOT NULL DEFAULT 'default'`,
      `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS scope VARCHAR(64) NOT NULL DEFAULT 'default'`,
      `ALTER TABLE trigger_tokens ADD COLUMN IF NOT EXISTS scope VARCHAR(64) NOT NULL DEFAULT 'default'`,
      `CREATE TABLE IF NOT EXISTS sources (
        id          VARCHAR(255) PRIMARY KEY,
        scope       VARCHAR(64)  NOT NULL DEFAULT 'default',
        type        VARCHAR(32)  NOT NULL,
        state       VARCHAR(16)  NOT NULL DEFAULT 'ok',
        last_error  TEXT,
        data        TEXT         NOT NULL,
        created_at  BIGINT       NOT NULL,
        updated_at  BIGINT       NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sources_scope ON sources (scope)`,
      `CREATE TABLE IF NOT EXISTS source_tokens (
        id          VARCHAR(255) PRIMARY KEY,
        scope       VARCHAR(64)  NOT NULL DEFAULT 'default',
        source_id   VARCHAR(255) NOT NULL,
        label       VARCHAR(255) NOT NULL,
        token_hash  VARCHAR(64)  NOT NULL UNIQUE,
        created_at  BIGINT       NOT NULL,
        revoked_at  BIGINT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_source_tokens_source ON source_tokens (source_id)`,
      `CREATE INDEX IF NOT EXISTS idx_source_tokens_scope ON source_tokens (scope)`,
      `CREATE TABLE IF NOT EXISTS secrets (
        name         VARCHAR(255) PRIMARY KEY,
        scope        VARCHAR(64)  NOT NULL DEFAULT 'default',
        ciphertext   TEXT         NOT NULL,
        key_version  INT          NOT NULL DEFAULT 1,
        updated_by   VARCHAR(255),
        created_at   BIGINT       NOT NULL,
        updated_at   BIGINT       NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_secrets_scope ON secrets (scope)`,
      `CREATE TABLE IF NOT EXISTS policy (
        id          VARCHAR(255) PRIMARY KEY,
        scope       VARCHAR(64)  NOT NULL DEFAULT 'default',
        data        TEXT         NOT NULL,
        updated_at  BIGINT       NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_policy_scope ON policy (scope)`,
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
        detail       TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_source_audit_source_at ON source_audit (source_id, at)`,
      `CREATE INDEX IF NOT EXISTS idx_source_audit_at ON source_audit (at)`,
      `CREATE INDEX IF NOT EXISTS idx_source_audit_scope ON source_audit (scope)`,
      `CREATE TABLE IF NOT EXISTS source_task_drift (
        source_id    VARCHAR(255) NOT NULL,
        task_name    VARCHAR(255) NOT NULL,
        digest       VARCHAR(64)  NOT NULL,
        scope        VARCHAR(64)  NOT NULL DEFAULT 'default',
        rejected_at  BIGINT       NOT NULL,
        rejected_by  VARCHAR(255),
        PRIMARY KEY (source_id, task_name, digest)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_source_task_drift_scope ON source_task_drift (scope)`,
    ],
  },
  {
    // v13 — task origin (task:5788): 'tasks.json' | 'api' | 'source:<id>',
    // NULL = legacy/manual row. Additive, existing rows keep NULL.
    version: 13,
    up: [`ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS origin VARCHAR(255)`],
  },
  {
    // v14 — source ownership (task:5789): task meta JSON (orphaned/pinned/
    // lastAccepted) and schedule owner (manifest | operator).
    version: 14,
    up: [
      `ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS meta_json TEXT`,
      `ALTER TABLE schedules ADD COLUMN IF NOT EXISTS owner VARCHAR(16)`,
    ],
  },
  {
    // v15 — manageable access (intent:81, requirements:210/211): users, api_keys
    // (trigger tokens = scope=trigger; key_scope avoids the tenant `scope` seam
    // column), sessions. Additive CREATE TABLEs only.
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
        last_login_at BIGINT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_users_scope ON users (scope)`,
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
        last_used_at    BIGINT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_api_keys_scope ON api_keys (scope)`,
      `CREATE INDEX IF NOT EXISTS idx_api_keys_task_name ON api_keys (task_name)`,
      `CREATE INDEX IF NOT EXISTS idx_api_keys_subject ON api_keys (subject_user_id)`,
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
        user_agent   VARCHAR(512)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_scope ON sessions (scope)`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id)`,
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
      `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by, created_at, expires_at, revoked_at, last_used_at)
       SELECT t.id, t.scope, t.label, t.token_hash, NULL, 'trigger', t.task_name, NULL, NULL, t.created_at, t.expires_at, t.revoked_at, t.last_used_at
       FROM trigger_tokens t
       WHERE NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.key_hash = t.token_hash)
         AND NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.id = t.id)
       ON CONFLICT DO NOTHING`,
    ],
  },
  {
    // v17 — outbound webhooks (task:6068; brainstorm:303 §23 C1): subscriptions,
    // events, deliveries + the 9 C1 indexes. Timestamps follow this adapter's
    // BIGINT epoch-ms convention (same as every other table here) — millisecond
    // precision exactly like the sqlite/mysql schemas. Everything is
    // IF NOT EXISTS, so a partially applied v17 resumes cleanly; re-open skips
    // by version.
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
        allow_private              BOOLEAN       NOT NULL DEFAULT false,
        timeout_ms                 INT,
        paused                     BOOLEAN       NOT NULL DEFAULT false,
        disabled                   BOOLEAN       NOT NULL DEFAULT false,
        disabled_by                VARCHAR(16),
        disabled_at                BIGINT,
        enabled_at                 BIGINT,
        last_delivered_at          BIGINT,
        preset                     VARCHAR(32),
        preset_config_json         TEXT,
        file_managed               BOOLEAN       NOT NULL DEFAULT true,
        dedup_key                  VARCHAR(255),
        created_at                 BIGINT        NOT NULL,
        updated_at                 BIGINT        NOT NULL,
        scope                      VARCHAR(64)   NOT NULL DEFAULT 'default'
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_outbound_subs_dedup ON outbound_subscriptions (dedup_key)`,
      `CREATE TABLE IF NOT EXISTS outbound_events (
        id               VARCHAR(255) PRIMARY KEY,
        type             VARCHAR(64)  NOT NULL,
        contract_version INT          NOT NULL DEFAULT 1,
        occurred_at      BIGINT       NOT NULL,
        task_name        VARCHAR(255),
        schedule_id      VARCHAR(255),
        external_id      VARCHAR(255),
        run_id           VARCHAR(255),
        payload_json     TEXT         NOT NULL,
        fanout_done      BOOLEAN      NOT NULL DEFAULT false,
        fanout_attempts  INT          NOT NULL DEFAULT 0,
        created_at       BIGINT       NOT NULL,
        scope            VARCHAR(64)  NOT NULL DEFAULT 'default'
      )`,
      // COLLATE "C" matches the `type COLLATE "C" = $n` predicates so the index stays usable
      // (and the type match is case-sensitive regardless of the database collation).
      `CREATE INDEX IF NOT EXISTS idx_outbound_events_type_at ON outbound_events (type COLLATE "C", occurred_at)`,
      `CREATE INDEX IF NOT EXISTS idx_outbound_events_at ON outbound_events (occurred_at)`,
      `CREATE INDEX IF NOT EXISTS idx_outbound_events_fanout ON outbound_events (fanout_done)`,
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
        attempt_log_json TEXT         NOT NULL,
        created_at       BIGINT       NOT NULL,
        resubmitted_at   BIGINT,
        resubmit_count   INT          NOT NULL DEFAULT 0,
        finished_at      BIGINT,
        scope            VARCHAR(64)  NOT NULL DEFAULT 'default'
      )`,
      `CREATE INDEX IF NOT EXISTS idx_outbound_del_sub_at ON outbound_deliveries (subscription_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_outbound_del_claim ON outbound_deliveries (status, next_attempt_at, created_at, id)`,
      `CREATE INDEX IF NOT EXISTS idx_outbound_del_lease ON outbound_deliveries (status, lease_until)`,
      `CREATE INDEX IF NOT EXISTS idx_outbound_del_event ON outbound_deliveries (event_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_outbound_del_event_sub ON outbound_deliveries (event_id, subscription_id)`,
    ],
  },
];

async function migrate(pool: Pool, rename: (sql: string) => string, schema?: string): Promise<void> {
  const client = await pool.connect();
  const query = (sql: string, params?: unknown[]) => client.query<Record<string, any>>(rename(sql), params);
  try {
    await query('BEGIN');
    if (schema) await query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    // Coarse gate: serializes concurrent starts before any DDL (a concurrent
    // CREATE TABLE IF NOT EXISTS can race on pg_type); xact-scoped, released
    // on COMMIT/ROLLBACK.
    await query(`SELECT pg_advisory_xact_lock(hashtext(current_database()), 5827)`);
    await query(`CREATE TABLE IF NOT EXISTS sched_schema_version (version INT NOT NULL PRIMARY KEY)`);
    // Exactly one version row — it is the row lock every starter serializes on.
    await query(
      `INSERT INTO sched_schema_version (version) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM sched_schema_version)`,
    );
    const res = await query(`SELECT version FROM sched_schema_version LIMIT 1 FOR UPDATE`);
    const current = Number(res.rows[0]!.version);
    let version = current;
    for (const m of MIGRATIONS) {
      if (m.version <= version) continue;
      for (const step of m.up) {
        if (typeof step === 'function') {
          await step({ query: (sql: string, params?: unknown[]) => query(sql, params) } as unknown as Pool);
        } else {
          await query(step);
        }
      }
      version = m.version; // track within the loop — a single UPDATE below, never one per migration
    }
    if (version > current) {
      await query(`UPDATE sched_schema_version SET version = $1`, [version]);
    }
    await query('COMMIT');
  } catch (err) {
    try {
      await query('ROLLBACK');
    } catch {
      // connection may already be gone
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Postgres storage adapter over the sched {@link Storage} seam, on the `pg`
 * driver. Same contract as SQLite / MySQL / Mongo: `storage-contract.ts` runs
 * unchanged against all of them, so adapter parity is test-pinned, not assumed.
 *
 * Timestamps are epoch milliseconds (BIGINT — returned as strings by pg, hence
 * the explicit Number() conversion in the row mappers). Claim atomicity is a
 * conditional UPDATE whose row-count must be exactly 1. JSON payloads
 * (config/data/result/artifacts) are TEXT (parity with sqlite/mysql; JSONB can
 * come later if JSON-path indexes are ever needed).
 */
export interface PostgresStorageOptions {
  /** Scope resolver for the scope seam; OSS default resolves the constant 'default'. */
  scopeResolver?: ScopeResolver;
  /**
   * Prefix for every sched table/index name (task:6035) — for hosts whose
   * database already has tables named `secrets`/`sources`/`sessions`/….
   * Default: no prefix (existing databases unchanged).
   */
  tablePrefix?: string;
  /** Postgres schema for sched's tables (created on migrate, task:6035). Default: search_path. */
  schema?: string;
}

export async function createPostgresStorage(pool: Pool, options: PostgresStorageOptions = {}): Promise<Storage> {
  // task:6035: table naming seam — identity unless tablePrefix/schema is set.
  const rename = createTableNameRewriter({ tablePrefix: options.tablePrefix, schema: options.schema });
  const query = (sql: string, params?: unknown[]) => pool.query<Record<string, any>>(rename(sql), params);
  await migrate(pool, rename, options.schema);
  const scopeResolver = options.scopeResolver ?? defaultScopeResolver;
  /** Resolved per write (a commercial resolver may vary per call). */
  const currentScope = (): string => resolveScope(scopeResolver);

  const now = () => Date.now();

  async function loadRun(runId: string): Promise<RunRecord | null> {
    const res = await query(`SELECT * FROM task_runs WHERE id = $1`, [runId]);
    const row = res.rows[0] as RunRow | undefined;
    return row ? rowToRun(row) : null;
  }

  async function loadSchedule(id: string): Promise<ScheduleRecord | null> {
    const res = await query(`SELECT * FROM schedules WHERE id = $1`, [id]);
    const row = res.rows[0] as ScheduleRow | undefined;
    return row ? rowToSchedule(row) : null;
  }

  async function loadWebhook(id: string): Promise<WebhookRecord | null> {
    const res = await query(`SELECT * FROM webhooks WHERE id = $1`, [id]);
    const row = res.rows[0] as WebhookRow | undefined;
    return row ? rowToWebhook(row) : null;
  }

  const WEBHOOK_COLUMNS: Record<string, { col: string; val: (v: unknown) => string | number | boolean | null }> = {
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
    paused: { col: 'paused', val: (v) => Boolean(v) },
    disabled: { col: 'disabled', val: (v) => Boolean(v) },
    disabledBy: { col: 'disabled_by', val: (v) => (v as string | null) ?? null },
    fileManaged: { col: 'file_managed', val: (v) => Boolean(v) },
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
  function buildSets(
    map: Record<string, { col: string; val: (v: unknown) => string | number | boolean | null }>,
    patch: Record<string, unknown>,
  ): { sets: string[]; params: Array<string | number | boolean | null> } {
    const sets: string[] = [];
    const params: Array<string | number | boolean | null> = [];
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'id' || value === undefined) continue;
      const spec = map[key];
      if (!spec) continue;
      params.push(spec.val(value));
      sets.push(`${spec.col} = $${params.length}`);
    }
    return { sets, params };
  }

  const OUTBOUND_SUB_COLUMNS: Record<string, { col: string; val: (v: unknown) => string | number | boolean | null }> = {
    url: { col: 'url', val: (v) => v as string },
    secret: { col: 'secret', val: (v) => v as string },
    previousSecret: { col: 'previous_secret', val: (v) => (v as string | null) ?? null },
    previousSecretExpiresAt: { col: 'previous_secret_expires_at', val: (v) => epoch((v as Date | null) ?? null) },
    types: { col: 'types_json', val: (v) => JSON.stringify(v ?? []) },
    taskNames: { col: 'task_names_json', val: (v) => jsonString(v) },
    externalIds: { col: 'external_ids_json', val: (v) => jsonString(v) },
    headers: { col: 'headers_json', val: (v) => jsonString(v) },
    allowPrivate: { col: 'allow_private', val: (v) => Boolean(v) },
    timeoutMs: { col: 'timeout_ms', val: (v) => (v as number | null) ?? null },
    paused: { col: 'paused', val: (v) => Boolean(v) },
    disabled: { col: 'disabled', val: (v) => Boolean(v) },
    disabledBy: { col: 'disabled_by', val: (v) => (v as string | null) ?? null },
    disabledAt: { col: 'disabled_at', val: (v) => epoch((v as Date | null) ?? null) },
    enabledAt: { col: 'enabled_at', val: (v) => epoch((v as Date | null) ?? null) },
    lastDeliveredAt: { col: 'last_delivered_at', val: (v) => epoch((v as Date | null) ?? null) },
    preset: { col: 'preset', val: (v) => (v as string | null) ?? null },
    presetConfig: { col: 'preset_config_json', val: (v) => jsonString(v) },
    fileManaged: { col: 'file_managed', val: (v) => Boolean(v) },
    dedupKey: { col: 'dedup_key', val: (v) => (v as string | null) ?? null },
    updatedAt: { col: 'updated_at', val: (v) => (v as Date).getTime() },
  };
  const OUTBOUND_DELIVERY_COLUMNS: Record<string, { col: string; val: (v: unknown) => string | number | boolean | null }> = {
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
    const res = await query(`SELECT * FROM outbound_deliveries WHERE id = $1`, [id]);
    const row = res.rows[0] as OutboundDeliveryRow | undefined;
    return row ? rowToOutboundDelivery(row) : null;
  }

  async function upsertWebhookRow(w: WebhookRecord): Promise<void> {
    await query(
      `INSERT INTO webhooks
        (id, task_name, provider, provider_config, secret, previous_secret, previous_secret_expires_at, filter_json, template_json, priority, retry_json, dedup_key, paused, disabled, disabled_by, file_managed, created_at, updated_at, scope)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       ON CONFLICT (id) DO UPDATE SET
         task_name = EXCLUDED.task_name,
         provider = EXCLUDED.provider,
         provider_config = EXCLUDED.provider_config,
         secret = EXCLUDED.secret,
         previous_secret = EXCLUDED.previous_secret,
         previous_secret_expires_at = EXCLUDED.previous_secret_expires_at,
         filter_json = EXCLUDED.filter_json,
         template_json = EXCLUDED.template_json,
         priority = EXCLUDED.priority,
         retry_json = EXCLUDED.retry_json,
         dedup_key = EXCLUDED.dedup_key,
         paused = EXCLUDED.paused,
         disabled = EXCLUDED.disabled,
         disabled_by = EXCLUDED.disabled_by,
         file_managed = EXCLUDED.file_managed,
         updated_at = EXCLUDED.updated_at`,
      [...webhookValues(w), currentScope()],
    );
  }

  async function loadDelivery(id: string): Promise<DeliveryRecord | null> {
    const res = await query(`SELECT * FROM deliveries WHERE id = $1`, [id]);
    const row = res.rows[0] as DeliveryRow | undefined;
    return row ? rowToDelivery(row) : null;
  }

  async function upsertScheduleRow(s: ScheduleRecord): Promise<void> {
    await query(
      `INSERT INTO schedules
        (id, task_name, schedule_json, tz, data, external_id, dedup_key, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, on_overlap, retry_count, last_run_id, paused, disabled, disabled_by, file_managed, owner, created_at, updated_at, scope)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
      ON CONFLICT (id) DO UPDATE SET
        task_name     = EXCLUDED.task_name,
        schedule_json = EXCLUDED.schedule_json,
        tz            = EXCLUDED.tz,
        data          = EXCLUDED.data,
        external_id   = EXCLUDED.external_id,
        dedup_key     = EXCLUDED.dedup_key,
        next_run_at   = EXCLUDED.next_run_at,
        last_run_at   = EXCLUDED.last_run_at,
        locked_at     = EXCLUDED.locked_at,
        fail_count    = EXCLUDED.fail_count,
        priority      = EXCLUDED.priority,
        retry_json    = EXCLUDED.retry_json,
        on_overlap    = EXCLUDED.on_overlap,
        retry_count   = EXCLUDED.retry_count,
        last_run_id   = EXCLUDED.last_run_id,
        paused        = EXCLUDED.paused,
        disabled      = EXCLUDED.disabled,
        disabled_by   = EXCLUDED.disabled_by,
        file_managed  = EXCLUDED.file_managed,
        owner         = EXCLUDED.owner,
        updated_at    = EXCLUDED.updated_at`,
      [...scheduleValues(s), Date.now(), Date.now(), currentScope()],
    );
  }

  async function updateRunRow(runId: string, merged: RunRecord): Promise<void> {
    await query(
      `UPDATE task_runs SET
        task_name = $1, runner = $2, started_at = $3, finished_at = $4, status = $5, data = $6, result = $7, error = $8,
        progress = $9, log = $10, artifacts = $11, worker_ref = $12, attempt = $13, "trigger" = $14, triggered_by = $15, schedule_id = $16, temporary = $17, retry_of = $18
      WHERE id = $19`,
      [...runValues(merged), runId],
    );
  }

  return {
    // --- outbound webhooks (task:6068; brainstorm:303 §23 C2) ---
    async upsertOutboundSubscription(subscription) {
      const values = outboundSubValues(subscription);
      // Single atomic statement: `created` comes from `xmax = 0` (true only for a
      // fresh insert), and the conflict target is the PK alone so a dedup_key
      // collision with another id surfaces as an error instead of a fake
      // "updated" (review 6097 §3). scope stays INSERT-only ownership.
      const res = await query(
        `INSERT INTO outbound_subscriptions
          (id, url, secret, previous_secret, previous_secret_expires_at, types_json, task_names_json, external_ids_json,
           headers_json, allow_private, timeout_ms, paused, disabled, disabled_by, disabled_at, enabled_at,
           last_delivered_at, preset, preset_config_json, file_managed, dedup_key, created_at, updated_at, scope)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
         ON CONFLICT (id) DO UPDATE SET
          url = EXCLUDED.url, secret = EXCLUDED.secret, previous_secret = EXCLUDED.previous_secret,
          previous_secret_expires_at = EXCLUDED.previous_secret_expires_at, types_json = EXCLUDED.types_json,
          task_names_json = EXCLUDED.task_names_json, external_ids_json = EXCLUDED.external_ids_json,
          headers_json = EXCLUDED.headers_json, allow_private = EXCLUDED.allow_private, timeout_ms = EXCLUDED.timeout_ms,
          paused = EXCLUDED.paused, disabled = EXCLUDED.disabled, disabled_by = EXCLUDED.disabled_by,
          disabled_at = EXCLUDED.disabled_at, enabled_at = EXCLUDED.enabled_at, last_delivered_at = EXCLUDED.last_delivered_at,
          preset = EXCLUDED.preset, preset_config_json = EXCLUDED.preset_config_json, file_managed = EXCLUDED.file_managed,
          dedup_key = EXCLUDED.dedup_key, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at
         RETURNING (xmax = 0) AS created`,
        [subscription.id, ...values, currentScope()],
      );
      return { created: Boolean(res.rows[0]?.created) };
    },

    async getOutboundSubscription(id) {
      const res = await query(`SELECT * FROM outbound_subscriptions WHERE id = $1`, [id]);
      const row = res.rows[0] as OutboundSubscriptionRow | undefined;
      return row ? rowToOutboundSubscription(row) : null;
    },

    async listOutboundSubscriptions() {
      const res = await query(`SELECT * FROM outbound_subscriptions ORDER BY id ASC`);
      return (res.rows as unknown as OutboundSubscriptionRow[]).map(rowToOutboundSubscription);
    },

    async deleteOutboundSubscription(id) {
      const res = await query(`DELETE FROM outbound_subscriptions WHERE id = $1`, [id]);
      return (res.rowCount ?? 0) > 0;
    },

    async updateOutboundSubscription(id, cas) {
      const { sets, params } = buildSets(OUTBOUND_SUB_COLUMNS, cas.patch as unknown as Record<string, unknown>);
      const p: OutboundSqlValue[] = [...params];
      const ph = () => `$${p.length + 1}`;
      const where: string[] = [`id = ${ph()}`];
      p.push(id);
      const expect = cas.expect ?? {};
      if (expect.disabled !== undefined) {
        where.push(`disabled = ${ph()}`);
        p.push(Boolean(expect.disabled));
      }
      if (expect.disabledBy !== undefined) {
        if (expect.disabledBy === null) where.push('disabled_by IS NULL');
        else {
          where.push(`disabled_by COLLATE "C" = ${ph()}`);
          p.push(expect.disabledBy);
        }
      }
      if (expect.secret !== undefined) {
        where.push(`secret COLLATE "C" = ${ph()}`);
        p.push(expect.secret);
      }
      if (sets.length === 0) {
        const res = await query(`SELECT 1 FROM outbound_subscriptions WHERE ${where.join(' AND ')}`, p);
        return res.rows.length > 0;
      }
      const res = await query(
        `UPDATE outbound_subscriptions SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`,
        p,
      );
      return res.rowCount === 1;
    },

    async rotateOutboundSecret(id, rotation) {
      const res = await query(
        `UPDATE outbound_subscriptions
         SET secret = $1, previous_secret = $2, previous_secret_expires_at = $3, updated_at = $4
         WHERE id = $5 AND secret COLLATE "C" = $6`,
        [
          rotation.newSecret,
          rotation.previousSecret,
          rotation.previousSecretExpiresAt.getTime(),
          rotation.updatedAt.getTime(),
          id,
          rotation.expectSecret,
        ],
      );
      return res.rowCount === 1;
    },

    async appendOutboundEvent(event) {
      const res = await query(
        `INSERT INTO outbound_events
          (id, type, contract_version, occurred_at, task_name, schedule_id, external_id, run_id, payload_json,
           fanout_done, fanout_attempts, created_at, scope)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (id) DO NOTHING`,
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
          event.fanoutDone,
          event.fanoutAttempts,
          event.createdAt.getTime(),
          currentScope(),
        ],
      );
      return { created: (res.rowCount ?? 0) > 0 };
    },

    async updateOutboundEvent(id, cas) {
      const sets: string[] = [];
      const p: OutboundSqlValue[] = [];
      if (cas.patch.fanoutDone !== undefined) {
        p.push(Boolean(cas.patch.fanoutDone));
        sets.push(`fanout_done = $${p.length}`);
      }
      if (cas.patch.fanoutAttempts !== undefined) {
        p.push(cas.patch.fanoutAttempts);
        sets.push(`fanout_attempts = $${p.length}`);
      }
      const where: string[] = [`id = $${p.length + 1}`];
      p.push(id);
      if (cas.expect.fanoutDone !== undefined) {
        where.push(`fanout_done = $${p.length + 1}`);
        p.push(Boolean(cas.expect.fanoutDone));
      }
      if (cas.expect.fanoutAttempts !== undefined) {
        where.push(`fanout_attempts = $${p.length + 1}`);
        p.push(cas.expect.fanoutAttempts);
      }
      if (sets.length === 0) {
        const res = await query(`SELECT 1 FROM outbound_events WHERE ${where.join(' AND ')}`, p);
        return res.rows.length > 0;
      }
      const res = await query(
        `UPDATE outbound_events SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`,
        p,
      );
      return res.rowCount === 1;
    },

    async getOutboundEvent(id) {
      const res = await query(`SELECT * FROM outbound_events WHERE id = $1`, [id]);
      const row = res.rows[0] as OutboundEventRow | undefined;
      return row ? rowToOutboundEvent(row) : null;
    },

    async listOutboundEvents(filter = {}) {
      const limit = clampOutboundLimit(filter.limit);
      const where: string[] = [];
      const params: OutboundSqlValue[] = [];
      if (filter.type !== undefined) {
        where.push(`type COLLATE "C" = $${params.length + 1}`);
        params.push(filter.type);
      }
      if (filter.taskName !== undefined) {
        where.push(`task_name = $${params.length + 1}`);
        params.push(filter.taskName);
      }
      if (filter.scheduleId !== undefined) {
        where.push(`schedule_id = $${params.length + 1}`);
        params.push(filter.scheduleId);
      }
      if (filter.since !== undefined) {
        where.push(`occurred_at >= $${params.length + 1}`);
        params.push(filter.since.getTime());
      }
      if (filter.until !== undefined) {
        where.push(`occurred_at < $${params.length + 1}`);
        params.push(filter.until.getTime());
      }
      if (filter.cursor !== undefined) {
        const { a, i } = decodeOutboundCursor(filter.cursor);
        if (a === undefined) throw new Error('invalid-cursor');
        const aMs = Date.parse(a);
        if (!Number.isFinite(aMs)) throw new Error('invalid-cursor');
        const p1 = params.length + 1;
        const p2 = params.length + 2;
        const p3 = params.length + 3;
        where.push(`(occurred_at < $${p1} OR (occurred_at = $${p2} AND id < $${p3}))`);
        params.push(aMs, aMs, i);
      }
      params.push(limit + 1);
      const sql =
        `SELECT * FROM outbound_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY occurred_at DESC, id DESC LIMIT $${params.length}`;
      const res = await query(sql, params);
      const all = res.rows as unknown as OutboundEventRow[];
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
      const res = await query(
        `INSERT INTO outbound_deliveries
          (id, event_id, subscription_id, status, reason, attempts, attempt_log_seq, next_attempt_at, lease_token,
           lease_until, last_status_code, last_error, attempt_log_json, created_at, resubmitted_at, resubmit_count,
           finished_at, scope)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
         ON CONFLICT DO NOTHING`,
        [delivery.id, ...outboundDeliveryValues(delivery), currentScope()],
      );
      return { created: (res.rowCount ?? 0) > 0 };
    },

    async getOutboundDelivery(id) {
      return loadOutboundDelivery(id);
    },

    async listOutboundDeliveries(filter = {}) {
      const limit = clampOutboundLimit(filter.limit);
      const where: string[] = [];
      const params: OutboundSqlValue[] = [];
      if (filter.subscriptionId !== undefined) {
        where.push(`subscription_id = $${params.length + 1}`);
        params.push(filter.subscriptionId);
      }
      if (filter.status !== undefined) {
        where.push(`status = $${params.length + 1}`);
        params.push(filter.status);
      }
      if (filter.eventId !== undefined) {
        where.push(`event_id = $${params.length + 1}`);
        params.push(filter.eventId);
      }
      if (filter.eventType !== undefined) {
        where.push(`event_id IN (SELECT id FROM outbound_events WHERE type COLLATE "C" = $${params.length + 1})`);
        params.push(filter.eventType);
      }
      if (filter.cursor !== undefined) {
        const { c, i } = decodeOutboundCursor(filter.cursor);
        if (c === undefined) throw new Error('invalid-cursor');
        const cMs = Date.parse(c);
        if (!Number.isFinite(cMs)) throw new Error('invalid-cursor');
        const p1 = params.length + 1;
        const p2 = params.length + 2;
        const p3 = params.length + 3;
        where.push(`(created_at < $${p1} OR (created_at = $${p2} AND id < $${p3}))`);
        params.push(cMs, cMs, i);
      }
      params.push(limit + 1);
      const sql =
        `SELECT * FROM outbound_deliveries ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY created_at DESC, id DESC LIMIT $${params.length}`;
      const res = await query(sql, params);
      const all = res.rows as unknown as OutboundDeliveryRow[];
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
      const p: OutboundSqlValue[] = [...params];
      const ph = () => `$${p.length + 1}`;
      const where: string[] = [`id = ${ph()}`];
      p.push(id);
      if (cas.expect.status !== undefined) {
        where.push(`status = ${ph()}`);
        p.push(cas.expect.status);
      }
      if (cas.expect.leaseToken !== undefined) {
        if (cas.expect.leaseToken === null) where.push('lease_token IS NULL');
        else {
          where.push(`lease_token COLLATE "C" = ${ph()}`);
          p.push(cas.expect.leaseToken);
        }
      }
      if (sets.length === 0) {
        const res = await query(`SELECT 1 FROM outbound_deliveries WHERE ${where.join(' AND ')}`, p);
        return res.rows.length > 0;
      }
      const res = await query(`UPDATE outbound_deliveries SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`, p);
      return res.rowCount === 1;
    },

    async claimOutboundDeliveries(request) {
      const { now: nowDate, limit, perSubscriptionLimit, leaseToken, leaseMs } = request;
      if (limit <= 0) return [];
      const nowMs = nowDate.getTime();
      const subs = new Map<string, { paused: boolean; disabled: boolean; timeoutMs: number | null }>();
      const subRes = await query(`SELECT * FROM outbound_subscriptions`);
      for (const row of subRes.rows as unknown as OutboundSubscriptionRow[]) {
        subs.set(row.id, {
          paused: Boolean(row.paused),
          disabled: Boolean(row.disabled),
          timeoutMs: num(row.timeout_ms),
        });
      }
      const candidateRes = await query(
        `SELECT d.* FROM outbound_deliveries d
         LEFT JOIN outbound_subscriptions s ON s.id = d.subscription_id
         WHERE (s.id IS NULL OR s.paused = false)
           AND (
             (d.status = 'pending' AND d.next_attempt_at <= $1)
             OR (d.status = 'inflight' AND d.lease_until IS NOT NULL AND d.lease_until < $2)
           )`,
        [nowMs, nowMs],
      );
      const candidates = (candidateRes.rows as unknown as OutboundDeliveryRow[]).map(rowToOutboundDelivery);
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
      const countRes = await query(
        `SELECT subscription_id, COUNT(*) AS c FROM outbound_deliveries WHERE status = 'inflight' GROUP BY subscription_id`,
      );
      for (const row of countRes.rows as Array<{ subscription_id: string; c: string | number }>) {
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
          const res = await query(
            `UPDATE outbound_deliveries
             SET status = 'inflight', attempts = attempts + 1, attempt_log_seq = $1, attempt_log_json = $2,
                 lease_token = $3, lease_until = $4
             WHERE id = $5 AND status = 'inflight' AND lease_until IS NOT NULL AND lease_until < $6
               AND attempt_log_seq = $7`,
            [seq, attemptLogToJson(log), leaseToken, leaseUntilMs, cur.id, nowMs, cur.attemptLogSeq],
          );
          applied = res.rowCount === 1;
        } else {
          const res = await query(
            `UPDATE outbound_deliveries
             SET status = 'inflight', attempts = attempts + 1, lease_token = $1, lease_until = $2
             WHERE id = $3 AND status = 'pending' AND next_attempt_at <= $4`,
            [leaseToken, leaseUntilMs, cur.id, nowMs],
          );
          applied = res.rowCount === 1;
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
      const res = await query(
        `UPDATE outbound_deliveries
         SET status = 'cancelled', reason = $1, finished_at = $2, lease_token = NULL, lease_until = NULL
         WHERE subscription_id = $3 AND status = 'pending'`,
        [request.reason, request.now.getTime(), request.subscriptionId],
      );
      return res.rowCount ?? 0;
    },

    async outboundStats() {
      let pending = 0;
      let inflight = 0;
      let dead = 0;
      const countRes = await query(
        `SELECT status, COUNT(*) AS c FROM outbound_deliveries WHERE status IN ('pending', 'inflight', 'dead') GROUP BY status`,
      );
      for (const row of countRes.rows as Array<{ status: string; c: string | number }>) {
        if (row.status === 'pending') pending = Number(row.c);
        else if (row.status === 'inflight') inflight = Number(row.c);
        else if (row.status === 'dead') dead = Number(row.c);
      }
      const oldestPending = await query(
        `SELECT MIN(created_at) AS m FROM outbound_deliveries WHERE status = 'pending'`,
      );
      const oldestDead = await query(
        `SELECT MIN(finished_at) AS m FROM outbound_deliveries WHERE status = 'dead' AND finished_at IS NOT NULL`,
      );
      const subsRes = await query(`SELECT COUNT(*) AS c FROM outbound_subscriptions`);
      const deadRes = await query(
        `SELECT subscription_id, COUNT(*) AS c FROM outbound_deliveries WHERE status = 'dead' GROUP BY subscription_id`,
      );
      const deadBySubscription: Record<string, number> = {};
      for (const row of deadRes.rows as Array<{ subscription_id: string; c: string | number }>) {
        deadBySubscription[row.subscription_id] = Number(row.c);
      }
      const pendingMs = num((oldestPending.rows[0] as { m: string | number | null } | undefined)?.m ?? null);
      const deadMs = num((oldestDead.rows[0] as { m: string | number | null } | undefined)?.m ?? null);
      const subscriptions = Number((subsRes.rows[0] as { c: string | number } | undefined)?.c ?? 0);
      const stats: OutboundStats = {
        pending,
        inflight,
        dead,
        oldestPendingAt: date(pendingMs),
        oldestDeadAt: date(deadMs),
        subscriptions,
        deadBySubscription,
      };
      return stats;
    },

    async pruneOutbound(filter) {
      const delRes = await query(
        `DELETE FROM outbound_deliveries
         WHERE status IN ('delivered', 'cancelled', 'discarded')
           AND finished_at IS NOT NULL AND finished_at < $1`,
        [filter.deliveriesBefore.getTime()],
      );
      const evRes = await query(
        `DELETE FROM outbound_events
         WHERE created_at < $1 AND fanout_done = true
           AND NOT EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.event_id = outbound_events.id)`,
        [filter.eventsBefore.getTime()],
      );
      const result: PruneOutboundResult = {
        deliveries: delRes.rowCount ?? 0,
        events: evRes.rowCount ?? 0,
      };
      return result;
    },

    // --- tasks ---
    async upsertTask(task) {
      await query(
        `INSERT INTO scheduled_tasks
          (name, runner, schedule_json, tz, config_json, input_schema, label, description, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, on_overlap, retry_count, last_run_id, timeout_ms, paused, disabled, disabled_by, file_managed, origin, meta_json, created_at, updated_at, scope)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
        ON CONFLICT (name) DO UPDATE SET
          runner        = EXCLUDED.runner,
          schedule_json = EXCLUDED.schedule_json,
          tz            = EXCLUDED.tz,
          config_json   = EXCLUDED.config_json,
          input_schema  = EXCLUDED.input_schema,
          label         = EXCLUDED.label,
          description   = EXCLUDED.description,
          next_run_at   = EXCLUDED.next_run_at,
          last_run_at   = EXCLUDED.last_run_at,
          locked_at     = EXCLUDED.locked_at,
          fail_count    = EXCLUDED.fail_count,
          priority      = EXCLUDED.priority,
          retry_json    = EXCLUDED.retry_json,
          on_overlap    = EXCLUDED.on_overlap,
          retry_count   = EXCLUDED.retry_count,
          last_run_id   = EXCLUDED.last_run_id,
          timeout_ms    = EXCLUDED.timeout_ms,
          paused        = EXCLUDED.paused,
          disabled      = EXCLUDED.disabled,
          disabled_by   = EXCLUDED.disabled_by,
          file_managed  = EXCLUDED.file_managed,
          origin        = EXCLUDED.origin,
          meta_json     = EXCLUDED.meta_json,
          updated_at    = EXCLUDED.updated_at`,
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
          task.paused,
          task.disabled,
          task.disabledBy ?? null,
          task.fileManaged === false ? false : true,
          task.origin ?? null,
          jsonString(task.meta ?? null),
          now(),
          now(),
          currentScope(),
        ],
      );
    },

    async getTask(name) {
      const res = await query(`SELECT * FROM scheduled_tasks WHERE name = $1`, [name]);
      const row = res.rows[0] as TaskRow | undefined;
      return row ? rowToTask(row) : null;
    },

    async listTasks(filter: TaskListFilter = {}) {
      const res = await query(`SELECT * FROM scheduled_tasks ORDER BY name LIMIT $1 OFFSET $2`, [
        Math.min(filter.limit ?? 100, 1000),
        filter.offset ?? 0,
      ]);
      return (res.rows as unknown as TaskRow[]).map(rowToTask);
    },

    async deleteTask(name) {
      await query(`DELETE FROM scheduled_tasks WHERE name = $1`, [name]);
    },

    // --- schedules ---
    async createSchedule(schedule) {
      // dedupKey is the stable handle for imperative upserts: a create whose
      // dedupKey already exists updates that row (id preserved), never a dup.
      if (schedule.dedupKey !== null && schedule.dedupKey !== undefined) {
        const res = await query(`SELECT * FROM schedules WHERE dedup_key = $1`, [schedule.dedupKey]);
        const existing = res.rows[0] as ScheduleRow | undefined;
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
      await query(`DELETE FROM schedules WHERE id = $1`, [id]);
    },

    async listSchedules(filter: ScheduleListFilter = {}) {
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (filter.taskName !== undefined) {
        where.push('task_name = $' + (params.length + 1));
        params.push(filter.taskName);
      }
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;
      const sql =
        `SELECT * FROM schedules ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY id LIMIT $${limitIdx} OFFSET $${offsetIdx}`;
      params.push(Math.min(filter.limit ?? 100, 1000), filter.offset ?? 0);
      const res = await query(sql, params);
      return (res.rows as unknown as ScheduleRow[]).map(rowToSchedule);
    },

    // --- schedule tick loop ---
    async listDueSchedules(nowDate) {
      const res = await query(
        `SELECT * FROM schedules
         WHERE next_run_at IS NOT NULL AND next_run_at <= $1
           AND locked_at IS NULL AND paused = false AND disabled = false
           AND NOT EXISTS (
             SELECT 1 FROM schedules s2 WHERE s2.task_name = schedules.task_name AND s2.locked_at IS NOT NULL
           )
         ORDER BY priority DESC, next_run_at ASC`,
        [nowDate.getTime()],
      );
      return (res.rows as unknown as ScheduleRow[]).map(rowToSchedule);
    },

    async claimSchedule(id, at) {
      const res = await query(
        `UPDATE schedules SET locked_at = $1, updated_at = $2
         WHERE id = $3 AND locked_at IS NULL AND paused = false AND disabled = false
           AND NOT EXISTS (
             SELECT 1 FROM schedules s2 WHERE s2.task_name = schedules.task_name AND s2.locked_at IS NOT NULL
           )`,
        [at.getTime(), now(), id],
      );
      return res.rowCount === 1;
    },

    async completeSchedule(id, result) {
      await query(
        `UPDATE schedules
         SET next_run_at = $1, last_run_at = $2, locked_at = NULL,
             fail_count = fail_count + $3, retry_count = $4, last_run_id = $5, updated_at = $6
         WHERE id = $7`,
        [epoch(result.nextRunAt), result.lastRunAt.getTime(), result.failed ? 1 : 0, result.retryCount ?? 0, result.lastRunId ?? null, now(), id],
      );
    },

    async reapZombieScheduleLocks(olderThan) {
      const res = await query(
        `UPDATE schedules
         SET locked_at = NULL, fail_count = fail_count + 1, updated_at = $1
         WHERE locked_at IS NOT NULL AND locked_at < $2`,
        [now(), olderThan.getTime()],
      );
      return res.rowCount ?? 0;
    },

    async refreshScheduleLock(id, at) {
      const res = await query(
        `UPDATE schedules SET locked_at = $1, updated_at = $2
         WHERE id = $3 AND locked_at IS NOT NULL`,
        [at.getTime(), now(), id],
      );
      return (res.rowCount ?? 0) > 0;
    },

    async clearScheduleLocks() {
      const res = await query(
        `UPDATE schedules SET locked_at = NULL, updated_at = $1
         WHERE locked_at IS NOT NULL`,
        [now()],
      );
      return res.rowCount ?? 0;
    },

    // --- tick loop ---
    async listDueTasks(nowDate) {
      const res = await query(
        `SELECT * FROM scheduled_tasks
         WHERE next_run_at IS NOT NULL AND next_run_at <= $1
           AND locked_at IS NULL AND paused = false AND disabled = false
         ORDER BY priority DESC, next_run_at ASC`,
        [nowDate.getTime()],
      );
      return (res.rows as unknown as TaskRow[]).map(rowToTask);
    },

    async claimTask(name, at) {
      const res = await query(
        `UPDATE scheduled_tasks SET locked_at = $1, updated_at = $2
         WHERE name = $3 AND locked_at IS NULL AND paused = false AND disabled = false`,
        [at.getTime(), now(), name],
      );
      return res.rowCount === 1;
    },

    async completeTask(name, result) {
      await query(
        `UPDATE scheduled_tasks
         SET next_run_at = $1, last_run_at = $2, locked_at = NULL,
             fail_count = fail_count + $3, retry_count = $4, last_run_id = $5, updated_at = $6
         WHERE name = $7`,
        [epoch(result.nextRunAt), result.lastRunAt.getTime(), result.failed ? 1 : 0, result.retryCount ?? 0, result.lastRunId ?? null, now(), name],
      );
    },

    async reapZombieLocks(olderThan) {
      const res = await query(
        `UPDATE scheduled_tasks
         SET locked_at = NULL, fail_count = fail_count + 1, updated_at = $1
         WHERE locked_at IS NOT NULL AND locked_at < $2`,
        [now(), olderThan.getTime()],
      );
      return res.rowCount ?? 0;
    },

    async refreshLock(name, at) {
      await query(
        `UPDATE scheduled_tasks SET locked_at = $1, updated_at = $2
         WHERE name = $3 AND locked_at IS NOT NULL`,
        [at.getTime(), now(), name],
      );
    },

    async clearLocks() {
      const res = await query(
        `UPDATE scheduled_tasks SET locked_at = NULL, updated_at = $1
         WHERE locked_at IS NOT NULL`,
        [now()],
      );
      return res.rowCount ?? 0;
    },

    // --- run history ---
    async createRun(run) {
      await query(
        `INSERT INTO task_runs
          (id, task_name, runner, started_at, finished_at, status, data, result, error, progress, log, artifacts, worker_ref, attempt, "trigger", triggered_by, schedule_id, temporary, retry_of, scope)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
        [run.id, ...runValues(run), currentScope()],
      );
    },

    async getRun(runId) {
      return loadRun(runId);
    },

    async deleteRun(runId) {
      await query(`DELETE FROM task_runs WHERE id = $1`, [runId]);
    },

    async pruneRuns({ olderThan, temporary }) {
      const res = await query(
        `DELETE FROM task_runs
         WHERE finished_at IS NOT NULL AND finished_at < $1
           AND temporary = $2 AND status IN ('succeeded', 'failed', 'cancelled')`,
        [olderThan.getTime(), temporary],
      );
      return res.rowCount ?? 0;
    },

    async listRuns(filter: RunFilter = {}) {
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (filter.taskName !== undefined) {
        where.push('task_name = $' + (params.length + 1));
        params.push(filter.taskName);
      }
      if (filter.status !== undefined) {
        where.push('status = $' + (params.length + 1));
        params.push(filter.status);
      }
      if (filter.runner !== undefined) {
        where.push('runner = $' + (params.length + 1));
        params.push(filter.runner);
      }
      if (filter.scheduleId !== undefined) {
        where.push('schedule_id = $' + (params.length + 1));
        params.push(filter.scheduleId);
      }
      if (filter.retryOf !== undefined) {
        where.push('retry_of = $' + (params.length + 1));
        params.push(filter.retryOf);
      }
      // Start-time window, both bounds inclusive (epoch ms) — served by idx_runs_started.
      if (filter.since !== undefined) {
        where.push('started_at >= $' + (params.length + 1));
        params.push(filter.since.getTime());
      }
      if (filter.until !== undefined) {
        where.push('started_at <= $' + (params.length + 1));
        params.push(filter.until.getTime());
      }
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;
      const sql =
        `SELECT * FROM task_runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY started_at DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`;
      params.push(Math.min(filter.limit ?? 100, 1000), filter.offset ?? 0);
      const res = await query(sql, params);
      return (res.rows as unknown as RunRow[]).map(rowToRun);
    },

    async countRuns(filter: RunFilter = {}) {
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (filter.taskName !== undefined) {
        where.push('task_name = $' + (params.length + 1));
        params.push(filter.taskName);
      }
      if (filter.status !== undefined) {
        where.push('status = $' + (params.length + 1));
        params.push(filter.status);
      }
      if (filter.runner !== undefined) {
        where.push('runner = $' + (params.length + 1));
        params.push(filter.runner);
      }
      if (filter.scheduleId !== undefined) {
        where.push('schedule_id = $' + (params.length + 1));
        params.push(filter.scheduleId);
      }
      if (filter.retryOf !== undefined) {
        where.push('retry_of = $' + (params.length + 1));
        params.push(filter.retryOf);
      }
      if (filter.since !== undefined) {
        where.push('started_at >= $' + (params.length + 1));
        params.push(filter.since.getTime());
      }
      if (filter.until !== undefined) {
        where.push('started_at <= $' + (params.length + 1));
        params.push(filter.until.getTime());
      }
      const sql = `SELECT COUNT(*) AS c FROM task_runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
      const res = await query(sql, params);
      return Number(res.rows[0]?.c ?? 0);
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
      // ON CONFLICT (id) only handles the primary key; a dedupKey held by another
      // id trips UNIQUE(dedup_key) and rejects (no pre-scan race, no merge).
      await upsertWebhookRow(webhook);
    },

    async getWebhook(id) {
      return loadWebhook(id);
    },

    async updateWebhook(id, patch) {
      const { sets, params } = buildSets(WEBHOOK_COLUMNS, patch as Record<string, unknown>);
      if (sets.length === 0) return;
      params.push(id);
      await query(`UPDATE webhooks SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
    },

    async deleteWebhook(id) {
      await query(`DELETE FROM webhooks WHERE id = $1`, [id]);
    },

    async listWebhooks(filter = {}) {
      const res = await query(`SELECT * FROM webhooks ORDER BY id LIMIT $1 OFFSET $2`, [
        Math.min(filter.limit ?? 100, 1000),
        filter.offset ?? 0,
      ]);
      return (res.rows as unknown as WebhookRow[]).map(rowToWebhook);
    },

    // --- webhook deliveries ---
    async recordDelivery(delivery) {
      const res = await query(
        `INSERT INTO deliveries
          (id, webhook_id, delivery_id, received_at, status, reason, reason_code, payload_digest, payload_size, payload, schedule_id, data, scope)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (webhook_id, delivery_id) DO NOTHING`,
        [delivery.id, ...deliveryValues(delivery), currentScope()],
      );
      return { created: res.rowCount === 1 };
    },

    async getDeliveryByKey(webhookId, deliveryId) {
      const res = await query(`SELECT * FROM deliveries WHERE webhook_id = $1 AND delivery_id = $2`, [
        webhookId,
        deliveryId,
      ]);
      const row = res.rows[0] as DeliveryRow | undefined;
      return row ? rowToDelivery(row) : null;
    },

    async getDelivery(id) {
      return loadDelivery(id);
    },

    async listDeliveries(filter = {}) {
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (filter.webhookId !== undefined) {
        where.push('webhook_id = $' + (params.length + 1));
        params.push(filter.webhookId);
      }
      if (filter.status !== undefined) {
        where.push('status = $' + (params.length + 1));
        params.push(filter.status);
      }
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;
      const sql =
        `SELECT * FROM deliveries ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY received_at DESC, id ASC LIMIT $${limitIdx} OFFSET $${offsetIdx}`;
      params.push(Math.min(filter.limit ?? 100, 1000), filter.offset ?? 0);
      const res = await query(sql, params);
      return (res.rows as unknown as DeliveryRow[]).map(rowToDelivery);
    },

    async updateDelivery(id, cas) {
      const { sets, params } = buildSets(DELIVERY_COLUMNS, cas.patch as Record<string, unknown>);
      if (sets.length === 0) {
        const res = await query(`SELECT 1 FROM deliveries WHERE id = $1 AND status = $2`, [id, cas.expect]);
        return (res.rowCount ?? 0) > 0;
      }
      params.push(id, cas.expect);
      const res = await query(
        `UPDATE deliveries SET ${sets.join(', ')} WHERE id = $${params.length - 1} AND status = $${params.length}`,
        params,
      );
      return res.rowCount === 1;
    },

    async pruneDeliveries({ olderThan }) {
      const res = await query(
        `DELETE FROM deliveries
         WHERE status IN ('dispatched', 'filtered', 'rejected', 'skipped', 'failed')
           AND received_at < $1
           AND (schedule_id IS NULL OR NOT EXISTS (SELECT 1 FROM schedules s WHERE s.id = deliveries.schedule_id))`,
        [olderThan.getTime()],
      );
      return res.rowCount ?? 0;
    },

    // --- derived webhook slots ---
    async createDerivedSlot(schedule) {
      const res = await query(
        `INSERT INTO schedules
          (id, task_name, schedule_json, tz, data, external_id, dedup_key, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, on_overlap, retry_count, last_run_id, paused, disabled, disabled_by, file_managed, owner, created_at, updated_at, scope)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
         ON CONFLICT (id) DO NOTHING`,
        [...scheduleValues(schedule), Date.now(), Date.now(), currentScope()],
      );
      return { created: res.rowCount === 1 };
    },

    async pruneDerivedSlots() {
      const res = await query(
        `DELETE FROM schedules
         WHERE id LIKE 'wh:%' AND locked_at IS NULL
           AND NOT (
             EXISTS (SELECT 1 FROM deliveries d WHERE d.schedule_id = schedules.id AND d.status = 'scheduled')
             AND EXISTS (SELECT 1 FROM webhooks w WHERE w.id = split_part(schedules.id, ':', 2))
           )`,
      );
      return res.rowCount ?? 0;
    },

    // --- users (access, requirements:210) ---
    async createUser(user) {
      await query(
        `INSERT INTO users (id, scope, login, password_hash, role, created_at, disabled_at, last_login_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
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
      const res = await query(`SELECT * FROM users WHERE id = $1`, [id]);
      const row = res.rows[0] as UserRow | undefined;
      return row ? rowToUser(row) : null;
    },

    async getUserByLogin(login) {
      const res = await query(`SELECT * FROM users WHERE login = $1`, [login]);
      const row = res.rows[0] as UserRow | undefined;
      return row ? rowToUser(row) : null;
    },

    async listUsers(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const offset = filter.offset ?? 0;
      const res = await query(`SELECT * FROM users ORDER BY id LIMIT $1 OFFSET $2`, [limit, offset]);
      return (res.rows as unknown as UserRow[]).map(rowToUser);
    },

    async updateUser(user) {
      await query(
        `UPDATE users SET password_hash = $1, role = $2, disabled_at = $3, last_login_at = $4 WHERE id = $5`,
        [user.passwordHash, user.role, epoch(user.disabledAt), epoch(user.lastLoginAt), user.id],
      );
    },

    // --- API keys (access, requirements:211; trigger tokens = scope=trigger) ---
    async createApiKey(key) {
      assertApiKeyInvariant(key);
      await query(
        `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by, created_at, expires_at, revoked_at, last_used_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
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
      const res = await query(
        `SELECT k.*, CASE WHEN k.subject_user_id IS NULL THEN false ELSE COALESCE((SELECT u.disabled_at IS NOT NULL FROM users u WHERE u.id = k.subject_user_id), false) END AS subject_disabled
         FROM api_keys k WHERE k.key_hash = $1`,
        [keyHash],
      );
      const row = res.rows[0] as ApiKeyRow | undefined;
      if (!row) return null;
      return {
        key: rowToApiKey(row),
        subjectDisabledAt: row.subject_disabled === true || Number(row.subject_disabled ?? 0) === 1,
      };
    },

    async listApiKeys(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.scope !== undefined) {
        params.push(filter.scope);
        where.push(`key_scope = $${params.length}`);
      }
      if (filter.taskName !== undefined) {
        params.push(filter.taskName);
        where.push(`task_name = $${params.length}`);
      }
      if (filter.subjectUserId !== undefined) {
        params.push(filter.subjectUserId);
        where.push(`subject_user_id = $${params.length}`);
      }
      params.push(limit, filter.offset ?? 0);
      const res = await query(
        `SELECT * FROM api_keys${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return (res.rows as unknown as ApiKeyRow[]).map(rowToApiKey);
    },

    async revokeApiKey(id, revokedAt = new Date()) {
      await query(`UPDATE api_keys SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
    },

    async touchApiKey(id, at) {
      await query(`UPDATE api_keys SET last_used_at = $1 WHERE id = $2`, [at.getTime(), id]);
    },

    // --- sessions (access, requirements:210) ---
    async createSession(session) {
      await query(
        `INSERT INTO sessions (id, scope, user_id, token_hash, created_at, last_seen_at, expires_at, revoked_at, ip, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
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
      const res = await query(
        `SELECT s.*, u.login AS u_login, u.role AS u_role, u.disabled_at AS u_disabled_at
         FROM sessions s LEFT JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1`,
        [tokenHash],
      );
      const row = res.rows[0] as SessionRow | undefined;
      if (!row || row.u_login === null || row.u_login === undefined) return null;
      return {
        session: rowToSession(row),
        login: row.u_login,
        role: row.u_role as UserRole,
        subjectDisabledAt: row.u_disabled_at !== null && row.u_disabled_at !== undefined,
      };
    },

    async touchSession(id, at) {
      await query(`UPDATE sessions SET last_seen_at = $1 WHERE id = $2`, [at.getTime(), id]);
    },

    async listSessions(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.userId !== undefined) {
        params.push(filter.userId);
        where.push(`user_id = $${params.length}`);
      }
      params.push(limit, filter.offset ?? 0);
      const res = await query(
        `SELECT * FROM sessions${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return (res.rows as unknown as SessionRow[]).map(rowToSession);
    },

    async revokeSession(id, revokedAt = new Date()) {
      await query(`UPDATE sessions SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
    },

    async revokeUserSessions(userId, revokedAt = new Date()) {
      const res = await query(
        `UPDATE sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`,
        [revokedAt.getTime(), userId],
      );
      return res.rowCount ?? 0;
    },

    // --- trigger tokens (legacy aliases over api_keys scope=trigger; dual-write to trigger_tokens) ---
    async createTriggerToken(token) {
      assertApiKeyInvariant({ scope: 'trigger', taskName: token.taskName });
      try {
        await query(
          `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by, created_at, expires_at, revoked_at, last_used_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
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
        if ((err as { code?: string } | null)?.code !== '23505') throw err;
        const res = await query(`SELECT id, key_scope, task_name FROM api_keys WHERE key_hash = $1`, [
          token.tokenHash,
        ]);
        const existing = res.rows[0] as { id: string; key_scope: string; task_name: string | null } | undefined;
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
      // upsert on id — an update never overwrites the stored token_hash
      await query(
        `INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at, expires_at, revoked_at, last_used_at, scope)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO UPDATE SET
           task_name = EXCLUDED.task_name,
           label = EXCLUDED.label,
           expires_at = EXCLUDED.expires_at,
           revoked_at = EXCLUDED.revoked_at,
           last_used_at = EXCLUDED.last_used_at`,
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
      const keyRes = await query(
        `SELECT * FROM api_keys WHERE key_hash = $1 AND key_scope = 'trigger'`,
        [tokenHash],
      );
      const keyRow = keyRes.rows[0] as ApiKeyRow | undefined;
      if (keyRow) return apiKeyToTriggerToken(rowToApiKey(keyRow));
      const res = await query(`SELECT * FROM trigger_tokens WHERE token_hash = $1`, [tokenHash]);
      const row = res.rows[0] as TriggerTokenRow | undefined;
      return row ? rowToTriggerToken(row) : null;
    },

    async listTriggerTokens(filter = {}) {
      const limit = Math.min(filter.limit ?? 100, 1000);
      const offset = filter.offset ?? 0;
      const keyRes = await query(`SELECT * FROM api_keys WHERE key_scope = 'trigger' ORDER BY id`);
      const keys = (keyRes.rows as unknown as ApiKeyRow[]).map((r) => apiKeyToTriggerToken(rowToApiKey(r)));
      const known = new Set(keys.map((k) => k.id));
      const legacyRes = await query(`SELECT * FROM trigger_tokens ORDER BY id`);
      const legacy = (legacyRes.rows as unknown as TriggerTokenRow[])
        .map(rowToTriggerToken)
        .filter((t) => !known.has(t.id));
      const all = [...keys, ...legacy].sort((a, b) => a.id.localeCompare(b.id));
      return all.slice(offset, offset + limit);
    },

    async revokeTriggerToken(id, revokedAt = new Date()) {
      await query(`UPDATE api_keys SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
      await query(`UPDATE trigger_tokens SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
    },

    async touchTriggerToken(id, at) {
      await query(`UPDATE api_keys SET last_used_at = $1 WHERE id = $2`, [at.getTime(), id]);
      await query(`UPDATE trigger_tokens SET last_used_at = $1 WHERE id = $2`, [at.getTime(), id]);
    },

    // --- runtime policy (task:5785) ---
    async getPolicy(id) {
      const res = await query(`SELECT id, data, updated_at FROM policy WHERE id = $1`, [id]);
      const row = res.rows[0] as { id: string; data: string; updated_at: string | number } | undefined;
      if (!row) return null;
      return { id: row.id, data: json(row.data), updatedAt: new Date(Number(row.updated_at)) };
    },

    async putPolicy(policy) {
      await query(
        `INSERT INTO policy (id, data, updated_at, scope) VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
        [policy.id, JSON.stringify(policy.data ?? null), Date.now(), currentScope()],
      );
    },

    // --- secret store (task:5786) ---
    async putSecret(secret) {
      await query(
        `INSERT INTO secrets (name, scope, ciphertext, key_version, updated_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (name) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, key_version = EXCLUDED.key_version,
           updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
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
      const res = await query(
        `SELECT name, ciphertext, key_version, updated_by, created_at, updated_at FROM secrets WHERE name = $1`,
        [name],
      );
      const row = res.rows[0] as
        | {
            name: string;
            ciphertext: string;
            key_version: number | string;
            updated_by: string | null;
            created_at: number | string;
            updated_at: number | string;
          }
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
      const res = await query(
        `SELECT name, ciphertext, key_version, updated_by, created_at, updated_at FROM secrets ORDER BY name`,
      );
      return (
        res.rows as Array<{
          name: string;
          ciphertext: string;
          key_version: number | string;
          updated_by: string | null;
          created_at: number | string;
          updated_at: number | string;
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
      await query(`DELETE FROM secrets WHERE name = $1`, [name]);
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
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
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
        params.push(filter.action);
        where.push(`action = $${params.length}`);
      }
      if (filter.taskName !== undefined) {
        params.push(filter.taskName);
        where.push(`task_name = $${params.length}`);
      }
      if (filter.sourceId !== undefined) {
        params.push(filter.sourceId);
        where.push(`source_id = $${params.length}`);
      }
      if (filter.actor !== undefined) {
        params.push(filter.actor);
        where.push(`actor = $${params.length}`);
      }
      if (filter.from !== undefined) {
        params.push(filter.from.getTime());
        where.push(`at >= $${params.length}`);
      }
      if (filter.to !== undefined) {
        params.push(filter.to.getTime());
        where.push(`at <= $${params.length}`);
      }
      params.push(limit);
      const res = await query(
        `SELECT id, at, actor, action, source_id, task_name, digest_from, digest_to, detail FROM source_audit${
          where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
        } ORDER BY at DESC, id DESC LIMIT $${params.length}`,
        params,
      );
      return (res.rows as Array<Record<string, unknown>>).map((r) => ({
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
      const res = await query(`DELETE FROM source_audit WHERE at < $1`, [before.getTime()]);
      return res.rowCount ?? 0;
    },

    // --- sources (task:5788) ---
    async putSource(source) {
      await query(
        `INSERT INTO sources (id, scope, type, state, last_error, data, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET type = EXCLUDED.type, state = EXCLUDED.state,
           last_error = EXCLUDED.last_error, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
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
      const res = await query(
        `SELECT id, type, state, last_error, data, created_at, updated_at FROM sources WHERE id = $1`,
        [id],
      );
      const row = res.rows[0] as Record<string, unknown> | undefined;
      return row ? rowToSource(row) : null;
    },

    async listSources() {
      const res = await query(
        `SELECT id, type, state, last_error, data, created_at, updated_at FROM sources ORDER BY id`,
      );
      return (res.rows as Array<Record<string, unknown>>).map(rowToSource);
    },

    async deleteSource(id) {
      await query(`DELETE FROM sources WHERE id = $1`, [id]);
    },

    // --- source push tokens (task:5791) ---
    async putSourceToken(token) {
      await query(
        `INSERT INTO source_tokens (id, scope, source_id, label, token_hash, created_at, revoked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label, revoked_at = EXCLUDED.revoked_at`,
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
      const res = await query(`SELECT * FROM source_tokens WHERE token_hash = $1`, [tokenHash]);
      const row = res.rows[0] as Record<string, unknown> | undefined;
      return row ? rowToSourceToken(row) : null;
    },

    async listSourceTokens(sourceId) {
      const res =
        sourceId === undefined
          ? await query(`SELECT * FROM source_tokens ORDER BY id`)
          : await query(`SELECT * FROM source_tokens WHERE source_id = $1 ORDER BY id`, [sourceId]);
      return (res.rows as Array<Record<string, unknown>>).map(rowToSourceToken);
    },

    async revokeSourceToken(id, revokedAt = new Date()) {
      await query(`UPDATE source_tokens SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL`, [
        revokedAt.getTime(),
        id,
      ]);
    },

    // --- source task drift ---
    async putSourceTaskDrift(record) {
      await query(
        `INSERT INTO source_task_drift (source_id, task_name, digest, scope, rejected_at, rejected_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (source_id, task_name, digest) DO UPDATE SET rejected_at = EXCLUDED.rejected_at,
           rejected_by = EXCLUDED.rejected_by`,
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
      const params: unknown[] = [];
      let where = '';
      if (sourceId !== undefined) {
        params.push(sourceId);
        where = ` WHERE source_id = $1`;
      }
      const res = await query(
        `SELECT source_id, task_name, digest, rejected_at, rejected_by FROM source_task_drift${where} ORDER BY source_id, task_name, digest`,
        params,
      );
      return (res.rows as Array<Record<string, unknown>>).map((r) => ({
        sourceId: String(r.source_id),
        taskName: String(r.task_name),
        digest: String(r.digest),
        rejectedBy: (r.rejected_by as string | null) ?? null,
        rejectedAt: new Date(Number(r.rejected_at)),
      }));
    },

    async deleteSourceTaskDrift(sourceId, taskName, digest) {
      await query(
        `DELETE FROM source_task_drift WHERE source_id = $1 AND task_name = $2 AND digest = $3`,
        [sourceId, taskName, digest],
      );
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
