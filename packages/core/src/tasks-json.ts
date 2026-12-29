import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { AlertsConfig } from './alerts.js';
import { nextRun } from './cron.js';
import { parseSchedule } from './human.js';
import type { Schedule } from './human.js';
import { assertValidInputSchema, validateInput } from './input-schema.js';
import { MappingValidationError, validateFilter, validateTemplate } from './mapping.js';
import { mirrorWebhookState } from './engine.js';
import { OutboundError, validateOutboundSubscription } from './outbound/ssrf.js';
import type { Storage } from './storage.js';
import type {
  DisabledBy,
  OutboundSubscriptionRecord,
  OverlapPolicy,
  RetryPolicy,
  RunStatus,
  ScheduleRecord,
  TaskRecord,
  WebhookFilter,
  WebhookProvider,
  WebhookProviderConfig,
  WebhookRecord,
  WebhookTemplate,
} from './types.js';

/**
 * One entry of a tasks.json file — the desired-state contract.
 *
 * The schedule kind is explicit in the file (a keyed object, books-style):
 * `{ "cron": "0 9 * * *" }`, `{ "interval": "every 5 minutes" }`,
 * `{ "once": "tomorrow at noon" }`. Books parity: `timezone` may sit inside the
 * cron object and is hoisted to the entry's `tz`. `label`/`description` are
 * metadata for humans / the future admin UI — the engine ignores them.
 *
 * Schedule-as-entity (2026-08-18): a task declares ONE OR MORE schedules via
 * `schedules: [...]`, each with its own `data`/policy (books pain: one task,
 * N sellers — one schedule per seller). The legacy `schedule` key is REMOVED —
 * a file that still uses it fails at load with «use schedules: [...]».
 */
export interface TaskDefinition {
  name: string;
  /** Per-task runner selection. Default: 'http'. */
  runner?: string;
  /**
   * REMOVED (schedule-as-entity, decision 2026-08-18). The legacy single-
   * schedule key is cut: presence → fail-fast «use schedules: [...]». Kept in
   * the type so the rejection is explicit, not a silent ignore.
   */
  schedule?: ScheduleDef;
  /**
   * One or more schedule instances of this task. Each element is one firing
   * rule with its own data/policy. Omit (or empty array) → trigger-only task
   * (no cron — launched manually / from the API).
   *
   * NOTE (slice 1): the engine still drives the task's PRIMARY (first)
   * schedule until slice 2 moves the tick loop onto schedule rows — a
   * single-schedule task is bit-identical to v1; multi-schedule tasks store
   * all schedules but the engine fires the first until slice 2.
   */
  schedules?: ScheduleEntry[];
  /** IANA timezone. Default: 'UTC'. Applies to entries that don't set their own. */
  tz?: string;
  /** Runner-specific config, validated per runner at load time (fail fast). */
  config: Record<string, unknown>;
  /**
   * JSON Schema for run `data` (tenant params) — task:1658 (Р10). The schema
   * is shape-checked at load (fail-fast); every declared schedule's `data` is
   * validated against it with defaults applied (a mismatch fails the file).
   * The same schema is enforced by the admin API on imperative schedule
   * create/update and run_once, and drives UI/MCP form rendering.
   */
  inputSchema?: unknown;
  /**
   * Task-level scheduling priority (default for entries that don't override;
   * slice 3 resolves entry ?? task). Higher runs first among due tasks.
   */
  priority?: number;
  /**
   * Task-level retry policy (default for entries that don't override; slice 3
   * resolves entry ?? task). On failure, retry up to `maxAttempts` total
   * attempts with `backoffMs` (× `multiplier` per retry).
   */
  retry?: RetryPolicy;
  /**
   * What happens when a slot comes due while a run of this task is still alive
   * (entry ?? task, terminal default `skip`). Manual runs take no schedule
   * lock, so this is the only guard against running beside them.
   */
  onOverlap?: OverlapPolicy;
  /**
   * Run-deadline contract: force-termination timeout in ms from run start.
   * `-1` = never auto-terminate (only manual cancel); `> 0` = force-fail the
   * run after this many ms. Absent = the engine's ceiling (`pollTimeoutMs`,
   * 25 min by default) — the guard against a silent hung worker (issue:251).
   */
  timeoutMs?: number;
  label?: string;
  /**
   * Per-task status-alert routing override (see the root `alerts` block in
   * {@link TasksJsonFile}). Field-wise merge over the root config — the task
   * wins; arrays REPLACE (`on: []` = silence this task). A task `webhook`
   * override routes to THAT channel (multi-channel escape hatch).
   */
  alerts?: Partial<AlertsConfig>;
  description?: string;
  /**
   * Incoming webhook declarations (task:5551, requirements:162). File-managed:
   * `id = wh_<sha256(taskName NUL dedupKey)[:24]>`, `dedupKey` required and
   * globally unique across the file, `template`/`filter` validated eagerly.
   */
  webhooks?: WebhookDeclaration[];
}

/** One `webhooks[]` entry in a task definition (task:5551, requirements:162). */
export interface WebhookDeclaration {
  provider: WebhookProvider;
  providerConfig?: WebhookProviderConfig;
  filter?: WebhookFilter | null;
  template?: WebhookTemplate | null;
  dedupKey: string;
  secret: string;
  previousSecret?: string;
  priority?: number;
  retry?: RetryPolicy;
}

/** The legacy single-schedule shape — rejected at load (use `schedules`). */
export type ScheduleDef =
  | { cron: string; timezone?: string }
  | { interval: string }
  | { once: string };

/** Per-schedule extras shared by every schedule kind in `schedules: [...]`. */
export interface ScheduleEntryBase {
  /** Run parameters — a schedule-fired run dispatches with THIS data (tenant params: idSeller, …). */
  data?: unknown;
  /** Tenant key (userId/orgId) — multi-tenancy from the first line. */
  externalId?: string;
  /** Idempotent upsert key — a second create with the same key updates, never duplicates. */
  dedupKey?: string;
  /** Schedule-level retry override (slice 3 resolves schedule ?? task). */
  retry?: RetryPolicy;
  /** Schedule-level priority override (slice 3 resolves schedule ?? task). Default: 0. */
  priority?: number;
  /** Schedule-level overlap-policy override (resolves schedule ?? task ?? `skip`). */
  onOverlap?: OverlapPolicy;
}

export type ScheduleEntry = ScheduleEntryBase &
  ({ cron: string; timezone?: string } | { interval: string } | { once: string });

export interface TasksJsonFile {
  tasks: TaskDefinition[];
  /**
   * Optional per-runner sandbox ceilings — the runner-level `allowedTools`
   * (what each runner may ever run). Keys are runner names
   * (`process`/`docker`/`ssh`/`mcp`/`http`). A task whose `config.allowedTools`
   * is not a subset of its runner's ceiling fails at load.
   */
  runners?: Record<string, RunnerCeilings>;
  /**
   * Optional platform-level status alerts (webhook) — see createAlerts.
   * The daemon reads it exactly like `runners`; a programmatic
   * `createDaemon({ alerts })` option overrides the file.
   */
  alerts?: AlertsConfig;
  /**
   * Optional file-managed outbound webhook subscriptions (canon §23 C12):
   * runtime subscriptions are never touched by sync; env placeholders are
   * resolved only in `secret` and header values.
   */
  subscriptions?: SubscriptionDeclaration[];
}

