import type { RunRecord, RunStatus, TaskRecord } from '@schedjs/core';

/** Admin API error surfaced as an MCP tool error (message only, no stack). */
export class AdminApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AdminApiError';
  }
}

export interface RunListFilter {
  task?: string;
  status?: RunStatus;
  limit?: number;
  offset?: number;
  /** Start of the `startedAt` window, ISO-8601 (inclusive). */
  since?: string;
  /** End of the `startedAt` window, ISO-8601 (inclusive). */
  until?: string;
  /** Exact runner match ('docker', 'http', …). */
  runner?: string;
}

export interface OutboundEventListFilter {
  type?: string;
  taskName?: string;
  scheduleId?: string;
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
}

export interface OutboundDeliveryListFilter {
  subscriptionId?: string;
  status?: string;
  eventId?: string;
  eventType?: string;
  limit?: number;
  cursor?: string;
}

/** Wire shape of `GET /queue` (R2): `pausedAt` is an ISO string, null when active. */
export interface QueueState {
  paused: boolean;
  pausedAt: string | null;
  startPaused: boolean;
}

/**
 * Minimal client for sched's admin REST API (see @schedjs/core admin-api.ts).
 * The MCP server is a thin projection of this API — the daemon stays the
 * single owner of state; this client never opens storage itself.
 */
