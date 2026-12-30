import { useEffect, useMemo, useState } from 'react';
import { DataTableColumn } from '../../../packages/registry/items/data-table/react/data-table.js';
import { RunStatus } from '../../../packages/registry/items/run-status/react/run-status.js';
import { Badge } from '../../../packages/registry/items/badge/react/badge.js';
import {
  AdminApiError,
  createAdminClient,
  listDeliveriesPage,
  listRunsPage,
  type MeSubject,
  type PolicyStatus,
  type QueueState,
  type RunQuery,
  type RunRow,
  type RunStatus as RunStatusValue,
  type ScheduleRow,
  type SecretMeta,
  type SourceRow,
  type SourceTaskRow,
  type SourceTokenMeta,
  type TaskRow,
  type SubjectRole,
  type UserRow,
  type ApiKeyFilter,
  type ApiKeyRow,
  type IssueApiKeyInput,
  type AuditFilter,
  type AuditRow,
  type WebhookRow,
  type WebhookInput,
  type WebhookPatch,
  type WebhookAction,
  type DeliveryRow,
  type TriggerTokenRow,
  type CreateTriggerTokenInput,
  type OutboundAction,
  type OutboundDeliveryDetail,
  type OutboundDeliverySummary,
  type OutboundEventFilter,
  type OutboundEventRow,
  type OutboundEventType,
  type OutboundSecretRotated,
  type OutboundStats,
  type OutboundSubscriptionInput,
  type OutboundSubscriptionPatch,
  type OutboundSubscriptionRow,
} from './adapter.js';
import type { AppConfig } from './config.js';
import { AppShell } from './AppShell.js';
import { useRouter, isAdminOnlyRoute } from './router.js';
import { formatStamp, errorText } from './format.js';
import { RunsView } from './views/RunsView.js';
import { ScheduleDetailView, ScheduleNewView, SchedulesView } from './views/SchedulesView.js';
import { TaskDetailView, TasksView } from './views/TasksView.js';
import { TaskNewView } from './views/TaskNewView.js';
import { SourceDetailView, SourcesView } from './views/SourcesView.js';
import { SourceNewView } from './views/SourceNewView.js';
import { PlaceholderView } from './views/PlaceholderView.js';
import { LoginView } from './views/LoginView.js';
import { UserDetailView, UserNewView, UsersView } from './views/UsersView.js';
import { KeyNewView, KeysView, type IssuedKey } from './views/KeysView.js';
import { AuditView } from './views/AuditView.js';
import { OverviewView } from './views/OverviewView.js';
import { WebhookDetailView, WebhookNewView, WebhooksView, type WebhookDeliveryFilter } from './views/WebhooksView.js';
import {
  OutboundDeliveriesView,
  OutboundDeliveryDetailView,
  OutboundEventsView,
  OutboundSecretDialog,
  OutboundSubscriptionDetailView,
  OutboundSubscriptionNewView,
  OutboundSubscriptionsView,
  OutboundSubTabs,
  WebhookTabs,
} from './views/OutboundView.js';
import { TokenNewView, TokensView, type IssuedTriggerToken } from './views/TokensView.js';
import { EntityLink, NavContext } from './components/screen.js';
import { useDebounced } from './components/use-debounced.js';
import { useResource } from './components/use-resource.js';
import { DEFAULT_PAGE_SIZE } from './page-size.js';

const PAGE_SIZE = 10;
/** Overview section cap: counts render as 100+ past this. */
const OVERVIEW_CAP = 100;

type AuthPhase = 'checking' | 'anon' | 'ready';

function loginErrorText(err: unknown): string {
  if (err instanceof AdminApiError) {
    if (err.status === 401) return 'unauthorized';
    if (err.status === 429) return 'too many attempts — try again later';
  }
  return errorText(err);
}

/** Server access error codes → readable text (task:5853). */
function accessErrorText(err: unknown): string {
  const raw = errorText(err);
  if (raw === 'login-exists') return 'login already exists';
  if (raw === 'last-admin') return 'cannot remove the last active admin';
  if (raw === 'bad-request') return 'invalid input — check the submitted values';
  if (raw === 'forbidden') return 'forbidden — admin role required';
  if (err instanceof AdminApiError) {
    if (err.status === 401) return 'session expired — sign in again';
    if (err.status === 400) return 'invalid input — check the submitted values';
  }
  return raw;
}

/** Server webhook error codes → readable text (task:5861). */
function webhookErrorText(err: unknown): string {
  const raw = errorText(err);
  if (raw === 'file-managed') return 'file-managed webhook — declared in tasks.json, edit the file instead';
  if (raw === 'forbidden') return 'forbidden — admin role required';
  if (err instanceof AdminApiError) {
    if (err.status === 401) return 'session expired — sign in again';
    if (err.status === 403) return 'forbidden — admin role required';
  }
  return raw;
}

/** Server outbound error codes to readable text (task:6083, canon C15). */
function outboundErrorText(err: unknown): string {
  const raw = errorText(err);
  if (raw === 'file-managed') return 'file-managed subscription — declared in tasks.json, edit the file instead';
  if (raw === 'forbidden') return 'forbidden — operator role required';
  if (raw === 'invalid-url') return 'invalid url — use https and a public host (or allow private)';
  if (raw === 'invalid-type') return 'invalid event type';
  if (raw === 'invalid-cursor') return 'invalid cursor';
  if (err instanceof AdminApiError) {
    if (err.status === 401) return 'session expired — sign in again';
    if (err.status === 403) return 'forbidden — operator role required';
  }
  return raw;
}