/** One `subscriptions[]` entry of tasks.json (canon §23 C12). */
export interface SubscriptionDeclaration {
  dedupKey: string;
  url: string;
  secret: string;
  types: string[];
  taskNames?: string[];
  externalIds?: string[];
  headers?: Record<string, string>;
  allowPrivate?: boolean;
  timeoutMs?: number;
  paused?: boolean;
}

/** Runner-level sandbox ceiling from the `runners` block of tasks.json. */
export interface RunnerCeilings {
  /** Tools this runner may ever run (exact or trailing-`*`; per-runner spec format). */
  allowedTools?: string[];
}

const SCHEDULE_KEYS = ['cron', 'interval', 'once'] as const;

class TasksJsonError extends Error {
  constructor(taskName: string | null, detail: string) {
    super(taskName === null ? `tasks.json: ${detail}` : `tasks.json: task "${taskName}": ${detail}`);
    this.name = 'TasksJsonError';
  }
}

function fail(name: string, detail: string): never {
  throw new TasksJsonError(name, detail);
}

/** Root-block failure — `tasks.json: "alerts".…` (no task context to name). */
function failRoot(detail: string): never {
  throw new TasksJsonError(null, detail);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

/**
 * Resolve one `schedules` element into an engine Schedule + effective tz.
 * Validates: exactly one schedule key, key/value kind match, timezone only on
 * cron, no tz/timezone conflict, per-entry tenant fields (externalId/dedupKey)
 * and policy (retry/priority). `tz` is the entry's effective default (the
 * task's tz for declarative files, the API-supplied tz for imperative ones).
 */
function resolveEntry(taskName: string, tz: string | undefined, raw: unknown, now: Date): ParsedEntry {
  if (!isPlainObject(raw)) {
    fail(taskName, 'every schedules element must be an object with exactly one of "cron" | "interval" | "once"');
  }
  const sched = raw as Record<string, unknown>;

  const keys = SCHEDULE_KEYS.filter((k) => sched[k] !== undefined);
  if (keys.length !== 1) {
    fail(
      taskName,
      `schedules element must have exactly one of "cron" | "interval" | "once" (found ${keys.length === 0 ? 'none' : keys.join(', ')})`,
    );
  }
  const key = keys[0]!;
  const value = sched[key];
  if (!isNonEmptyString(value)) fail(taskName, `schedules.${key} must be a non-empty string`);

  let effectiveTz = tz ?? 'UTC';
  const innerTz = sched.timezone;
  if (innerTz !== undefined) {
    if (key !== 'cron') fail(taskName, 'timezone is only valid on cron schedules');
    if (!isNonEmptyString(innerTz)) fail(taskName, 'schedules.timezone must be a non-empty string');
    // r8 #4 F1: hoist, never conflict — the entry sets its own tz, so it wins
    // over the task/API default (docs 03.tasks § Schedule kinds: task tz
    // "applies to schedules that don't set their own").
    effectiveTz = innerTz;
  }

  const schedule = parseSchedule(value, { now, tz: effectiveTz });
  if (schedule.kind !== key) {
    fail(taskName, `schedule key "${key}" does not match value (parsed as ${schedule.kind})`);
  }

  const priority = sched.priority;
  if (priority !== undefined && (!isPositiveInt(priority) && priority !== 0)) {
    fail(taskName, 'schedules.priority must be a non-negative integer');
  }
  validateRetry(taskName, 'schedules.retry', sched.retry);
  validateOverlap(taskName, 'schedules.onOverlap', sched.onOverlap);
  const externalId = sched.externalId;
  if (externalId !== undefined && !isNonEmptyString(externalId)) {
    fail(taskName, 'schedules.externalId must be a non-empty string');
  }
  const dedupKey = sched.dedupKey;
  if (dedupKey !== undefined && !isNonEmptyString(dedupKey)) {
    fail(taskName, 'schedules.dedupKey must be a non-empty string');
  }

  return {
    schedule,
    tz: effectiveTz,
    data: sched.data ?? null,
    externalId: externalId ?? null,
    dedupKey: dedupKey ?? null,
    retry: (sched.retry as RetryPolicy | undefined) ?? null,
    onOverlap: (sched.onOverlap as OverlapPolicy | undefined) ?? null,
    // keep "unset" distinguishable from an explicit 0 — toSchedules / the API
    // materialize entry ?? task default, and 0 ?? task.priority would swallow
    // the inheritance (F1).
    priority: priority as number | undefined,
  };
}

/**
 * Validate ONE imperative schedule entry (admin `POST /schedules`): exactly one
 * of cron|interval|once, timezone rules, per-entry tenant fields and policy.
 * `tz` is the default effective tz (the API passes the task's tz).
 */
export function parseScheduleEntry(
  taskName: string,
  entry: unknown,
  options: { now: Date; tz?: string },
): ParsedEntry {
  return resolveEntry(taskName, options.tz, entry, options.now);
}

/** Fail-fast per-runner config validation at load time — a typo must not become silent failed runs. */
function validateConfig(def: TaskDefinition): void {
  if (!isPlainObject(def.config)) fail(def.name, 'config must be an object');

  const runner = def.runner ?? 'http';
  if (runner === 'http') {
    const { url, method, headers, timeoutMs, auth } = def.config as Record<string, unknown>;
    if (!isNonEmptyString(url)) fail(def.name, 'config.url is required (http runner)');
    if (method !== undefined && typeof method !== 'string') fail(def.name, 'config.method must be a string');
    if (headers !== undefined && !isPlainObject(headers)) fail(def.name, 'config.headers must be an object');
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      fail(def.name, 'config.timeoutMs must be a positive number');
    }
    if (auth !== undefined) {
      if (!isPlainObject(auth)) fail(def.name, 'config.auth must be an object');
      else {
        const { apiKey, header } = auth as Record<string, unknown>;
        if (!isNonEmptyString(apiKey)) fail(def.name, 'config.auth.apiKey is required (non-empty string)');
        if (header !== undefined && typeof header !== 'string') fail(def.name, 'config.auth.header must be a string');
      }
    }
  } else if (runner === 'docker') {
    const { image } = def.config as Record<string, unknown>;
    if (!isNonEmptyString(image)) fail(def.name, 'config.image is required (docker runner)');
  }
  // unknown runner names: no shape check — custom runner seam (embedded use).
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

/** Fail-fast validation of one retry policy object at any level (task or schedule entry). */
function validateRetry(taskName: string, field: string, retry: unknown): void {
  if (retry === undefined) return;
  if (!isPlainObject(retry)) fail(taskName, `${field} must be an object`);
  const { maxAttempts, backoffMs, multiplier } = retry as Record<string, unknown>;
  if (!isPositiveInt(maxAttempts)) fail(taskName, `${field}.maxAttempts must be a positive integer (total attempts budget)`);
  if (typeof backoffMs !== 'number' || !Number.isFinite(backoffMs) || backoffMs < 0) {
    fail(taskName, `${field}.backoffMs must be a non-negative number`);
  }
  if (multiplier !== undefined && (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier < 1)) {
    fail(taskName, `${field}.multiplier must be >= 1 (1 = fixed backoff)`);
  }
}

/** Fail-fast validation of an overlap policy at any level (task or schedule entry). */
function validateOverlap(taskName: string, field: string, value: unknown): void {
  if (value === undefined) return;
  if (value !== 'skip' && value !== 'queue' && value !== 'cancel') {
    fail(taskName, `${field} must be one of "skip" | "queue" | "cancel"`);
  }
}

/** Fail-fast validation of the task-level engine policy fields (priority / retry / onOverlap). */
function validateEnginePolicy(def: TaskDefinition): void {
  if (def.priority !== undefined && (!isPositiveInt(def.priority) && def.priority !== 0)) {
    fail(def.name, 'priority must be a non-negative integer');
  }
  validateRetry(def.name, 'retry', def.retry);
  validateOverlap(def.name, 'onOverlap', def.onOverlap);
  const timeoutMs = def.timeoutMs;
  if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || (timeoutMs !== -1 && timeoutMs <= 0))) {
    fail(def.name, 'timeoutMs must be -1 (never auto-terminate) or a positive number of milliseconds');
  }
}

