import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Engine } from '@schedjs/core';
import type { RunFilter, ScheduleListFilter, Storage, TaskListFilter, TriggerToken } from '@schedjs/core';
import { createTaskOps, mirrorWebhookState, sanitizeWebhook, validateFilter, validateTemplate, MappingValidationError, type TaskOps } from '@schedjs/core';
import { InputValidationError, validateInput } from '@schedjs/core';
import {
  OUTBOUND_EVENTS,
  OUTBOUND_EVENT_TYPES,
  OutboundError,
  deleteOutboundSubscription as deleteOutboundSubscriptionLifecycle,
  disableOutboundSubscription,
  discardOutboundDelivery,
  enableOutboundSubscription,
  pauseOutboundSubscription,
  resubmitOutboundDelivery,
  resumeOutboundSubscription,
  rotateOutboundSubscriptionSecret,
  validateOutboundSubscription,
} from '@schedjs/core';
import {
  initialNextRun,
  parseScheduleEntry,
  upsertTaskDefinition,
  type ScheduleEntry,
  type TaskDefinition,
  type ParsedEntry,
} from '@schedjs/core';
import type { PauseInfo, RunRecord, RunStatus, ScheduleRecord, TaskRecord, WebhookRecord, WebhookProvider } from '@schedjs/core';
import {
  GLOBAL_POLICY_ID,
  SecretError,
  SecretStoreDisabledError,
  SourceConflictError,
  SourceIdError,
  SourceTaskNotFoundError,
  acceptSourceTaskDrift,
  createManifestFetcher,
  createSecretStore,
  createSource,
  createSourceSyncService,
  createSourceToken,
  deleteSource,
  getSourceDrifts,
  globalChangeConflicts,
  isSourceType,
  pinSourceTask,
  purgeSourceTask,
  rejectSourceTaskDrift,
  resolveSourceToken,
  revokeSourceToken,
  sourceCeilingViolations,
  unpinSourceTask,
  validateGlobalCeiling,
  validateSourceCeiling,
  withSourceLock,
} from '@schedjs/core';
import type {
  GlobalCeiling,
  OutboundDeliveryListFilter,
  OutboundDeliveryRecord,
  OutboundEventListFilter,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
  SecretStore,
  SourceCeiling,
  SourceRecord,
  SourceSyncService,
} from '@schedjs/core';
import {
  clearSessionCookie,
  originVerdict,
  sessionCookie,
  sessionTokenFromCookie,
  sha256Hex,
  type AuthMode,
  type AuthSubject,
} from './access/index.js';
import { actorKind, auditDetail, createAuthService } from './access/index.js';
import { ApiKeySpecError, mintApiKey, parseApiKeySpec, type ApiKeySpec } from './access/index.js';
import { HttpError as ApiError, errorResponse } from './errors.js';
import { createTrustedProxyVerifier, type TrustedProxyVerifier } from './access/index.js';
import {
  apiKeyView as keyView,
  deliveryDetailView,
  deliverySummaryView,
  eventView,
  subscriptionView,
  triggerApiKeyView as triggerKeyView,
  userView,
} from './views.js';
import type { ApiKeyRecord, ApiKeyScope, AuditFilter, UserRecord, UserRole } from '@schedjs/core';

/** Run statuses accepted on the wire (`GET /runs?status=`). */
const RUN_STATUSES: readonly RunStatus[] = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];

/** Terminal statuses — a finished run is neither cancellable nor re-finishable. */
const isTerminal = (status: RunStatus): boolean =>
  status === 'succeeded' || status === 'failed' || status === 'cancelled';

/** Max ids accepted by one bulk batch (R3). More is `prune`, not a bulk op. */
const BULK_MAX_IDS = 100;

/** Why one id of a bulk batch was not applied (partial result — never atomic). */
type BulkFailureReason = 'not-found' | 'already-terminal' | 'not-cancellable';

/** Delivery statuses accepted by `GET /deliveries?status=` (K4). */
const DELIVERY_STATUSES: readonly string[] = ['scheduled', 'dispatched', 'filtered', 'rejected', 'skipped', 'failed'];
const WEBHOOK_PROVIDERS: readonly WebhookProvider[] = ['generic', 'github', 'stripe', 'telegram'];

function parseWebhookProvider(v: unknown): WebhookProvider {
  if (typeof v !== 'string' || !WEBHOOK_PROVIDERS.includes(v as WebhookProvider)) {
    throw new HttpError(400, `provider must be one of ${WEBHOOK_PROVIDERS.join('|')}`);
  }
  return v as WebhookProvider;
}

function parseProviderConfig(v: unknown): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'providerConfig must be an object');
  const tol = (v as Record<string, unknown>).toleranceSeconds;
  if (tol !== undefined && (typeof tol !== 'number' || !Number.isFinite(tol) || tol <= 0)) {
    throw new HttpError(400, 'providerConfig.toleranceSeconds must be a positive number');
  }
  return v as Record<string, unknown>;
}

function parseWebhookFilterField(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  try {
    validateFilter(v);
  } catch (e) {
    if (e instanceof MappingValidationError) throw new HttpError(400, e.message);
    throw e;
  }
  return v;
}

function parseWebhookTemplateField(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  try {
    validateTemplate(v);
  } catch (e) {
    if (e instanceof MappingValidationError) throw new HttpError(400, e.message);
    throw e;
  }
  return v;
}

function parsePriority(v: unknown): number {
  if (v === undefined) return 0;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw new HttpError(400, 'priority must be a non-negative integer');
  }
  return v;
}

function parseWebhookRetry(v: unknown): null | { maxAttempts: number; backoffMs: number; multiplier?: number } {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'retry must be an object or null');
  const o = v as Record<string, unknown>;
  if (typeof o.maxAttempts !== 'number' || !Number.isInteger(o.maxAttempts) || o.maxAttempts <= 0) {
    throw new HttpError(400, 'retry.maxAttempts must be a positive integer');
  }
  if (typeof o.backoffMs !== 'number' || !Number.isFinite(o.backoffMs) || o.backoffMs < 0) {
    throw new HttpError(400, 'retry.backoffMs must be a non-negative number');
  }
  if (o.multiplier !== undefined && (typeof o.multiplier !== 'number' || !Number.isFinite(o.multiplier) || o.multiplier < 1)) {
    throw new HttpError(400, 'retry.multiplier must be >= 1');
  }
  return v as { maxAttempts: number; backoffMs: number; multiplier?: number };
}

/** Wire shape of the queue pause state: `pausedAt` is an ISO string (null when active). */
const pausePayload = (info: PauseInfo): { paused: boolean; pausedAt: string | null; startPaused: boolean } => ({
  paused: info.paused,
  pausedAt: info.pausedAt === null ? null : info.pausedAt.toISOString(),
  startPaused: info.startPaused,
});

