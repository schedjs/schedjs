/** Adapter to the sched Admin API (/api/*): runs, run log tail, queue, schedules. */

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface RunRow extends Record<string, unknown> {
  id: string;
  taskName: string;
  runner: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string | null;
  attempt?: number;
  retryOf?: string | null;
  progress?: number | null;
}

export interface RunDetail extends RunRow {
  log?: string | null;
  logChunk?: string;
  logTotalLength?: number;
  error?: string | null;
  result?: unknown;
}

export interface RunQuery {
  task?: string;
  status?: RunStatus;
  since?: Date | string;
  until?: Date | string;
  runner?: string;
  limit?: number;
  offset?: number;
}

export interface TaskRow extends Record<string, unknown> {
  name: string;
  runner: string;
  origin?: string | null;
  paused?: boolean;
  disabled?: boolean;
  meta?: { orphaned?: boolean; pinned?: boolean } | null;
}

export type SourceState = 'ok' | 'degraded' | 'invalid' | 'archived';

export interface SourceRow extends Record<string, unknown> {
  id: string;
  type: string;
  state: SourceState;
  lastError?: string | null;
  policyDrift?: boolean;
  data?: Record<string, unknown>;
}

export interface SourceTaskRow extends Record<string, unknown> {
  name: string;
  orphaned?: boolean;
  pinned?: boolean;
  drifted?: boolean;
  owner?: string;
}

export interface SourceTokenMeta {
  id: string;
  label: string;
  createdAt?: string;
  revokedAt?: string | null;
}

export interface SecretMeta {
  name: string;
  keyVersion?: number;
  updatedAt?: string;
}

export interface PolicyStatus {
  global: Record<string, unknown> | null;
  drift?: boolean;
}

export interface QueueState {
  paused: boolean;
  pausedAt: string | null;
  startPaused?: boolean;
}

export type ScheduleSpec =
  | { kind: 'cron'; cron: string }
  | { kind: 'interval'; ms: number }
  | { kind: 'once'; at: string };

export interface ScheduleRow {
  id: string;
  taskName: string;
  schedule: ScheduleSpec;
  tz: string;
  data?: unknown;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  lastRunStatus?: RunStatus | null;
  paused: boolean;
  disabled: boolean;
  effectiveStatus?: string;
}

/** Imperative schedule create body: exactly one of cron | interval | once (human syntax). */
export interface ScheduleCreateInput {
  taskName: string;
  schedule: Record<string, unknown>;
  tz?: string;
}

export interface SchedulePatch {
  schedule?: Record<string, unknown>;
  tz?: string;
}