const WEBHOOK_PROVIDERS: readonly WebhookProvider[] = ['generic', 'github', 'stripe', 'telegram'];
const WEBHOOK_DECL_KEYS = new Set([
  'provider',
  'providerConfig',
  'filter',
  'template',
  'dedupKey',
  'secret',
  'previousSecret',
  'priority',
  'retry',
]);

/** Deterministic file-webhook id (K1): `wh_<sha256(taskName NUL dedupKey)[:24]>`. */
export function webhookIdFor(taskName: string, dedupKey: string): string {
  return 'wh_' + createHash('sha256').update(`${taskName}\0${dedupKey}`).digest('hex').slice(0, 24);
}

function validateOneWebhookDeclaration(taskName: string, raw: unknown, where: string): void {
  if (!isPlainObject(raw)) fail(taskName, `${where} must be an object`);
  for (const key of Object.keys(raw)) {
    if (!WEBHOOK_DECL_KEYS.has(key)) fail(taskName, `${where}: unknown field "${key}"`);
  }
  const provider = raw.provider;
  if (typeof provider !== 'string' || !WEBHOOK_PROVIDERS.includes(provider as WebhookProvider)) {
    fail(taskName, `${where}.provider must be one of ${WEBHOOK_PROVIDERS.join('|')}`);
  }
  if (raw.providerConfig !== undefined) {
    if (!isPlainObject(raw.providerConfig)) fail(taskName, `${where}.providerConfig must be an object`);
    for (const key of Object.keys(raw.providerConfig)) {
      if (key !== 'toleranceSeconds') fail(taskName, `${where}.providerConfig: unknown field "${key}"`);
    }
    const tol = raw.providerConfig.toleranceSeconds;
    if (tol !== undefined && (typeof tol !== 'number' || !Number.isFinite(tol) || tol <= 0)) {
      fail(taskName, `${where}.providerConfig.toleranceSeconds must be a positive number`);
    }
  }
  if (!isNonEmptyString(raw.dedupKey)) fail(taskName, `${where}.dedupKey is required (non-empty string)`);
  if (typeof raw.secret !== 'string' || raw.secret.length === 0) {
    fail(taskName, `${where}.secret must be a non-empty string`);
  }
  if (
    raw.previousSecret !== undefined &&
    raw.previousSecret !== null &&
    (typeof raw.previousSecret !== 'string' || raw.previousSecret.length === 0)
  ) {
    fail(taskName, `${where}.previousSecret must be a non-empty string`);
  }
  if (raw.priority !== undefined && raw.priority !== 0 && !isPositiveInt(raw.priority)) {
    fail(taskName, `${where}.priority must be a non-negative integer`);
  }
  validateRetry(taskName, `${where}.retry`, raw.retry);
  try {
    validateTemplate(raw.template as WebhookTemplate | null | undefined);
  } catch (e) {
    if (e instanceof MappingValidationError) fail(taskName, `${where}.template: ${e.message}`);
    throw e;
  }
  try {
    validateFilter(raw.filter as WebhookFilter | null | undefined);
  } catch (e) {
    if (e instanceof MappingValidationError) fail(taskName, `${where}.filter: ${e.message}`);
    throw e;
  }
}

function validateWebhookDeclarations(taskName: string, raw: unknown): void {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) fail(taskName, 'webhooks must be an array');
  raw.forEach((entry, i) => validateOneWebhookDeclaration(taskName, entry, `webhooks[${i}]`));
}

const ENV_PLACEHOLDER_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/**
 * Resolve `${ENV_VAR}` placeholders in a webhook secret (task:5552). File load
 * path only: an unset variable fails fast naming the VARIABLE (never a value).
 */
function resolveSecretEnv(taskName: string, where: string, value: string, env: NodeJS.ProcessEnv): string {
  if (!value.includes('${')) return value;
  let leftover = value;
  const resolved = value.replace(ENV_PLACEHOLDER_RE, (_m, name: string) => {
    leftover = leftover.replace(`\${${name}}`, '');
    const v = env[name];
    if (v === undefined) {
      fail(taskName, `${where} references unset environment variable "${name}"`);
    }
    if (v === '') {
      // An empty env var would silently become an empty HMAC key.
      fail(taskName, `${where} references empty environment variable "${name}"`);
    }
    return v;
  });
  if (leftover.includes('${')) {
    fail(taskName, `${where} has a malformed environment placeholder (expected \${ENV_VAR})`);
  }
  return resolved;
}

/**
 * Validate every `webhooks[]` declaration and check file-wide `dedupKey`
 * uniqueness WITHOUT resolving env (task:5553: sync retires removed webhooks
 * before it touches the secrets of the present ones).
 */
function collectWebhookDecls(defs: TaskDefinition[]): { taskName: string; where: string; decl: WebhookDeclaration }[] {
  const out: { taskName: string; where: string; decl: WebhookDeclaration }[] = [];
  const dedupOwners = new Map<string, string>();
  for (const def of defs) {
    const taskName = typeof def.name === 'string' ? def.name : '<unnamed>';
    validateWebhookDeclarations(taskName, def.webhooks);
    for (const [i, decl] of (def.webhooks ?? []).entries()) {
      const where = `webhooks[${i}]`;
      const owner = dedupOwners.get(decl.dedupKey);
      if (owner !== undefined) {
        fail(taskName, `duplicate webhooks.dedupKey "${decl.dedupKey}" in ${where} (also used by task "${owner}")`);
      }
      dedupOwners.set(decl.dedupKey, taskName);
      out.push({ taskName, where, decl });
    }
  }
  return out;
}

/**
 * Build the file-managed {@link WebhookRecord}s a tasks.json document declares
 * (task:5551): `dedupKey` required and globally unique across the file, id
 * deterministic (`wh_<hash>`), template/filter validated eagerly.
 * `secret`/`previousSecret` resolve `${ENV_VAR}` from `env` (task:5552).
 */
export function toWebhooks(defs: TaskDefinition[], now: Date, env: NodeJS.ProcessEnv = process.env): WebhookRecord[] {
  const out: WebhookRecord[] = [];
  for (const { taskName, where, decl } of collectWebhookDecls(defs)) {
    const secret = resolveSecretEnv(taskName, `${where}.secret`, decl.secret, env);
    const previousSecret =
      decl.previousSecret === undefined || decl.previousSecret === null
        ? null
        : resolveSecretEnv(taskName, `${where}.previousSecret`, decl.previousSecret, env);
    out.push({
      id: webhookIdFor(taskName, decl.dedupKey),
      taskName,
      provider: decl.provider,
      providerConfig: decl.providerConfig ?? {},
      secret,
      previousSecret,
      previousSecretExpiresAt: null,
      filter: decl.filter ?? null,
      template: decl.template ?? null,
      priority: decl.priority ?? 0,
      retry: decl.retry ?? null,
      dedupKey: decl.dedupKey,
      paused: false,
      disabled: false,
      disabledBy: null,
      fileManaged: true,
      createdAt: now,
      updatedAt: now,
    });
  }
  return out;
}

