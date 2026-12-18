import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Engine } from '@schedjs/core';
import type { RunFilter, ScheduleListFilter, Storage, TaskListFilter, TriggerToken } from '@schedjs/core';
import { createTaskOps, mirrorWebhookState, sanitizeWebhook, validateFilter, validateTemplate, MappingValidationError, type TaskOps } from '@schedjs/core';
import { InputValidationError, validateInput } from '@schedjs/core';
import {
  initialNextRun,
  parseScheduleEntry,
  upsertTaskDefinition,
  type ScheduleEntry,
  type TaskDefinition,
  type ParsedEntry,
} from '@schedjs/core';
import type { PauseInfo, RunRecord, RunStatus, ScheduleRecord, TaskRecord, WebhookRecord, WebhookProvider } from '@schedjs/core';
import { newTokenPlaintext, resolveAuth, sha256Hex } from './auth.js';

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
   * Auth config. When `apiKey` is set, every request must carry
   * `Authorization: Bearer <apiKey>` — otherwise 401. Unset → open (dev mode).
   */
  auth?: { apiKey?: string };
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
export function createAdminApi(options: AdminApiOptions): AdminApi {
  const { storage } = options;
  const taskOps = options.taskOps ?? createTaskOps(storage);
  const apiKey = options.auth?.apiKey;
  if (apiKey !== undefined && apiKey.length === 0) {
    throw new Error('auth.apiKey must be a non-empty string (set SCHED_ADMIN_KEY or leave it unset for dev mode)');
  }
  const clock = options.now ?? (() => new Date());
  const rotationTtlMs = options.webhookSecretRotationTtlMs ?? 24 * 60 * 60 * 1000;
  if (!apiKey) {
    console.warn(
      '[sched] SCHED_ADMIN_KEY is not set — admin API is OPEN (dev mode); trigger tokens are not checked',
    );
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

      const auth = await resolveAuth(req, {
        ...(apiKey !== undefined ? { apiKey } : {}),
        storage,
        now: clock,
      });
      if (auth.kind === 'anon') {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      // Trigger token (K12): only POST /tasks/<name>/run of its OWN task, and
      // the task must exist (404) and be active (403). Every other path → 403.
      let tokenAuth: TriggerToken | null = null;
      if (auth.kind === 'token') {
        const runMatch = method === 'POST' ? path.match(/^\/tasks\/([^/]+)\/run$/) : null;
        if (!runMatch) return json(res, 403, { error: 'forbidden' });
        let tokenTask: string;
        try {
          tokenTask = decodeURIComponent(runMatch[1]!);
        } catch {
          return json(res, 400, { error: 'invalid task name encoding' });
        }
        if (tokenTask !== auth.token.taskName) return json(res, 403, { error: 'forbidden' });
        const task = await storage.getTask(tokenTask);
        if (!task) return json(res, 404, { error: `task ${tokenTask} not found` });
        if (task.paused || task.disabled) return json(res, 403, { error: 'forbidden' });
        tokenAuth = auth.token;
      }
      // Defense in depth: a token-kind request can never fall through to other routes.
      if (auth.kind === 'token' && tokenAuth === null) {
        return json(res, 403, { error: 'forbidden' });
      }

      // --- trigger tokens (K12: admin-only; a token never reaches these) ---
      if (path === '/tokens') {
        if (method === 'GET') {
          const filter: { limit?: number; offset?: number } = {};
          const limit = num(url.searchParams.get('limit'));
          if (limit !== undefined) filter.limit = limit;
          const offset = num(url.searchParams.get('offset'));
          if (offset !== undefined) filter.offset = offset;
          const tokens = await storage.listTriggerTokens(filter);
          json(res, 200, { tokens: tokens.map(tokenView) });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonObject(req);
          const taskName = body.taskName;
          const label = body.label;
          if (typeof taskName !== 'string' || taskName.length === 0) {
            throw new HttpError(400, 'taskName must be a non-empty string');
          }
          if (typeof label !== 'string' || label.length === 0) {
            throw new HttpError(400, 'label must be a non-empty string');
          }
          let expiresAt: Date | null = null;
          if (body.expiresAt !== undefined && body.expiresAt !== null) {
            if (typeof body.expiresAt !== 'string') {
              throw new HttpError(400, 'expiresAt must be an ISO-8601 string or null');
            }
            const parsed = new Date(body.expiresAt);
            if (Number.isNaN(parsed.getTime())) {
              throw new HttpError(400, `invalid expiresAt '${body.expiresAt}' (expected ISO-8601)`);
            }
            expiresAt = parsed;
          }
          // plaintext leaves the server exactly once here; storage keeps sha256 only (K13)
          const plaintext = newTokenPlaintext();
          const token: TriggerToken = {
            id: randomUUID(),
            taskName,
            label,
            tokenHash: sha256Hex(plaintext),
            createdAt: clock(),
            expiresAt,
            revokedAt: null,
            lastUsedAt: null,
          };
          await storage.createTriggerToken(token);
          json(res, 201, { token: tokenView(token), plaintext });
          return;
        }
        return json(res, 405, { error: 'method not allowed' });
      }
      const tokenRevokeMatch = path.match(/^\/tokens\/([^/]+)\/revoke$/);
      if (tokenRevokeMatch) {
        if (method !== 'POST') return json(res, 405, { error: 'method not allowed' });
        let id: string;
        try {
          id = decodeURIComponent(tokenRevokeMatch[1]!);
        } catch {
          return json(res, 400, { error: 'invalid token id encoding' });
        }
        const existing = await findTriggerToken(id);
        if (!existing) return json(res, 404, { error: `token ${id} not found` });
        const at = clock();
        await storage.revokeTriggerToken(id, at);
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
        if (method === 'PATCH') {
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
          json(res, 200, { runs: await storage.listRuns(filter) });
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
            fileManaged: false, // runtime-owned — sync never disables it (r7 F1 parity)
          });
          // created vs updated: the dedup upsert preserves the EXISTING id on a
          // key collision — a returned id different from the fresh UUID = update.
          json(res, schedule.id === id ? 201 : 200, { schedule });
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
          if (method === 'PATCH') {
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
            await storage.updateSchedule(id, patch);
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

        json(res, 404, { error: 'not found' });
      } catch (err) {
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