/** @schedjs/admin-api version, read from the package manifest at runtime (dist/../package.json). */
const PACKAGE_VERSION = (() => {
  try {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
    ) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

/**
 * id → status for the list views, resolved in ONE pass (r6 F10 — the browser
 * must not N+1 per row). listRuns is DESC by startedAt with a 1000 cap, so a
 * task whose last run fell out of the recent window resolves to null (the UI
 * renders '—').
 */
async function lastRunStatusMap(storage: Storage): Promise<Map<string, RunStatus>> {
  const runs = await storage.listRuns({ limit: 1000 });
  return new Map(runs.map((r) => [r.id, r.status]));
}

/**
 * Effective state of a schedule, with the reason a row is not firing.
 *
 * task:4218 — `disabled` used to be invisible here, so a parked rule answered
 * `effectiveStatus: 'active'` (a fleet looked healthy while it was 23 h silent).
 * Disabled beats paused: neither a paused nor a disabled row ticks, and
 * 'disabled' is the state an operator actually has to clear.
 */
function effectiveStatusOf(
  task: TaskRecord | null | undefined,
  schedule: ScheduleRecord,
): 'disabled' | 'paused-task' | 'paused-schedule' | 'active' {
  if (schedule.disabled || task?.disabled === true) return 'disabled';
  if (task?.paused) return 'paused-task';
  return schedule.paused ? 'paused-schedule' : 'active';
}

export type AdminAuthMode = AuthMode;

export interface AdminAuthConfig {
  /** Required — explicit mode, no silent dev-open (requirements:212). */
  mode: AdminAuthMode;
  /** SCHED_ADMIN_KEY: Bearer admin (constant-time), role admin kind=system. Required for keys/both. */
  apiKey?: string;
  session?: { idleMs?: number; absoluteMs?: number };
  /** Signed proxy header (required for mode 'trusted-proxy'; also trusted for X-Forwarded-Proto). */
  trustedProxy?: { header: string; secret: string; cidrs: string[] };
  trustedProxyMaxSkewMs?: number;
  /**
   * TLS-terminating reverse proxy in front (traefik): trust `X-Forwarded-Proto: https`
   * for the Secure cookie flag and the CSRF expected origin (scheme://host).
   */
  proxyTls?: boolean;
}

/**
 * Per-storage write mutex for policy/source writes (requirements:197 §17):
 * the `source ⊆ global` invariant is a read-check-write pair (list sources /
 * read global → validate → write). Serializing those writes keeps the check
 * and the write one unit within this process (the daemon owns its storage;
 * MCP and UI go through this same API).
 */
const policyWriteChains = new WeakMap<object, Promise<unknown>>();

function withPolicyWriteLock<T>(storage: object, fn: () => Promise<T>): Promise<T> {
  const prev = policyWriteChains.get(storage) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  policyWriteChains.set(
    storage,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

export interface AdminApiOptions {
  /** Engine surface the API drives (trigger + manual retry + user cancel). */
  engine: Pick<Engine, 'triggerTask' | 'retryRun' | 'cancelRun'>;
  storage: Storage;
  /** Task ops (pause/resume/disable/enable). Default: createTaskOps(storage). */
  taskOps?: TaskOps;
  /**
   * Optional artifact reader (S3/Minio proxy, books-style). When set, adds
   * `GET /runs/:id/artifacts/:idx` — streams a stored `s3://` artifact so the
   * bucket can stay private. Only `s3`-kind refs are proxied; url/file/email are
   * direct links.
   */
  artifactsReader?: ArtifactReader;
  /**
   * Queue pause control (R2) — the daemon passes the engine itself. The pause
   * flag is runtime state owned by the engine (not `Storage`): this accessor
   * exists so embedded hosts can opt out — unset → `GET /queue` and
   * `POST /queue/pause|resume` answer 501 (no fake "active").
   */
  queue?: Pick<Engine, 'pause' | 'resume' | 'getPauseInfo'>;
  /**
   * Auth config (requirements:209/212, task:5829/5831) — REQUIRED: a missing
   * auth or missing mode is a configuration error (throw). Modes:
   *  - 'users'  — cookie sessions (POST /auth/login), SCHED_ADMIN_KEY ignored (+warning)
   *  - 'keys'   — Bearer ApiKey (role/trigger) + SCHED_ADMIN_KEY, no login form
   *  - 'both'   — users + keys
   *  - 'trusted-proxy' — identity from a signed proxy header (cidrs + HMAC + nonce)
   *  - 'none'   — explicit open API (warning in the log)
   */
  auth: AdminAuthConfig;
  /**
   * External mount prefix of the API (cookie Path; default '/'). The daemon
   * passes '/api' — it strips that prefix before handleRequest.
   */
  apiPrefix?: string;
  /**
   * Product version reported by `/health` (the daemon passes its own).
   * Default: the @schedjs/admin-api package version.
   */
  version?: string;
  /**
   * Injectable clock for nextRunAt recomputation (POST /tasks,
   * POST /tasks/:name/schedule). Default: `() => new Date()`.
   */
  now?: () => Date;
  /**
   * How long the previous webhook secret stays accepted after a rotation (K13).
   * Default: 24 hours.
   */
  webhookSecretRotationTtlMs?: number;
  /** Source sync service (task:5791) — daemon passes its pull-loop service. */
  sourceSync?: Pick<SourceSyncService, 'sync'>;
  /** Manifest fetcher used when `sourceSync` is omitted (tests/embedding). */
  sourceFetcher?: (source: SourceRecord) => Promise<unknown>;
  /** Secret store (write-only surface). Default: createSecretStore(storage, { actor: 'admin' }). */
  secretStore?: Pick<SecretStore, 'enabled' | 'set' | 'remove' | 'list'>;
  /** Global policy-drift flag for source responses (tasks.json runners vs storage). */
  policyDrift?: () => Promise<boolean> | boolean;
}

/** Reads one object by `s3://bucket/key` ref. Returns null when missing. */
export interface ArtifactReader {
  get(ref: string): Promise<{ contentType: string; body: Buffer } | null>;
}

export interface AdminApi {
  server: Server;
  /** Dispatch one request (middleware form — lets the host route /api/*). */
  handleRequest(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void>;
  /** Bind and resolve with the actual port (0 → ephemeral, for tests). */
  listen(port?: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

const json = (res: import('node:http').ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    // live control-plane data — never let the browser cache a snapshot
    // (a stale `/runs` could keep showing a task as "running")
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
};

const noContent = (res: import('node:http').ServerResponse): void => {
  res.writeHead(204, { 'cache-control': 'no-store' });
  res.end();
};

const MAX_BODY = 1024 * 1024;

/** True for a storage duplicate-key failure on the webhook dedupKey UNIQUE index. */
function isDedupConflict(err: unknown): boolean {
  const e = err as { code?: string | number; errno?: number; message?: string } | null;
  if (e?.code === '23505' || e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062 || e?.code === 11000) return true;
  const msg = String(e?.message ?? '');
  return /duplicate webhook dedupKey|uq_webhooks_dedup_key|webhooks\.dedup_key|webhooks_dedup_key/i.test(msg);
}

/** Serialize per-webhook operations in this process (rotation must read-modify-write atomically). */
const webhookLocks = new Map<string, Promise<unknown>>();
async function withWebhookLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = webhookLocks.get(id) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  webhookLocks.set(id, next);
  try {
    return await next;
  } finally {
    if (webhookLocks.get(id) === next) webhookLocks.delete(id);
  }
}

/** Read a request body as text, capped at 1 MB (admin api JSON is tiny). */
function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('request body too large (max 1 MB)'));
        req.destroy();
        return;
      }
      data += chunk;
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

/** Client error with an explicit HTTP status — handled by dispatch (400/404/405). */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * Validate data against the task's inputSchema (task:1658) — returns the
 * EFFECTIVE data (defaults applied) or throws 400 with detailed issues.
 * A task without a schema accepts any data (legacy behavior).
 */
function applyInputSchema(task: TaskRecord, data: unknown, ctx: string): unknown {
  if (task.inputSchema === null || task.inputSchema === undefined) return data;
  const res = validateInput(task.inputSchema as Record<string, unknown>, data);
  if (!res.ok) {
    const detail = res.issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ');
    throw new HttpError(400, `${ctx} does not match the task's inputSchema: ${detail}`);
  }
  return res.data;
}

/** Read a request body and parse it as a JSON object; throws HttpError(400) on malformed input. */
async function readJsonObject(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  if (raw.trim().length === 0) throw new HttpError(400, 'expected a JSON body');
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'invalid JSON body');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, 'body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

/** Source id behind a source-imported task (`origin = source:<id>`), else null. */
function sourceIdOfTask(task: { origin?: string | null }): string | null {
  const origin = task.origin ?? null;
  return origin !== null && origin.startsWith('source:') && origin.length > 'source:'.length
    ? origin.slice('source:'.length)
    : null;
}

/**
 * Admin HTTP API — the control plane for the sched daemon and for embedding
 * (books). Plain `node:http`, zero dependencies; JSON in/out. All statuses are
 * sched-native (RunStatus); books-specific concerns (S3 report) stay books-side.
 *
 * Native routes (no mount prefix — this package serves them as-is). The sched
 * daemon mounts the admin server under `/api/*` and strips the prefix before
 * dispatching, so an operator reaches these at `/api/…` (e.g. the health probe
 * is `GET /api/health`, not `/health` — books T2 finding 2026-08-22):
 *   GET    /health                      → { ok, uptimeMs, version }
 *   GET    /queue                       → { paused, pausedAt, startPaused } | 501 (no queue accessor)
 *   POST   /queue/pause|resume          → { ok, paused, pausedAt } | 501  (idempotent, never 409)
 *   GET    /runs?task=&status=&limit=&offset=&since=&until=&runner= → { runs } (newest first; bad status/since/until → 400)
 *   POST   /runs/bulk/cancel|retry      → { ok, failed:[{id,reason}] } | 400/422 (partial, ≤100 ids)
 *   GET    /runs/:id                    → RunRecord | 404
 *   DELETE /runs/:id                    → 204 | 404 | 409 (active — cancel first)
 *   POST   /runs/:id/retry              → { run } | 404/409  (manual retry)
 *   POST   /runs/:id/cancel             → { run } | 404/409  (user cancel)
 *   GET    /runs/:id/artifacts/:idx     → artifact body | 400/404/501 (s3 proxy)
 *   GET    /tasks?limit=&offset=        → { tasks } (name ASC)
 *   POST   /tasks                       → { task } | 400  (runtime registration, upsert)
 *   GET    /tasks/:name                 → TaskRecord | 404
 *   DELETE /tasks/:name                 → 204 | 404  (remove a task; runs kept)
 *   POST   /tasks/:name/run             → { run } | 404   (ad-hoc trigger)
 *   POST   /tasks/:name/pause|resume    → { ok } | 404
 *   GET    /schedules?limit=&offset=    → { schedules } (schedule-as-entity + lastRunStatus + effectiveStatus)
 *   POST   /schedules                   → { schedule } | 400/404  (create/upsert by dedupKey — 201 created / 200 updated)
 *   GET    /schedules/:id               → ScheduleRecord | 404
 *   DELETE /schedules/:id               → 204 | 404  (remove a schedule; runs kept)
 *   POST   /schedules/:id/pause|resume  → { ok } | 404
 *
 * Legacy `POST /tasks/:name/schedule` is REMOVED (schedule-as-entity hard cut,
 * decision 2026-08-18) — 404 pointing to `POST /schedules`.
 *
 * Auth: Bearer token when `auth.apiKey` is configured (401 otherwise). Exception:
 * `GET /health` is ALWAYS open — probe for compose healthchecks / LB (F&F F-1).
 * (On the daemon's wire this is `GET /api/health` — see the mount note above.)
 */
// --- access matrix (requirements:209, task:5829) -----------------------------
// Default-deny: a (method, path) pair absent from this table is 404; the role
// column is the MINIMUM role (viewer < operator < admin). Trigger keys are
// handled separately: only POST /tasks/<own>/run, everything else 403.
type RouteRole = 'viewer' | 'operator' | 'admin';
interface RouteRule {
  role: RouteRole;
  /** POST /tasks/:name/run — the only route a trigger key may call. */
  triggerRun?: boolean;
}

const ROLE_RANK: Record<RouteRole, number> = { viewer: 0, operator: 1, admin: 2 };

const ROUTE_RULES: Array<[string, RegExp, RouteRule]> = [
  // viewer+ reads
  ['GET', /^\/queue$/, { role: 'viewer' }],
  ['GET', /^\/runs$/, { role: 'viewer' }],
  ['GET', /^\/runs\/[^/]+$/, { role: 'viewer' }],
  ['GET', /^\/runs\/[^/]+\/artifacts\/\d+$/, { role: 'viewer' }],
  ['GET', /^\/schedules$/, { role: 'viewer' }],
  ['GET', /^\/schedules\/[^/]+$/, { role: 'viewer' }],
  ['GET', /^\/tasks$/, { role: 'viewer' }],
  ['GET', /^\/tasks\/[^/]+$/, { role: 'viewer' }],
  ['GET', /^\/sources$/, { role: 'viewer' }],
  ['GET', /^\/sources\/[^/]+$/, { role: 'viewer' }],
  ['GET', /^\/sources\/[^/]+\/manifest$/, { role: 'viewer' }],
  ['GET', /^\/sources\/[^/]+\/tasks$/, { role: 'viewer' }],
  ['GET', /^\/sources\/[^/]+\/drift$/, { role: 'viewer' }],
  ['GET', /^\/me$/, { role: 'viewer' }],
  ['GET', /^\/deliveries$/, { role: 'viewer' }],
  ['GET', /^\/webhooks$/, { role: 'viewer' }],
  ['GET', /^\/webhooks\/[^/]+$/, { role: 'viewer' }],
  ['GET', /^\/policy$/, { role: 'viewer' }],
  ['GET', /^\/outbound\/event-types$/, { role: 'viewer' }],
  ['GET', /^\/outbound\/subscriptions$/, { role: 'viewer' }],
  ['GET', /^\/outbound\/subscriptions\/[^/]+$/, { role: 'viewer' }],
  ['GET', /^\/outbound\/events$/, { role: 'viewer' }],
  ['GET', /^\/outbound\/events\/[^/]+$/, { role: 'viewer' }],
  ['GET', /^\/outbound\/deliveries$/, { role: 'viewer' }],
  ['GET', /^\/outbound\/deliveries\/[^/]+$/, { role: 'viewer' }],
  ['GET', /^\/outbound\/stats$/, { role: 'viewer' }],
  // operator+
  ['POST', /^\/queue\/(pause|resume)$/, { role: 'operator' }],
  ['POST', /^\/runs\/[^/]+\/(retry|cancel)$/, { role: 'operator' }],
  ['POST', /^\/runs\/bulk\/(retry|cancel)$/, { role: 'operator' }],
  ['DELETE', /^\/runs\/[^/]+$/, { role: 'operator' }],
  ['POST', /^\/schedules$/, { role: 'operator' }],
  ['PATCH', /^\/schedules\/[^/]+$/, { role: 'operator' }],
  ['PUT', /^\/schedules\/[^/]+$/, { role: 'operator' }],
  ['DELETE', /^\/schedules\/[^/]+$/, { role: 'operator' }],
  ['POST', /^\/schedules\/[^/]+\/(pause|resume)$/, { role: 'operator' }],
  ['POST', /^\/tasks$/, { role: 'operator' }],
  ['DELETE', /^\/tasks\/[^/]+$/, { role: 'operator' }],
  ['POST', /^\/tasks\/[^/]+\/run$/, { role: 'operator', triggerRun: true }],
  ['POST', /^\/tasks\/[^/]+\/(pause|resume)$/, { role: 'operator' }],
  ['POST', /^\/tasks\/[^/]+\/schedule$/, { role: 'operator' }],
  ['POST', /^\/sources$/, { role: 'operator' }],
  ['PATCH', /^\/sources\/[^/]+$/, { role: 'operator' }],
  ['PUT', /^\/sources\/[^/]+$/, { role: 'operator' }],
  ['DELETE', /^\/sources\/[^/]+$/, { role: 'operator' }],
  ['POST', /^\/sources\/[^/]+\/refresh$/, { role: 'operator' }],
  ['POST', /^\/sources\/[^/]+\/tasks\/[^/]+\/(accept|reject|pin)$/, { role: 'operator' }],
  ['DELETE', /^\/sources\/[^/]+\/tasks\/[^/]+\/pin$/, { role: 'operator' }],
  // admin only
  ['GET', /^\/secrets$/, { role: 'admin' }],
  ['PUT', /^\/secrets\/[^/]+$/, { role: 'admin' }],
  ['DELETE', /^\/secrets\/[^/]+$/, { role: 'admin' }],
  ['PUT', /^\/policy$/, { role: 'admin' }],
  ['DELETE', /^\/sources\/[^/]+\/purge$/, { role: 'admin' }],
  ['GET', /^\/sources\/[^/]+\/tokens$/, { role: 'admin' }],
  ['POST', /^\/sources\/[^/]+\/tokens$/, { role: 'admin' }],
  ['DELETE', /^\/sources\/[^/]+\/tokens$/, { role: 'admin' }],
  ['GET', /^\/tokens$/, { role: 'admin' }],
  ['POST', /^\/tokens$/, { role: 'admin' }],
  ['POST', /^\/tokens\/[^/]+\/revoke$/, { role: 'admin' }],
  ['GET', /^\/keys$/, { role: 'admin' }],
  ['POST', /^\/keys$/, { role: 'admin' }],
  ['POST', /^\/keys\/[^/]+\/revoke$/, { role: 'admin' }],
  ['GET', /^\/users$/, { role: 'admin' }],
  ['POST', /^\/users$/, { role: 'admin' }],
  ['GET', /^\/users\/[^/]+$/, { role: 'admin' }],
  ['PUT', /^\/users\/[^/]+$/, { role: 'admin' }],
  ['POST', /^\/users\/[^/]+\/password$/, { role: 'admin' }],
  ['POST', /^\/users\/[^/]+\/sessions\/revoke$/, { role: 'admin' }],
  ['DELETE', /^\/sessions\/[^/]+$/, { role: 'admin' }],
  ['GET', /^\/audit$/, { role: 'admin' }],
  ['POST', /^\/webhooks$/, { role: 'admin' }],
  ['PATCH', /^\/webhooks\/[^/]+$/, { role: 'admin' }],
  ['PUT', /^\/webhooks\/[^/]+$/, { role: 'admin' }],
  ['DELETE', /^\/webhooks\/[^/]+$/, { role: 'admin' }],
  ['POST', /^\/webhooks\/[^/]+\/(pause|resume|disable|enable|rotate)$/, { role: 'admin' }],
  // outbound webhooks — mutations are operator+ (C13)
  ['POST', /^\/outbound\/subscriptions$/, { role: 'operator' }],
  ['PATCH', /^\/outbound\/subscriptions\/[^/]+$/, { role: 'operator' }],
  ['DELETE', /^\/outbound\/subscriptions\/[^/]+$/, { role: 'operator' }],
  ['POST', /^\/outbound\/subscriptions\/[^/]+\/(pause|resume|disable|enable|rotate)$/, { role: 'operator' }],
  ['POST', /^\/outbound\/deliveries\/[^/]+\/(resubmit|discard)$/, { role: 'operator' }],
];

function routeRule(method: string, path: string): RouteRule | null {
  for (const [m, re, rule] of ROUTE_RULES) {
    if (m === method && re.test(path)) return rule;
  }
  return null;
}

const roleRank = (role: string): number => ROLE_RANK[role as RouteRole] ?? -1;

const clientIp = (req: import('node:http').IncomingMessage): string => {
  const addr = (req.socket as { remoteAddress?: string } | undefined)?.remoteAddress ?? '';
  return addr.startsWith('::ffff:') ? addr.slice(7) : addr;
};

const forwardedProtoIsHttps = (req: import('node:http').IncomingMessage): boolean => {
  const raw = req.headers['x-forwarded-proto'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.split(',')[0]!.trim().toLowerCase() === 'https';
};

/** Wire view of the current subject (GET /me) — never key/session material. */
const meView = (s: AuthSubject) => {
  switch (s.kind) {
    case 'user':
      return { kind: 'user' as const, role: s.role, login: s.login, userId: s.userId };
    case 'proxy':
      return { kind: 'proxy' as const, role: s.role, login: s.login };
    case 'key':
      return { kind: 'key' as const, role: s.role, actor: s.actor, keyId: s.key.id, label: s.key.label };
    case 'system':
      return { kind: 'system' as const, role: 'admin' as const };
    case 'trigger':
    case 'anon':
      return null;
  }
};

const actorKindOf = (subject: AuthSubject): ReturnType<typeof actorKind> => {
  switch (subject.kind) {
    case 'system':
      return 'system';
    case 'user':
      return 'user';
    case 'key':
    case 'trigger':
      return 'key';
    case 'proxy':
      return 'proxy';
    default:
      return 'anonymous';
  }
};

export function createAdminApi(options: AdminApiOptions): AdminApi {
  const { storage } = options;
  const taskOps = options.taskOps ?? createTaskOps(storage);
  const clock = options.now ?? (() => new Date());
  // Auth config (requirements:212, task:5831): explicit, no silent open.
  const authCfg = options.auth as AdminAuthConfig | undefined;
  if (authCfg === undefined || authCfg === null || typeof authCfg !== 'object') {
    throw new Error(
      'createAdminApi: an explicit auth config is required — pass auth: { mode: users|keys|both|trusted-proxy|none }',
    );
  }
  const authMode = authCfg.mode;
  if (
    authMode !== 'users' &&
    authMode !== 'keys' &&
    authMode !== 'both' &&
    authMode !== 'trusted-proxy' &&
    authMode !== 'none'
  ) {
    throw new Error(
      `createAdminApi: auth.mode must be users|keys|both|trusted-proxy|none (got '${String(authMode)}')`,
    );
  }
  const rawApiKey = authCfg.apiKey;
  // empty string = unset (SCHED_ADMIN_KEY contract)
  const apiKey = typeof rawApiKey === 'string' && rawApiKey.length > 0 ? rawApiKey : undefined;
  if ((authMode === 'keys' || authMode === 'both') && apiKey === undefined) {
    throw new Error(
      `createAdminApi: auth.mode='${authMode}' requires a non-empty auth.apiKey (SCHED_ADMIN_KEY)`,
    );
  }
  if (authMode === 'users' && apiKey !== undefined) {
    console.warn('[sched] auth.apiKey (SCHED_ADMIN_KEY) is ignored in mode "users" — bearer admin key → 401');
  }
  if (authMode === 'trusted-proxy' && apiKey !== undefined) {
    console.warn('[sched] auth.apiKey (SCHED_ADMIN_KEY) is ignored in mode "trusted-proxy" — only the signed proxy header counts');
  }
  let trustedProxyVerifier: TrustedProxyVerifier | undefined;
  if (authMode === 'trusted-proxy' && authCfg.trustedProxy === undefined) {
    throw new Error(
      "createAdminApi: auth.mode='trusted-proxy' requires auth.trustedProxy { header, secret, cidrs }",
    );
  }
  if (authCfg.trustedProxy !== undefined) {
    const tp = authCfg.trustedProxy;
    trustedProxyVerifier = createTrustedProxyVerifier({
      header: tp.header,
      secret: tp.secret,
      cidrs: tp.cidrs,
      now: clock,
      ...(authCfg.trustedProxyMaxSkewMs !== undefined ? { maxSkewMs: authCfg.trustedProxyMaxSkewMs } : {}),
    });
  }
  const apiPrefix = (() => {
    const raw = options.apiPrefix ?? '/';
    const trimmed = raw.replace(/\/+$/, '');
    return trimmed.length === 0 ? '/' : trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  })();
  const isSecureRequest = (req: import('node:http').IncomingMessage): boolean =>
    Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted) ||
    (trustedProxyVerifier?.isTrustedSource(req) === true && forwardedProtoIsHttps(req)) ||
    (authCfg.proxyTls === true && forwardedProtoIsHttps(req));
  /** scheme://host of the request; https behind a trusted proxy counts as https. null when Host is absent. */
  const expectedOriginOf = (req: import('node:http').IncomingMessage): string | null => {
    const host = req.headers.host;
    if (typeof host !== 'string' || host.length === 0) return null;
    return `${isSecureRequest(req) ? 'https' : 'http'}://${host}`;
  };
  const authService = createAuthService({
    storage,
    mode: authMode,
    now: clock,
    ...(authCfg.session ? { session: authCfg.session } : {}),
    ...(apiKey !== undefined && (authMode === 'keys' || authMode === 'both') ? { adminKey: apiKey } : {}),
    ...(trustedProxyVerifier !== undefined
      ? { trustedProxy: (req: import('node:http').IncomingMessage) => trustedProxyVerifier!.verify(req) }
      : {}),
  });
  const secretStore = options.secretStore ?? createSecretStore(storage, { actor: 'admin' });
  const sourceSync = options.sourceSync ?? createSourceSyncService({
    storage,
    now: clock,
    fetchManifest: options.sourceFetcher ?? createManifestFetcher(),
  });
  const policyDriftFlag = async (): Promise<boolean> =>
    options.policyDrift ? Boolean(await options.policyDrift()) : false;
  const readGlobalCeiling = async (): Promise<GlobalCeiling> => {
    const row = await storage.getPolicy(GLOBAL_POLICY_ID);
    return row && row.data !== null && typeof row.data === 'object' && !Array.isArray(row.data)
      ? (row.data as GlobalCeiling)
      : {};
  };
  const sourceView = async (s: SourceRecord) => ({ ...s, policyDrift: await policyDriftFlag() });
  const rotationTtlMs = options.webhookSecretRotationTtlMs ?? 24 * 60 * 60 * 1000;
  if (authMode === 'none') {
    console.warn('[sched] auth.mode=none — admin API is OPEN (explicit open mode, no credentials checked)');
  }

  /** Wire view of a trigger token — never the hash or the plaintext (K13). */
  const tokenView = (t: TriggerToken) => ({
    id: t.id,
    taskName: t.taskName,
    label: t.label,
    createdAt: t.createdAt,
    expiresAt: t.expiresAt,
    revokedAt: t.revokedAt,
    lastUsedAt: t.lastUsedAt,
  });

  /** Find a trigger token by id — Storage exposes lookup by hash only, so page through the list. */
  async function findTriggerToken(id: string): Promise<TriggerToken | null> {
    for (let offset = 0; ; offset += 1000) {
      const page = await storage.listTriggerTokens({ limit: 1000, offset });
      const hit = page.find((t) => t.id === id);
      if (hit) return hit;
      if (page.length < 1000) return null;
    }
  }

  /** Find an API key by id — Storage exposes lookup by hash only, so page through the list. */
  async function findApiKey(id: string): Promise<ApiKeyRecord | null> {
    for (let offset = 0; ; offset += 1000) {
      const page = await storage.listApiKeys({ limit: 1000, offset });
      const hit = page.find((k) => k.id === id);
      if (hit) return hit;
      if (page.length < 1000) return null;
    }
  }

  /**
   * Mint an API key (requirements:211, task:5829): scheme prefix + 32 random
   * bytes base64url, sha256 in Storage, plaintext returned exactly once;
   * prefix = first 8 chars of the base64url secret. Scope=trigger also
   * dual-writes the legacy trigger_tokens row (requirements:211 AC7).
   */
  async function issueKey(
    body: Record<string, unknown>,
    subject: Exclude<AuthSubject, { kind: 'anon' }>,
    responseKind: 'key' | 'token',
    ip: string,
  ): Promise<Record<string, unknown>> {
    const now = clock();
    let spec: ApiKeySpec;
    try {
      spec = parseApiKeySpec(body, {
        now,
        allowNoExpiry: subject.role === 'admin',
        ...(responseKind === 'token' ? { scopeOverride: 'trigger' as const } : {}),
      });
    } catch (err) {
      if (err instanceof ApiKeySpecError) {
        if (err.status === 403) throw new ApiError(403, 'forbidden');
        throw new ApiError(400, 'bad-request', { message: err.message });
      }
      throw err;
    }
    const { key, plaintext } = mintApiKey(spec, {
      now,
      createdBy: subject.kind === 'user' ? subject.userId : null,
    });
    await storage.createApiKey(key);
    if (key.scope === 'trigger') {
      // dual-write the legacy table (api_keys is the source of truth)
      await storage.createTriggerToken({
        id: key.id,
        taskName: key.taskName!,
        label: key.label,
        tokenHash: key.keyHash,
        createdAt: now,
        expiresAt: key.expiresAt,
        revokedAt: null,
        lastUsedAt: null,
      });
    }
    await authService.recordAudit({
      action: 'key.issue',
      actor: subject.actor,
      detail: auditDetail({
        kind: actorKindOf(subject),
        actorId: subject.actor,
        targetType: 'key',
        targetId: key.id,
        result: key.scope,
        ip,
        ...(spec.noExpiry ? { extra: { noExpiry: true } } : {}),
      }),
    });
    return responseKind === 'token'
      ? { token: triggerKeyView(key), plaintext }
      : { key: keyView(key), plaintext };
  }

  /** Find a webhook by dedupKey — storage exposes lookup by id only, so page through. */
  async function findWebhookByDedupKey(dedupKey: string): Promise<WebhookRecord | null> {
    for (let offset = 0; ; offset += 100) {
      const page = await storage.listWebhooks({ limit: 100, offset });
      const hit = page.find((w) => w.dedupKey === dedupKey);
      if (hit) return hit;
      if (page.length < 100) return null;
    }
  }

  /** [method, pathname] → handler; ':id'/'name' segments captured via regex. */
  async function dispatch(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      const method = req.method ?? 'GET';

      // --- health ---
      // Health probe is OPEN even when auth.apiKey is set (F&F openapi-client
      // F-1): compose healthchecks / LB probes carry no credentials, and the
      // payload (ok/uptime/version) contains no secrets. Everything else 401s.
      if (method === 'GET' && path === '/health') {
        json(res, 200, { ok: true, uptimeMs: process.uptime() * 1000, version: options.version ?? PACKAGE_VERSION });
        return;
      }

      // --- auth: login / logout (only in mode users|both, requirements:212) ---
      if (path === '/auth' || path.startsWith('/auth/')) {
        if (authMode !== 'users' && authMode !== 'both') {
          json(res, 404, { error: 'not found' });
          return;
        }
        if (method !== 'POST') {
          json(res, 404, { error: 'not found' });
          return;
        }
        if (path === '/auth/login') {
          const body = await readJsonObject(req);
          const login = body.login;
          const password = body.password;
          if (typeof login !== 'string' || typeof password !== 'string') {
            throw new ApiError(400, 'bad-request', { message: 'login and password must be strings' });
          }
          const out = await authService.login({
            login,
            password,
            ip: clientIp(req),
            userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
          });
          res.setHeader('set-cookie', sessionCookie(out.token, { path: apiPrefix, secure: isSecureRequest(req) }));
          json(res, 200, { user: userView(out.user) });
          return;
        }
        if (path === '/auth/logout') {
          // no credentials -> 204 no-op; with a live session -> revoke + 204.
          // Logout is a cookie-auth mutation: a request carrying the session
          // cookie must pass the same Origin check as any other cookie mutation.
          const token = sessionTokenFromCookie(req);
          if (token !== null) {
            const expectedOrigin = expectedOriginOf(req);
            if (expectedOrigin === null || originVerdict(req, expectedOrigin) === 'csrf') {
              json(res, 403, { error: 'csrf' });
              return;
            }
            const lookup = await storage.getSessionByHash(sha256Hex(token));
            if (lookup && lookup.session.revokedAt === null) {
              await authService.logout({
                sessionId: lookup.session.id,
                actor: lookup.session.userId,
                ip: clientIp(req),
              });
            }
          }
          res.setHeader('set-cookie', clearSessionCookie({ path: apiPrefix, secure: isSecureRequest(req) }));
          noContent(res);
          return;
        }
        json(res, 404, { error: 'not found' });
        return;
      }

      // --- source push webhook (requirements:197 §10; task:5791): authenticated ONLY
      // by the source's own push token (Bearer); no admin key, no trigger token. ---
      const pushMatch = method === 'POST' ? path.match(/^\/sources\/([^/]+)\/push$/) : null;
      if (pushMatch) {
        let sourceId: string;
        try {
          sourceId = decodeURIComponent(pushMatch[1]!);
        } catch {
          json(res, 400, { error: 'invalid source id encoding' });
          return;
        }
        const header = req.headers.authorization ?? '';
        const plaintext = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
        const token = plaintext ? await resolveSourceToken(storage, sourceId, plaintext) : null;
        if (!token) {
          json(res, 401, { error: 'unauthorized' });
          return;
        }
        const existing = await storage.getSource(sourceId);
        if (!existing) {
          json(res, 404, { error: `source ${sourceId} not found` });
          return;
        }
        const result = await sourceSync.sync(sourceId, { trigger: 'push', actor: `source-token:${token.id}` });
        json(res, 200, result);
        return;
      }

      // --- authorization middleware (requirements:209 matrix, task:5829) ---
      // Resolve the subject (Bearer key / SCHED_ADMIN_KEY / cookie / proxy /
      // anon), then default-deny by the route table; trigger keys only reach
      // POST /tasks/<own>/run. CSRF (Origin) applies to cookie-auth mutations.
      const resolution = await authService.resolve(req);
      const subject: AuthSubject = resolution.subject;
      if (subject.kind === 'anon') {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      let tokenAuth: TriggerToken | null = null;
      const rule = routeRule(method, path);
      if (subject.kind === 'trigger') {
        const runMatch = rule && rule.triggerRun ? /^\/tasks\/([^/]+)\/run$/.exec(path) : null;
        if (!runMatch) {
          json(res, 403, { error: 'forbidden' });
          return;
        }
        let tokenTask: string;
        try {
          tokenTask = decodeURIComponent(runMatch[1]!);
        } catch {
          json(res, 400, { error: 'invalid task name encoding' });
          return;
        }
        if (tokenTask !== subject.taskName) {
          json(res, 403, { error: 'forbidden' });
          return;
        }
        const task = await storage.getTask(tokenTask);
        if (!task) {
          json(res, 404, { error: `task ${tokenTask} not found` });
          return;
        }
        if (task.paused || task.disabled) {
          json(res, 403, { error: 'forbidden' });
          return;
        }
        tokenAuth = {
          id: subject.key.id,
          taskName: subject.taskName,
          label: subject.key.label,
          tokenHash: subject.key.keyHash,
          createdAt: subject.key.createdAt,
          expiresAt: subject.key.expiresAt,
          revokedAt: subject.key.revokedAt,
          lastUsedAt: subject.key.lastUsedAt,
        };
      } else {
        if (!rule) {
          json(res, 404, { error: 'not found' });
          return;
        }
        if (roleRank(subject.role) < ROLE_RANK[rule.role]) {
          json(res, 403, { error: 'forbidden' });
          return;
        }
        // scheme://host of the request; https behind a trusted proxy counts as https.
        // Missing Host → fail-closed (403 csrf), never a degenerate 'http://' origin.
        const expectedOrigin = expectedOriginOf(req);
        if (expectedOrigin === null || authService.csrfVerdict(req, subject, expectedOrigin) === 'csrf') {
          json(res, 403, { error: 'csrf' });
          return;
        }
      }

      if (path === '/me' && method === 'GET') {
        const view = meView(subject);
        if (view === null) {
          json(res, 403, { error: 'forbidden' });
          return;
        }
        json(res, 200, { subject: view });
        return;
      }

      // --- users / keys / sessions / audit (access, requirements:209/210/211) ---
      if (path === '/users') {
        if (method === 'GET') {
          const filter: { limit?: number; offset?: number } = {};
          const limit = num(url.searchParams.get('limit'));
          if (limit !== undefined) filter.limit = limit;
          const offset = num(url.searchParams.get('offset'));
          if (offset !== undefined) filter.offset = offset;
          const users = await storage.listUsers(filter);
          json(res, 200, { users: users.map(userView) });
          return;
        }
        const body = await readJsonObject(req);
        const { login, password, role } = body;
        if (typeof login !== 'string' || typeof password !== 'string' || typeof role !== 'string') {
          throw new ApiError(400, 'bad-request', { message: 'login, password and role are required' });
        }
        const user = await authService.createUser({
          login,
          password,
          role: role as UserRole,
          actor: subject.actor,
          ip: clientIp(req),
        });
        json(res, 201, { user: userView(user) });
        return;
      }
      const userMatch = path.match(/^\/users\/([^/]+)(?:\/(password|sessions\/revoke))?$/);
      if (userMatch) {
        let id: string;
        try {
          id = decodeURIComponent(userMatch[1]!);
        } catch {
          json(res, 400, { error: 'invalid user id encoding' });
          return;
        }
        const action = userMatch[2] ?? '';
        if (action === 'password') {
          const body = await readJsonObject(req);
          if (typeof body.password !== 'string') {
            throw new ApiError(400, 'bad-request', { message: 'password must be a string' });
          }
          await authService.setPassword({ id, password: body.password, actor: subject.actor, ip: clientIp(req) });
          noContent(res);
          return;
        }
        if (action === 'sessions/revoke') {
          const existing = await storage.getUserById(id);
          if (existing) {
            await authService.revokeUserSessions({ userId: id, actor: subject.actor, ip: clientIp(req) });
          }
          noContent(res);
          return;
        }
        if (method === 'GET') {
          const user = await storage.getUserById(id);
          if (!user) {
            json(res, 404, { error: `user ${id} not found` });
            return;
          }
          json(res, 200, userView(user));
          return;
        }
        // PUT /users/:id - partial { role?, disabled? }
        const body = await readJsonObject(req);
        const unknown = Object.keys(body).filter((k) => k !== 'role' && k !== 'disabled');
        if (unknown.length > 0) {
          throw new ApiError(400, 'bad-request', { message: `unknown field(s): ${unknown.join(', ')}` });
        }
        let current: UserRecord | null = await storage.getUserById(id);
        if (!current) {
          json(res, 404, { error: `user ${id} not found` });
          return;
        }
        if (body.role !== undefined) {
          current = await authService.setRole({
            id,
            role: body.role as UserRole,
            actor: subject.actor,
            ip: clientIp(req),
          });
        }
        if (body.disabled !== undefined) {
          if (typeof body.disabled !== 'boolean') {
            throw new ApiError(400, 'bad-request', { message: 'disabled must be a boolean' });
          }
          current = await authService.setDisabled({
            id,
            disabled: body.disabled,
            actor: subject.actor,
            ip: clientIp(req),
          });
        }
        json(res, 200, { user: userView(current) });
        return;
      }

      if (path === '/keys' && method === 'GET') {
        const filter: { scope?: ApiKeyScope; taskName?: string; subjectUserId?: string; limit?: number; offset?: number } =
          {};
        const scope = url.searchParams.get('scope');
        if (scope !== null) {
          if (!['trigger', 'viewer', 'operator', 'admin'].includes(scope)) {
            throw new ApiError(400, 'bad-request', { message: 'scope must be trigger|viewer|operator|admin' });
          }
          filter.scope = scope as ApiKeyScope;
        }
        const taskName = url.searchParams.get('taskName');
        if (taskName !== null) filter.taskName = taskName;
        const subjectUserId = url.searchParams.get('subjectUserId');
        if (subjectUserId !== null) filter.subjectUserId = subjectUserId;
        const limit = num(url.searchParams.get('limit'));
        if (limit !== undefined) filter.limit = limit;
        const offset = num(url.searchParams.get('offset'));
        if (offset !== undefined) filter.offset = offset;
        const keys = await storage.listApiKeys(filter);
        json(res, 200, { keys: keys.map(keyView) });
        return;
      }
      if (path === '/keys' && method === 'POST') {
        const body = await readJsonObject(req);
        const out = await issueKey(body, subject, 'key', clientIp(req));
        json(res, 201, out);
        return;
      }
      const keyRevokeMatch = path.match(/^\/keys\/([^/]+)\/revoke$/);
      if (keyRevokeMatch) {
        let id: string;
        try {
          id = decodeURIComponent(keyRevokeMatch[1]!);
        } catch {
          json(res, 400, { error: 'invalid key id encoding' });
          return;
        }
        const existing = await findApiKey(id);
        if (existing) {
          const at = clock();
          if (existing.scope === 'trigger') await storage.revokeTriggerToken(id, at);
          else await storage.revokeApiKey(id, at);
          await authService.recordAudit({
            action: 'key.revoke',
            actor: subject.actor,
            detail: auditDetail({
              kind: actorKindOf(subject),
              actorId: subject.actor,
              targetType: 'key',
              targetId: id,
              result: existing.scope,
              ip: clientIp(req),
            }),
          });
        }
        noContent(res);
        return;
      }

      const sessionMatch = path.match(/^\/sessions\/([^/]+)$/);
      if (sessionMatch && method === 'DELETE') {
        let id: string;
        try {
          id = decodeURIComponent(sessionMatch[1]!);
        } catch {
          json(res, 400, { error: 'invalid session id encoding' });
          return;
        }
        await authService.revokeSession({ id, actor: subject.actor, ip: clientIp(req) });
        noContent(res);
        return;
      }

      if (path === '/audit' && method === 'GET') {
        const filter: AuditFilter = {};
        const actor = url.searchParams.get('actor');
        if (actor !== null) filter.actor = actor;
        const action = url.searchParams.get('action');
        if (action !== null) filter.action = action;
        const from = url.searchParams.get('from');
        if (from !== null) filter.from = isoDate(from, 'from');
        const to = url.searchParams.get('to');
        if (to !== null) filter.to = isoDate(to, 'to');
        const limit = num(url.searchParams.get('limit'));
        if (limit !== undefined) filter.limit = Math.min(Math.max(1, limit), 1000);
        const events = await storage.listAudit(filter);
        json(res, 200, { events });
        return;
      }

      // --- sources / secrets / policy (requirements:197 §10; task:5791) ---
      if (path === '/sources') {
        if (method === 'GET') {
          const list = await storage.listSources();
          const drift = await policyDriftFlag();
          json(res, 200, { sources: list.map((s) => ({ ...s, policyDrift: drift })) });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonObject(req);
          return await withPolicyWriteLock(storage, async () => {
          const id = body.id;
          if (typeof id !== 'string' || id.length === 0) throw new HttpError(400, 'id is required');
          if (!isSourceType(body.type)) throw new HttpError(400, 'type must be http|docker|process|ssh|mcp|internal');
          const data = body.data === undefined ? {} : body.data;
          if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new HttpError(400, 'data must be an object');
          let ceiling: SourceCeiling | undefined;
          // Ceiling may arrive top-level (`ceiling`) or inside `data.ceiling`
          // (canonical storage slot) — both are checked against the global ceiling.
          const rawCeiling = body.ceiling !== undefined ? body.ceiling : (data as Record<string, unknown>).ceiling;
          if (rawCeiling !== undefined) {
            const issues = validateSourceCeiling(rawCeiling, body.type as string);
            if (issues.length > 0) throw new HttpError(400, `invalid ceiling: ${issues.join('; ')}`);
            const violations = sourceCeilingViolations(rawCeiling as SourceCeiling, await readGlobalCeiling());
            if (violations.length > 0) {
              return json(res, 409, { error: 'policy-conflict', conflicts: [id], violations });
            }
            ceiling = rawCeiling as SourceCeiling;
          }
          try {
            const created = await createSource(
              storage,
              { id, type: body.type, data: data as Record<string, unknown>, ...(ceiling !== undefined ? { ceiling } : {}) },
              clock(),
            );
            await storage.appendAudit({
              action: 'source.created',
              actor: 'operator',
              sourceId: id,
              detail: JSON.stringify({ type: body.type }),
            });
            json(res, 201, { source: await sourceView(created) });
          } catch (err) {
            if (err instanceof SourceIdError) throw new HttpError(400, err.message);
            if (err instanceof SourceConflictError) throw new HttpError(409, err.message);
            throw err;
          }
          });
          return;
        }
        return json(res, 405, { error: 'method not allowed' });
      }

      if (path === '/secrets') {
        if (method !== 'GET') return json(res, 405, { error: 'method not allowed' });
        json(res, 200, { secrets: await secretStore.list() });
        return;
      }
      const secretMatch = path.match(/^\/secrets\/([^/]+)$/);
      if (secretMatch) {
        let name: string;
        try {
          name = decodeURIComponent(secretMatch[1]!);
        } catch {
          throw new HttpError(400, 'invalid secret name encoding');
        }
        if (method === 'PUT') {
          const body = await readJsonObject(req);
          const value = body.value;
          if (typeof value !== 'string' || value.length === 0) throw new HttpError(400, 'value must be a non-empty string');
          try {
            await secretStore.set(name, value, { by: subject.actor });
          } catch (err) {
            if (err instanceof SecretStoreDisabledError) throw new HttpError(501, err.message);
            if (err instanceof SecretError) throw new HttpError(400, err.message);
            throw err;
          }
          json(res, 200, { ok: true, name });
          return;
        }
        if (method === 'DELETE') {
          try {
            await secretStore.remove(name, { by: subject.actor });
          } catch (err) {
            if (err instanceof SecretStoreDisabledError) throw new HttpError(501, err.message);
            if (err instanceof SecretError) throw new HttpError(400, err.message);
            throw err;
          }
          noContent(res);
          return;
        }
        return json(res, 405, { error: 'method not allowed' });
      }

      if (path === '/policy') {
        if (method === 'GET') {
          const row = await storage.getPolicy(GLOBAL_POLICY_ID);
          json(res, 200, { global: row ? row.data : null, drift: await policyDriftFlag() });
          return;
        }
        if (method === 'PUT') {
          const body = await readJsonObject(req);
          return await withPolicyWriteLock(storage, async () => {
          if (body.global === undefined) throw new HttpError(400, 'expected body { global: <ceiling> }');
          const next = body.global;
          const issues = validateGlobalCeiling(next);
          if (issues.length > 0) throw new HttpError(400, `invalid policy: ${issues.join('; ')}`);
          const sources = await storage.listSources();
          const withCeilings: Array<{ id: string; ceiling: SourceCeiling }> = [];
          for (const s of sources) {
            const c = (s.data as Record<string, unknown> | undefined)?.ceiling;
            if (c !== null && typeof c === 'object' && !Array.isArray(c)) {
              withCeilings.push({ id: s.id, ceiling: c as SourceCeiling });
            }
          }
          const conflicts = globalChangeConflicts(next as GlobalCeiling, withCeilings);
          if (conflicts.length > 0) {
            return json(res, 409, { error: 'policy-conflict', conflicts });
          }
          const before = await readGlobalCeiling();
          await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: next });
          await authService.recordAudit({
            action: 'policy.update',
            actor: subject.actor,
            detail: auditDetail({
              kind: actorKindOf(subject),
              actorId: subject.actor,
              targetType: 'policy',
              targetId: GLOBAL_POLICY_ID,
              result: 'ok',
              ip: clientIp(req),
              extra: { before, after: next },
            }),
          });
          json(res, 200, { global: next, drift: await policyDriftFlag() });
          });
          return;
        }
        return json(res, 405, { error: 'method not allowed' });
      }

      const sourceRoute = path.match(/^\/sources\/([^/]+)(?:\/(.*))?$/);
      if (sourceRoute) {
        let sourceId: string;
        try {
          sourceId = decodeURIComponent(sourceRoute[1]!);
        } catch {
          throw new HttpError(400, 'invalid source id encoding');
        }
        const rest = sourceRoute[2] ?? '';
        // GET/PATCH/DELETE /sources/:id
        if (rest === '') {
          const existing = await storage.getSource(sourceId);
          if (method === 'GET') {
            if (!existing) return json(res, 404, { error: `source ${sourceId} not found` });
            json(res, 200, { source: await sourceView(existing) });
            return;
          }
          if (method === 'PATCH' || method === 'PUT') {
            const body = await readJsonObject(req);
            // Lock order: per-source first, then policy — a slow sync holding the
            // source lock must not block writes to other sources/policy.
            return await withSourceLock(storage, sourceId, async () => {
              return await withPolicyWriteLock(storage, async () => {
                const cur = await storage.getSource(sourceId);
                if (!cur) return json(res, 404, { error: `source ${sourceId} not found` });
                if (body.id !== undefined && body.id !== sourceId) throw new HttpError(400, 'source id is immutable');
                let type = cur.type;
                if (body.type !== undefined) {
                  if (!isSourceType(body.type)) throw new HttpError(400, 'type must be http|docker|process|ssh|mcp|internal');
                  type = body.type;
                }
                const nextData: Record<string, unknown> = { ...cur.data };
                if (body.data !== undefined) {
                  if (typeof body.data !== 'object' || body.data === null || Array.isArray(body.data)) {
                    throw new HttpError(400, 'data must be an object');
                  }
                  // shallow merge keeps ceilings and sync state (lastManifest/lastDigest)
                  Object.assign(nextData, body.data as Record<string, unknown>);
                }
                if (body.ceiling === null) {
                  delete nextData.ceiling;
                } else if (body.ceiling !== undefined) {
                  nextData.ceiling = body.ceiling;
                } else if (body.data !== undefined && 'ceiling' in (body.data as Record<string, unknown>)) {
                  const dataCeiling = (body.data as Record<string, unknown>).ceiling;
                  if (dataCeiling === null) delete nextData.ceiling;
                }
                // The ceiling that ends up stored (new, kept or smuggled through
                // data.ceiling) must still fit the source type's runner matrix and
                // the global ceiling — including when only `type` changed.
                if (nextData.ceiling !== undefined) {
                  const issues = validateSourceCeiling(nextData.ceiling, type);
                  if (issues.length > 0) throw new HttpError(400, `invalid ceiling: ${issues.join('; ')}`);
                  const violations = sourceCeilingViolations(nextData.ceiling as SourceCeiling, await readGlobalCeiling());
                  if (violations.length > 0) {
                    return json(res, 409, { error: 'policy-conflict', conflicts: [sourceId], violations });
                  }
                }
                const updated: SourceRecord = { ...cur, type, data: nextData, updatedAt: clock() };
                await storage.putSource(updated);
                await storage.appendAudit({ action: 'source.updated', actor: 'operator', sourceId, detail: JSON.stringify({}) });
                json(res, 200, { source: await sourceView(updated) });
                return;
              });
            });
          }
          if (method === 'DELETE') {
            return await withSourceLock(storage, sourceId, async () => {
              return await withPolicyWriteLock(storage, async () => {
                const cur = await storage.getSource(sourceId);
                if (!cur) return json(res, 404, { error: `source ${sourceId} not found` });
                const purgeTasks = url.searchParams.get('purgeTasks') === 'true';
                const out = await deleteSource(storage, sourceId, { purgeTasks, actor: 'operator', now: clock() });
                json(res, 200, out);
                return;
              });
            });
          }
          return json(res, 405, { error: 'method not allowed' });
        }

        if (rest === 'refresh' && method === 'POST') {
          const existing = await storage.getSource(sourceId);
          if (!existing) return json(res, 404, { error: `source ${sourceId} not found` });
          const result = await sourceSync.sync(sourceId, { trigger: 'refresh', actor: 'operator' });
          json(res, result.outcome === 'not-found' ? 404 : 200, result);
          return;
        }
        if (rest === 'manifest' && method === 'GET') {
          const existing = await storage.getSource(sourceId);
          if (!existing) return json(res, 404, { error: `source ${sourceId} not found` });
          const data = existing.data as Record<string, unknown>;
          if (!data.lastManifest) return json(res, 404, { error: 'no manifest synced yet' });
          json(res, 200, { manifest: data.lastManifest, digest: data.lastDigest ?? null });
          return;
        }
        if (rest === 'tasks' && method === 'GET') {
          const existing = await storage.getSource(sourceId);
          if (!existing) return json(res, 404, { error: `source ${sourceId} not found` });
          const origin = `source:${sourceId}`;
          const drifts = await getSourceDrifts(storage, sourceId);
          const driftNames = new Set(drifts.map((d) => d.taskName));
          const owned = (await storage.listTasks({ limit: 1000 })).filter((t) => t.origin === origin);
          const tasks = [];
          for (const t of owned) {
            const schedules = await storage.listSchedules({ taskName: t.name, limit: 1000 });
            const owner = schedules.some((s) => s.owner === 'operator') ? 'operator' : 'manifest';
            tasks.push({
              ...t,
              orphaned: t.meta?.orphaned === true,
              pinned: t.meta?.pinned === true,
              drifted: driftNames.has(t.name),
              owner,
            });
          }
          json(res, 200, { tasks });
          return;
        }
        if (rest === 'drift' && method === 'GET') {
          const existing = await storage.getSource(sourceId);
          if (!existing) return json(res, 404, { error: `source ${sourceId} not found` });
          json(res, 200, { drifts: await getSourceDrifts(storage, sourceId) });
          return;
        }
        if (rest === 'purge' && method === 'DELETE') {
          const existing = await storage.getSource(sourceId);
          if (!existing) return json(res, 404, { error: `source ${sourceId} not found` });
          const origin = `source:${sourceId}`;
          const owned = (await storage.listTasks({ limit: 1000 })).filter((t) => t.origin === origin);
          const purged: string[] = [];
          for (const t of owned) {
            if (await purgeSourceTask(storage, sourceId, t.name, { actor: 'operator' })) purged.push(t.name);
          }
          json(res, 200, { purged });
          return;
        }
        if (rest === 'tokens') {
          const existing = await storage.getSource(sourceId);
          if (!existing) return json(res, 404, { error: `source ${sourceId} not found` });
          if (method === 'GET') {
            const list = await storage.listSourceTokens(sourceId);
            json(res, 200, {
              tokens: list.map((t) => ({ id: t.id, sourceId: t.sourceId, label: t.label, createdAt: t.createdAt, revokedAt: t.revokedAt })),
            });
            return;
          }
          if (method === 'POST') {
            const raw = await readBody(req);
            let label: string | undefined;
            if (raw.trim().length > 0) {
              let parsed: unknown;
              try {
                parsed = JSON.parse(raw);
              } catch {
                throw new HttpError(400, 'invalid JSON body');
              }
              if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const l = (parsed as Record<string, unknown>).label;
                if (l !== undefined && typeof l !== 'string') throw new HttpError(400, 'label must be a string');
                label = l;
              } else {
                throw new HttpError(400, 'body must be a JSON object');
              }
            }
            const created = await createSourceToken(storage, sourceId, { ...(label !== undefined ? { label } : {}) }, { actor: 'operator', now: clock() });
            json(res, 201, {
              token: created.token,
              id: created.record.id,
              sourceId,
              label: created.record.label,
              createdAt: created.record.createdAt,
            });
            return;
          }
          if (method === 'DELETE') {
            const tokenId = url.searchParams.get('tokenId');
            if (!tokenId) throw new HttpError(400, 'tokenId query parameter is required');
            const ok = await revokeSourceToken(storage, sourceId, tokenId, { actor: 'operator', now: clock() });
            if (!ok) return json(res, 404, { error: `token ${tokenId} not found` });
            noContent(res);
            return;
          }
          return json(res, 405, { error: 'method not allowed' });
        }
        const taskActionMatch = rest.match(/^tasks\/([^/]+)\/(accept|reject|pin)$/);
        if (taskActionMatch && !(method === 'DELETE' && taskActionMatch[2] === 'pin')) {
          if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
          let taskId: string;
          try {
            taskId = decodeURIComponent(taskActionMatch[1]!);
          } catch {
            throw new HttpError(400, 'invalid task id encoding');
          }
          const prefixed = taskId.startsWith(`${sourceId}:`) ? taskId : `${sourceId}:${taskId}`;
          const action = taskActionMatch[2]!;
          try {
            if (action === 'accept') {
              const task = await acceptSourceTaskDrift(storage, sourceId, prefixed, { actor: 'operator', now: clock() });
              json(res, 200, { task });
              return;
            }
            if (action === 'reject') {
              const out = await rejectSourceTaskDrift(storage, sourceId, prefixed, { actor: 'operator', now: clock() });
              json(res, 200, { ok: true, ...out });
              return;
            }
            const task = await pinSourceTask(storage, sourceId, prefixed, { actor: 'operator', now: clock() });
            json(res, 200, { task });
            return;
          } catch (err) {
            if (err instanceof SourceTaskNotFoundError) throw new HttpError(404, err.message);
            throw err;
          }
        }
        const pinDeleteMatch = rest.match(/^tasks\/([^/]+)\/pin$/);
        if (pinDeleteMatch && method === 'DELETE') {
          let taskId: string;
          try {
            taskId = decodeURIComponent(pinDeleteMatch[1]!);
          } catch {
            throw new HttpError(400, 'invalid task id encoding');
          }
          const prefixed = taskId.startsWith(`${sourceId}:`) ? taskId : `${sourceId}:${taskId}`;
          try {
            const task = await unpinSourceTask(storage, sourceId, prefixed, { actor: 'operator', now: clock() });
            json(res, 200, { task });
          } catch (err) {
            if (err instanceof SourceTaskNotFoundError) throw new HttpError(404, err.message);
            throw err;
          }
          return;
        }
        json(res, 404, { error: 'not found' });
        return;
      }

      // --- tokens: legacy alias of /keys fixed to scope=trigger (requirements:211) ---
      if (path === '/tokens' && method === 'GET') {
        const filter: { limit?: number; offset?: number; scope: ApiKeyScope } = { scope: 'trigger' };
        const limit = num(url.searchParams.get('limit'));
        if (limit !== undefined) filter.limit = limit;
        const offset = num(url.searchParams.get('offset'));
        if (offset !== undefined) filter.offset = offset;
        const keys = await storage.listApiKeys(filter);
        json(res, 200, { tokens: keys.map(triggerKeyView) });
        return;
      }
      if (path === '/tokens' && method === 'POST') {
        const body = await readJsonObject(req);
        const out = await issueKey(body, subject, 'token', clientIp(req));
        json(res, 201, out);
        return;
      }
      const tokenRevokeMatch = path.match(/^\/tokens\/([^/]+)\/revoke$/);
      if (tokenRevokeMatch) {
        let id: string;
        try {
          id = decodeURIComponent(tokenRevokeMatch[1]!);
        } catch {
          json(res, 400, { error: 'invalid token id encoding' });
          return;
        }
        const existing = await findApiKey(id);
        if (!existing || existing.scope !== 'trigger') {
          // idempotent revoke: unknown id is 204 no-op (requirements:209 AC9)
          noContent(res);
          return;
        }
        const at = clock();
        await storage.revokeTriggerToken(id, at);
        await authService.recordAudit({
          action: 'trigger.revoke',
          actor: subject.actor,
          detail: auditDetail({
            kind: actorKindOf(subject),
            actorId: subject.actor,
            targetType: 'token',
            targetId: id,
            result: 'ok',
            ip: clientIp(req),
          }),
        });
        json(res, 200, { ok: true, id, revokedAt: at });
        return;
      }

      // --- webhooks CRUD (K17, task:5563) ---
      if (path === '/webhooks') {
        if (method === 'GET') {
          const filter: { limit?: number; offset?: number } = {};
          const limit = num(url.searchParams.get('limit'));
          if (limit !== undefined) filter.limit = limit;
          const offset = num(url.searchParams.get('offset'));
          if (offset !== undefined) filter.offset = offset;
          const webhooks = await storage.listWebhooks(filter);
          json(res, 200, { webhooks: webhooks.map(sanitizeWebhook) });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonObject(req);
          const allowed = new Set([
            'taskName',
            'provider',
            'providerConfig',
            'filter',
            'template',
            'secret',
            'previousSecret',
            'priority',
            'retry',
            'dedupKey',
          ]);
          for (const key of Object.keys(body)) {
            if (!allowed.has(key)) throw new HttpError(400, `unknown field "${key}"`);
          }
          if (typeof body.taskName !== 'string' || body.taskName.length === 0) {
            throw new HttpError(400, 'taskName must be a non-empty string');
          }
          const provider = parseWebhookProvider(body.provider);
          const providerConfig = parseProviderConfig(body.providerConfig);
          const filter = parseWebhookFilterField(body.filter);
          const template = parseWebhookTemplateField(body.template);
          if (typeof body.secret !== 'string' || body.secret.length === 0) {
            throw new HttpError(400, 'secret must be a non-empty string');
          }
          if (
            body.previousSecret !== undefined &&
            body.previousSecret !== null &&
            typeof body.previousSecret !== 'string'
          ) {
            throw new HttpError(400, 'previousSecret must be a string or null');
          }
          const priority = parsePriority(body.priority);
          const retry = parseWebhookRetry(body.retry);
          let dedupKey: string | null = null;
          if (body.dedupKey !== undefined && body.dedupKey !== null) {
            if (typeof body.dedupKey !== 'string' || body.dedupKey.length === 0) {
              throw new HttpError(400, 'dedupKey must be a non-empty string or null');
            }
            if (await findWebhookByDedupKey(body.dedupKey)) {
              throw new HttpError(400, `dedupKey '${body.dedupKey}' is already in use`);
            }
            dedupKey = body.dedupKey;
          }
          const now = clock();
          const previousSecret = typeof body.previousSecret === 'string' ? body.previousSecret : null;
          const record: WebhookRecord = {
            id: randomUUID(),
            taskName: body.taskName,
            provider,
            providerConfig,
            secret: body.secret,
            previousSecret,
            // an old secret supplied on create gets the same 24h grace as rotate (K13)
            previousSecretExpiresAt: previousSecret !== null ? new Date(now.getTime() + rotationTtlMs) : null,
            filter,
            template,
            priority,
            retry,
            dedupKey,
            paused: false,
            disabled: false,
            disabledBy: null,
            fileManaged: false,
            createdAt: now,
            updatedAt: now,
          };
          try {
            await storage.createWebhook(record);
          } catch (err) {
            if (isDedupConflict(err)) throw new HttpError(400, `dedupKey '${record.dedupKey ?? ''}' is already in use`);
            throw err;
          }
          json(res, 201, { webhook: sanitizeWebhook(record) });
          return;
        }
        return json(res, 405, { error: 'method not allowed' });
      }

      // --- webhook transitions (K7, task:5563): pause|resume|disable|enable via mirror ---
      const webhookActionMatch = path.match(/^\/webhooks\/([^/]+)\/(pause|resume|disable|enable)$/);
      if (webhookActionMatch) {
        if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
        let id: string;
        try {
          id = decodeURIComponent(webhookActionMatch[1]!);
        } catch {
          return json(res, 400, { error: 'invalid webhook id encoding' });
        }
        const action = webhookActionMatch[2]!;
        const webhook = await storage.getWebhook(id);
        if (!webhook) return json(res, 404, { error: `webhook ${id} not found` });
        const now = clock();
        const patch: Partial<WebhookRecord> =
          action === 'pause'
            ? { paused: true, updatedAt: now }
            : action === 'resume'
              ? { paused: false, updatedAt: now }
              : action === 'disable'
                ? { disabled: true, disabledBy: 'operator', updatedAt: now }
                : { disabled: false, disabledBy: null, updatedAt: now };
        await storage.updateWebhook(id, patch);
        const merged: WebhookRecord = { ...webhook, ...patch };
        // disable retires scheduled slots; pause/resume/enable only mirror the
        // paused flag (enable never resurrects — mirror retire needs webhook.disabled)
        await mirrorWebhookState(storage, merged, action === 'disable' ? 'webhook-disabled' : undefined);
        json(res, 200, { ok: true, webhook: sanitizeWebhook(merged) });
        return;
      }

      // --- webhooks item (K17, task:5563): get / patch / delete ---
      const webhookItemMatch = path.match(/^\/webhooks\/([^/]+)$/);
      if (webhookItemMatch) {
        let id: string;
        try {
          id = decodeURIComponent(webhookItemMatch[1]!);
        } catch {
          return json(res, 400, { error: 'invalid webhook id encoding' });
        }
        if (method === 'GET') {
          const webhook = await storage.getWebhook(id);
          if (!webhook) return json(res, 404, { error: `webhook ${id} not found` });
          json(res, 200, { webhook: sanitizeWebhook(webhook) });
          return;
        }
        if (method === 'PATCH' || method === 'PUT') {
          const webhook = await storage.getWebhook(id);
          if (!webhook) return json(res, 404, { error: `webhook ${id} not found` });
          const body = await readJsonObject(req);
          const allowed = new Set([
            'taskName',
            'provider',
            'providerConfig',
            'filter',
            'template',
            'secret',
            'previousSecret',
            'previousSecretExpiresAt',
            'priority',
            'retry',
            'dedupKey',
          ]);
          for (const key of Object.keys(body)) {
            if (!allowed.has(key)) throw new HttpError(400, `unknown field "${key}"`);
          }
          if (webhook.fileManaged && Object.keys(body).length > 0) {
            // K15/K13: a file-managed webhook is declared by tasks.json — sync
            // would overwrite any API edit (and secrets rotate only via file/env).
            throw new HttpError(400, 'file-managed');
          }
          const patch: Partial<WebhookRecord> = {};
          const now = clock();
          if ('taskName' in body) {
            if (typeof body.taskName !== 'string' || body.taskName.length === 0) {
              throw new HttpError(400, 'taskName must be a non-empty string');
            }
            patch.taskName = body.taskName;
          }
          if ('provider' in body) patch.provider = parseWebhookProvider(body.provider);
          if ('providerConfig' in body) patch.providerConfig = parseProviderConfig(body.providerConfig);
          if ('filter' in body) patch.filter = parseWebhookFilterField(body.filter);
          if ('template' in body) patch.template = parseWebhookTemplateField(body.template);
          if ('secret' in body) {
            if (typeof body.secret !== 'string' || body.secret.length === 0) {
              throw new HttpError(400, 'secret must be a non-empty string');
            }
            patch.secret = body.secret;
            if (!('previousSecret' in body) && body.secret !== webhook.secret) {
              // K13: a secret change is a rotation — keep the old value for 24h
              patch.previousSecret = webhook.secret;
              patch.previousSecretExpiresAt = new Date(now.getTime() + rotationTtlMs);
            }
          }
          if ('previousSecret' in body) {
            if (
              body.previousSecret !== null &&
              (typeof body.previousSecret !== 'string' || body.previousSecret.length === 0)
            ) {
              throw new HttpError(400, 'previousSecret must be a non-empty string or null');
            }
            patch.previousSecret = body.previousSecret;
            if (body.previousSecret !== null && !('previousSecretExpiresAt' in body)) {
              patch.previousSecretExpiresAt = new Date(now.getTime() + rotationTtlMs);
            }
          }
          if ('previousSecretExpiresAt' in body) {
            if (body.previousSecretExpiresAt === null) patch.previousSecretExpiresAt = null;
            else if (typeof body.previousSecretExpiresAt === 'string') {
              const parsed = new Date(body.previousSecretExpiresAt);
              if (Number.isNaN(parsed.getTime())) {
                throw new HttpError(400, 'previousSecretExpiresAt must be an ISO-8601 string or null');
              }
              patch.previousSecretExpiresAt = parsed;
            } else {
              throw new HttpError(400, 'previousSecretExpiresAt must be an ISO-8601 string or null');
            }
          }
          if ('priority' in body) patch.priority = parsePriority(body.priority);
          if ('retry' in body) patch.retry = parseWebhookRetry(body.retry);
          if ('dedupKey' in body) {
            if (body.dedupKey === null) patch.dedupKey = null;
            else {
              if (typeof body.dedupKey !== 'string' || body.dedupKey.length === 0) {
                throw new HttpError(400, 'dedupKey must be a non-empty string or null');
              }
              const holder = await findWebhookByDedupKey(body.dedupKey);
              if (holder && holder.id !== id) {
                throw new HttpError(400, `dedupKey '${body.dedupKey}' is already in use`);
              }
              patch.dedupKey = body.dedupKey;
            }
          }
          patch.updatedAt = now;
          try {
            await storage.updateWebhook(id, patch);
          } catch (err) {
            if (isDedupConflict(err)) throw new HttpError(400, `dedupKey '${patch.dedupKey ?? ''}' is already in use`);
            throw err;
          }
          const updated = await storage.getWebhook(id);
          json(res, 200, { webhook: updated ? sanitizeWebhook(updated) : null });
          return;
        }
        if (method === 'DELETE') {
          const outcome = await withWebhookLock(id, async () => {
            const webhook = await storage.getWebhook(id);
            if (!webhook) return 404;
            // Mirror first: if the slot sweep throws, the webhook row still exists
            // for a retry (mirror is idempotent). Deleting first would strand slots.
            await mirrorWebhookState(storage, webhook, 'slot-deleted');
            await storage.deleteWebhook(id);
            return 204;
          });
          if (outcome === 404) return json(res, 404, { error: `webhook ${id} not found` });
          noContent(res);
          return;
        }
        return json(res, 405, { error: 'method not allowed' });
      }

      // --- deliveries (K5/K21, task:5563): read-only + runIds projection ---
      if (path === '/deliveries') {
        if (method !== 'GET') return json(res, 405, { error: 'method not allowed' });
        const filter: { webhookId?: string; status?: import('@schedjs/core').DeliveryStatus; limit?: number; offset?: number } = {};
        const webhookId = url.searchParams.get('webhookId');
        if (webhookId !== null) filter.webhookId = webhookId;
        const status = url.searchParams.get('status');
        if (status !== null) {
          if (!DELIVERY_STATUSES.includes(status)) {
            throw new HttpError(400, `invalid status '${status}' (expected ${DELIVERY_STATUSES.join('|')})`);
          }
          filter.status = status as import('@schedjs/core').DeliveryStatus;
        }
        const limit = num(url.searchParams.get('limit'));
        if (limit !== undefined) filter.limit = Math.min(Math.max(1, limit), 1000);
        const offset = num(url.searchParams.get('offset'));
        if (offset !== undefined) filter.offset = offset;
        const deliveries = await storage.listDeliveries(filter);
        const MAX_RUN_IDS = 10_000;
        const out = [];
        for (const d of deliveries) {
          const runIds: string[] = [];
          let runIdsTruncated = false;
          if (d.scheduleId !== null) {
            // bounded projection: 20 pages × 500 = 10k runs per delivery is plenty;
            // past the cap we say so instead of silently clipping the list
            for (let pageNo = 0, off = 0; pageNo < 20; pageNo++, off += 500) {
              const page = await storage.listRuns({ scheduleId: d.scheduleId, limit: 500, offset: off });
              for (const run of page) runIds.push(run.id);
              if (page.length < 500) break;
            }
            if (runIds.length === MAX_RUN_IDS) {
              const probe = await storage.listRuns({ scheduleId: d.scheduleId, limit: 1, offset: MAX_RUN_IDS });
              runIdsTruncated = probe.length > 0;
            }
          }
          out.push({ ...d, runIds, runIdsTruncated });
        }
        json(res, 200, { deliveries: out });
        return;
      }

      // --- webhook secret rotation (K13; the rest of /webhooks CRUD is task:5563) ---
      const webhookRotateMatch = path.match(/^\/webhooks\/([^/]+)\/rotate$/);
      if (webhookRotateMatch) {
        if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
        let id: string;
        try {
          id = decodeURIComponent(webhookRotateMatch[1]!);
        } catch {
          return json(res, 400, { error: 'invalid webhook id encoding' });
        }
        const webhook = await storage.getWebhook(id);
        if (!webhook) return json(res, 404, { error: `webhook ${id} not found` });
        if (webhook.fileManaged) return json(res, 400, { error: 'file-managed' });
        const body = await readJsonObject(req);
        const secret = body.secret;
        if (typeof secret !== 'string' || secret.length === 0) {
          throw new HttpError(400, 'secret must be a non-empty string');
        }
        // one write: new secret + old as previousSecret + its expiry (K13);
        // serialized per webhook so two concurrent rotates cannot drop the chain.
        const outcome = await withWebhookLock(id, async () => {
          const fresh = await storage.getWebhook(id);
          if (!fresh) return { status: 404, body: { error: `webhook ${id} not found` } };
          if (fresh.fileManaged) return { status: 400, body: { error: 'file-managed' } };
          const now = clock();
          const expiresAt = new Date(now.getTime() + rotationTtlMs);
          await storage.updateWebhook(id, {
            secret,
            previousSecret: fresh.secret,
            previousSecretExpiresAt: expiresAt,
            updatedAt: now,
          });
          const updated = await storage.getWebhook(id);
          return { status: 200, body: { webhook: updated ? sanitizeWebhook(updated) : null } };
        });
        if (outcome.status === 200) {
          await authService.recordAudit({
            action: 'webhook.rotate',
            actor: subject.actor,
            detail: auditDetail({
              kind: actorKindOf(subject),
              actorId: subject.actor,
              targetType: 'webhook',
              targetId: id,
              result: 'ok',
              ip: clientIp(req),
            }),
          });
        }
        json(res, outcome.status, outcome.body);
        return;
      }
        // --- queue pause (R2) ---
        // State lives in the engine (runtime kill-switch, not Storage); the
        // daemon hands us the engine through `options.queue`. Idempotent by
        // design: "bring the queue to this state", not a conditional write —
        // so a repeat pause/resume is 200, never 409.
        if (path === '/queue' && method === 'GET') {
          const queue = options.queue;
          if (!queue) return json(res, 501, { error: 'queue control not configured (no queue accessor)' });
          json(res, 200, pausePayload(queue.getPauseInfo()));
          return;
        }
        const queueActionMatch = path.match(/^\/queue\/(pause|resume)$/);
        if (queueActionMatch) {
          if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
          const queue = options.queue;
          if (!queue) return json(res, 501, { error: 'queue control not configured (no queue accessor)' });
          if (queueActionMatch[1] === 'pause') queue.pause();
          else await queue.resume();
          // read back the EFFECTIVE state (a repeat pause keeps the original
          // pausedAt — the engine owns idempotency, the API only reports it)
          const info = pausePayload(queue.getPauseInfo());
          json(res, 200, { ok: true, paused: info.paused, pausedAt: info.pausedAt });
          return;
        }

        // --- runs ---
        if (path === '/runs' && method === 'GET') {
          const filter: RunFilter = {};
          const task = url.searchParams.get('task');
          if (task !== null) filter.taskName = task;
          const status = url.searchParams.get('status');
          if (status !== null) {
            // r4: fail-fast — `status as RunStatus` silently returned an EMPTY
            // list for `?status=bogus` (invisible for curl/MCP/3rd-party clients).
            if (!RUN_STATUSES.includes(status as RunStatus)) {
              throw new HttpError(400, `invalid status '${status}' (expected ${RUN_STATUSES.join('|')})`);
            }
            filter.status = status as RunStatus;
          }
          const limit = num(url.searchParams.get('limit'));
          if (limit !== undefined) filter.limit = limit;
          const offset = num(url.searchParams.get('offset'));
          if (offset !== undefined) filter.offset = offset;
          // r4: start-time window (inclusive) + exact runner match. A bad
          // timestamp is a 400 — a typo must not silently widen to "all".
          const since = url.searchParams.get('since');
          if (since !== null) filter.since = isoDate(since, 'since');
          const until = url.searchParams.get('until');
          if (until !== null) filter.until = isoDate(until, 'until');
          const runner = url.searchParams.get('runner');
          if (runner !== null) filter.runner = runner;
          json(res, 200, { runs: await storage.listRuns(filter), total: await storage.countRuns(filter) });
          return;
        }
        // --- bulk cancel/retry (R3) — MUST precede /runs/:id/(cancel|retry),
        // whose `[^/]+` would otherwise capture the literal id "bulk" ---
        const bulkMatch = path.match(/^\/runs\/bulk\/(cancel|retry)$/);
        if (bulkMatch) {
          if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
          const action = bulkMatch[1]!;
          const body = await readJsonObject(req);
          const unknown = Object.keys(body).filter((k) => k !== 'ids');
          if (unknown.length > 0) {
            throw new HttpError(
              400,
              `unknown field(s) on bulk body: ${unknown.join(', ')} (only 'ids' is accepted — no selectors in v1)`,
            );
          }
          const ids = body.ids;
          if (!Array.isArray(ids)) throw new HttpError(400, 'ids must be an array of run ids');
          if (ids.length === 0) throw new HttpError(400, 'ids must not be empty');
          if (ids.length > BULK_MAX_IDS) {
            throw new HttpError(
              422,
              `too many ids: ${ids.length} (max ${BULK_MAX_IDS}) — split the batch (a mass operation is prune, not bulk)`,
            );
          }
          if (ids.some((id) => typeof id !== 'string' || id.length === 0)) {
            throw new HttpError(400, 'ids must be an array of non-empty strings');
          }
          // Partial result by design: no transaction, no atomicity — one id
          // racing another cancel must not block the rest of the batch. The
          // loop reuses the single-run pre-checks, not a second code path.
          const ok: string[] = [];
          const failed: Array<{ id: string; reason: BulkFailureReason }> = [];
          for (const id of ids as string[]) {
            const run = await storage.getRun(id);
            if (!run) {
              failed.push({ id, reason: 'not-found' });
              continue;
            }
            if (action === 'cancel') {
              if (isTerminal(run.status)) {
                failed.push({ id, reason: 'already-terminal' });
                continue;
              }
              const cancelled = await options.engine.cancelRun(id);
              // the engine declines (null) or the run is still active after the
              // signal (nothing was actually in flight) — say so, don't claim ok
              if (!cancelled || !isTerminal(cancelled.status)) {
                failed.push({ id, reason: 'not-cancellable' });
                continue;
              }
              ok.push(id);
              continue;
            }
            const retried = await options.engine.retryRun(id);
            if (!retried) {
              // retry target cannot be resolved (its task is gone)
              failed.push({ id, reason: 'not-found' });
              continue;
            }
            ok.push(id);
          }
          json(res, 200, { ok, failed });
          return;
        }

        const artifactMatch = path.match(/^\/runs\/([^/]+)\/artifacts\/(\d+)$/);
        if (artifactMatch) {
          if (method !== 'GET') return json(res, 405, { error: 'method not allowed' });
          const runId = decodeURIComponent(artifactMatch[1]!);
          const idx = Number(artifactMatch[2]);
          const run = await storage.getRun(runId);
          if (!run) return json(res, 404, { error: `run ${runId} not found` });
          const artifact = run.artifacts?.[idx];
          if (!artifact) return json(res, 404, { error: `artifact ${idx} not found` });
          if (artifact.kind !== 's3') {
            return json(res, 400, { error: `artifact kind '${artifact.kind}' is a direct link, not proxied` });
          }
          if (!options.artifactsReader) {
            return json(res, 501, { error: 'artifact proxy not configured (no artifactsReader)' });
          }
          const obj = await options.artifactsReader.get(artifact.ref);
          if (!obj) return json(res, 404, { error: `artifact ${artifact.ref} not found` });
          res.writeHead(200, { 'content-type': obj.contentType, 'content-length': obj.body.length, 'cache-control': 'no-cache' });
          res.end(obj.body);
          return;
        }
        const retryMatch = path.match(/^\/runs\/([^/]+)\/retry$/);
        if (retryMatch) {
          if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
          const id = decodeURIComponent(retryMatch[1]!);
          const run = await storage.getRun(id);
          if (!run) return json(res, 404, { error: `run ${id} not found` });
          // optional JSON body { triggeredBy? } — who retries now (fresh actor, never inherited)
          const raw = await readBody(req);
          let opts: { triggeredBy?: string | null } | undefined;
          if (raw.trim().length > 0) {
            let body: unknown;
            try {
              body = JSON.parse(raw);
            } catch {
              return json(res, 400, { error: 'invalid JSON body (expected { triggeredBy? })' });
            }
            if (typeof body !== 'object' || body === null || Array.isArray(body)) {
              return json(res, 400, { error: 'body must be an object: { triggeredBy? }' });
            }
            const { triggeredBy } = body as Record<string, unknown>;
            if (triggeredBy !== undefined && triggeredBy !== null && typeof triggeredBy !== 'string') {
              return json(res, 400, { error: 'triggeredBy must be a string or null' });
            }
            if (triggeredBy !== undefined) opts = { triggeredBy };
          }
          const retried = await options.engine.retryRun(id, opts);
          if (!retried) return json(res, 409, { error: `task ${run.taskName} not found` });
          json(res, 200, { run: retried });
          return;
        }
        const cancelMatch = path.match(/^\/runs\/([^/]+)\/cancel$/);
        if (cancelMatch) {
          if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
          const id = decodeURIComponent(cancelMatch[1]!);
          const run = await storage.getRun(id);
          if (!run) return json(res, 404, { error: `run ${id} not found` });
          if (run.status === 'succeeded' || run.status === 'failed' || run.status === 'cancelled') {
            return json(res, 409, { error: `run ${id} already finished (${run.status})` });
          }
          const cancelled = await options.engine.cancelRun(id);
          json(res, 200, { run: cancelled ?? run });
          return;
        }
        const runMatch = path.match(/^\/runs\/([^/]+)$/);
        if (runMatch) {
          const id = decodeURIComponent(runMatch[1]!);
          if (method === 'GET') {
            const run = await storage.getRun(id);
            if (!run) return json(res, 404, { error: `run ${id} not found` });
            const logFromOffset = num(url.searchParams.get('logFromOffset'));
            if (logFromOffset !== undefined) {
              // incremental log read (books parity): instead of the full log,
              // return logChunk (tail from the offset) + logTotalLength so the
              // UI can poll for growth. Offset 0 → the whole log as a chunk.
              // Prod defect 5 (books post-cutover 2026-08-22): migrated runs can
              // carry `log` as an object (the legacy column held JSON) — coerce
              // to a string so the slice never TypeErrors and the UI renders it.
              const logStr =
                typeof run.log === 'string'
                  ? run.log
                  : run.log === null || run.log === undefined
                    ? ''
                    : JSON.stringify(run.log);
              json(res, 200, {
                ...run,
                log: null,
                logChunk: logStr.slice(logFromOffset) ?? '',
                logTotalLength: logStr.length,
              });
              return;
            }
            json(res, 200, run);
            return;
          }
          if (method === 'DELETE') {
            const run = await storage.getRun(id);
            if (!run) return json(res, 404, { error: `run ${id} not found` });
            // active runs (running/queued) must be cancelled first — deleting
            // them would orphan the in-flight work (books parity)
            if (run.status === 'running' || run.status === 'queued') {
              return json(res, 409, { error: `run ${id} is ${run.status} — cancel it first (POST /runs/${id}/cancel)` });
            }
            await storage.deleteRun(id);
            noContent(res);
            return;
          }
          return json(res, 405, { error: 'method not allowed' });
        }

        // --- tasks ---
        if (path === '/tasks') {
          if (method === 'GET') {
            const filter: TaskListFilter = {};
            const limit = num(url.searchParams.get('limit'));
            if (limit !== undefined) filter.limit = limit;
            const offset = num(url.searchParams.get('offset'));
            if (offset !== undefined) filter.offset = offset;
            // r6 F10: the list view shows how the last run ended — resolve server-side, one pass.
            const runStatus = await lastRunStatusMap(storage);
            const tasks = await storage.listTasks(filter);
            json(res, 200, {
              tasks: tasks.map((t) => ({
                ...t,
                lastRunStatus: t.lastRunId !== null ? (runStatus.get(t.lastRunId) ?? null) : null,
              })),
            });
            return;
          }
          if (method === 'POST') {
            // Runtime registration (upsert): a full TaskDefinition, validated
            // exactly like tasks.json (fail-fast) — see upsertTaskDefinition.
            const body = await readJsonObject(req);
            const name = body.name;
            if (typeof name !== 'string' || name.length === 0) {
              throw new HttpError(400, 'task name must be a non-empty string');
            }
            const existed = (await storage.getTask(name)) !== null;
            let task: TaskRecord;
            try {
              task = await upsertTaskDefinition(storage, body as unknown as TaskDefinition, clock());
            } catch (err) {
              // tasks.json-prefixed validation message → API context
              throw new HttpError(400, err instanceof Error ? err.message.replace(/^tasks\.json: /, '') : String(err));
            }
            json(res, existed ? 200 : 201, { task });
            return;
          }
          return json(res, 405, { error: 'method not allowed' });
        }
        const taskMatch = path.match(/^\/tasks\/([^/]+)(?:\/([^/]+))?$/);
        if (taskMatch) {
          const name = decodeURIComponent(taskMatch[1]!);
          if (!taskMatch[2]) {
            if (method === 'GET') {
              const task = await storage.getTask(name);
              if (!task) return json(res, 404, { error: `task ${name} not found` });
              json(res, 200, task);
              return;
            }
            if (method === 'DELETE') {
              // r7 F1 companion: runtime-registered tasks live until deleted —
              // sync never removes them, so the API must (runs keep their history).
              const task = await storage.getTask(name);
              if (!task) return json(res, 404, { error: `task ${name} not found` });
              await storage.deleteTask(name);
              noContent(res);
              return;
            }
            return json(res, 405, { error: 'method not allowed' });
          }
          const action = taskMatch[2];
          if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
          if (action === 'run') {
            // optional JSON body { temporary?, data?, triggeredBy? } — see triggerTask docs
            const raw = await readBody(req);
            let opts: { temporary?: boolean; data?: unknown; triggeredBy?: string | null } | undefined;
            if (raw.trim().length > 0) {
              let body: unknown;
              try {
                body = JSON.parse(raw);
              } catch {
                return json(res, 400, { error: 'invalid JSON body (expected { temporary?, data?, triggeredBy? })' });
              }
              if (typeof body !== 'object' || body === null || Array.isArray(body)) {
                return json(res, 400, { error: 'body must be an object: { temporary?, data?, triggeredBy? }' });
              }
              const { temporary, data, triggeredBy } = body as Record<string, unknown>;
              if (temporary !== undefined && typeof temporary !== 'boolean') {
                return json(res, 400, { error: 'temporary must be a boolean' });
              }
              if (triggeredBy !== undefined && triggeredBy !== null && typeof triggeredBy !== 'string') {
                return json(res, 400, { error: 'triggeredBy must be a string or null' });
              }
              opts = {
                ...(temporary !== undefined ? { temporary } : {}),
                ...(data !== undefined ? { data } : {}),
                ...(triggeredBy !== undefined ? { triggeredBy } : {}),
              };
            }
            const run = await options.engine.triggerTask(name, tokenAuth ? { ...(opts ?? {}), triggeredBy: `token:${tokenAuth.label}` } : opts).catch((err: unknown) => {
              // task:1658 — run_once data must match the task's inputSchema
              // (engine throws InputValidationError; anything else propagates)
              if (err instanceof InputValidationError) {
                const detail = err.issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ');
                throw new HttpError(400, `input data does not match the task's inputSchema: ${detail}`);
              }
              throw err;
            });
            if (!run) return json(res, 404, { error: `task ${name} not found` });
            if (tokenAuth) {
              // best-effort: lastUsedAt must never block the trigger response
              const tokenId = tokenAuth.id;
              void storage.touchTriggerToken(tokenId, clock()).catch((err: unknown) => {
                console.warn('[sched] touchTriggerToken failed:', err instanceof Error ? err.message : String(err));
              });
            }
            json(res, 200, { run });
            return;
          }
          if (action === 'schedule') {
            // HARD CUT (decision 2026-08-18): the legacy per-task schedule
            // endpoint is removed — imperative schedules live on POST /schedules
            // (schedule-as-entity). 404 with the migration pointer.
            throw new HttpError(
              404,
              `POST /tasks/:name/schedule is removed — create schedules via POST /schedules (schedule-as-entity)`,
            );
          }
          if (action === 'pause' || action === 'resume') {
            const task = await storage.getTask(name);
            if (!task) return json(res, 404, { error: `task ${name} not found` });
            if (action === 'pause') await taskOps.pauseTask(name);
            else await taskOps.resumeTask(name);
            json(res, 200, { ok: true, name, paused: action === 'pause' });
            return;
          }
          return json(res, 404, { error: `unknown action ${action}` });
        }

        // --- schedules (schedule-as-entity: imperative create/upsert + first-class list) ---
        if (path === '/schedules' && method === 'POST') {
          const body = await readJsonObject(req);
          // F&F openapi-client F-5: fail-fast on unknown top-level fields — a
          // silent-ignore (e.g. top-level dedupKey creating a NEW schedule) is
          // a contract violation, not a convenience.
          const unknownTop = Object.keys(body).filter((k) => !['taskName', 'schedule', 'tz'].includes(k));
          if (unknownTop.length > 0) {
            throw new HttpError(
              400,
              `unknown field(s) on schedule body: ${unknownTop.join(', ')} (tenant/policy fields live inside 'schedule')`,
            );
          }
          const taskName = body.taskName;
          if (typeof taskName !== 'string' || taskName.length === 0) {
            throw new HttpError(400, 'taskName must be a non-empty string');
          }
          const task = await storage.getTask(taskName);
          if (!task) return json(res, 404, { error: `task ${taskName} not found` });
          const tz = body.tz;
          if (tz !== undefined && (typeof tz !== 'string' || tz.length === 0)) {
            throw new HttpError(400, 'tz must be a non-empty string');
          }
          const rawEntry = body.schedule;
          if (typeof rawEntry !== 'object' || rawEntry === null || Array.isArray(rawEntry)) {
            throw new HttpError(400, 'schedule must be an object: { cron | interval | once, timezone?, data?, externalId?, dedupKey?, retry?, priority? }');
          }
          let entry: ParsedEntry;
          try {
            // fail-fast validation identical to tasks.json (parseScheduleEntry);
            // tz defaults to the TASK's timezone (v1 parity), entry.timezone overrides.
            entry = parseScheduleEntry(taskName, rawEntry, { now: clock(), tz: (tz as string | undefined) ?? task.tz });
          } catch (err) {
            throw new HttpError(400, err instanceof Error ? err.message.replace(/^tasks\.json: /, '') : String(err));
          }
          // imperative schedules get a fresh UUID id; dedupKey (when given) is the
          // stable upsert handle — a second POST with the same key updates in place.
          // task:1658 — the entry data must match the task's inputSchema (defaults applied).
          entry.data = applyInputSchema(task, entry.data, 'schedule data');
          const id = randomUUID();
          // requirements:197 §5 — an imperative schedule on a source task is the
          // operator's rule (owner=operator): manifest sync holds it and never
          // overwrites/removes it.
          const sourceId = sourceIdOfTask(task);
          const schedule = await storage.createSchedule({
            id,
            taskName,
            schedule: entry.schedule,
            tz: entry.tz,
            data: entry.data,
            externalId: entry.externalId,
            dedupKey: entry.dedupKey,
            nextRunAt: initialNextRun(entry.schedule, entry.tz, clock()),
            lastRunAt: null,
            lockedAt: null,
            failCount: 0,
            priority: entry.priority ?? task.priority,
            retry: entry.retry,
            retryCount: 0,
            lastRunId: null,
            paused: false,
            disabled: false,
            ...(sourceId !== null ? { owner: 'operator' as const } : {}),
            fileManaged: false, // runtime-owned — sync never disables it (r7 F1 parity)
          });
          // created vs updated: the dedup upsert preserves the EXISTING id on a
          // key collision — a returned id different from the fresh UUID = update.
          const created = schedule.id === id;
          if (sourceId !== null) {
            await storage.appendAudit({
              action: 'source.task.schedule_operator',
              actor: 'operator',
              sourceId,
              detail: JSON.stringify({ scheduleId: schedule.id, taskName, op: created ? 'create' : 'update' }),
            });
          }
          json(res, created ? 201 : 200, { schedule });
          return;
        }
        if (path === '/schedules' && method === 'GET') {
          const filter: ScheduleListFilter = {};
          const limit = num(url.searchParams.get('limit'));
          if (limit !== undefined) filter.limit = limit;
          const offset = num(url.searchParams.get('offset'));
          if (offset !== undefined) filter.offset = offset;
          // three reads, no N+1: schedules + tasks (effectiveStatus) + run-status map
          const [schedules, tasks, runStatus] = await Promise.all([
            storage.listSchedules(filter),
            storage.listTasks(),
            lastRunStatusMap(storage),
          ]);
          const taskByName = new Map(tasks.map((t) => [t.name, t]));
          json(res, 200, {
            schedules: schedules.map((s) => ({
              ...s,
              lastRunStatus: s.lastRunId !== null ? (runStatus.get(s.lastRunId) ?? null) : null,
              // AND-semantics made visible: which level is holding this schedule.
              // task:4218 — a disabled row is never 'active': reporting a silent
              // rule as healthy is the drift that parked a whole fleet unseen.
              effectiveStatus: effectiveStatusOf(taskByName.get(s.taskName), s),
            })),
          });
          return;
        }
        const scheduleActionMatch = path.match(/^\/schedules\/([^/]+)\/(pause|resume)$/);
        if (scheduleActionMatch) {
          if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
          const id = decodeURIComponent(scheduleActionMatch[1]!);
          const action = scheduleActionMatch[2]!;
          const schedule = await storage.getSchedule(id);
          if (!schedule) return json(res, 404, { error: `schedule ${id} not found` });
          if (action === 'pause') await taskOps.pauseSchedule(id);
          else await taskOps.resumeSchedule(id);
          json(res, 200, { ok: true, id, paused: action === 'pause' });
          return;
        }
        const scheduleMatch = path.match(/^\/schedules\/([^/]+)$/);
        if (scheduleMatch) {
          const id = decodeURIComponent(scheduleMatch[1]!);
          if (method === 'GET') {
            const schedule = await storage.getSchedule(id);
            if (!schedule) return json(res, 404, { error: `schedule ${id} not found` });
            const task = await storage.getTask(schedule.taskName);
            const lastRun = schedule.lastRunId !== null ? await storage.getRun(schedule.lastRunId) : null;
            json(res, 200, {
              ...schedule,
              lastRunStatus: lastRun?.status ?? null,
              effectiveStatus: effectiveStatusOf(task, schedule),
            });
            return;
          }
          if (method === 'PATCH' || method === 'PUT') {
            // Edit a schedule (slice 5 — the schedules form): update the rule /
            // tz / data / tenant fields / policy in place. nextRunAt recomputes
            // from now when the rule or tz changed; runtime state (lock, fail,
            // retry, lastRun) is preserved. 404 on unknown id.
            // r8 #4 F3: PATCH is a partial merge — only fields PRESENT in the
            // body change; absent fields keep their current value (an explicit
            // null clears). A rule-only patch must not silently null tenant/
            // policy fields (dedupKey is the upsert handle — losing it would
            // let the next dedup-upsert duplicate the schedule).
            const schedule = await storage.getSchedule(id);
            if (!schedule) return json(res, 404, { error: `schedule ${id} not found` });
            const task = await storage.getTask(schedule.taskName);
            const body = await readJsonObject(req);
            // F&F openapi-client F-5: PATCH is a partial merge over { schedule, tz }
            // only — anything else is a contract violation (re-targeting a
            // schedule to another task is a delete+create, not a patch).
            const unknownPatch = Object.keys(body).filter((k) => !['schedule', 'tz'].includes(k));
            if (unknownPatch.length > 0) {
              throw new HttpError(400, `unknown field(s) on schedule patch: ${unknownPatch.join(', ')}`);
            }
            const tz = body.tz;
            if (tz !== undefined && (typeof tz !== 'string' || tz.length === 0)) {
              throw new HttpError(400, 'tz must be a non-empty string');
            }
            const rawEntry = body.schedule;
            if (rawEntry !== undefined && (typeof rawEntry !== 'object' || rawEntry === null || Array.isArray(rawEntry))) {
              throw new HttpError(400, 'schedule must be an object: { cron | interval | once, timezone?, data?, externalId?, dedupKey?, retry?, priority? }');
            }
            const patch: Record<string, unknown> = {};
            let entry: ParsedEntry | null = null;
            if (rawEntry !== undefined) {
              try {
                entry = parseScheduleEntry(schedule.taskName, rawEntry, {
                  now: clock(),
                  tz: (tz as string | undefined) ?? schedule.tz,
                });
              } catch (err) {
                throw new HttpError(
                  400,
                  err instanceof Error ? err.message.replace(/^tasks\.json: /, '') : String(err),
                );
              }
              patch.schedule = entry.schedule;
              patch.tz = entry.tz;
              // presence-based merge: absent → keep current, present (incl.
              // explicit null) → set. parseScheduleEntry collapses "unset" to
              // null, so read presence off the RAW body, not the parsed entry.
              const raw = rawEntry as Record<string, unknown>;
              if ('data' in raw) {
                // task:1658 — the patched data must match the task's inputSchema
                // (defaults applied; absent → keep current, explicit null → clear)
                if (task) patch.data = applyInputSchema(task, raw.data, 'schedule data');
                else patch.data = raw.data;
              }
              if ('externalId' in raw) patch.externalId = raw.externalId;
              if ('dedupKey' in raw) patch.dedupKey = raw.dedupKey;
              if ('retry' in raw) patch.retry = raw.retry;
              if ('priority' in raw) patch.priority = raw.priority;
              if ('onOverlap' in raw) patch.onOverlap = raw.onOverlap;
            } else if (tz !== undefined) {
              patch.tz = tz;
            }
            // recompute nextRunAt when the rule OR the effective tz changed —
            // the latter includes an entry-inner `timezone` (which hoists into
            // patch.tz, not the top-level `tz`), so the stale nextRunAt must not
            // survive a pointer move (task admin-patch-inner-tz-stale-nextrunat).
            const effectiveTz = (patch.tz as string | undefined) ?? schedule.tz;
            const ruleChanged =
              entry !== null && JSON.stringify(entry.schedule) !== JSON.stringify(schedule.schedule);
            if (ruleChanged || effectiveTz !== schedule.tz) {
              patch.nextRunAt = initialNextRun(entry?.schedule ?? schedule.schedule, effectiveTz, clock());
            }
            // requirements:197 §5 — an operator edit of a source task's schedule
            // claims ownership: manifest sync stops writing the rule and reports
            // a recommendation instead. Without this the next pull would revert
            // the edit (AC9: snolla plugin schedule edited from the core).
            const ownerSourceId = task ? sourceIdOfTask(task) : null;
            if (ownerSourceId !== null) patch.owner = 'operator';
            await storage.updateSchedule(id, patch);
            if (ownerSourceId !== null) {
              await storage.appendAudit({
                action: 'source.task.schedule_operator',
                actor: 'operator',
                sourceId: ownerSourceId,
                detail: JSON.stringify({ scheduleId: id, taskName: schedule.taskName, op: 'update' }),
              });
            }
            json(res, 200, { schedule: await storage.getSchedule(id) });
            return;
          }
          if (method === 'DELETE') {
            const schedule = await storage.getSchedule(id);
            if (!schedule) return json(res, 404, { error: `schedule ${id} not found` });
            await storage.deleteSchedule(id); // runs keep their history — audit survives
            noContent(res);
            return;
          }
          return json(res, 405, { error: 'method not allowed' });
        }

        // --- outbound webhooks (canon C13, task:6080) ---
        const outboundDetail = async (d: OutboundDeliveryRecord) =>
          deliveryDetailView(d, await storage.getOutboundEvent(d.eventId));
        const outboundSubOr404 = async (id: string): Promise<OutboundSubscriptionRecord> => {
          const sub = await storage.getOutboundSubscription(id);
          if (!sub) throw new ApiError(404, 'not-found');
          return sub;
        };
        if (path === '/outbound/event-types' && method === 'GET') {
          json(res, 200, {
            types: OUTBOUND_EVENT_TYPES.map((type) => ({
              type,
              contractVersion: OUTBOUND_EVENTS[type].contractVersion,
              description: OUTBOUND_EVENTS[type].description,
            })),
          });
          return;
        }
        if (path === '/outbound/stats' && method === 'GET') {
          const s = await storage.outboundStats();
          json(res, 200, {
            pending: s.pending,
            inflight: s.inflight,
            dead: s.dead,
            oldestPendingAt: s.oldestPendingAt,
            oldestDeadAt: s.oldestDeadAt,
            subscriptions: s.subscriptions,
            deadBySubscription: s.deadBySubscription,
          });
          return;
        }
        if (path === '/outbound/subscriptions' && method === 'GET') {
          const subs = await storage.listOutboundSubscriptions();
          json(res, 200, { subscriptions: subs.map(subscriptionView) });
          return;
        }
        if (path === '/outbound/subscriptions' && method === 'POST') {
          const body = await readJsonObject(req);
          const allowedCreate = new Set([
            'url',
            'types',
            'taskNames',
            'externalIds',
            'headers',
            'allowPrivate',
            'timeoutMs',
            'paused',
            'secret',
          ]);
          const unknown = Object.keys(body).filter((k) => !allowedCreate.has(k));
          if (unknown.length > 0) {
            throw new ApiError(400, 'bad-request', { message: `unknown field(s): ${unknown.join(', ')}` });
          }
          if ('allowPrivate' in body && typeof body.allowPrivate !== 'boolean') {
            throw new ApiError(400, 'bad-request', { message: 'allowPrivate must be a boolean' });
          }
          if ('paused' in body && typeof body.paused !== 'boolean') {
            throw new ApiError(400, 'bad-request', { message: 'paused must be a boolean' });
          }
          if (body.secret !== undefined && typeof body.secret !== 'string') {
            throw new ApiError(422, 'invalid-secret');
          }
          const secret =
            typeof body.secret === 'string' ? body.secret : `whsec_${randomBytes(32).toString('base64')}`;
          const allowPrivate = body.allowPrivate === true;
          const timeoutMs = (body.timeoutMs ?? null) as number | null;
          const types = body.types as string[];
          const taskNames = (body.taskNames ?? null) as string[] | null;
          const externalIds = (body.externalIds ?? null) as string[] | null;
          const headers = (body.headers ?? null) as Record<string, string> | null;
          validateOutboundSubscription({
            url: body.url as string,
            secret,
            timeoutMs,
            types,
            taskNames,
            externalIds,
            headers,
            allowPrivate,
          });
          const now = clock();
          const rec: OutboundSubscriptionRecord = {
            id: `sub_${randomUUID()}`,
            url: body.url as string,
            secret,
            previousSecret: null,
            previousSecretExpiresAt: null,
            types: [...types],
            taskNames: taskNames === null ? null : [...taskNames],
            externalIds: externalIds === null ? null : [...externalIds],
            headers,
            allowPrivate,
            timeoutMs,
            paused: body.paused === true,
            disabled: false,
            disabledBy: null,
            disabledAt: null,
            enabledAt: now,
            lastDeliveredAt: null,
            preset: null,
            presetConfig: null,
            fileManaged: false,
            dedupKey: null,
            createdAt: now,
            updatedAt: now,
          };
          await storage.upsertOutboundSubscription(rec);
          json(res, 201, { subscription: subscriptionView(rec), secret });
          return;
        }
        const outboundSubAction = method === 'POST'
          ? path.match(/^\/outbound\/subscriptions\/([^/]+)\/(pause|resume|disable|enable|rotate)$/)
          : null;
        if (outboundSubAction) {
          const id = outboundId(outboundSubAction[1]!);
          const action = outboundSubAction[2]!;
          if (action === 'rotate') {
            json(res, 200, await rotateOutboundSubscriptionSecret(storage, id, { now: clock }));
            return;
          }
          const runLifecycle =
            action === 'pause'
              ? pauseOutboundSubscription
              : action === 'resume'
                ? resumeOutboundSubscription
                : action === 'disable'
                  ? disableOutboundSubscription
                  : enableOutboundSubscription;
          const row = await runLifecycle(storage, id, { now: clock });
          json(res, 200, { subscription: subscriptionView(row) });
          return;
        }
        const outboundSubMatch = path.match(/^\/outbound\/subscriptions\/([^/]+)$/);
        if (outboundSubMatch) {
          const id = outboundId(outboundSubMatch[1]!);
          if (method === 'GET') {
            json(res, 200, { subscription: subscriptionView(await outboundSubOr404(id)) });
            return;
          }
          if (method === 'PATCH') {
            const cur = await outboundSubOr404(id);
            if (cur.fileManaged) throw new ApiError(409, 'file-managed');
            const body = await readJsonObject(req);
            const allowedPatch = new Set([
              'url',
              'types',
              'taskNames',
              'externalIds',
              'headers',
              'allowPrivate',
              'timeoutMs',
              'paused',
            ]);
            const badKeys = Object.keys(body).filter((k) => !allowedPatch.has(k));
            if (badKeys.length > 0) {
              throw new ApiError(400, 'bad-request', {
                message: `unknown or immutable field(s): ${badKeys.join(', ')}`,
              });
            }
            if ('allowPrivate' in body && typeof body.allowPrivate !== 'boolean') {
              throw new ApiError(400, 'bad-request', { message: 'allowPrivate must be a boolean' });
            }
            if ('paused' in body && typeof body.paused !== 'boolean') {
              throw new ApiError(400, 'bad-request', { message: 'paused must be a boolean' });
            }
            const merged = {
              url: ('url' in body ? body.url : cur.url) as string,
              types: ('types' in body ? body.types : cur.types) as string[],
              taskNames: ('taskNames' in body ? body.taskNames : cur.taskNames) as string[] | null,
              externalIds: ('externalIds' in body ? body.externalIds : cur.externalIds) as string[] | null,
              headers: ('headers' in body ? body.headers : cur.headers) as Record<string, string> | null,
              allowPrivate: ('allowPrivate' in body ? body.allowPrivate === true : cur.allowPrivate),
              timeoutMs: ('timeoutMs' in body ? body.timeoutMs : cur.timeoutMs) as number | null,
              paused: 'paused' in body ? body.paused === true : cur.paused,
            };
            validateOutboundSubscription({
              url: merged.url,
              secret: cur.secret,
              timeoutMs: merged.timeoutMs,
              types: merged.types,
              taskNames: merged.taskNames,
              externalIds: merged.externalIds,
              headers: merged.headers,
              allowPrivate: merged.allowPrivate,
            });
            const patch: Partial<Omit<OutboundSubscriptionRecord, 'id' | 'createdAt'>> = {
              ...merged,
              updatedAt: clock(),
            };
            await storage.updateOutboundSubscription(id, { patch });
            json(res, 200, { subscription: subscriptionView(await outboundSubOr404(id)) });
            return;
          }
          if (method === 'DELETE') {
            json(res, 200, await deleteOutboundSubscriptionLifecycle(storage, id, { now: clock }));
            return;
          }
          return json(res, 405, { error: 'method not allowed' });
        }
        if (path === '/outbound/events' && method === 'GET') {
          const filter: OutboundEventListFilter = {};
          const limit = outboundLimit(url.searchParams.get('limit'));
          if (limit !== undefined) filter.limit = limit;
          const cursor = outboundCursor(url.searchParams.get('cursor'), 'events');
          if (cursor !== undefined) filter.cursor = cursor;
          const type = url.searchParams.get('type');
          if (type !== null) filter.type = type;
          const taskName = url.searchParams.get('taskName');
          if (taskName !== null) filter.taskName = taskName;
          const scheduleId = url.searchParams.get('scheduleId');
          if (scheduleId !== null) filter.scheduleId = scheduleId;
          for (const name of ['since', 'until'] as const) {
            const raw = url.searchParams.get(name);
            if (raw === null) continue;
            const parsed = new Date(raw);
            if (Number.isNaN(parsed.getTime())) throw new ApiError(400, 'bad-request');
            filter[name] = parsed;
          }
          const out = await storage.listOutboundEvents(filter);
          json(res, 200, { events: out.items.map(eventView), nextCursor: out.nextCursor });
          return;
        }
        const outboundEventMatch = path.match(/^\/outbound\/events\/([^/]+)$/);
        if (outboundEventMatch && method === 'GET') {
          const id = outboundId(outboundEventMatch[1]!);
          const ev = await storage.getOutboundEvent(id);
          if (!ev) throw new ApiError(404, 'event-not-found');
          json(res, 200, { event: eventView(ev) });
          return;
        }
        if (path === '/outbound/deliveries' && method === 'GET') {
          const filter: OutboundDeliveryListFilter = {};
          const limit = outboundLimit(url.searchParams.get('limit'));
          if (limit !== undefined) filter.limit = limit;
          const cursor = outboundCursor(url.searchParams.get('cursor'), 'deliveries');
          if (cursor !== undefined) filter.cursor = cursor;
          for (const name of ['subscriptionId', 'eventId', 'eventType'] as const) {
            const raw = url.searchParams.get(name);
            if (raw !== null) filter[name] = raw;
          }
          const status = url.searchParams.get('status');
          if (status !== null) {
            if (!OUTBOUND_DELIVERY_STATUSES.has(status)) throw new ApiError(400, 'bad-request');
            filter.status = status as OutboundDeliveryRecord['status'];
          }
          const out = await storage.listOutboundDeliveries(filter);
          json(res, 200, { deliveries: out.items.map(deliverySummaryView), nextCursor: out.nextCursor });
          return;
        }
        const outboundDeliveryAction = method === 'POST'
          ? path.match(/^\/outbound\/deliveries\/([^/]+)\/(resubmit|discard)$/)
          : null;
        if (outboundDeliveryAction) {
          const id = outboundId(outboundDeliveryAction[1]!);
          const action = outboundDeliveryAction[2]!;
          const d =
            action === 'resubmit'
              ? await resubmitOutboundDelivery(storage, id, { now: clock })
              : await discardOutboundDelivery(storage, id, { now: clock });
          json(res, 200, { delivery: await outboundDetail(d) });
          return;
        }
        const outboundDeliveryMatch = path.match(/^\/outbound\/deliveries\/([^/]+)$/);
        if (outboundDeliveryMatch && method === 'GET') {
          const id = outboundId(outboundDeliveryMatch[1]!);
          const d = await storage.getOutboundDelivery(id);
          if (!d) throw new ApiError(404, 'delivery-not-found');
          json(res, 200, { delivery: await outboundDetail(d) });
          return;
        }

        json(res, 404, { error: 'not found' });
      } catch (err) {
        if (err instanceof OutboundError) {
          const mapped = outboundHttpError(err);
          json(res, mapped.status, { error: mapped.code });
          return;
        }
        if (err instanceof ApiError) {
          const out = errorResponse(err);
          for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v);
          json(res, out.status, out.body);
          return;
        }
        if (err instanceof HttpError) {
          json(res, err.status, { error: err.message });
          return;
        }
        json(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
  }

  const server = createServer((req, res) => {
    void dispatch(req, res);
  });

  return {
    server,
    handleRequest: dispatch,
    listen(port = 0, host = '127.0.0.1'): Promise<number> {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        });
      });
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

const OUTBOUND_ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const OUTBOUND_DELIVERY_STATUSES = new Set([
  'pending',
  'inflight',
  'delivered',
  'dead',
  'cancelled',
  'discarded',
]);
const OUTBOUND_HTTP_STATUS: Record<string, number> = {
  'not-found': 404,
  'subscription-not-found': 404,
  'delivery-not-found': 404,
  'event-not-found': 404,
  'file-managed': 409,
  'delivery-not-resubmittable': 409,
  'subscription-inactive': 409,
  'not-dead': 409,
  'rotate-conflict': 409,
  'invalid-url': 422,
  'invalid-type': 422,
  'invalid-glob': 422,
  'invalid-timeout': 422,
  'invalid-id': 422,
  'invalid-header': 422,
  'invalid-secret': 422,
  'file-managed-create': 422,
  'invalid-cursor': 422,
};
const outboundHttpError = (err: OutboundError): ApiError =>
  new ApiError(OUTBOUND_HTTP_STATUS[err.code] ?? 400, err.code);

/** Decode + validate an outbound `:id` segment (C0 regex); bad → 422 invalid-id. */
function outboundId(raw: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new HttpError(422, 'invalid-id');
  }
  if (!OUTBOUND_ID_RE.test(decoded)) throw new HttpError(422, 'invalid-id');
  return decoded;
}