export function initialNextRun(schedule: Schedule, tz: string, now: Date): Date | null {
  switch (schedule.kind) {
    case 'cron':
      return nextRun(schedule.cron, now, { tz });
    case 'interval':
      return new Date(now.getTime() + schedule.ms);
    case 'once':
      return schedule.at;
  }
}

/** One validated `schedules` element — the unit toTasks / toSchedules build on. */
export interface ParsedEntry {
  schedule: Schedule;
  tz: string;
  data: unknown;
  externalId: string | null;
  dedupKey: string | null;
  retry: RetryPolicy | null;
  /** Entry-level overlap override; null = inherit the task's. */
  onOverlap: OverlapPolicy | null;
  /** Effective priority: undefined = the entry does not override — inherits the task default at materialization (toSchedules / API). */
  priority: number | undefined;
}

/** One validated TaskDefinition — shared parse so toTasks and toSchedules agree. */
interface ParsedTask {
  name: string;
  runner: string;
  tz: string;
  config: Record<string, unknown>;
  inputSchema: unknown | null;
  priority: number;
  retry: RetryPolicy | null;
  onOverlap: OverlapPolicy;
  timeoutMs: number | null;
  label: string | null;
  description: string | null;
  entries: ParsedEntry[];
}

/**
 * Eagerly validate one TaskDefinition (fail-fast: bad config fails here, not as
 * failed runs) and split it into the task view + per-schedule views.
 */
function parseTask(def: TaskDefinition, now: Date, allowColon = false): ParsedTask {
  if (!isNonEmptyString(def.name)) fail('<unnamed>', 'name must be a non-empty string');
  // requirements:197 §17 (task:5788): ':' in manual task names is reserved for
  // source tasks <source-id>:<id> — fail with a migration hint.
  if (!allowColon && def.name.includes(':')) {
    fail(
      def.name,
      'task names cannot contain ":" — the colon is reserved for source tasks (<source-id>:<id>); rename the task to drop it',
    );
  }
  // decision 2026-08-18: the legacy `schedule` key is CUT — consumers were only
  // test stands; migration of existing rows happens in the DB (v0.7), not here.
  if (def.schedule !== undefined) fail(def.name, 'schedule key is removed — use "schedules": [...]');

  // webhooks[] are validated eagerly so a malformed declaration fails the file
  // (toTasks is the eager whole-file validation seam).
  validateWebhookDeclarations(def.name, def.webhooks);

  const rawEntries = def.schedules ?? [];
  if (!Array.isArray(rawEntries)) fail(def.name, 'schedules must be an array');
  // schedule-shape validation first (matches the v1 ordering: a malformed
  // schedule surfaces before config errors).
  const entries = rawEntries.map((e) => resolveEntry(def.name, def.tz, e, now));

  validateConfig(def);
  validateEnginePolicy(def);

  // inputSchema (task:1658): shape-check the schema itself, then eagerly
  // validate every declared schedule's data against it — a typo'd param must
  // fail the FILE, not the first run. Defaults are materialized into the
  // stored data (the effective data contract: the worker always sees the
  // complete parameter set).
  let inputSchema: unknown | null = null;
  if (def.inputSchema !== undefined) {
    assertValidInputSchema(def.inputSchema, `task "${def.name}" inputSchema`);
    inputSchema = def.inputSchema;
    for (const e of entries) {
      const res = validateInput(def.inputSchema as Record<string, unknown>, e.data);
      if (!res.ok) {
        const detail = res.issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ');
        fail(def.name, `schedule data does not match inputSchema: ${detail}`);
      }
      e.data = res.data;
    }
  }

  return {
    name: def.name,
    runner: def.runner ?? 'http',
    tz: entries[0]?.tz ?? def.tz ?? 'UTC',
    config: def.config,
    inputSchema,
    priority: def.priority ?? 0,
    retry: def.retry ?? null,
    onOverlap: def.onOverlap ?? 'skip',
    // absent = null = the engine ceiling (an explicit -1 is the opt-out)
    timeoutMs: def.timeoutMs ?? null,
    label: def.label ?? null,
    description: def.description ?? null,
    entries,
  };
}

/**
 * Parse a tasks.json document into {@link TaskRecord}s with initial nextRunAt
 * computed from `now`. The task row carries the PRIMARY (first) schedule —
 * the engine drives it until slice 2 moves the tick loop onto schedule rows.
 * Validates the whole file eagerly — bad config fails here, not as failed runs.
 */
export function toTasks(defs: TaskDefinition[], now: Date, opts: { allowColon?: boolean } = {}): TaskRecord[] {
  const parsed = defs.map((def) => parseTask(def, now, opts.allowColon === true));
  // File-wide webhook declaration validation (incl. cross-task dedupKey
  // uniqueness) is part of whole-file validation — toTasks alone must catch it.
  collectWebhookDecls(defs);
  // file-wide dedupKey uniqueness (fail-fast): two schedules claiming the same
  // upsert key would silently fight on write (UNIQUE constraint).
  const dedupKeys = new Map<string, string>();
  for (const p of parsed) {
    for (const e of p.entries) {
      if (e.dedupKey === null) continue;
      const owner = dedupKeys.get(e.dedupKey);
      if (owner !== undefined) {
        fail(p.name, `duplicate schedules.dedupKey "${e.dedupKey}" (also used by task "${owner}")`);
      }
      dedupKeys.set(e.dedupKey, p.name);
    }
  }
  return parsed.map((p) => {
    const primary = p.entries[0] ?? null;
    return {
      name: p.name,
      runner: p.runner,
      schedule: primary?.schedule ?? null,
      tz: p.tz,
      config: p.config,
      inputSchema: p.inputSchema,
      label: p.label,
      description: p.description,
      nextRunAt: primary === null ? null : initialNextRun(primary.schedule, primary.tz, now),
      lastRunAt: null,
      lockedAt: null,
      failCount: 0,
      priority: p.priority,
      retry: p.retry,
      onOverlap: p.onOverlap,
      retryCount: 0,
      lastRunId: null,
      timeoutMs: p.timeoutMs,
      paused: false,
      disabled: false,
      disabledBy: null,
      // file tasks are managed by tasks.json — sync may disable them on removal (r7 F1)
      fileManaged: true,
      origin: 'tasks.json',
    };
  });
}

/**
 * Build the {@link ScheduleRecord}s a tasks.json document declares — the
 * schedule-as-entity view of the same validated defs (toTasks' sibling; call
 * toTasks first for eager whole-file validation).
 *
 * Deterministic ids (idempotent re-sync): a task with exactly ONE schedule gets
 * id = task name — the same id the v0.7 migration synthesizes, so a legacy DB
 * row's runtime state transfers by name (decision 2026-08-18); multiple
 * schedules get `${taskName}#${index}`.
 */