export function AdminApp({ config }: { config: AppConfig }) {
  const [location, navigate] = useRouter(config.appBase);
  const route = location.route;
  const detailId = location.id;
  const [token, setToken] = useState(config.token);
  const client = useMemo(() => createAdminClient({ base: config.apiBase, token }), [config.apiBase, token]);

  // Auth shell (task:5852): GET /me decides between login form, cookie session
  // and the legacy Bearer-token path (keys/both/embedded never see the form).
  const [authPhase, setAuthPhase] = useState<AuthPhase>('checking');
  const [subject, setSubject] = useState<MeSubject | null>(null);
  const [loginError, setLoginError] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  // --- screen-local UI state (data itself lives in the resources below) ---
  const [queueBusy, setQueueBusy] = useState(false);
  const [queueActionNote, setQueueActionNote] = useState('');
  const [page, setPage] = useState(1);
  const [runsPageSize, setRunsPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [statusFilter, setStatusFilter] = useState<RunStatusValue | ''>('');
  const [taskFilter, setTaskFilter] = useState('');
  const [taskDraft, setTaskDraft] = useState('');
  const [schedulesNote, setSchedulesNote] = useState('');
  const [schedulesBusy, setSchedulesBusy] = useState(false);
  const [tasksNote, setTasksNote] = useState('');
  const [tasksBusy, setTasksBusy] = useState(false);
  const [originFilter, setOriginFilter] = useState('');
  const [sourceNote, setSourceNote] = useState('');
  const [sourceBusy, setSourceBusy] = useState(false);
  const [tokenLabel, setTokenLabel] = useState('ci');
  const [issuedToken, setIssuedToken] = useState('');
  const [usersNote, setUsersNote] = useState('');
  const [usersBusy, setUsersBusy] = useState(false);
  const [keysNote, setKeysNote] = useState('');
  const [keysBusy, setKeysBusy] = useState(false);
  const [keyFilter, setKeyFilter] = useState<ApiKeyFilter>({});
  const [issuedKey, setIssuedKey] = useState<IssuedKey | null>(null);
  const [auditFilter, setAuditFilter] = useState<AuditFilter>({});
  const [webhooksNote, setWebhooksNote] = useState('');
  const [webhooksBusy, setWebhooksBusy] = useState(false);
  const [deliveryFilter, setDeliveryFilter] = useState<WebhookDeliveryFilter>({ page: 1 });
  const [tokensNote, setTokensNote] = useState('');
  const [tokensBusy, setTokensBusy] = useState(false);
  const [issuedTriggerToken, setIssuedTriggerToken] = useState<IssuedTriggerToken | null>(null);
  const [outboundNote, setOutboundNote] = useState('');
  const [outboundBusy, setOutboundBusy] = useState(false);
  const [issuedOutboundSecret, setIssuedOutboundSecret] = useState<{ title: string; plaintext: string } | null>(null);
  const [outboundDeliveryFilter, setOutboundDeliveryFilter] = useState<{
    subscriptionId?: string;
    status?: string;
    eventType?: string;
  }>({});
  const [outboundEventFilter, setOutboundEventFilter] = useState<OutboundEventFilter>({});

  // --- data layer: every table reads through useResource (one mechanism,
  // silent refreshes — the table never unmounts on a poll) ---
  const ready = authPhase === 'ready';
  const adminRole = subject === null || subject.role === 'admin';
  const pollMs = ready ? config.refreshMs : 0;
  const routePoll = (active: boolean) => (ready && active ? config.refreshMs : 0);

  const healthRes = useResource(
    async () => {
      const health = await client.getHealth();
      return { ok: health.ok !== false, version: typeof health.version === 'string' ? health.version : '' };
    },
    { initial: { ok: null as boolean | null, version: '' }, pollMs, errorText },
  );
  const queueRes = useResource(async () => ({ queue: await client.getQueue() }), {
    initial: { queue: null as QueueState | null },
    pollMs,
    errorText,
  });

  interface OverviewData {
    running: RunRow[];
    queued: number;
    failed: RunRow[];
    runningCapped: boolean;
    queuedCapped: boolean;
    failedCapped: boolean;
  }
  const OVERVIEW_INITIAL: OverviewData = {
    running: [],
    queued: 0,
    failed: [],
    runningCapped: false,
    queuedCapped: false,
    failedCapped: false,
  };
  const overviewRes = useResource<OverviewData>(
    async () => {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const [runningRaw, queuedRaw, failedRaw] = await Promise.all([
        client.listRuns({ status: 'running', limit: OVERVIEW_CAP + 1 }),
        client.listRuns({ status: 'queued', limit: OVERVIEW_CAP + 1 }),
        client.listRuns({ status: 'failed', since, limit: OVERVIEW_CAP + 1 }),
      ]);
      return {
        running: runningRaw.slice(0, OVERVIEW_CAP),
        runningCapped: runningRaw.length > OVERVIEW_CAP,
        queued: Math.min(queuedRaw.length, OVERVIEW_CAP),
        queuedCapped: queuedRaw.length > OVERVIEW_CAP,
        failed: failedRaw.slice(0, OVERVIEW_CAP),
        failedCapped: failedRaw.length > OVERVIEW_CAP,
      };
    },
    { initial: OVERVIEW_INITIAL, enabled: ready && route === 'overview', pollMs: routePoll(route === 'overview'), errorText },
  );

  const webhooksRes = useResource(() => client.listWebhooks(), {
    initial: [] as WebhookRow[],
    enabled: ready && route === 'webhooks',
    pollMs: routePoll(route === 'webhooks'),
    errorText: webhookErrorText,
  });

  const deliveryPageSize = deliveryFilter.pageSize ?? DEFAULT_PAGE_SIZE;
  const deliveriesRes = useResource(
    async () => {
      const pageResult = await listDeliveriesPage(
        client,
        { limit: deliveryPageSize, offset: (deliveryFilter.page - 1) * deliveryPageSize },
        {
          ...(deliveryFilter.webhookId ? { webhookId: deliveryFilter.webhookId } : {}),
          ...(deliveryFilter.status ? { status: deliveryFilter.status } : {}),
        },
      );
      return { rows: pageResult.rows, hasMore: pageResult.hasMore };
    },
    {
      initial: { rows: [] as DeliveryRow[], hasMore: false },
      key: `${deliveryFilter.page}|${deliveryPageSize}|${deliveryFilter.webhookId ?? ''}|${deliveryFilter.status ?? ''}`,
      enabled: ready && route === 'webhooks',
      pollMs: routePoll(route === 'webhooks'),
      errorText: webhookErrorText,
    },
  );

  const tokensRes = useResource(() => client.listTriggerTokens(), {
    initial: [] as TriggerTokenRow[],
    enabled: ready && route === 'tokens' && adminRole,
    pollMs: routePoll(route === 'tokens' && adminRole),
    errorText: accessErrorText,
  });

  const onOutboundRoute = route.startsWith('outbound/');
  const outboundStatsRes = useResource(() => client.getOutboundStats(), {
    initial: null as OutboundStats | null,
    enabled: ready && (route === 'overview' || onOutboundRoute),
    pollMs: routePoll(route === 'overview' || onOutboundRoute),
    errorText: outboundErrorText,
  });
  const outboundSubsRes = useResource(() => client.listOutboundSubscriptions(), {
    initial: [] as OutboundSubscriptionRow[],
    enabled: ready && (route === 'overview' || onOutboundRoute || route === 'webhooks'),
    pollMs: routePoll(route === 'overview' || onOutboundRoute),
    errorText: outboundErrorText,
  });
  const outboundTypesRes = useResource(() => client.listOutboundEventTypes(), {
    initial: [] as OutboundEventType[],
    enabled: ready && onOutboundRoute,
    errorText: outboundErrorText,
  });
  const outboundEventsRes = useResource(
    async () => {
      const res = await client.listOutboundEvents({ ...outboundEventFilter, limit: 100 });
      return { events: res.events, nextCursor: res.nextCursor };
    },
    {
      initial: { events: [] as OutboundEventRow[], nextCursor: null as string | null },
      key: JSON.stringify(outboundEventFilter),
      enabled: ready && route === 'outbound/events',
      pollMs: routePoll(route === 'outbound/events'),
      errorText: outboundErrorText,
    },
  );
  const outboundDeliveriesRes = useResource(
    async () => {
      const res = await client.listOutboundDeliveries({ ...outboundDeliveryFilter, limit: 100 });
      return { deliveries: res.deliveries, nextCursor: res.nextCursor };
    },
    {
      initial: { deliveries: [] as OutboundDeliverySummary[], nextCursor: null as string | null },
      key: JSON.stringify(outboundDeliveryFilter),
      enabled: ready && route === 'outbound/deliveries',
      pollMs: routePoll(route === 'outbound/deliveries'),
      errorText: outboundErrorText,
    },
  );
  const outboundDeliveryId = route === 'outbound/deliveries' && detailId ? detailId : null;
  const outboundDeliveryRes = useResource(
    async () => {
      if (!outboundDeliveryId) return { delivery: null as OutboundDeliveryDetail | null };
      return { delivery: await client.getOutboundDelivery(outboundDeliveryId) };
    },
    {
      initial: { delivery: null as OutboundDeliveryDetail | null },
      key: outboundDeliveryId ?? '',
      enabled: ready && outboundDeliveryId !== null,
      errorText: outboundErrorText,
    },
  );

  const runsRes = useResource(
    async () => {
      const filter: RunQuery = {};
      if (statusFilter) filter.status = statusFilter;
      if (taskFilter) filter.task = taskFilter;
      const res = await listRunsPage(client, { limit: runsPageSize, offset: (page - 1) * runsPageSize }, filter);
      return { rows: res.rows, total: res.total, nextOffset: res.nextOffset };
    },
    {
      initial: { rows: [] as RunRow[], total: null as number | null, nextOffset: null as number | null },
      key: `${page}|${statusFilter}|${taskFilter}|${runsPageSize}|${config.apiBase}`,
      pollMs,
      errorText,
    },
  );

  const schedulesRes = useResource(() => client.listSchedules({ limit: 50, offset: 0 }), {
    initial: [] as ScheduleRow[],
    pollMs,
    errorText,
  });
  const tasksRes = useResource(() => client.listTasks(), {
    initial: [] as TaskRow[],
    pollMs,
    errorText,
  });
  const sourcesRes = useResource(() => client.listSources(), {
    initial: [] as SourceRow[],
    pollMs,
    errorText,
  });
  const metaRes = useResource(
    async () => {
      let secrets: SecretMeta[] = [];
      let policy: PolicyStatus | null = null;
      try {
        secrets = await client.listSecrets();
      } catch {
        /* secrets are optional surface */
      }
      try {
        policy = await client.getPolicy();
      } catch {
        policy = null;
      }
      return { secrets, policy };
    },
    { initial: { secrets: [] as SecretMeta[], policy: null as PolicyStatus | null }, pollMs },
  );

  const sourceDetailId = route === 'sources' && detailId && detailId !== 'new' ? detailId : null;
  const sourceDetailRes = useResource(
    async () => {
      if (!sourceDetailId) return { tasks: [] as SourceTaskRow[], tokens: [] as SourceTokenMeta[] };
      const [detailTasks, tokens] = await Promise.all([
        client.listSourceTasks(sourceDetailId),
        client.listSourceTokens(sourceDetailId),
      ]);
      return { tasks: detailTasks, tokens };
    },
    {
      initial: { tasks: [] as SourceTaskRow[], tokens: [] as SourceTokenMeta[] },
      key: sourceDetailId ?? '',
      enabled: sourceDetailId !== null,
      errorText,
      onError: (err) => setSourceNote(errorText(err)),
    },
  );

  const usersRes = useResource(() => client.listUsers(), {
    initial: [] as UserRow[],
    enabled: ready && route === 'access/users' && adminRole,
    pollMs: routePoll(route === 'access/users' && adminRole),
    errorText: accessErrorText,
  });
  const keysRes = useResource(() => client.listApiKeys(keyFilter), {
    initial: [] as ApiKeyRow[],
    key: JSON.stringify(keyFilter),
    enabled: ready && route === 'access/keys' && adminRole,
    pollMs: routePoll(route === 'access/keys' && adminRole),
    errorText: accessErrorText,
  });
  const auditRes = useResource(() => client.listAudit(auditFilter), {
    initial: [] as AuditRow[],
    key: JSON.stringify(auditFilter),
    enabled: ready && route === 'access/audit' && adminRole,
    pollMs: routePoll(route === 'access/audit' && adminRole),
    errorText: accessErrorText,
    onError: (err) => {
      if (err instanceof AdminApiError && err.status === 401 && subject?.kind === 'user') {
        setSubject(null);
        setAuthPhase('anon');
      }
    },
  });

  const version = healthRes.data.version;
  const healthOk = healthRes.error ? false : healthRes.data.ok;
  const healthError = healthRes.error;
  const queue = queueRes.data.queue;
  const queueNote = queueRes.error || queueActionNote;

  const runs = runsRes.data.rows;
  const nextOffset = runsRes.data.nextOffset;
  const runsTotal = runsRes.data.total;
  const runsLoading = runsRes.loading;
  const runsError = runsRes.error;

  const schedules = schedulesRes.data;
  const schedulesLoaded = !schedulesRes.loading;
  const schedulesError = schedulesRes.error;

  const tasks = tasksRes.data;
  const tasksLoading = tasksRes.loading;
  const tasksError = tasksRes.error;

  const sources = sourcesRes.data;
  const sourcesLoaded = !sourcesRes.loading;
  const sourcesError = sourcesRes.error;
  const sourceTasks = sourceDetailRes.data.tasks;
  const sourceTokens = sourceDetailRes.data.tokens;
  const secretNames = metaRes.data.secrets;
  const policy = metaRes.data.policy;

  const users = usersRes.data;
  const usersLoading = usersRes.loading;
  const usersError = usersRes.error;
  const keys = keysRes.data;
  const keysLoading = keysRes.loading;
  const keysError = keysRes.error;
  const auditEvents = auditRes.data;
  const auditLoading = auditRes.loading;
  const auditError = auditRes.error;

  const overviewRunning = overviewRes.data.running;
  const overviewQueued = overviewRes.data.queued;
  const overviewFailed = overviewRes.data.failed;
  const overviewRunningCapped = overviewRes.data.runningCapped;
  const overviewQueuedCapped = overviewRes.data.queuedCapped;
  const overviewFailedCapped = overviewRes.data.failedCapped;
  const overviewLoading = overviewRes.loading;
  const overviewError = overviewRes.error;

  const webhooks = webhooksRes.data;
  const webhooksLoading = webhooksRes.loading;
  const webhooksError = webhooksRes.error;
  const deliveries = deliveriesRes.data.rows;
  const deliveriesLoading = deliveriesRes.loading;
  const deliveriesError = deliveriesRes.error;
  const deliveriesHasMore = deliveriesRes.data.hasMore;

  const triggerTokens = tokensRes.data;
  const tokensLoading = tokensRes.loading;
  const tokensError = tokensRes.error;

  const outboundStats = outboundStatsRes.data;
  const outboundStatsError = outboundStatsRes.error;
  const outboundSubscriptions = outboundSubsRes.data;
  const outboundSubsLoading = outboundSubsRes.loading;
  const outboundSubsError = outboundSubsRes.error;
  const outboundEventTypes = outboundTypesRes.data;
  const outboundEvents = outboundEventsRes.data.events;
  const outboundEventsLoading = outboundEventsRes.loading;
  const outboundEventsError = outboundEventsRes.error;
  const outboundDeliveries = outboundDeliveriesRes.data.deliveries;
  const outboundDeliveriesLoading = outboundDeliveriesRes.loading;
  const outboundDeliveriesError = outboundDeliveriesRes.error;
  const outboundDelivery = outboundDeliveryRes.data.delivery;
  const outboundDeliveryLoading = outboundDeliveryRes.loading;
  const outboundDeliveryError = outboundDeliveryRes.error;

  const loadHealth = healthRes.reload;
  const loadQueue = queueRes.reload;
  const loadOverview = overviewRes.reload;
  const loadWebhooks = webhooksRes.reload;
  const loadDeliveries = deliveriesRes.reload;
  const loadTriggerTokens = tokensRes.reload;
  const loadOutboundStats = outboundStatsRes.reload;
  const loadOutboundSubs = outboundSubsRes.reload;
  const loadOutboundEvents = outboundEventsRes.reload;
  const loadOutboundDeliveries = outboundDeliveriesRes.reload;
  const loadOutboundDelivery = outboundDeliveryRes.reload;
  const loadRuns = runsRes.reload;
  const loadSchedules = schedulesRes.reload;
  const loadTasks = tasksRes.reload;
  const loadSources = sourcesRes.reload;
  const loadSecretsAndPolicy = metaRes.reload;
  const loadSourceDetail = sourceDetailRes.reload;
  const loadUsers = usersRes.reload;
  const loadKeys = keysRes.reload;
  const loadAudit = auditRes.reload;

  async function withUsersBusy(fn: () => Promise<void>) {
    setUsersBusy(true);
    setUsersNote('');
    try {
      await fn();
      setUsersNote('');
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401 && subject?.kind === 'user') {
        // cookie session expired mid-screen → back to the login form
        setSubject(null);
        setUsersNote('');
        setAuthPhase('anon');
      } else {
        setUsersNote(accessErrorText(err));
      }
    } finally {
      setUsersBusy(false);
    }
  }

  function createUser(input: { login: string; password: string; role: SubjectRole }) {
    return withUsersBusy(async () => {
      await client.createUser(input);
      await loadUsers();
    });
  }

  function setUserRole(id: string, role: SubjectRole) {
    return withUsersBusy(async () => {
      await client.updateUser(id, { role });
      await loadUsers();
    });
  }

  function setUserDisabled(id: string, disabled: boolean) {
    return withUsersBusy(async () => {
      await client.updateUser(id, { disabled });
      await loadUsers();
    });
  }

  function setUserPassword(id: string, password: string) {
    return withUsersBusy(async () => {
      await client.setUserPassword(id, password);
    });
  }

  function revokeUserSessions(id: string) {
    return withUsersBusy(async () => {
      await client.revokeUserSessions(id);
      await loadUsers();
    });
  }

  async function withKeysBusy(fn: () => Promise<void>) {
    setKeysBusy(true);
    setKeysNote('');
    try {
      await fn();
      setKeysNote('');
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401 && subject?.kind === 'user') {
        setSubject(null);
        setIssuedKey(null);
        setKeysNote('');
        setAuthPhase('anon');
      } else {
        setKeysNote(accessErrorText(err));
      }
    } finally {
      setKeysBusy(false);
    }
  }

  function issueKey(input: IssueApiKeyInput) {
    setIssuedKey(null);
    return withKeysBusy(async () => {
      const issued = await client.issueApiKey(input);
      setIssuedKey({ plaintext: issued.plaintext, label: issued.key.label, scope: issued.key.scope });
      await loadKeys();
    });
  }

  function revokeKey(id: string) {
    return withKeysBusy(async () => {
      await client.revokeApiKey(id);
      await loadKeys();
    });
  }

  async function withWebhooksBusy(fn: () => Promise<void>) {
    setWebhooksBusy(true);
    setWebhooksNote('');
    try {
      await fn();
      setWebhooksNote('');
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401 && subject?.kind === 'user') {
        setSubject(null);
        setWebhooksNote('');
        setAuthPhase('anon');
      } else {
        setWebhooksNote(webhookErrorText(err));
      }
    } finally {
      setWebhooksBusy(false);
    }
  }

  function createWebhook(input: WebhookInput) {
    return withWebhooksBusy(async () => {
      await client.createWebhook(input);
      await loadWebhooks();
    });
  }

  function updateWebhook(id: string, patch: WebhookPatch) {
    return withWebhooksBusy(async () => {
      await client.updateWebhook(id, patch);
      await loadWebhooks();
    });
  }

  function deleteWebhook(id: string) {
    return withWebhooksBusy(async () => {
      await client.deleteWebhook(id);
      await loadWebhooks();
    });
  }

  function webhookAction(id: string, action: WebhookAction) {
    return withWebhooksBusy(async () => {
      if (action === 'pause') await client.pauseWebhook(id);
      else if (action === 'resume') await client.resumeWebhook(id);
      else if (action === 'disable') await client.disableWebhook(id);
      else await client.enableWebhook(id);
      await loadWebhooks();
    });
  }

  function rotateWebhookSecret(id: string, secret: string) {
    return withWebhooksBusy(async () => {
      await client.rotateWebhookSecret(id, secret);
      await loadWebhooks();
    });
  }

  async function withOutboundBusy(fn: () => Promise<void>) {
    setOutboundBusy(true);
    setOutboundNote('');
    try {
      await fn();
      setOutboundNote('');
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401 && subject?.kind === 'user') {
        setSubject(null);
        setOutboundNote('');
        setAuthPhase('anon');
      } else {
        setOutboundNote(outboundErrorText(err));
      }
    } finally {
      setOutboundBusy(false);
    }
  }

  function createOutboundSubscription(input: OutboundSubscriptionInput) {
    return withOutboundBusy(async () => {
      const created = await client.createOutboundSubscription(input);
      setIssuedOutboundSecret({
        title: `Save this signing secret now: ${created.subscription.url}.`,
        plaintext: created.secret,
      });
      await Promise.all([loadOutboundSubs(), loadOutboundStats()]);
      navigate('outbound/subscriptions');
    });
  }

  function updateOutboundSubscription(id: string, patch: OutboundSubscriptionPatch) {
    return withOutboundBusy(async () => {
      await client.updateOutboundSubscription(id, patch);
      await Promise.all([loadOutboundSubs(), loadOutboundStats()]);
    });
  }

  function deleteOutboundSubscription(id: string) {
    return withOutboundBusy(async () => {
      await client.deleteOutboundSubscription(id);
      await Promise.all([loadOutboundSubs(), loadOutboundStats()]);
      navigate('outbound/subscriptions');
    });
  }

  function outboundSubscriptionAction(id: string, action: OutboundAction) {
    return withOutboundBusy(async () => {
      await client.outboundSubscriptionAction(id, action);
      await Promise.all([loadOutboundSubs(), loadOutboundStats()]);
    });
  }

  function rotateOutboundSubscription(id: string) {
    return withOutboundBusy(async () => {
      const rotated: OutboundSecretRotated = await client.rotateOutboundSubscriptionSecret(id);
      setIssuedOutboundSecret({
        title: `Save the new signing secret now: subscription ${rotated.id}. The previous secret stays valid until ${formatStamp(rotated.previousSecretExpiresAt)}.`,
        plaintext: rotated.secret,
      });
      await Promise.all([loadOutboundSubs(), loadOutboundStats()]);
    });
  }

  function resubmitOutboundDelivery(id: string) {
    return withOutboundBusy(async () => {
      await client.resubmitOutboundDelivery(id);
      await Promise.all([loadOutboundDelivery(), loadOutboundDeliveries(), loadOutboundStats()]);
    });
  }

  function discardOutboundDelivery(id: string) {
    return withOutboundBusy(async () => {
      await client.discardOutboundDelivery(id);
      await Promise.all([loadOutboundDelivery(), loadOutboundDeliveries(), loadOutboundStats()]);
    });
  }

  async function withTokensBusy(fn: () => Promise<void>) {
    setTokensBusy(true);
    setTokensNote('');
    try {
      await fn();
      setTokensNote('');
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401 && subject?.kind === 'user') {
        setSubject(null);
        setIssuedTriggerToken(null);
        setTokensNote('');
        setAuthPhase('anon');
      } else {
        setTokensNote(accessErrorText(err));
      }
    } finally {
      setTokensBusy(false);
    }
  }

  function createTriggerToken(input: CreateTriggerTokenInput) {
    setIssuedTriggerToken(null);
    return withTokensBusy(async () => {
      const issued = await client.createTriggerToken(input);
      setIssuedTriggerToken({ plaintext: issued.plaintext, taskName: issued.token.taskName, label: issued.token.label });
      await loadTriggerTokens();
    });
  }

  function revokeTriggerToken(id: string) {
    return withTokensBusy(async () => {
      await client.revokeTriggerToken(id);
      await loadTriggerTokens();
    });
  }

  useEffect(() => {
    // the one-time token plaintext never outlives the create page
    if (route !== 'tokens' || detailId !== 'new') setIssuedTriggerToken(null);
  }, [route, detailId]);

  useEffect(() => {
    // the one-time secret never outlives the create page
    if (route !== 'access/keys' || detailId !== 'new') setIssuedKey(null);
  }, [route, detailId]);

  useEffect(() => {
    // the delivery journal on /webhooks/:id is scoped to that webhook
    if (route !== 'webhooks') return;
    const webhookId = detailId && detailId !== 'new' ? detailId : undefined;
    setDeliveryFilter((prev) => {
      if (prev.webhookId === webhookId && prev.page === 1) return prev;
      return webhookId ? { page: 1, webhookId } : { page: 1 };
    });
  }, [route, detailId]);

  async function queueAction(action: 'pause' | 'resume') {
    setQueueBusy(true);
    try {
      const next = action === 'pause' ? await client.pauseQueue() : await client.resumeQueue();
      queueRes.setData({ queue: { ...next, paused: next.paused, pausedAt: next.pausedAt ?? null } });
      setQueueActionNote('');
    } catch (err) {
      setQueueActionNote(errorText(err));
    } finally {
      setQueueBusy(false);
    }
  }

  // task filter applies automatically while typing — no Enter/blur needed
  useDebounced(taskDraft, 300, () => applyTaskFilter(taskDraft));

  function applyTaskFilter(next: string) {
    const value = next.trim();
    if (value !== taskFilter) {
      setTaskFilter(value);
      setPage(1);
    }
  }

  async function withSourceBusy(fn: () => Promise<void>) {
    setSourceBusy(true);
    try {
      await fn();
      setSourceNote('');
    } catch (err) {
      setSourceNote(errorText(err));
    } finally {
      setSourceBusy(false);
    }
  }

  function createSource(input: import('./adapter.js').SourceCreateInput) {
    return withSourceBusy(async () => {
      await client.createSource(input);
      await loadSources();
    });
  }

  async function withSchedulesBusy(fn: () => Promise<void>) {
    setSchedulesBusy(true);
    try {
      await fn();
      setSchedulesNote('');
    } catch (err) {
      setSchedulesNote(errorText(err));
    } finally {
      setSchedulesBusy(false);
    }
  }

  function createSchedule(input: import('./adapter.js').ScheduleCreateInput) {
    return withSchedulesBusy(async () => {
      await client.createSchedule(input);
      await loadSchedules();
    });
  }

  function updateSchedule(id: string, patch: import('./adapter.js').SchedulePatch) {
    return withSchedulesBusy(async () => {
      await client.updateSchedule(id, patch);
      await loadSchedules();
    });
  }

  function deleteSchedule(id: string) {
    return withSchedulesBusy(async () => {
      await client.deleteSchedule(id);
      await loadSchedules();
    });
  }

  function scheduleAction(id: string, action: 'pause' | 'resume') {
    return withSchedulesBusy(async () => {
      if (action === 'pause') await client.pauseSchedule(id);
      else await client.resumeSchedule(id);
      await loadSchedules();
    });
  }

  async function withTasksBusy(fn: () => Promise<void>) {
    setTasksBusy(true);
    try {
      await fn();
      setTasksNote('');
    } catch (err) {
      setTasksNote(errorText(err));
    } finally {
      setTasksBusy(false);
    }
  }

  function createTask(definition: Record<string, unknown>) {
    return withTasksBusy(async () => {
      await client.createTask(definition);
      await loadTasks();
    });
  }

  function deleteTask(name: string) {
    return withTasksBusy(async () => {
      await client.deleteTask(name);
      await loadTasks();
    });
  }

  function taskAction(name: string, action: 'pause' | 'resume') {
    return withTasksBusy(async () => {
      if (action === 'pause') await client.pauseTask(name);
      else await client.resumeTask(name);
      await loadTasks();
    });
  }

  function runTaskNow(name: string) {
    return withTasksBusy(async () => {
      await client.runTask(name);
      await loadRuns();
      navigate('runs');
    });
  }

  function refreshSource(id: string) {
    return withSourceBusy(async () => {
      await client.refreshSource(id);
      await Promise.all([loadSources(), loadTasks(), loadSourceDetail()]);
    });
  }

  function sourceTaskAction(id: string, taskId: string, action: 'accept' | 'reject' | 'pin' | 'unpin') {
    return withSourceBusy(async () => {
      if (action === 'accept') await client.acceptSourceTask(id, taskId);
      else if (action === 'reject') await client.rejectSourceTask(id, taskId);
      else if (action === 'pin') await client.pinSourceTask(id, taskId);
      else await client.unpinSourceTask(id, taskId);
      await Promise.all([loadSourceDetail(), loadTasks()]);
    });
  }

  function purgeSource(id: string) {
    return withSourceBusy(async () => {
      await client.purgeSourceTasks(id);
      await Promise.all([loadSourceDetail(), loadTasks(), loadSources()]);
    });
  }

  function issueToken(id: string) {
    return withSourceBusy(async () => {
      const issued = await client.issueSourceToken(id, tokenLabel.trim() || 'default');
      setIssuedToken(issued.token);
      await loadSourceDetail();
    });
  }

  function revokeToken(id: string, tokenId: string) {
    return withSourceBusy(async () => {
      await client.revokeSourceToken(id, tokenId);
      await loadSourceDetail();
    });
  }

  useEffect(() => {
    let alive = true;
    setAuthPhase('checking');
    void (async () => {
      try {
        const me = await client.getMe();
        if (!alive) return;
        setSubject(me);
        setAuthPhase('ready');
      } catch (err) {
        if (!alive) return;
        if (err instanceof AdminApiError && err.status === 401) {
          if (token) {
            // Explicit ?token= was rejected → keep the shell so the 401 error shows (keys mode).
            setSubject(null);
            setAuthPhase('ready');
          } else {
            // No token → the sign-in form (cookie session).
            setSubject(null);
            setAuthPhase('anon');
          }
        } else {
          // /me missing (older daemon) → legacy behaviour, full UI.
          setAuthPhase('ready');
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, token]);

  async function signIn(login: string, password: string) {
    setLoginBusy(true);
    setLoginError('');
    try {
      await client.login(login, password);
      const me = await client.getMe();
      if (me === null) throw new AdminApiError('unauthorized', 401);
      setSubject(me);
      setAuthPhase('ready');
      setLoginError('');
      // data loads may have 401'd while anonymous — reload after login
      await Promise.all([
        loadHealth(),
        loadQueue(),
        loadRuns(),
        loadSchedules(),
        loadTasks(),
        loadSources(),
        loadSecretsAndPolicy(),
        loadSourceDetail(),
      ]);
    } catch (err) {
      setLoginError(loginErrorText(err));
    } finally {
      setLoginBusy(false);
    }
  }

  async function signOut() {
    try {
      await client.logout();
    } catch {
      /* session already gone — still drop local state */
    }
    // Only the cookie session ends here; a Bearer key (both mode) stays put.
    setSubject(null);
    setIssuedKey(null);
    setLoginError('');
    setAuthPhase('anon');
  }

  const columns = useMemo<DataTableColumn<RunRow>[]>(
    () => [
      {
        id: 'taskName',
        header: 'Task',
        cell: (row) => <span>{row.taskName}</span>,
      },
      {
        id: 'status',
        header: 'Status',
        cell: (row) => (
          <RunStatus
            status={row.status}
            attempt={row.attempt ?? 1}
            {...(row.retryOf ? { retryOf: row.retryOf } : {})}
            {...(typeof row.progress === 'number' ? { progress: row.progress } : {})}
          />
        ),
      },
      {
        id: 'runner',
        header: 'Runner',
        cell: (row) => <span className="text-sm text-muted-foreground">{row.runner}</span>,
      },
      {
        id: 'startedAt',
        header: 'Started',
        cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.startedAt)}</span>,
      },
      {
        id: 'finishedAt',
        header: 'Finished',
        cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.finishedAt)}</span>,
      },
    ],
    [],
  );

  // Реальное число строк по фильтру из `GET /runs → total`; фолбэк — только для старого сервера без total.
  const totalRows = runsTotal ?? (page - 1) * runsPageSize + runs.length + (nextOffset === null ? 0 : 1);

  const originOptions = useMemo(() => {
    const set = new Set<string>();
    for (const t of tasks) if (typeof t.origin === 'string' && t.origin.length > 0) set.add(t.origin);
    return [...set].sort();
  }, [tasks]);
  const driftSources = useMemo(() => sources.filter((s) => s.policyDrift === true), [sources]);
  const filteredTasks = useMemo(
    () =>
      originFilter === ''
        ? tasks
        : tasks.filter((t) => (originFilter === '__manual' ? !t.origin || !t.origin.startsWith('source:') : t.origin === originFilter)),
    [tasks, originFilter],
  );
  const taskColumns = useMemo<DataTableColumn<TaskRow>[]>(
    () => [
      {
        id: 'name',
        header: 'Task',
        cell: (row) => <EntityLink route="tasks" id={row.name}>{row.name}</EntityLink>,
      },
      {
        id: 'runner',
        header: 'Runner',
        cell: (row) => <span className="text-sm text-muted-foreground">{row.runner}</span>,
      },
      {
        id: 'origin',
        header: 'Origin',
        cell: (row) => (
          <span className="text-sm text-muted-foreground">{row.origin ?? 'manual'}</span>
        ),
      },
      {
        id: 'state',
        header: 'State',
        cell: (row) => (
          <span className="flex flex-wrap items-center gap-1.5">
            {row.meta?.orphaned === true ? <Badge variant="destructive">orphaned</Badge> : null}
            {row.meta?.pinned === true ? <Badge variant="secondary">pinned</Badge> : null}
            {row.paused === true ? <Badge variant="secondary">paused</Badge> : null}
            {row.disabled === true ? <Badge variant="destructive">disabled</Badge> : null}
            {row.meta?.orphaned !== true && row.meta?.pinned !== true && row.paused !== true && row.disabled !== true ? (
              <Badge variant="success">active</Badge>
            ) : null}
          </span>
        ),
      },
    ],
    [],
  );

  if (authPhase === 'checking') {
    return <main className="flex min-h-screen items-center justify-center bg-background p-6 text-sm text-muted-foreground">checking session…</main>;
  }
  if (authPhase === 'anon') {
    return <LoginView error={loginError} busy={loginBusy} onSubmit={(login, password) => void signIn(login, password)} />;
  }

  const isAdmin = subject === null || subject.role === 'admin';
  const canOperate = subject === null || subject.role === 'admin' || subject.role === 'operator';
  const accessDenied = isAdminOnlyRoute(route) && !isAdmin;

  return (
    <NavContext.Provider value={{ appBase: config.appBase, go: (target: string) => navigate(target) }}>
    <AppShell
      config={config}
      route={route}
      onNavigate={(next) => navigate(next)}
      queue={queue}
      queueNote={queueNote}
      queueBusy={queueBusy}
      onQueueAction={(action) => void queueAction(action)}
      isAdmin={isAdmin}
      canOperate={canOperate}
      subject={subject}
      {...(subject?.kind === 'user' ? { onLogout: () => void signOut() } : {})}
    >
      {route === 'runs' ? (
        <RunsView
          columns={columns}
          runs={runs}
          totalRows={totalRows}
          page={page}
          pageSize={runsPageSize}
          onPageChange={setPage}
          onPageSizeChange={(next) => {
            setRunsPageSize(next);
            setPage(1);
          }}
          loading={runsLoading}
          error={runsError}
          statusFilter={statusFilter}
          onStatusFilter={(value) => {
            setStatusFilter(value);
            setPage(1);
          }}
          taskDraft={taskDraft}
          onTaskDraftChange={setTaskDraft}
          onApplyTaskFilter={applyTaskFilter}
          config={config}
          token={token}
        />
      ) : null}
      {route === 'schedules' && detailId === 'new' ? (
        <ScheduleNewView
          tasks={tasks}
          note={schedulesNote}
          busy={schedulesBusy}
          onCreate={(input) => void createSchedule(input)}
        />
      ) : null}
      {route === 'schedules' && detailId && detailId !== 'new' ? (
        <ScheduleDetailView
          scheduleId={detailId}
          schedules={schedules}
          loading={!schedulesLoaded}
          note={schedulesNote}
          busy={schedulesBusy}
          canMutate={canOperate}
          onAction={(id, action) => void scheduleAction(id, action)}
          onUpdate={(id, patch) => void updateSchedule(id, patch)}
          onDelete={(id) => void deleteSchedule(id)}
        />
      ) : null}
      {route === 'schedules' && (!detailId || detailId === 'new') ? (
        <SchedulesView schedules={schedules} schedulesError={schedulesError} canMutate={canOperate} />
      ) : null}
      {route === 'tasks' && detailId === 'new' ? (
        <TaskNewView note={tasksNote} busy={tasksBusy} onCreate={(def) => void createTask(def)} />
      ) : null}
      {route === 'tasks' && detailId && detailId !== 'new' ? (
        <TaskDetailView
          taskName={detailId}
          tasks={tasks}
          loading={tasksLoading}
          note={tasksNote}
          busy={tasksBusy}
          canMutate={canOperate}
          onRun={(name) => void runTaskNow(name)}
          onAction={(name, action) => void taskAction(name, action)}
          onDelete={(name) => void deleteTask(name)}
        />
      ) : null}
      {route === 'tasks' && (!detailId || detailId === 'new') ? (
        <TasksView
          tasksError={tasksError}
          originFilter={originFilter}
          onOriginFilter={setOriginFilter}
          originOptions={originOptions}
          columns={taskColumns}
          filteredTasks={filteredTasks}
          loading={tasksLoading}
          canMutate={canOperate}
        />
      ) : null}
      {route === 'sources' && detailId === 'new' ? (
        <SourceNewView note={sourceNote} busy={sourceBusy} onCreate={(input) => void createSource(input)} />
      ) : null}
      {route === 'sources' && detailId && detailId !== 'new' ? (
        <SourceDetailView
          sourceId={detailId}
          sources={sources}
          loading={!sourcesLoaded}
          sourceNote={sourceNote}
          sourceBusy={sourceBusy || !canOperate}
          refreshSource={(id) => void refreshSource(id)}
          purgeSource={(id) => void purgeSource(id)}
          sourceTasks={sourceTasks}
          sourceTaskAction={(id, taskId, action) => void sourceTaskAction(id, taskId, action)}
          issuedToken={issuedToken}
          tokenLabel={tokenLabel}
          onTokenLabelChange={setTokenLabel}
          issueToken={(id) => void issueToken(id)}
          sourceTokens={sourceTokens}
          revokeToken={(id, tokenId) => void revokeToken(id, tokenId)}
          policy={policy}
          secretNames={secretNames}
        />
      ) : null}
      {route === 'sources' && (!detailId || detailId === 'new') ? (
        <SourcesView
          sources={sources}
          sourcesError={sourcesError}
          sourceBusy={sourceBusy || !canOperate}
          canMutate={canOperate}
          refreshSource={(id) => void refreshSource(id)}
        />
      ) : null}
      {route === 'overview' ? (
        <OverviewView
          healthOk={healthOk}
          healthError={healthError}
          version={version}
          queue={queue}
          queueNote={queueNote}
          queueBusy={queueBusy}
          canOperate={canOperate}
          onQueueAction={(action) => void queueAction(action)}
          running={overviewRunning}
          runningCapped={overviewRunningCapped}
          queuedCount={overviewQueued}
          queuedCapped={overviewQueuedCapped}
          failed={overviewFailed}
          failedCapped={overviewFailedCapped}
          runsLoading={overviewLoading}
          runsError={overviewError}
          driftSources={driftSources}
          policyDrift={policy?.drift === true}
          sourcesError={sourcesError}
          outboundStats={outboundStats}
          outboundSubscriptions={outboundSubscriptions}
          outboundError={outboundStatsError}
        />
      ) : null}
      {route === 'webhooks' || onOutboundRoute ? (
        <div className="flex flex-col gap-3">
          {route === 'webhooks' ? <WebhookTabs active="incoming" /> : null}
          {onOutboundRoute ? <WebhookTabs active="outgoing" /> : null}
          {onOutboundRoute ? (
            <OutboundSubTabs
              active={route === 'outbound/deliveries' ? 'deliveries' : route === 'outbound/events' ? 'events' : 'subscriptions'}
            />
          ) : null}
      {route === 'outbound/subscriptions' && detailId === 'new' ? (
        <OutboundSubscriptionNewView
          eventTypes={outboundEventTypes}
          note={outboundNote}
          busy={outboundBusy}
          canMutate={canOperate}
          onCreate={(input) => void createOutboundSubscription(input)}
        />
      ) : null}
      {route === 'outbound/subscriptions' && detailId && detailId !== 'new' ? (
        <OutboundSubscriptionDetailView
          subscriptionId={detailId}
          subscriptions={outboundSubscriptions}
          eventTypes={outboundEventTypes}
          loading={outboundSubsLoading}
          note={outboundNote}
          busy={outboundBusy}
          canMutate={canOperate}
          onUpdate={(id, patch) => void updateOutboundSubscription(id, patch)}
          onDelete={(id) => void deleteOutboundSubscription(id)}
          onAction={(id, action) => void outboundSubscriptionAction(id, action)}
          onRotate={(id) => void rotateOutboundSubscription(id)}
        />
      ) : null}
      {route === 'outbound/subscriptions' && (!detailId || detailId === 'new') ? (
        <OutboundSubscriptionsView
          subscriptions={outboundSubscriptions}
          stats={outboundStats}
          loading={outboundSubsLoading}
          error={outboundSubsError}
          note={outboundNote}
          canMutate={canOperate}
          onRefresh={() => void loadOutboundSubs()}
        />
      ) : null}
      {route === 'outbound/deliveries' && detailId ? (
        <OutboundDeliveryDetailView
          deliveryId={detailId}
          delivery={outboundDelivery}
          loading={outboundDeliveryLoading}
          error={outboundDeliveryError}
          note={outboundNote}
          busy={outboundBusy}
          canMutate={canOperate}
          onResubmit={(id) => void resubmitOutboundDelivery(id)}
          onDiscard={(id) => void discardOutboundDelivery(id)}
          onRefresh={() => void loadOutboundDelivery()}
        />
      ) : null}
      {route === 'outbound/deliveries' && !detailId ? (
        <OutboundDeliveriesView
          deliveries={outboundDeliveries}
          subscriptions={outboundSubscriptions}
          loading={outboundDeliveriesLoading}
          error={outboundDeliveriesError}
          note={outboundNote}
          filter={outboundDeliveryFilter}
          onFilter={setOutboundDeliveryFilter}
          onRefresh={() => void loadOutboundDeliveries()}
        />
      ) : null}
      {route === 'outbound/events' ? (
        <OutboundEventsView
          events={outboundEvents}
          loading={outboundEventsLoading}
          error={outboundEventsError}
          note={outboundNote}
          filter={outboundEventFilter}
          onFilter={setOutboundEventFilter}
          onRefresh={() => void loadOutboundEvents()}
        />
      ) : null}
      {issuedOutboundSecret ? (
        <OutboundSecretDialog
          title={issuedOutboundSecret.title}
          plaintext={issuedOutboundSecret.plaintext}
          onClose={() => setIssuedOutboundSecret(null)}
        />
      ) : null}
      {route === 'webhooks' && (!detailId || detailId === 'new') ? (
        <WebhooksView
          webhooks={webhooks}
          loading={webhooksLoading}
          error={webhooksError}
          note={webhooksNote}
          canMutate={isAdmin}
          onRefresh={() => void loadWebhooks()}
        />
      ) : null}
      {route === 'webhooks' && detailId === 'new' ? (
        <WebhookNewView
          note={webhooksNote}
          busy={webhooksBusy}
          canMutate={isAdmin}
          onCreate={(input) => void createWebhook(input)}
        />
      ) : null}
      {route === 'webhooks' && detailId && detailId !== 'new' ? (
        <WebhookDetailView
          webhookId={detailId}
          webhooks={webhooks}
          loading={webhooksLoading}
          note={webhooksNote}
          busy={webhooksBusy}
          canMutate={isAdmin}
          deliveries={deliveries}
          deliveriesLoading={deliveriesLoading}
          deliveriesError={deliveriesError}
          deliveryFilter={deliveryFilter}
          deliveriesHasMore={deliveriesHasMore}
          onDeliveryFilter={setDeliveryFilter}
          onRefreshDeliveries={() => void loadDeliveries()}
          onUpdate={(id, patch) => void updateWebhook(id, patch)}
          onDelete={(id) => void deleteWebhook(id)}
          onAction={(id, action) => void webhookAction(id, action)}
          onRotate={(id, secret) => void rotateWebhookSecret(id, secret)}
        />
      ) : null}
        </div>
      ) : null}
      {route === 'tokens' && isAdmin && detailId === 'new' ? (
        <TokenNewView
          issued={issuedTriggerToken}
          note={tokensNote}
          busy={tokensBusy}
          onCreate={(input) => void createTriggerToken(input)}
          onCloseIssued={() => setIssuedTriggerToken(null)}
        />
      ) : null}
      {route === 'tokens' && isAdmin && (!detailId || detailId === 'new') ? (
        <TokensView
          tokens={triggerTokens}
          loading={tokensLoading}
          error={tokensError}
          note={tokensNote}
          busy={tokensBusy}
          onRevoke={(id) => void revokeTriggerToken(id)}
        />
      ) : null}
      {accessDenied ? (
        <PlaceholderView title="Access denied" description="This screen requires the admin role." />
      ) : null}
      {route === 'access/users' && isAdmin && detailId === 'new' ? (
        <UserNewView
          note={usersNote}
          busy={usersBusy}
          onCreate={(input) => void createUser(input)}
        />
      ) : null}
      {route === 'access/users' && isAdmin && detailId && detailId !== 'new' ? (
        <UserDetailView
          userId={detailId}
          users={users}
          loading={usersLoading}
          note={usersNote}
          busy={usersBusy}
          onSetRole={(id, role) => void setUserRole(id, role)}
          onSetDisabled={(id, disabled) => void setUserDisabled(id, disabled)}
          onSetPassword={(id, password) => void setUserPassword(id, password)}
          onRevokeSessions={(id) => void revokeUserSessions(id)}
        />
      ) : null}
      {route === 'access/users' && isAdmin && (!detailId || detailId === 'new') ? (
        <UsersView
          users={users}
          loading={usersLoading}
          error={usersError}
          note={usersNote}
          busy={usersBusy}
          onSetDisabled={(id, disabled) => void setUserDisabled(id, disabled)}
          onRevokeSessions={(id) => void revokeUserSessions(id)}
        />
      ) : null}
      {route === 'access/keys' && isAdmin && detailId === 'new' ? (
        <KeyNewView
          issued={issuedKey}
          note={keysNote}
          busy={keysBusy}
          onIssue={(input) => void issueKey(input)}
          onCloseIssued={() => setIssuedKey(null)}
        />
      ) : null}
      {route === 'access/keys' && isAdmin && (!detailId || detailId === 'new') ? (
        <KeysView
          keys={keys}
          loading={keysLoading}
          error={keysError}
          note={keysNote}
          busy={keysBusy}
          filter={keyFilter}
          onFilter={(next) => setKeyFilter(next)}
          onRevoke={(id) => void revokeKey(id)}
        />
      ) : null}
      {route === 'access/audit' && isAdmin && !detailId ? (
        <AuditView
          events={auditEvents}
          loading={auditLoading}
          error={auditError}
          filter={auditFilter}
          onFilter={(next) => setAuditFilter(next)}
        />
      ) : null}
    </AppShell>
    </NavContext.Provider>
  );
}

export default AdminApp;