export interface SourceCreateInput {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

export type SubjectRole = 'admin' | 'operator' | 'viewer';

/** Wire view of a user (GET /users) — never password/hash material. */
export interface UserRow {
  id: string;
  login: string;
  role: SubjectRole;
  createdAt?: string;
  disabledAt?: string | null;
  lastLoginAt?: string | null;
}

export interface MeSubject {
  kind: 'user' | 'key' | 'system' | 'proxy';
  role: SubjectRole;
  login?: string;
  userId?: string;
  actor?: string;
  keyId?: string;
  label?: string;
}

export type ApiKeyScope = 'trigger' | 'viewer' | 'operator' | 'admin';

/** Wire view of an API key (GET /keys) — metadata only, never hash or plaintext. */
export interface ApiKeyRow {
  id: string;
  label: string;
  prefix?: string;
  scope: ApiKeyScope;
  taskName?: string | null;
  subjectUserId?: string | null;
  createdBy?: string | null;
  createdAt?: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
  lastUsedAt?: string | null;
}

export interface ApiKeyFilter {
  scope?: ApiKeyScope;
  taskName?: string;
  subjectUserId?: string;
}

export interface IssueApiKeyInput {
  label: string;
  scope: ApiKeyScope;
  taskName?: string;
  expiresAt?: string | null;
}

/** Audit event row (GET /audit) — detail is a JSON string, never secret values. */
export interface AuditRow {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  sourceId?: string | null;
  taskName?: string | null;
  digestFrom?: string | null;
  digestTo?: string | null;
  detail?: string | null;
}

export interface AuditFilter {
  actor?: string;
  action?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export type WebhookProvider = 'generic' | 'github' | 'stripe' | 'telegram';

/** Wire view of an incoming webhook (GET /webhooks) — secrets stripped, `hasSecret` only. */
export interface WebhookRow {
  id: string;
  taskName: string;
  provider: WebhookProvider;
  providerConfig?: Record<string, unknown>;
  filter?: unknown;
  template?: unknown;
  priority?: number;
  retry?: unknown;
  dedupKey?: string | null;
  paused: boolean;
  disabled: boolean;
  disabledBy?: string | null;
  fileManaged?: boolean;
  hasSecret?: boolean;
  previousSecretExpiresAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface WebhookInput {
  taskName: string;
  provider: WebhookProvider;
  providerConfig?: Record<string, unknown>;
  secret: string;
  priority?: number;
  dedupKey?: string | null;
  filter?: unknown;
  template?: unknown;
  retry?: unknown;
}

export type WebhookPatch = Partial<Omit<WebhookInput, 'secret'>> & { secret?: string };

export type WebhookAction = 'pause' | 'resume' | 'disable' | 'enable';

export type DeliveryStatusWire = 'scheduled' | 'dispatched' | 'filtered' | 'rejected' | 'skipped' | 'failed';

/** Wire view of a webhook delivery (GET /deliveries, read-only). */
export interface DeliveryRow extends Record<string, unknown> {
  id: string;
  webhookId: string;
  deliveryId: string;
  receivedAt: string;
  status: DeliveryStatusWire;
  reason?: string | null;
  reasonCode?: string | null;
  payloadDigest?: string;
  payloadSize?: number;
  payload?: string;
  scheduleId?: string | null;
  data?: unknown;
  runIds?: string[];
  runIdsTruncated?: boolean;
}

export interface DeliveryFilter {
  webhookId?: string;
  status?: DeliveryStatusWire;
  limit?: number;
  offset?: number;
}

/** Wire view of a trigger token (GET /tokens — legacy alias of /keys scope=trigger). */
export interface TriggerTokenRow {
  id: string;
  taskName: string;
  label: string;
  createdAt?: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
  lastUsedAt?: string | null;
}

export interface CreateTriggerTokenInput {
  taskName: string;
  label: string;
  expiresAt?: string | null;
}

export type OutboundAction = 'pause' | 'resume' | 'disable' | 'enable';

export interface OutboundSubscriptionRow extends Record<string, unknown> {
  id: string;
  url: string;
  types: string[];
  taskNames: string[] | null;
  externalIds: string[] | null;
  headers: string[];
  allowPrivate: boolean;
  timeoutMs: number | null;
  paused: boolean;
  disabled: boolean;
  disabledBy?: string | null;
  disabledAt?: string | null;
  preset?: string | null;
  fileManaged: boolean;
  dedupKey?: string | null;
  hasSecret: boolean;
  previousSecretExpiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
  lastDeliveredAt?: string | null;
}

export interface OutboundSubscriptionInput {
  url: string;
  types: string[];
  taskNames?: string[] | null;
  externalIds?: string[] | null;
  headers?: Record<string, string> | null;
  allowPrivate?: boolean;
  timeoutMs?: number | null;
  paused?: boolean;
  secret?: string;
}

export type OutboundSubscriptionPatch = Partial<
  Pick<OutboundSubscriptionInput, 'url' | 'types' | 'taskNames' | 'externalIds' | 'headers' | 'allowPrivate' | 'timeoutMs' | 'paused'>
>;

export interface OutboundSecretRotated {
  id: string;
  secret: string;
  previousSecretExpiresAt: string;
}

export interface OutboundEventType {
  type: string;
  contractVersion: number;
  description: string;
}

export interface OutboundEventRow extends Record<string, unknown> {
  id: string;
  type: string;
  contractVersion: number;
  occurredAt: string;
  taskName?: string | null;
  scheduleId?: string | null;
  externalId?: string | null;
  runId?: string | null;
  payload?: unknown;
  fanoutDone: boolean;
  fanoutAttempts: number;
  createdAt: string;
}

export interface OutboundEventList {
  events: OutboundEventRow[];
  nextCursor: string | null;
}

export interface OutboundEventFilter {
  type?: string;
  taskName?: string;
  scheduleId?: string;
  limit?: number;
  cursor?: string;
}

export interface OutboundDeliverySummary extends Record<string, unknown> {
  id: string;
  eventId: string;
  subscriptionId: string;
  status: string;
  reason?: string | null;
  attempts: number;
  nextAttemptAt: string;
  lastStatusCode?: number | null;
  lastError?: string | null;
  createdAt: string;
  resubmittedAt?: string | null;
  finishedAt?: string | null;
}

export interface OutboundAttemptLogEntry {
  n: number;
  at: string;
  statusCode?: number | null;
  durationMs?: number | null;
  error?: string | null;
  responseBody?: string | null;
}

export interface OutboundDeliveryDetail extends OutboundDeliverySummary {
  attemptLog: OutboundAttemptLogEntry[];
  event: { id: string; type: string; occurredAt: string; payload?: unknown } | null;
}

export interface OutboundDeliveryList {
  deliveries: OutboundDeliverySummary[];
  nextCursor: string | null;
}

export interface OutboundDeliveryFilter {
  subscriptionId?: string;
  status?: string;
  eventId?: string;
  eventType?: string;
  limit?: number;
  cursor?: string;
}

export interface OutboundStats {
  pending: number;
  inflight: number;
  dead: number;
  oldestPendingAt: string | null;
  oldestDeadAt: string | null;
  subscriptions: number;
  deadBySubscription: Record<string, number>;
}

export class AdminApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
  }
}

export interface AdminClient {
  getHealth(): Promise<{ ok?: boolean; version?: string }>;
  /** Current subject + role (GET /me); null when the server has no /me (older daemon). */
  getMe(): Promise<MeSubject | null>;
  /** Cookie session login (users|both modes): POST /auth/login. */
  login(login: string, password: string): Promise<void>;
  /** Cookie session logout: POST /auth/logout (204, no-op without session). */
  logout(): Promise<void>;
  listRuns(query?: RunQuery): Promise<RunRow[]>;
  /** One runs page with the server-side filtered total (пагинатор: реальное число строк). */
  listRunsWithTotal(query?: RunQuery): Promise<{ rows: RunRow[]; total: number | null }>;
  getRun(id: string, opts?: { logFromOffset?: number }): Promise<RunDetail>;
  getQueue(): Promise<QueueState>;
  pauseQueue(): Promise<QueueState>;
  resumeQueue(): Promise<QueueState>;
  listSchedules(opts?: { limit?: number; offset?: number }): Promise<ScheduleRow[]>;
  createSchedule(input: ScheduleCreateInput): Promise<ScheduleRow>;
  updateSchedule(id: string, patch: SchedulePatch): Promise<ScheduleRow>;
  deleteSchedule(id: string): Promise<void>;
  pauseSchedule(id: string): Promise<void>;
  resumeSchedule(id: string): Promise<void>;
  // --- sources / secrets / policy (task:5793) ---
  listTasks(): Promise<TaskRow[]>;
  createTask(definition: Record<string, unknown>): Promise<TaskRow>;
  deleteTask(name: string): Promise<void>;
  runTask(name: string, opts?: { data?: unknown }): Promise<RunRow>;
  pauseTask(name: string): Promise<void>;
  resumeTask(name: string): Promise<void>;
  listSources(): Promise<SourceRow[]>;
  createSource(input: SourceCreateInput): Promise<SourceRow>;
  refreshSource(id: string): Promise<Record<string, unknown>>;
  listSourceTasks(id: string): Promise<SourceTaskRow[]>;
  acceptSourceTask(sourceId: string, taskId: string): Promise<void>;
  rejectSourceTask(sourceId: string, taskId: string): Promise<void>;
  pinSourceTask(sourceId: string, taskId: string): Promise<void>;
  unpinSourceTask(sourceId: string, taskId: string): Promise<void>;
  purgeSourceTasks(sourceId: string): Promise<void>;
  listSourceTokens(sourceId: string): Promise<SourceTokenMeta[]>;
  issueSourceToken(sourceId: string, label: string): Promise<{ id: string; token: string; label: string }>;
  revokeSourceToken(sourceId: string, tokenId: string): Promise<void>;
  listSecrets(): Promise<SecretMeta[]>;
  getPolicy(): Promise<PolicyStatus>;
  // --- users (access, task:5853) ---
  listUsers(): Promise<UserRow[]>;
  createUser(input: { login: string; password: string; role: SubjectRole }): Promise<UserRow>;
  updateUser(id: string, patch: { role?: SubjectRole; disabled?: boolean }): Promise<UserRow>;
  setUserPassword(id: string, password: string): Promise<void>;
  revokeUserSessions(id: string): Promise<void>;
  // --- api keys (access, task:5854) — trigger keys live here too (scope=trigger) ---
  listApiKeys(filter?: ApiKeyFilter): Promise<ApiKeyRow[]>;
  issueApiKey(input: IssueApiKeyInput): Promise<{ key: ApiKeyRow; plaintext: string }>;
  revokeApiKey(id: string): Promise<void>;
  // --- audit (access, task:5855) — read-only; prune is CLI-only (`sched audit prune`) ---
  listAudit(filter?: AuditFilter): Promise<AuditRow[]>;
  // --- webhooks + deliveries (task:5861) ---
  listWebhooks(opts?: { limit?: number; offset?: number }): Promise<WebhookRow[]>;
  createWebhook(input: WebhookInput): Promise<WebhookRow>;
  updateWebhook(id: string, patch: WebhookPatch): Promise<WebhookRow>;
  deleteWebhook(id: string): Promise<void>;
  pauseWebhook(id: string): Promise<WebhookRow>;
  resumeWebhook(id: string): Promise<WebhookRow>;
  disableWebhook(id: string): Promise<WebhookRow>;
  enableWebhook(id: string): Promise<WebhookRow>;
  rotateWebhookSecret(id: string, secret: string): Promise<WebhookRow>;
  listDeliveries(filter?: DeliveryFilter): Promise<DeliveryRow[]>;
  // --- trigger tokens (task:5862) — /tokens alias, admin-only ---
  listTriggerTokens(opts?: { limit?: number; offset?: number }): Promise<TriggerTokenRow[]>;
  createTriggerToken(input: CreateTriggerTokenInput): Promise<{ token: TriggerTokenRow; plaintext: string }>;
  revokeTriggerToken(id: string): Promise<void>;
  // --- outbound webhooks (task:6083, canon C15) ---
  listOutboundSubscriptions(): Promise<OutboundSubscriptionRow[]>;
  createOutboundSubscription(input: OutboundSubscriptionInput): Promise<{ subscription: OutboundSubscriptionRow; secret: string }>;
  updateOutboundSubscription(id: string, patch: OutboundSubscriptionPatch): Promise<OutboundSubscriptionRow>;
  deleteOutboundSubscription(id: string): Promise<{ deleted: boolean; cancelledDeliveries: number }>;
  outboundSubscriptionAction(id: string, action: OutboundAction): Promise<OutboundSubscriptionRow>;
  rotateOutboundSubscriptionSecret(id: string): Promise<OutboundSecretRotated>;
  listOutboundEventTypes(): Promise<OutboundEventType[]>;
  listOutboundEvents(filter?: OutboundEventFilter): Promise<OutboundEventList>;
  listOutboundDeliveries(filter?: OutboundDeliveryFilter): Promise<OutboundDeliveryList>;
  getOutboundDelivery(id: string): Promise<OutboundDeliveryDetail>;
  resubmitOutboundDelivery(id: string): Promise<OutboundDeliveryDetail>;
  discardOutboundDelivery(id: string): Promise<OutboundDeliveryDetail>;
  getOutboundStats(): Promise<OutboundStats>;
}

export interface AdminClientOptions {
  base: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

export function createAdminClient(opts: AdminClientOptions): AdminClient {
  const base = opts.base.replace(/\/$/, '');
  const fetchImpl = opts.fetchImpl ?? fetch;

  async function send<T>(
    path: string,
    query?: Record<string, string | number | undefined>,
    method = 'GET',
    reqBody?: unknown,
  ): Promise<T> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== '') params.set(key, String(value));
    }
    const qs = params.toString();
    const headers: Record<string, string> = { accept: 'application/json' };
    if (reqBody !== undefined) headers['content-type'] = 'application/json';
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const res = await fetchImpl(`${base}${path}${qs ? `?${qs}` : ''}`, {
      method,
      headers,
      // Cookie sessions (users/both modes) ride on the same-origin fetch.
      credentials: 'include',
      ...(reqBody !== undefined ? { body: JSON.stringify(reqBody) } : {}),
    });
    if (res.status === 401) throw new AdminApiError('unauthorized — check token', 401);
    if (res.status === 204) return null as T;
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { error?: unknown };
        if (typeof body.error === 'string' && body.error.length > 0) detail = body.error;
      } catch {
        /* non-json body */
      }
      throw new AdminApiError(detail, res.status);
    }
    return (await res.json()) as T;
  }

  return {
    getHealth: () => send('/health'),
    getMe: async () => {
      const body = await send<{ subject?: MeSubject | null }>('/me');
      const subject = body?.subject;
      return subject && typeof subject.role === 'string' ? subject : null;
    },
    login: async (login, password) => {
      await send('/auth/login', undefined, 'POST', { login, password });
    },
    logout: async () => {
      await send('/auth/logout', undefined, 'POST');
    },
    listRuns: async (query = {}) => {
      const body = await send<{ runs?: RunRow[] }>('/runs', {
        task: query.task,
        status: query.status,
        since: query.since === undefined ? undefined : toIso(query.since),
        until: query.until === undefined ? undefined : toIso(query.until),
        runner: query.runner,
        limit: query.limit,
        offset: query.offset,
      });
      return body.runs ?? [];
    },
    listRunsWithTotal: async (query = {}) => {
      const body = await send<{ runs?: RunRow[]; total?: number }>('/runs', {
        task: query.task,
        status: query.status,
        since: query.since === undefined ? undefined : toIso(query.since),
        until: query.until === undefined ? undefined : toIso(query.until),
        runner: query.runner,
        limit: query.limit,
        offset: query.offset,
      });
      return { rows: body.runs ?? [], total: typeof body.total === 'number' ? body.total : null };
    },
    getRun: (id, o = {}) =>
      send<RunDetail>(`/runs/${encodeURIComponent(id)}`, { logFromOffset: o.logFromOffset }),
    getQueue: () => send<QueueState>('/queue'),
    pauseQueue: () => send<QueueState>('/queue/pause', undefined, 'POST'),
    resumeQueue: () => send<QueueState>('/queue/resume', undefined, 'POST'),
    listSchedules: async (o = {}) => {
      const body = await send<{ schedules?: ScheduleRow[] }>('/schedules', { limit: o.limit, offset: o.offset });
      return body.schedules ?? [];
    },
    createSchedule: async (input) => {
      const body = await send<{ schedule: ScheduleRow }>('/schedules', undefined, 'POST', input);
      return body.schedule;
    },
    updateSchedule: async (id, patch) => {
      const body = await send<{ schedule: ScheduleRow }>(`/schedules/${encodeURIComponent(id)}`, undefined, 'PATCH', patch);
      return body.schedule;
    },
    deleteSchedule: (id) => send(`/schedules/${encodeURIComponent(id)}`, undefined, 'DELETE'),
    pauseSchedule: (id) => send(`/schedules/${encodeURIComponent(id)}/pause`, undefined, 'POST'),
    resumeSchedule: (id) => send(`/schedules/${encodeURIComponent(id)}/resume`, undefined, 'POST'),
    listTasks: async () => {
      const body = await send<{ tasks?: TaskRow[] }>('/tasks');
      return body.tasks ?? [];
    },
    createTask: async (definition) => {
      const body = await send<{ task: TaskRow }>('/tasks', undefined, 'POST', definition);
      return body.task;
    },
    deleteTask: (name) => send(`/tasks/${encodeURIComponent(name)}`, undefined, 'DELETE'),
    runTask: async (name, opts = {}) => {
      const body = await send<{ run: RunRow }>(`/tasks/${encodeURIComponent(name)}/run`, undefined, 'POST', opts.data !== undefined ? { data: opts.data } : {});
      return body.run;
    },
    pauseTask: (name) => send(`/tasks/${encodeURIComponent(name)}/pause`, undefined, 'POST'),
    resumeTask: (name) => send(`/tasks/${encodeURIComponent(name)}/resume`, undefined, 'POST'),
    listSources: async () => {
      const body = await send<{ sources?: SourceRow[] }>('/sources');
      return body.sources ?? [];
    },
    createSource: async (input) => {
      const body = await send<{ source: SourceRow }>('/sources', undefined, 'POST', input);
      return body.source;
    },
    refreshSource: (id) => send(`/sources/${encodeURIComponent(id)}/refresh`, undefined, 'POST'),
    listSourceTasks: async (id) => {
      const body = await send<{ tasks?: SourceTaskRow[] }>(`/sources/${encodeURIComponent(id)}/tasks`);
      return body.tasks ?? [];
    },
    acceptSourceTask: (sourceId, taskId) =>
      send(`/sources/${encodeURIComponent(sourceId)}/tasks/${encodeURIComponent(taskId)}/accept`, undefined, 'POST'),
    rejectSourceTask: (sourceId, taskId) =>
      send(`/sources/${encodeURIComponent(sourceId)}/tasks/${encodeURIComponent(taskId)}/reject`, undefined, 'POST'),
    pinSourceTask: (sourceId, taskId) =>
      send(`/sources/${encodeURIComponent(sourceId)}/tasks/${encodeURIComponent(taskId)}/pin`, undefined, 'POST'),
    unpinSourceTask: (sourceId, taskId) =>
      send(`/sources/${encodeURIComponent(sourceId)}/tasks/${encodeURIComponent(taskId)}/pin`, undefined, 'DELETE'),
    purgeSourceTasks: (sourceId) =>
      send(`/sources/${encodeURIComponent(sourceId)}/purge`, undefined, 'DELETE'),
    listSourceTokens: async (sourceId) => {
      const body = await send<{ tokens?: SourceTokenMeta[] }>(`/sources/${encodeURIComponent(sourceId)}/tokens`);
      return body.tokens ?? [];
    },
    issueSourceToken: async (sourceId, label) => {
      const body = await send<{ id: string; token: string; label: string }>(
        `/sources/${encodeURIComponent(sourceId)}/tokens`,
        undefined,
        'POST',
        { label },
      );
      return { id: body.id, token: body.token, label: body.label };
    },
    revokeSourceToken: (sourceId, tokenId) =>
      send(`/sources/${encodeURIComponent(sourceId)}/tokens`, { tokenId }, 'DELETE'),
    listSecrets: async () => {
      const body = await send<{ secrets?: SecretMeta[] }>('/secrets');
      return body.secrets ?? [];
    },
    getPolicy: () => send<PolicyStatus>('/policy'),
    listUsers: async () => {
      const body = await send<{ users?: UserRow[] }>('/users');
      return body.users ?? [];
    },
    createUser: async (input) => {
      const body = await send<{ user: UserRow }>('/users', undefined, 'POST', input);
      return body.user;
    },
    updateUser: async (id, patch) => {
      const body = await send<{ user: UserRow }>(`/users/${encodeURIComponent(id)}`, undefined, 'PUT', patch);
      return body.user;
    },
    setUserPassword: async (id, password) => {
      await send(`/users/${encodeURIComponent(id)}/password`, undefined, 'POST', { password });
    },
    revokeUserSessions: async (id) => {
      await send(`/users/${encodeURIComponent(id)}/sessions/revoke`, undefined, 'POST');
    },
    listApiKeys: async (filter = {}) => {
      const body = await send<{ keys?: ApiKeyRow[] }>('/keys', {
        scope: filter.scope,
        taskName: filter.taskName,
        subjectUserId: filter.subjectUserId,
      });
      return body.keys ?? [];
    },
    issueApiKey: async (input) => {
      const payload: Record<string, unknown> = { label: input.label, scope: input.scope };
      if (input.scope === 'trigger' && input.taskName !== undefined) payload.taskName = input.taskName;
      if (input.expiresAt !== undefined) payload.expiresAt = input.expiresAt;
      const body = await send<{ key: ApiKeyRow; plaintext: string }>('/keys', undefined, 'POST', payload);
      return { key: body.key, plaintext: body.plaintext };
    },
    revokeApiKey: async (id) => {
      await send(`/keys/${encodeURIComponent(id)}/revoke`, undefined, 'POST');
    },
    listAudit: async (filter = {}) => {
      const body = await send<{ events?: AuditRow[] }>('/audit', {
        actor: filter.actor,
        action: filter.action,
        from: filter.from,
        to: filter.to,
        limit: filter.limit,
      });
      return body.events ?? [];
    },
    listWebhooks: async (o = {}) => {
      const body = await send<{ webhooks?: WebhookRow[] }>('/webhooks', { limit: o.limit, offset: o.offset });
      return body.webhooks ?? [];
    },
    createWebhook: async (input) => {
      const payload: Record<string, unknown> = {
        taskName: input.taskName,
        provider: input.provider,
        secret: input.secret,
      };
      if (input.providerConfig !== undefined) payload.providerConfig = input.providerConfig;
      if (input.priority !== undefined) payload.priority = input.priority;
      if (input.dedupKey !== undefined && input.dedupKey !== null) payload.dedupKey = input.dedupKey;
      if (input.filter !== undefined) payload.filter = input.filter;
      if (input.template !== undefined) payload.template = input.template;
      if (input.retry !== undefined) payload.retry = input.retry;
      const body = await send<{ webhook: WebhookRow }>('/webhooks', undefined, 'POST', payload);
      return body.webhook;
    },
    updateWebhook: async (id, patch) => {
      const body = await send<{ webhook: WebhookRow }>(`/webhooks/${encodeURIComponent(id)}`, undefined, 'PATCH', patch);
      return body.webhook;
    },
    deleteWebhook: async (id) => {
      await send(`/webhooks/${encodeURIComponent(id)}`, undefined, 'DELETE');
    },
    pauseWebhook: async (id) => webhookActionRequest(id, 'pause'),
    resumeWebhook: async (id) => webhookActionRequest(id, 'resume'),
    disableWebhook: async (id) => webhookActionRequest(id, 'disable'),
    enableWebhook: async (id) => webhookActionRequest(id, 'enable'),
    rotateWebhookSecret: async (id, secret) => {
      const body = await send<{ webhook: WebhookRow }>(
        `/webhooks/${encodeURIComponent(id)}/rotate`,
        undefined,
        'POST',
        { secret },
      );
      return body.webhook;
    },
    listDeliveries: async (filter = {}) => {
      const body = await send<{ deliveries?: DeliveryRow[] }>('/deliveries', {
        webhookId: filter.webhookId,
        status: filter.status,
        limit: filter.limit,
        offset: filter.offset,
      });
      return body.deliveries ?? [];
    },
    listTriggerTokens: async (o = {}) => {
      const body = await send<{ tokens?: TriggerTokenRow[] }>('/tokens', { limit: o.limit, offset: o.offset });
      return body.tokens ?? [];
    },
    createTriggerToken: async (input) => {
      const payload: Record<string, unknown> = { taskName: input.taskName, label: input.label };
      if (input.expiresAt !== undefined && input.expiresAt !== null) payload.expiresAt = input.expiresAt;
      const body = await send<{ token: TriggerTokenRow; plaintext: string }>('/tokens', undefined, 'POST', payload);
      return { token: body.token, plaintext: body.plaintext };
    },
    revokeTriggerToken: async (id) => {
      await send(`/tokens/${encodeURIComponent(id)}/revoke`, undefined, 'POST');
    },
    listOutboundSubscriptions: async () => {
      const body = await send<{ subscriptions?: OutboundSubscriptionRow[] }>('/outbound/subscriptions');
      return body.subscriptions ?? [];
    },
    createOutboundSubscription: async (input) => {
      const payload: Record<string, unknown> = { url: input.url, types: input.types };
      if (input.taskNames !== undefined) payload.taskNames = input.taskNames;
      if (input.externalIds !== undefined) payload.externalIds = input.externalIds;
      if (input.headers !== undefined) payload.headers = input.headers;
      if (input.allowPrivate !== undefined) payload.allowPrivate = input.allowPrivate;
      if (input.timeoutMs !== undefined) payload.timeoutMs = input.timeoutMs;
      if (input.paused !== undefined) payload.paused = input.paused;
      if (input.secret !== undefined) payload.secret = input.secret;
      const body = await send<{ subscription: OutboundSubscriptionRow; secret: string }>(
        '/outbound/subscriptions',
        undefined,
        'POST',
        payload,
      );
      return { subscription: body.subscription, secret: body.secret };
    },
    updateOutboundSubscription: async (id, patch) => {
      const body = await send<{ subscription: OutboundSubscriptionRow }>(
        `/outbound/subscriptions/${encodeURIComponent(id)}`,
        undefined,
        'PATCH',
        patch,
      );
      return body.subscription;
    },
    deleteOutboundSubscription: async (id) =>
      send<{ deleted: boolean; cancelledDeliveries: number }>(
        `/outbound/subscriptions/${encodeURIComponent(id)}`,
        undefined,
        'DELETE',
      ),
    outboundSubscriptionAction: async (id, action) => {
      const body = await send<{ subscription: OutboundSubscriptionRow }>(
        `/outbound/subscriptions/${encodeURIComponent(id)}/${action}`,
        undefined,
        'POST',
      );
      return body.subscription;
    },
    rotateOutboundSubscriptionSecret: async (id) =>
      send<OutboundSecretRotated>(
        `/outbound/subscriptions/${encodeURIComponent(id)}/rotate`,
        undefined,
        'POST',
      ),
    listOutboundEventTypes: async () => {
      const body = await send<{ types?: OutboundEventType[] }>('/outbound/event-types');
      return body.types ?? [];
    },
    listOutboundEvents: async (filter = {}) => {
      const body = await send<{ events?: OutboundEventRow[]; nextCursor?: string | null }>('/outbound/events', {
        type: filter.type,
        taskName: filter.taskName,
        scheduleId: filter.scheduleId,
        limit: filter.limit,
        cursor: filter.cursor,
      });
      return { events: body.events ?? [], nextCursor: body.nextCursor ?? null };
    },
    listOutboundDeliveries: async (filter = {}) => {
      const body = await send<{ deliveries?: OutboundDeliverySummary[]; nextCursor?: string | null }>(
        '/outbound/deliveries',
        {
          subscriptionId: filter.subscriptionId,
          status: filter.status,
          eventId: filter.eventId,
          eventType: filter.eventType,
          limit: filter.limit,
          cursor: filter.cursor,
        },
      );
      return { deliveries: body.deliveries ?? [], nextCursor: body.nextCursor ?? null };
    },
    getOutboundDelivery: async (id) => {
      const body = await send<{ delivery: OutboundDeliveryDetail }>(
        `/outbound/deliveries/${encodeURIComponent(id)}`,
      );
      return body.delivery;
    },
    resubmitOutboundDelivery: async (id) => {
      const body = await send<{ delivery: OutboundDeliveryDetail }>(
        `/outbound/deliveries/${encodeURIComponent(id)}/resubmit`,
        undefined,
        'POST',
      );
      return body.delivery;
    },
    discardOutboundDelivery: async (id) => {
      const body = await send<{ delivery: OutboundDeliveryDetail }>(
        `/outbound/deliveries/${encodeURIComponent(id)}/discard`,
        undefined,
        'POST',
      );
      return body.delivery;
    },
    getOutboundStats: () => send<OutboundStats>('/outbound/stats'),
  };

  async function webhookActionRequest(id: string, action: WebhookAction): Promise<WebhookRow> {
    const body = await send<{ webhook: WebhookRow }>(
      `/webhooks/${encodeURIComponent(id)}/${action}`,
      undefined,
      'POST',
    );
    return body.webhook;
  }
}