export function toSchedules(defs: TaskDefinition[], now: Date, opts: { allowColon?: boolean } = {}): ScheduleRecord[] {
  const out: ScheduleRecord[] = [];
  for (const def of defs) {
    const p = parseTask(def, now, opts.allowColon === true);
    const n = p.entries.length;
    p.entries.forEach((e, i) => {
      out.push({
        id: n === 1 ? p.name : `${p.name}#${i}`,
        taskName: p.name,
        schedule: e.schedule,
        tz: e.tz,
        data: e.data,
        externalId: e.externalId,
        dedupKey: e.dedupKey,
        nextRunAt: initialNextRun(e.schedule, e.tz, now),
        lastRunAt: null,
        lockedAt: null,
        failCount: 0,
        // effective policy materialized at sync (entry ?? task default) — a
        // single-schedule task carries the task's priority/retry onto its row,
        // so the engine + storage sort/retry identically on every adapter and
        // v1 ordering is preserved for migrated DBs (which copied task policy).
        priority: e.priority ?? p.priority,
        retry: e.retry ?? p.retry,
        // only the ENTRY override is materialized — a null row means «inherit the
        // task», so editing the task-level policy later still reaches the row
        onOverlap: e.onOverlap ?? null,
        retryCount: 0,
        lastRunId: null,
        paused: false,
        disabled: false,
        disabledBy: null,
        // file schedules are managed by tasks.json — sync disables them on removal
        fileManaged: true,
      });
    });
  }
  return out;
}

/** Read and validate the whole tasks.json document (tasks + top-level blocks). */
export async function loadTasksJsonDocument(path: string): Promise<TasksJsonFile> {
  const raw = await readFile(path, 'utf8');
  const doc = JSON.parse(raw) as TasksJsonFile;
  if (!Array.isArray(doc.tasks)) throw new Error('tasks.json: expected a "tasks" array');
  const names = new Set<string>();
  for (const t of doc.tasks) {
    if (!isPlainObject(t)) throw new Error('tasks.json: every task must be an object');
    if (names.has(t.name)) throw new Error(`tasks.json: duplicate task name "${t.name}"`);
    names.add(t.name);
  }
  return doc;
}

/** Read and parse a tasks.json file (path or file URL). */
export async function loadTasksJson(path: string): Promise<TaskDefinition[]> {
  return (await loadTasksJsonDocument(path)).tasks;
}

/**
 * Read ONLY the `runners` block (sync — `createDaemon` builds its runners
 * eagerly, before `start()` can await). Malformed entries throw a clear error;
 * an unreadable/missing file returns `{}` — `start()` surfaces the real load
 * error via `loadTasksJson`.
 */
export function readTasksJsonRunnersSync(path: string): Record<string, RunnerCeilings> {
  let doc: Partial<TasksJsonFile>;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8')) as Partial<TasksJsonFile>;
  } catch {
    return {}; // start() will surface the real load error
  }
  const runners = doc.runners ?? {};
  if (typeof runners !== 'object' || runners === null || Array.isArray(runners)) {
    throw new Error('tasks.json: "runners" must be an object keyed by runner name');
  }
  for (const [name, cfg] of Object.entries(runners)) {
    if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) {
      throw new Error(`tasks.json: runners.${name} must be an object`);
    }
    const tools = (cfg as RunnerCeilings).allowedTools;
    if (tools !== undefined && (!Array.isArray(tools) || tools.some((t) => typeof t !== 'string' || t.length === 0))) {
      throw new Error(`tasks.json: runners.${name}.allowedTools must be an array of non-empty strings`);
    }
  }
  return runners as Record<string, RunnerCeilings>;
}

/**
 * Read ONLY the `alerts` block (sync — mirrors `readTasksJsonRunnersSync`;
 * the daemon builds its alert channel eagerly, before `start()` can await).
 * A missing file or a file without an `alerts` key returns `undefined`; a
 * present-but-malformed block (not an object) throws.
 */
export function readTasksJsonAlertsSync(path: string): AlertsConfig | undefined {
  let doc: Partial<TasksJsonFile>;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8')) as Partial<TasksJsonFile>;
  } catch {
    return undefined; // start() will surface the real load error
  }
  const alerts = doc.alerts;
  if (alerts === undefined) return undefined;
  return validateRootAlertsBlock(alerts);
}

const TERMINAL_STATUSES: RunStatus[] = ['succeeded', 'failed', 'cancelled'];

/**
 * The one validator for an `alerts` block — root and per-task accept exactly
 * the same keys (the daemon merges them field-wise, task wins), so they must
 * be checked by the same rules. Returns the failure message, or null when the
 * block is well-formed; `label` is the location in that message (`"alerts"`
 * for the root block). A key we don't know is left alone (forward compatible).
 */
function alertsFieldError(block: Record<string, unknown>, label: string): string | null {
  if (block.on !== undefined) {
    if (!Array.isArray(block.on) || block.on.some((s) => !TERMINAL_STATUSES.includes(s as RunStatus))) {
      return `${label}.on must be an array of terminal statuses (${TERMINAL_STATUSES.join(', ')}), got ${JSON.stringify(block.on)}`;
    }
  }
  if (block.onMissed !== undefined && typeof block.onMissed !== 'boolean') {
    return `${label}.onMissed must be a boolean, got ${JSON.stringify(block.onMissed)}`;
  }
  if (block.onSyncFailed !== undefined && typeof block.onSyncFailed !== 'boolean') {
    return `${label}.onSyncFailed must be a boolean, got ${JSON.stringify(block.onSyncFailed)}`;
  }
  if (block.onStreak !== undefined && (!Number.isInteger(block.onStreak as number) || (block.onStreak as number) < 1)) {
    return `${label}.onStreak must be an integer >= 1, got ${JSON.stringify(block.onStreak)}`;
  }
  if (block.webhook !== undefined) {
    if (!isPlainObject(block.webhook) || typeof (block.webhook as Record<string, unknown>).url !== 'string') {
      return `${label}.webhook must be an object with a string "url", got ${JSON.stringify(block.webhook)}`;
    }
  }
  return null;
}

/**
 * Validate one per-task `alerts` override (fail-fast: a typo like
 * `onStreak: 0` or `onSyncFailed: "yes"` must not silently change alerting).
 */
function validateTaskAlertsBlock(taskName: string, alerts: unknown): void {
  if (!isPlainObject(alerts)) {
    fail(taskName, 'alerts must be an object');
  }
  const detail = alertsFieldError(alerts as Record<string, unknown>, 'alerts');
  if (detail !== null) fail(taskName, detail);
}

/**
 * Validate the top-level `alerts` block. It used to be cast straight to
 * `AlertsConfig` — anything at all was accepted (a typo disabled alerting in
 * silence), so the root block ran through no validation while the per-task
 * blocks did. Same rules as a per-task block, plus the `tasks` routing map it
 * may carry: every entry is a per-task block by shape.
 */
function validateRootAlertsBlock(alerts: unknown): AlertsConfig {
  if (!isPlainObject(alerts)) {
    failRoot('"alerts" must be an object');
  }
  const block = alerts as Record<string, unknown>;
  const detail = alertsFieldError(block, '"alerts"');
  if (detail !== null) failRoot(detail);
  if (block.tasks !== undefined) {
    if (!isPlainObject(block.tasks)) {
      failRoot('"alerts".tasks must be an object keyed by task name');
    }
    for (const [name, entry] of Object.entries(block.tasks as Record<string, unknown>)) {
      validateTaskAlertsBlock(name, entry);
    }
  }
  return alerts as AlertsConfig;
}