export class AdminApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey?: string,
  ) {}

  private async req<T>(method: string, path: string, reqBody?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;
    const res = await fetch(this.baseUrl + path, {
      method,
      headers,
      ...(reqBody !== undefined ? { body: JSON.stringify(reqBody) } : {}),
    });
    if (res.status === 204) return undefined as T;
    const body = (await res.json().catch(() => null)) as { error?: string; conflicts?: string[] } | null;
    if (!res.ok) {
      const base = body?.error ?? `admin api responded ${res.status}`;
      const conflicts = Array.isArray(body?.conflicts) && body.conflicts.length > 0 ? `: ${body.conflicts.join(', ')}` : '';
      throw new AdminApiError(res.status, `${base}${conflicts}`);
    }
    return body as T;
  }

  async listTasks(): Promise<TaskRecord[]> {
    const body = await this.req<{ tasks: TaskRecord[] }>('GET', '/tasks');
    return body.tasks;
  }

  async getTask(name: string): Promise<TaskRecord> {
    return this.req<TaskRecord>('GET', `/tasks/${encodeURIComponent(name)}`);
  }

  async listSchedules(): Promise<Array<Record<string, unknown>>> {
    const body = await this.req<{ schedules: Array<Record<string, unknown>> }>('GET', '/schedules');
    return body.schedules;
  }

  async getSchedule(scheduleId: string): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>('GET', `/schedules/${encodeURIComponent(scheduleId)}`);
  }

  /** Create/upsert a schedule (by dedupKey) — the admin API's POST /schedules body verbatim. */
  async createSchedule(body: { taskName: string; schedule: Record<string, unknown>; tz?: string }): Promise<Record<string, unknown>> {
    const res = await this.req<{ schedule: Record<string, unknown> }>('POST', '/schedules', body);
    return res.schedule;
  }

  /** Partial merge over { schedule?, tz? } — absent fields keep their current value. */
  async updateSchedule(scheduleId: string, patch: { schedule?: Record<string, unknown>; tz?: string }): Promise<Record<string, unknown>> {
    const res = await this.req<{ schedule: Record<string, unknown> }>('PATCH', `/schedules/${encodeURIComponent(scheduleId)}`, patch);
    return res.schedule;
  }

  async pauseSchedule(scheduleId: string): Promise<void> {
    await this.req('POST', `/schedules/${encodeURIComponent(scheduleId)}/pause`);
  }

  async resumeSchedule(scheduleId: string): Promise<void> {
    await this.req('POST', `/schedules/${encodeURIComponent(scheduleId)}/resume`);
  }

  async deleteSchedule(scheduleId: string): Promise<void> {
    await this.req('DELETE', `/schedules/${encodeURIComponent(scheduleId)}`);
  }

  async deleteTask(name: string): Promise<void> {
    await this.req('DELETE', `/tasks/${encodeURIComponent(name)}`);
  }

  async cancelRun(runId: string): Promise<RunRecord> {
    const body = await this.req<{ run: RunRecord }>('POST', `/runs/${encodeURIComponent(runId)}/cancel`);
    return body.run;
  }

  async retryRun(runId: string, triggeredBy?: string): Promise<RunRecord> {
    const body = await this.req<{ run: RunRecord }>('POST', `/runs/${encodeURIComponent(runId)}/retry`, {
      ...(triggeredBy !== undefined ? { triggeredBy } : {}),
    });
    return body.run;
  }

  async listRuns(filter: RunListFilter = {}): Promise<RunRecord[]> {
    const params = new URLSearchParams();
    if (filter.task !== undefined) params.set('task', filter.task);
    if (filter.status !== undefined) params.set('status', filter.status);
    if (filter.limit !== undefined) params.set('limit', String(filter.limit));
    if (filter.offset !== undefined) params.set('offset', String(filter.offset));
    if (filter.since !== undefined) params.set('since', filter.since);
    if (filter.until !== undefined) params.set('until', filter.until);
    if (filter.runner !== undefined) params.set('runner', filter.runner);
    const qs = params.toString();
    const body = await this.req<{ runs: RunRecord[] }>('GET', `/runs${qs ? `?${qs}` : ''}`);
    return body.runs;
  }

  async getQueue(): Promise<QueueState> {
    return this.req<QueueState>('GET', '/queue');
  }

  /** Bring the queue to a paused/resumed state (R2, idempotent) — returns the effective state. */
  async setQueuePaused(action: 'pause' | 'resume'): Promise<{ ok: true; paused: boolean; pausedAt: string | null }> {
    return this.req<{ ok: true; paused: boolean; pausedAt: string | null }>('POST', `/queue/${action}`);
  }

  async getRun(runId: string): Promise<RunRecord> {
    return this.req<RunRecord>('GET', `/runs/${encodeURIComponent(runId)}`);
  }

  async triggerTask(name: string, data?: unknown): Promise<RunRecord> {
    const body = await this.req<{ run: RunRecord }>('POST', `/tasks/${encodeURIComponent(name)}/run`, {
      ...(data !== undefined ? { data } : {}),
    });
    return body.run;
  }

  async pauseTask(name: string): Promise<void> {
    await this.req('POST', `/tasks/${encodeURIComponent(name)}/pause`);
  }

  async resumeTask(name: string): Promise<void> {
    await this.req('POST', `/tasks/${encodeURIComponent(name)}/resume`);
  }

  async deleteRun(runId: string): Promise<void> {
    await this.req('DELETE', `/runs/${encodeURIComponent(runId)}`);
  }

  async listWebhooks(filter: { limit?: number; offset?: number } = {}): Promise<Array<Record<string, unknown>>> {
    const params = new URLSearchParams();
    if (filter.limit !== undefined) params.set('limit', String(filter.limit));
    if (filter.offset !== undefined) params.set('offset', String(filter.offset));
    const qs = params.toString();
    const body = await this.req<{ webhooks: Array<Record<string, unknown>> }>('GET', `/webhooks${qs ? `?${qs}` : ''}`);
    return body.webhooks;
  }

  async getWebhook(webhookId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ webhook: Record<string, unknown> }>('GET', `/webhooks/${encodeURIComponent(webhookId)}`);
    return body.webhook;
  }

  async createWebhook(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const body = await this.req<{ webhook: Record<string, unknown> }>('POST', '/webhooks', payload);
    return body.webhook;
  }

  async updateWebhook(webhookId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    const body = await this.req<{ webhook: Record<string, unknown> }>('PATCH', `/webhooks/${encodeURIComponent(webhookId)}`, patch);
    return body.webhook;
  }

  async deleteWebhook(webhookId: string): Promise<void> {
    await this.req('DELETE', `/webhooks/${encodeURIComponent(webhookId)}`);
  }

  async listTokens(filter: { limit?: number; offset?: number } = {}): Promise<Array<Record<string, unknown>>> {
    const params = new URLSearchParams();
    if (filter.limit !== undefined) params.set('limit', String(filter.limit));
    if (filter.offset !== undefined) params.set('offset', String(filter.offset));
    const qs = params.toString();
    const body = await this.req<{ tokens: Array<Record<string, unknown>> }>('GET', `/tokens${qs ? `?${qs}` : ''}`);
    return body.tokens;
  }

  async createToken(payload: { taskName: string; label: string; expiresAt?: string | null }): Promise<{ token: Record<string, unknown>; plaintext: string }> {
    return this.req<{ token: Record<string, unknown>; plaintext: string }>('POST', '/tokens', payload);
  }

  async revokeToken(tokenId: string): Promise<void> {
    await this.req('POST', `/tokens/${encodeURIComponent(tokenId)}/revoke`);
  }

  async listDeliveries(
    filter: { webhookId?: string; status?: string; limit?: number; offset?: number } = {},
  ): Promise<Array<Record<string, unknown>>> {
    const params = new URLSearchParams();
    if (filter.webhookId !== undefined) params.set('webhookId', filter.webhookId);
    if (filter.status !== undefined) params.set('status', filter.status);
    if (filter.limit !== undefined) params.set('limit', String(filter.limit));
    if (filter.offset !== undefined) params.set('offset', String(filter.offset));
    const qs = params.toString();
    const body = await this.req<{ deliveries: Array<Record<string, unknown>> }>('GET', `/deliveries${qs ? `?${qs}` : ''}`);
    return body.deliveries;
  }

  // --- sources / secrets / policy (task:5792) ---

  async listSources(): Promise<Array<Record<string, unknown>>> {
    const body = await this.req<{ sources: Array<Record<string, unknown>> }>('GET', '/sources');
    return body.sources;
  }

  async getSource(sourceId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ source: Record<string, unknown> }>('GET', `/sources/${encodeURIComponent(sourceId)}`);
    return body.source;
  }

  async createSource(payload: { id: string; type: string; data?: Record<string, unknown>; ceiling?: Record<string, unknown> }): Promise<Record<string, unknown>> {
    const body = await this.req<{ source: Record<string, unknown> }>('POST', '/sources', payload);
    return body.source;
  }

  async updateSource(sourceId: string, patch: { data?: Record<string, unknown>; ceiling?: Record<string, unknown> | null; type?: string }): Promise<Record<string, unknown>> {
    const body = await this.req<{ source: Record<string, unknown> }>('PATCH', `/sources/${encodeURIComponent(sourceId)}`, patch);
    return body.source;
  }

  async deleteSource(sourceId: string, purgeTasks = false): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>(
      'DELETE',
      `/sources/${encodeURIComponent(sourceId)}${purgeTasks ? '?purgeTasks=true' : ''}`,
    );
  }

  async refreshSource(sourceId: string): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>('POST', `/sources/${encodeURIComponent(sourceId)}/refresh`);
  }

  async listSourceTasks(sourceId: string): Promise<Array<Record<string, unknown>>> {
    const body = await this.req<{ tasks: Array<Record<string, unknown>> }>(
      'GET',
      `/sources/${encodeURIComponent(sourceId)}/tasks`,
    );
    return body.tasks;
  }

  async acceptSourceDrift(sourceId: string, taskId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ task: Record<string, unknown> }>(
      'POST',
      `/sources/${encodeURIComponent(sourceId)}/tasks/${encodeURIComponent(taskId)}/accept`,
    );
    return body.task;
  }

  async rejectSourceDrift(sourceId: string, taskId: string): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>(
      'POST',
      `/sources/${encodeURIComponent(sourceId)}/tasks/${encodeURIComponent(taskId)}/reject`,
    );
  }

  async pinSourceTask(sourceId: string, taskId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ task: Record<string, unknown> }>(
      'POST',
      `/sources/${encodeURIComponent(sourceId)}/tasks/${encodeURIComponent(taskId)}/pin`,
    );
    return body.task;
  }

  async unpinSourceTask(sourceId: string, taskId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ task: Record<string, unknown> }>(
      'DELETE',
      `/sources/${encodeURIComponent(sourceId)}/tasks/${encodeURIComponent(taskId)}/pin`,
    );
    return body.task;
  }

  async listSecrets(): Promise<Array<Record<string, unknown>>> {
    const body = await this.req<{ secrets: Array<Record<string, unknown>> }>('GET', '/secrets');
    return body.secrets;
  }

  async setSecret(name: string, value: string): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>('PUT', `/secrets/${encodeURIComponent(name)}`, { value });
  }

  async getPolicy(): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>('GET', '/policy');
  }

  async setPolicy(global: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>('PUT', '/policy', { global });
  }

  // --- outbound webhooks (task:6082, canon C14) ---

  async listOutboundSubscriptions(): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>('GET', '/outbound/subscriptions');
  }

  async getOutboundSubscription(subscriptionId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ subscription: Record<string, unknown> }>(
      'GET',
      `/outbound/subscriptions/${encodeURIComponent(subscriptionId)}`,
    );
    return body.subscription;
  }

  /** Returns `{subscription, secret}` — plaintext secret is shown once. */
  async createOutboundSubscription(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>('POST', '/outbound/subscriptions', payload);
  }

  async updateOutboundSubscription(subscriptionId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    const body = await this.req<{ subscription: Record<string, unknown> }>(
      'PATCH',
      `/outbound/subscriptions/${encodeURIComponent(subscriptionId)}`,
      patch,
    );
    return body.subscription;
  }

  async deleteOutboundSubscription(subscriptionId: string): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>(
      'DELETE',
      `/outbound/subscriptions/${encodeURIComponent(subscriptionId)}`,
    );
  }

  /** pause|resume|disable|enable → `{subscription}`; rotate → `{id, secret, previousSecretExpiresAt}`. */
  async outboundSubscriptionAction(subscriptionId: string, action: string): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>(
      'POST',
      `/outbound/subscriptions/${encodeURIComponent(subscriptionId)}/${encodeURIComponent(action)}`,
    );
  }

  async listOutboundEventTypes(): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>('GET', '/outbound/event-types');
  }

  /** Returns `{events, nextCursor}` verbatim (keyset pagination). */
  async listOutboundEvents(filter: OutboundEventListFilter = {}): Promise<Record<string, unknown>> {
    const params = new URLSearchParams();
    for (const key of ['type', 'taskName', 'scheduleId', 'since', 'until', 'cursor'] as const) {
      if (filter[key] !== undefined) params.set(key, filter[key]);
    }
    if (filter.limit !== undefined) params.set('limit', String(filter.limit));
    const qs = params.toString();
    return this.req<Record<string, unknown>>('GET', `/outbound/events${qs ? `?${qs}` : ''}`);
  }

  async getOutboundEvent(eventId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ event: Record<string, unknown> }>(
      'GET',
      `/outbound/events/${encodeURIComponent(eventId)}`,
    );
    return body.event;
  }

  /** Returns `{deliveries, nextCursor}` verbatim (keyset pagination). */
  async listOutboundDeliveries(filter: OutboundDeliveryListFilter = {}): Promise<Record<string, unknown>> {
    const params = new URLSearchParams();
    for (const key of ['subscriptionId', 'status', 'eventId', 'eventType', 'cursor'] as const) {
      if (filter[key] !== undefined) params.set(key, filter[key]);
    }
    if (filter.limit !== undefined) params.set('limit', String(filter.limit));
    const qs = params.toString();
    return this.req<Record<string, unknown>>('GET', `/outbound/deliveries${qs ? `?${qs}` : ''}`);
  }

  async getOutboundDelivery(deliveryId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ delivery: Record<string, unknown> }>(
      'GET',
      `/outbound/deliveries/${encodeURIComponent(deliveryId)}`,
    );
    return body.delivery;
  }

  async getOutboundStats(): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>('GET', '/outbound/stats');
  }

  async resubmitOutboundDelivery(deliveryId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ delivery: Record<string, unknown> }>(
      'POST',
      `/outbound/deliveries/${encodeURIComponent(deliveryId)}/resubmit`,
    );
    return body.delivery;
  }

  async discardOutboundDelivery(deliveryId: string): Promise<Record<string, unknown>> {
    const body = await this.req<{ delivery: Record<string, unknown> }>(
      'POST',
      `/outbound/deliveries/${encodeURIComponent(deliveryId)}/discard`,
    );
    return body.delivery;
  }
}