export interface DeliveriesPage {
  rows: DeliveryRow[];
  hasMore: boolean;
}

/** One deliveries page: fetches limit+1 rows to detect whether a next page exists. */
export async function listDeliveriesPage(
  client: AdminClient,
  page: { limit: number; offset?: number },
  filter: DeliveryFilter = {},
): Promise<DeliveriesPage> {
  const limit = Number.isFinite(page.limit) ? Math.max(1, Math.floor(page.limit)) : 1;
  const rawOffset = page.offset ?? 0;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  const raw = await client.listDeliveries({ ...filter, limit: limit + 1, offset });
  return { rows: raw.slice(0, limit), hasMore: raw.length > limit };
}

export interface RunsPage {
  rows: RunRow[];
  /** Filtered total from the server (`GET /runs` → total); null when an older server omits it. */
  total: number | null;
  nextOffset: number | null;
}

/** One runs page: fetches limit+1 rows to detect whether a next offset exists. */
export async function listRunsPage(
  client: AdminClient,
  page: { limit: number; offset?: number },
  filter: RunQuery,
): Promise<RunsPage> {
  const limit = Number.isFinite(page.limit) ? Math.max(1, Math.floor(page.limit)) : 1;
  const rawOffset = page.offset ?? 0;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  const pageRes = await client.listRunsWithTotal({ ...filter, limit: limit + 1, offset });
  const rows = pageRes.rows.slice(0, limit);
  const nextOffset =
    pageRes.total !== null
      ? offset + limit < pageRes.total
        ? offset + limit
        : null
      : pageRes.rows.length > limit
        ? offset + limit
        : null;
  return { rows, total: pageRes.total, nextOffset };
}