/**
 * Read ONLY the per-task `alerts` blocks (sync — mirrors the other two
 * readers; the daemon folds them into the alerts config before `start()`).
 * Returns a map keyed by task name (a task without an `alerts` block is
 * absent — root defaults apply). A missing file returns `{}`; a present-but-
 * malformed block (non-object, bad `on`/`onMissed`/`webhook` shape) throws
 * fail-fast — a typo like `on: ["fail"]` must not silently disable alerts.
 */
export function readTasksJsonTaskAlertsSync(path: string): Record<string, Partial<AlertsConfig>> {
  let doc: Partial<TasksJsonFile>;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8')) as Partial<TasksJsonFile>;
  } catch {
    return {}; // start() will surface the real load error
  }
  const tasks = doc.tasks ?? [];
  if (!Array.isArray(tasks)) return {}; // loadTasksJson reports the real shape error
  const out: Record<string, Partial<AlertsConfig>> = {};
  for (const task of tasks as TaskDefinition[]) {
    const alerts = task.alerts;
    if (alerts === undefined) continue;
    validateTaskAlertsBlock(task.name, alerts);
    out[task.name] = alerts;
  }
  return out;
}

/**
 * The `disabled` fields a sync apply must write for an existing row.
 *
 * `disabled` alone could not tell «sync parked this rule because it
 * left the file» from «the operator stopped it». A rule that RETURNED to the
 * file therefore stayed parked forever (measured: a whole fleet silent for
 * 23 h). With the reason recorded, sync clears exactly its own flag and never
 * an operator's: unmarked (legacy) rows count as operator intent.
 */
function disabledPatch(existing: { disabled: boolean; disabledBy?: DisabledBy | null }): {
  disabled: boolean;
  disabledBy: DisabledBy | null;
} {
  const revived = existing.disabled && existing.disabledBy === 'sync';
  return revived
    ? { disabled: false, disabledBy: null }
    : { disabled: existing.disabled, disabledBy: existing.disabledBy ?? null };
}

/**
 * Apply one validated TaskRecord to storage with syncTasks semantics: create
 * when absent; on upsert update runner/schedule/tz/config/priority/retry/
 * timeoutMs/label/description while preserving runtime state (nextRunAt kept
 * unless the schedule changed, lockedAt/failCount/paused/retryCount untouched).
 * A row sync itself disabled is re-enabled when the task returns to the file —
 * with nextRunAt from `now`, so the return does not fire a burst of catch-ups.
 * Returns the stored record.
 */
export async function applyTask(storage: Storage, task: TaskRecord): Promise<TaskRecord> {
  const existing = await storage.getTask(task.name);
  if (!existing) {
    await storage.upsertTask(task);
    return task;
  }
  const scheduleChanged =
    JSON.stringify(existing.schedule) !== JSON.stringify(task.schedule) || existing.tz !== task.tz;
  const disabled = disabledPatch(existing);
  // a revived row starts from `now` — a return to the file must not fire a burst of catch-ups
  const revived = existing.disabled && !disabled.disabled;
  const merged: TaskRecord = {
    ...existing,
    runner: task.runner,
    schedule: task.schedule,
    tz: task.tz,
    config: task.config,
    inputSchema: task.inputSchema,
    priority: task.priority,
    retry: task.retry,
    onOverlap: task.onOverlap ?? 'skip',
    timeoutMs: task.timeoutMs ?? null,
    label: task.label,
    description: task.description,
    ...disabled,
    // origin/fileManaged belong to the caller (tasks.json | api | source:<id>)
    ...(task.origin !== undefined ? { origin: task.origin } : {}),
    ...(task.fileManaged !== undefined ? { fileManaged: task.fileManaged } : {}),
    nextRunAt: revived || scheduleChanged ? task.nextRunAt : existing.nextRunAt,
  };
  await storage.upsertTask(merged);
  return merged;
}

/**
 * Apply one ScheduleRecord with syncTasks semantics — the schedule twin of
 * {@link applyTask}: create when absent; on upsert update the declarative
 * fields while preserving runtime state (nextRunAt kept unless the firing rule
 * or tz changed; lockedAt/failCount/paused/retryCount untouched), and clear a
 * sync-owned `disabled` when the schedule returns to the file.
 */
export async function applySchedule(storage: Storage, schedule: ScheduleRecord): Promise<void> {
  const existing = await storage.getSchedule(schedule.id);
  if (!existing) {
    await storage.createSchedule(schedule);
    return;
  }
  const scheduleChanged =
    JSON.stringify(existing.schedule) !== JSON.stringify(schedule.schedule) || existing.tz !== schedule.tz;
  const disabled = disabledPatch(existing);
  const revived = existing.disabled && !disabled.disabled;
  await storage.createSchedule({
    ...existing,
    schedule: schedule.schedule,
    tz: schedule.tz,
    data: schedule.data,
    externalId: schedule.externalId,
    dedupKey: schedule.dedupKey,
    priority: schedule.priority,
    retry: schedule.retry,
    onOverlap: schedule.onOverlap ?? 'skip',
    ...disabled,
    nextRunAt: revived || scheduleChanged ? schedule.nextRunAt : existing.nextRunAt,
  });
}

/**
 * Runtime registration (admin `POST /tasks` / `POST /tasks/:name/schedule`):
 * validate one TaskDefinition eagerly (toTasks — fail-fast, tasks.json parity)
 * and apply it with {@link applyTask} semantics, plus any schedules the
 * definition declares (runtime-owned, never disabled by sync). Returns the
 * stored TaskRecord.
 */
export async function upsertTaskDefinition(storage: Storage, def: TaskDefinition, now: Date): Promise<TaskRecord> {
  // toTasks([def]) always yields exactly one record for a valid definition
  const task = toTasks([def], now)[0]!;
  // runtime registration is NOT file-managed — sync never disables it (r7 F1)
  task.fileManaged = false;
  task.origin = 'api';
  const applied = await applyTask(storage, task);
  for (const sched of toSchedules([def], now)) {
    await applySchedule(storage, { ...sched, fileManaged: false });
  }
  return applied;
}

/**
 * Reconciler-lite: bring the storage in line with the desired tasks.json state.
 * Tasks AND their schedules are created/updated; entries REMOVED from the file
 * (tasks or schedules) are disabled — kept in history, never tick again — the
 * documented contract (docs/03.tasks.md § Sync semantics). Runtime state
 * (nextRunAt, lockedAt, failCount, paused) is preserved unless the schedule
 * actually changed — then nextRunAt recomputes from `now`. `disabled` carries
 * its reason (`disabledBy`): sync flips its own flag back when a removed rule
 * RETURNS to the file (task:4218), while an operator stop is never cleared.
 */