/** Outbound list limit: default 50 (omitted), 1..200, anything else → 400 bad-request. */
function outboundLimit(v: string | null): number | undefined {
  if (v === null) return undefined;
  if (!/^\d+$/.test(v)) throw new HttpError(400, 'bad-request');
  const n = Number(v);
  if (n < 1 || n > 200) throw new HttpError(400, 'bad-request');
  return n;
}

/** Endpoint-specific keyset cursor: events {a,i} vs deliveries {c,i}; foreign/bad → 422 invalid-cursor. */
function outboundCursor(v: string | null, kind: 'events' | 'deliveries'): string | undefined {
  if (v === null) return undefined;
  let parsed: unknown;
  try {
    const text = Buffer.from(v, 'base64url').toString('utf8');
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(422, 'invalid-cursor');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(422, 'invalid-cursor');
  }
  const obj = parsed as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const expected = kind === 'events' ? ['a', 'i'] : ['c', 'i'];
  if (keys.length !== 2 || keys[0] !== expected[0] || keys[1] !== expected[1]) {
    throw new HttpError(422, 'invalid-cursor');
  }
  const ts = kind === 'events' ? obj.a : obj.c;
  if (typeof obj.i !== 'string' || typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) {
    throw new HttpError(422, 'invalid-cursor');
  }
  return v;
}

function num(v: string | null): number | undefined {
  if (v === null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Parse an ISO-8601 query timestamp; anything unparseable → 400 (not an empty window). */
function isoDate(v: string, name: string): Date {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `invalid ${name} '${v}' (expected ISO-8601)`);
  return d;
}