export async function syncTasks(storage: Storage, defs: TaskDefinition[], now: Date, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const tasks = toTasks(defs, now); // eager validation of the whole file (fail-fast)
  const schedules = toSchedules(defs, now);
  const decls = collectWebhookDecls(defs); // validate + dedupKey uniqueness
  // Resolve env for the present declarations BEFORE any DB mutation (AC4: an
  // env error on a present webhook leaves the stored state untouched). Removed
  // declarations are not in `decls`, so their missing env never fails sync.
  const desiredWebhooks = toWebhooks(defs, now, env);
  const desiredWebhookIds = new Set(decls.map(({ taskName, decl }) => webhookIdFor(taskName, decl.dedupKey)));
  const desired = new Set(tasks.map((t) => t.name));
  for (const task of tasks) {
    await applyTask(storage, task);
  }
  for (const sched of schedules) {
    await applySchedule(storage, sched);
  }
  // remove-from-file → disabled, marked `disabledBy: 'sync'`: a zombie task must
  // not keep ticking silently, and the mark is what lets sync clear exactly its
  // own flag when the task returns (task:4218) — operator intent stays untouched.
  const existing = await storage.listTasks();
  for (const t of existing) {
    // r7 F1: only file-managed tasks are disabled on removal — a task registered
    // at runtime (POST /tasks, fileManaged=false) is never touched by sync.
    if (!desired.has(t.name) && t.fileManaged !== false && !t.disabled) {
      await storage.upsertTask({ ...t, disabled: true, disabledBy: 'sync' });
    }
  }
  // same contract for schedules: removed from the file → disabled (file-managed
  // only; runtime-registered schedules survive sync).
  const desiredSchedIds = new Set(schedules.map((s) => s.id));
  const existingSchedules = await storage.listSchedules();
  for (const s of existingSchedules) {
    if (!desiredSchedIds.has(s.id) && s.fileManaged !== false && !s.disabled) {
      await storage.updateSchedule(s.id, { disabled: true, disabledBy: 'sync' });
    }
  }
  // webhooks — collect all pages first, then mark removed (a removed webhook
  // whose env var is gone still gets its sync-disable; env was resolved only
  // for present declarations above). A webhook sync already disabled is
  // re-mirrored so a previously failed slot sweep is retried (idempotent).
  const existingWebhooks: WebhookRecord[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await storage.listWebhooks({ limit: 100, offset });
    existingWebhooks.push(...page);
    if (page.length < 100) break;
  }
  for (const w of existingWebhooks) {
    if (w.fileManaged === false) continue; // runtime webhook — sync never touches it
    if (desiredWebhookIds.has(w.id)) continue;
    if (!w.disabled) {
      const marked: WebhookRecord = { ...w, disabled: true, disabledBy: 'sync', updatedAt: now };
      await storage.updateWebhook(w.id, { disabled: true, disabledBy: 'sync', updatedAt: now });
      await mirrorWebhookState(storage, marked, 'webhook-disabled');
    } else {
      // operator-disabled or already sync-disabled: mirror is idempotent and
      // retires any still-scheduled deliveries/slots of a removed webhook.
      await mirrorWebhookState(storage, w, 'webhook-disabled');
    }
  }
  for (const wh of desiredWebhooks) {
    const existingWh = await storage.getWebhook(wh.id);
    if (!existingWh) {
      await storage.createWebhook(wh);
      await mirrorWebhookState(storage, wh, 'webhook-disabled');
      continue;
    }
    const disabled = disabledPatch(existingWh);
    // A changed file secret is a rotation (§K13): keep the old secret as
    // previousSecret for the 24 h grace window unless the file declares its own.
    const secretChanged = existingWh.secret !== wh.secret;
    let previousSecret = secretChanged && wh.previousSecret === null ? existingWh.secret : wh.previousSecret;
    if (previousSecret === wh.secret) previousSecret = null; // A→B→A revert: never grace the current key
    const previousChanged = existingWh.previousSecret !== previousSecret;
    const previousSecretExpiresAt =
      secretChanged || previousChanged
        ? previousSecret === null
          ? null
          : new Date(now.getTime() + 24 * 60 * 60 * 1000)
        : existingWh.previousSecretExpiresAt;
    const merged: WebhookRecord = {
      ...existingWh,
      taskName: wh.taskName,
      provider: wh.provider,
      providerConfig: wh.providerConfig,
      secret: wh.secret,
      previousSecret,
      previousSecretExpiresAt,
      filter: wh.filter,
      template: wh.template,
      priority: wh.priority,
      retry: wh.retry,
      dedupKey: wh.dedupKey,
      fileManaged: true,
      ...disabled,
      updatedAt: now,
    };
    await storage.updateWebhook(wh.id, {
      taskName: merged.taskName,
      provider: merged.provider,
      providerConfig: merged.providerConfig,
      secret: merged.secret,
      previousSecret: merged.previousSecret,
      previousSecretExpiresAt: merged.previousSecretExpiresAt,
      filter: merged.filter,
      template: merged.template,
      priority: merged.priority,
      retry: merged.retry,
      dedupKey: merged.dedupKey,
      fileManaged: true,
      disabled: merged.disabled,
      disabledBy: merged.disabledBy,
      updatedAt: now,
    });
    await mirrorWebhookState(storage, merged, 'webhook-disabled');
  }
}

// --- outbound webhook subscriptions (canon §23 C12, task:6078) ---

const SUBSCRIPTION_DECL_KEYS = new Set([
  'dedupKey',
  'url',
  'secret',
  'types',
  'taskNames',
  'externalIds',
  'headers',
  'allowPrivate',
  'timeoutMs',
  'paused',
]);

const SUBSCRIPTION_ROTATION_TTL_MS = 24 * 60 * 60 * 1000;

/** Deterministic file subscription id: `sub_<sha256(dedupKey)[:24]>` (canon C12). */
export function subscriptionIdFor(dedupKey: string): string {
  return `sub_${createHash('sha256').update(dedupKey).digest('hex').slice(0, 24)}`;
}

function resolveSubscriptionEnv(
  id: string,
  where: string,
  value: string,
  env: NodeJS.ProcessEnv,
): string {
  if (!value.includes('${')) return value;
  let leftover = value;
  const resolved = value.replace(ENV_PLACEHOLDER_RE, (_m, name: string) => {
    leftover = leftover.replace(`\${${name}}`, '');
    const v = env[name];
    if (v === undefined) failRoot(`outbound subscription ${id}: missing env ${name}`);
    if (v === '') failRoot(`outbound subscription ${id}: empty env ${name}`);
    return v;
  });
  if (leftover.includes('${')) {
    failRoot(`outbound subscription ${id}: ${where} has a malformed environment placeholder (expected \${ENV_VAR})`);
  }
  return resolved;
}

/**
 * Parse + validate the top-level `subscriptions[]` block (canon §23 C12).
 * Whole list is validated eagerly: dedupKey trim/uniqueness/reserved
 * (`alerts`, `alerts:*` → reserved-dedup-key), `${ENV}` only in secret and
 * header values (missing env → fail-fast), then the C6 subscription validation.
 */
export function toOutboundSubscriptions(
  raw: unknown,
  now: Date,
  env: NodeJS.ProcessEnv = process.env,
): OutboundSubscriptionRecord[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) failRoot('"subscriptions" must be an array');
  const out: OutboundSubscriptionRecord[] = [];
  const seen = new Map<string, number>();
  raw.forEach((entry, i) => {
    const where = `subscriptions[${i}]`;
    if (!isPlainObject(entry)) failRoot(`${where} must be an object`);
    for (const key of Object.keys(entry)) {
      if (!SUBSCRIPTION_DECL_KEYS.has(key)) failRoot(`${where}: unknown field "${key}"`);
    }
    if (!isNonEmptyString(entry.dedupKey)) failRoot(`${where}.dedupKey is required (non-empty string)`);
    const dedupKey = entry.dedupKey.trim();
    if (dedupKey.length === 0) failRoot(`${where}.dedupKey is required (non-empty string)`);
    if (dedupKey === 'alerts' || dedupKey.startsWith('alerts:')) {
      failRoot(`${where}.dedupKey "${dedupKey}": reserved-dedup-key`);
    }
    const dupIndex = seen.get(dedupKey);
    if (dupIndex !== undefined) {
      failRoot(
        `duplicate subscriptions.dedupKey "${dedupKey}" in ${where} (also used by subscriptions[${dupIndex}])`,
      );
    }
    seen.set(dedupKey, i);
    const id = subscriptionIdFor(dedupKey);

    if (typeof entry.url !== 'string') {
      failRoot(`outbound subscription ${id}: invalid-url (url must be a string)`);
    }
    if (typeof entry.secret !== 'string' || entry.secret.length === 0) {
      failRoot(`outbound subscription ${id}: invalid-secret (secret must be a non-empty string)`);
    }
    if (!Array.isArray(entry.types)) {
      failRoot(`outbound subscription ${id}: invalid-type (types must be an array)`);
    }
    for (const listField of ['taskNames', 'externalIds'] as const) {
      const list = entry[listField];
      if (list !== undefined && list !== null && !Array.isArray(list)) {
        failRoot(`outbound subscription ${id}: invalid-glob (${listField} must be an array)`);
      }
    }
    if (entry.headers !== undefined && entry.headers !== null) {
      if (!isPlainObject(entry.headers)) {
        failRoot(`outbound subscription ${id}: invalid-header (headers must be an object)`);
      }
    }
    if (entry.allowPrivate !== undefined && typeof entry.allowPrivate !== 'boolean') {
      failRoot(`outbound subscription ${id}: invalid-url (allowPrivate must be a boolean)`);
    }

    const secret = resolveSubscriptionEnv(id, 'secret', entry.secret, env);
    let headers: Record<string, string> | null = null;
    if (isPlainObject(entry.headers)) {
      headers = {};
      for (const [name, value] of Object.entries(entry.headers)) {
        if (typeof value !== 'string') {
          failRoot(`outbound subscription ${id}: invalid-header (header value must be a string: ${name})`);
        }
        headers[name] = resolveSubscriptionEnv(id, `headers.${name}`, value, env);
      }
    }
    const types = entry.types as string[];
    const taskNames = (entry.taskNames ?? null) as string[] | null;
    const externalIds = (entry.externalIds ?? null) as string[] | null;
    const timeoutMs = (entry.timeoutMs ?? null) as number | null;
    const allowPrivate = entry.allowPrivate === true;
    try {
      validateOutboundSubscription({
        url: entry.url,
        secret,
        timeoutMs,
        types,
        taskNames,
        externalIds,
        headers,
        allowPrivate,
      });
    } catch (err) {
      if (err instanceof OutboundError) {
        failRoot(`outbound subscription ${id}: ${err.code} (${err.message})`);
      }
      throw err;
    }
    out.push({
      id,
      url: entry.url,
      secret,
      previousSecret: null,
      previousSecretExpiresAt: null,
      types: [...types],
      taskNames: taskNames === null ? null : [...taskNames],
      externalIds: externalIds === null ? null : [...externalIds],
      headers,
      allowPrivate,
      timeoutMs,
      paused: entry.paused === true,
      disabled: false,
      disabledBy: null,
      disabledAt: null,
      enabledAt: now,
      lastDeliveredAt: null,
      preset: null,
      presetConfig: null,
      fileManaged: true,
      dedupKey,
      createdAt: now,
      updatedAt: now,
    });
  });
  return out;
}

/**
 * Reconcile file-managed outbound subscriptions with the tasks.json
 * `subscriptions[]` block (canon §23 C12/C7): validate the whole file first
 * (fail-fast before any DB write), upsert fields preserving createdAt /
 * previousSecret / lastDeliveredAt, removed → disabledBy:'sync' + pending
 * cancelled, returning → lift sync-disable with enabledAt=now, url/secret
 * change lifts auto|gone, operator stop untouched, secret change rotates via
 * rotateOutboundSecret (one retry, then log+skip), runtime rows untouched.
 */
export async function syncOutboundSubscriptions(
  storage: Storage,
  declarations: unknown,
  now: Date,
  env: NodeJS.ProcessEnv = process.env,
  log: (message: string) => void = (message) => console.error(message),
): Promise<void> {
  const desired = toOutboundSubscriptions(declarations, now, env);
  const desiredIds = new Set(desired.map((s) => s.id));
  const existing = await storage.listOutboundSubscriptions();

  for (const cur of existing) {
    if (!cur.fileManaged) continue;
    if (desiredIds.has(cur.id)) continue;
    if (cur.disabled) continue;
    const won = await storage.updateOutboundSubscription(cur.id, {
      expect: { disabled: false },
      patch: { disabled: true, disabledBy: 'sync', disabledAt: now, updatedAt: now },
    });
    if (won) {
      await storage.cancelPendingOutboundDeliveries({
        subscriptionId: cur.id,
        now,
        reason: 'subscription-disabled',
      });
    }
  }

  for (const decl of desired) {
    const cur = await storage.getOutboundSubscription(decl.id);
    if (!cur) {
      await storage.upsertOutboundSubscription(decl);
      continue;
    }
    if (!cur.fileManaged) continue; // runtime row with a colliding id — never touched
    const secretChanged = cur.secret !== decl.secret;
    let base = cur;
    if (secretChanged) {
      let rotated = await storage.rotateOutboundSecret(cur.id, {
        expectSecret: cur.secret,
        newSecret: decl.secret,
        previousSecret: cur.secret,
        previousSecretExpiresAt: new Date(now.getTime() + SUBSCRIPTION_ROTATION_TTL_MS),
        updatedAt: now,
      });
      if (!rotated) {
        const fresh = await storage.getOutboundSubscription(cur.id);
        if (fresh && fresh.secret !== decl.secret) {
          base = fresh;
          rotated = await storage.rotateOutboundSecret(cur.id, {
            expectSecret: fresh.secret,
            newSecret: decl.secret,
            previousSecret: fresh.secret,
            previousSecretExpiresAt: new Date(now.getTime() + SUBSCRIPTION_ROTATION_TTL_MS),
            updatedAt: now,
          });
        } else if (fresh) {
          // another writer already rotated to the file secret — nothing left to do
          base = fresh;
          rotated = true;
        }
      }
      if (!rotated) {
        log(`sched: outbound subscription ${cur.id}: secret rotation CAS conflict — skip`);
        continue;
      }
      base = (await storage.getOutboundSubscription(cur.id)) ?? base;
    }

    const patch: Partial<Omit<OutboundSubscriptionRecord, 'id' | 'createdAt'>> = {
      url: decl.url,
      types: decl.types,
      taskNames: decl.taskNames,
      externalIds: decl.externalIds,
      headers: decl.headers,
      allowPrivate: decl.allowPrivate,
      timeoutMs: decl.timeoutMs,
      paused: decl.paused,
      fileManaged: true,
      dedupKey: decl.dedupKey,
      updatedAt: now,
    };
    if (base.disabled) {
      const syncDisabled = base.disabledBy === 'sync';
      const autoGoneRecover =
        (base.disabledBy === 'auto' || base.disabledBy === 'gone') &&
        (cur.url !== decl.url || secretChanged);
      if (syncDisabled || autoGoneRecover) {
        patch.disabled = false;
        patch.disabledBy = null;
        patch.disabledAt = null;
        patch.enabledAt = now;
      }
    }
    await storage.updateOutboundSubscription(cur.id, { patch });
  }
}
