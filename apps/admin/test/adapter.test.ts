import { describe, expect, it, vi } from 'vitest';
import { AdminApiError, createAdminClient, listRunsPage } from '../src/adapter.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function clientWith(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  });
  const client = createAdminClient({
    base: '/api',
    token: 'secret-token',
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  return { client, calls };
}

describe('admin adapter', () => {
  it('listRuns builds filters + offset/limit query and returns rows', async () => {
    const { client, calls } = clientWith(() => jsonResponse({ runs: [{ id: 'r1' }] }));
    const since = new Date('2026-01-02T03:04:05.000Z');
    const rows = await client.listRuns({
      task: 'nightly backup',
      status: 'failed',
      since,
      until: '2026-01-03T00:00:00.000Z',
      runner: 'docker',
      limit: 25,
      offset: 50,
    });
    expect(rows).toEqual([{ id: 'r1' }]);
    const url = new URL(calls[0]!.url, 'http://localhost');
    expect(url.pathname).toBe('/api/runs');
    expect(url.searchParams.get('task')).toBe('nightly backup');
    expect(url.searchParams.get('status')).toBe('failed');
    expect(url.searchParams.get('since')).toBe('2026-01-02T03:04:05.000Z');
    expect(url.searchParams.get('until')).toBe('2026-01-03T00:00:00.000Z');
    expect(url.searchParams.get('runner')).toBe('docker');
    expect(url.searchParams.get('limit')).toBe('25');
    expect(url.searchParams.get('offset')).toBe('50');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer secret-token');
  });

  it('listRuns omits unset filters and detects the next page cursor (offset)', async () => {
    const { client, calls } = clientWith(() => jsonResponse({ runs: [{ id: 'a' }, { id: 'b' }, { id: 'probe' }] }));
    const page = await listRunsPage(client, { limit: 2, offset: 0 }, {});
    expect(page.rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(page.nextOffset).toBe(2);
    const url = new URL(calls[0]!.url, 'http://localhost');
    expect([...url.searchParams.keys()].sort()).toEqual(['limit', 'offset']);

    const last = createAdminClient({
      base: '/api',
      fetchImpl: (async () => jsonResponse({ runs: [{ id: 'a' }] })) as unknown as typeof fetch,
    });
    expect((await listRunsPage(last, { limit: 2, offset: 4 }, {})).nextOffset).toBeNull();
  });

  it('listRunsPage carries the server total and derives nextOffset from it', async () => {
    const { client } = clientWith(() => jsonResponse({ runs: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], total: 31 }));
    const page = await listRunsPage(client, { limit: 2, offset: 20 }, {});
    expect(page.rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(page.total).toBe(31);
    // 20 + 2 < 31 → next offset
    expect(page.nextOffset).toBe(22);
    const tail = createAdminClient({
      base: '/api',
      fetchImpl: (async () => jsonResponse({ runs: [{ id: 'z' }], total: 31 })) as unknown as typeof fetch,
    });
    expect((await listRunsPage(tail, { limit: 2, offset: 30 }, {})).nextOffset).toBeNull();
  });

  it('maps 401 to a clear error without leaking the token value', async () => {
    const { client } = clientWith(() => jsonResponse({ error: 'unauthorized' }, 401));
    await expect(client.listRuns()).rejects.toMatchObject({ name: 'AdminApiError', status: 401 });
    try {
      await client.listRuns();
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AdminApiError);
      expect(String(err)).not.toContain('secret-token');
      expect((err as Error).message).toContain('unauthorized');
    }
  });

  it('surfaces the server error message on non-2xx responses', async () => {
    const { client } = clientWith(() => jsonResponse({ error: 'invalid status boom' }, 400));
    await expect(client.listRuns({ status: 'failed' })).rejects.toThrow('invalid status boom');
  });

  it('getRun requests the log tail via logFromOffset', async () => {
    const { client, calls } = clientWith(() =>
      jsonResponse({ id: 'r1', status: 'running', logChunk: 'tail\n', logTotalLength: 12 }),
    );
    const run = await client.getRun('r1', { logFromOffset: 8 });
    const url = new URL(calls[0]!.url, 'http://localhost');
    expect(url.pathname).toBe('/api/runs/r1');
    expect(url.searchParams.get('logFromOffset')).toBe('8');
    expect(run.logChunk).toBe('tail\n');
  });

  it('getQueue and pause/resume call the queue routes', async () => {
    const { client, calls } = clientWith((url) =>
      jsonResponse(
        url.endsWith('/queue')
          ? { paused: false, pausedAt: null, startPaused: false }
          : { ok: true, paused: url.endsWith('/pause'), pausedAt: null },
      ),
    );
    expect((await client.getQueue()).paused).toBe(false);
    expect((await client.pauseQueue()).paused).toBe(true);
    expect((await client.resumeQueue()).paused).toBe(false);
    expect(calls.map((c) => `${c.init.method} ${new URL(c.url, 'http://localhost').pathname}`)).toEqual([
      'GET /api/queue',
      'POST /api/queue/pause',
      'POST /api/queue/resume',
    ]);
  });

  it('listSchedules returns rows with lastRunStatus', async () => {
    const { client } = clientWith(() =>
      jsonResponse({ schedules: [{ id: 's1', taskName: 't', schedule: { kind: 'cron', cron: '*/5 * * * *' }, tz: 'UTC', lastRunStatus: 'failed' }] }),
    );
    const rows = await client.listSchedules({ limit: 50, offset: 0 });
    expect(rows[0]!.lastRunStatus).toBe('failed');
  });

  it('auth methods: getMe, login (cookie body), logout — all with credentials include', async () => {
    const routes: Array<{ method: string; url: string; body?: unknown; credentials?: RequestCredentials }> = [];
    const { client } = clientWith(async (url, init) => {
      const parsed = new URL(url, 'http://localhost');
      routes.push({
        method: init.method ?? 'GET',
        url: parsed.pathname,
        ...(init.body !== undefined ? { body: JSON.parse(String(init.body)) } : {}),
        ...(init.credentials !== undefined ? { credentials: init.credentials } : {}),
      });
      if (parsed.pathname === '/api/me') return jsonResponse({ subject: { kind: 'user', role: 'operator', login: 'alice' } });
      if (parsed.pathname === '/api/auth/login') return jsonResponse({ user: { id: 'u1', login: 'alice' } });
      if (parsed.pathname === '/api/auth/logout') return new Response(null, { status: 204 });
      return jsonResponse({ error: 'not found' }, 404);
    });

    expect(await client.getMe()).toEqual({ kind: 'user', role: 'operator', login: 'alice' });
    await client.login('alice', 'pw-1234567890');
    await client.logout();
    expect(routes).toEqual([
      { method: 'GET', url: '/api/me', credentials: 'include' },
      { method: 'POST', url: '/api/auth/login', body: { login: 'alice', password: 'pw-1234567890' }, credentials: 'include' },
      { method: 'POST', url: '/api/auth/logout', credentials: 'include' },
    ]);
  });

  it('encodes run ids in paths', async () => {
    const { client, calls } = clientWith(() => jsonResponse({ id: 'a/b' }));
    await client.getRun('a/b');
    expect(new URL(calls[0]!.url, 'http://localhost').pathname).toBe('/api/runs/a%2Fb');
  });

  it('webhooks/deliveries/tokens methods hit the right routes and bodies (tasks 5861, 5862)', async () => {
    const routes: Array<{ method: string; url: string; body?: unknown }> = [];
    const { client } = clientWith(async (url, init) => {
      const parsed = new URL(url, 'http://localhost');
      routes.push({
        method: init.method ?? 'GET',
        url: parsed.pathname + parsed.search,
        ...(init.body !== undefined ? { body: JSON.parse(String(init.body)) } : {}),
      });
      if (parsed.pathname === '/api/webhooks' && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ webhooks: [{ id: 'w1', taskName: 'nightly', provider: 'generic', paused: false, disabled: false }] });
      }
      if (parsed.pathname === '/api/webhooks' && init.method === 'POST') {
        return jsonResponse({ webhook: { id: 'w2', taskName: 'fresh', provider: 'github', paused: false, disabled: false } }, 201);
      }
      if (parsed.pathname === '/api/webhooks/w1' && init.method === 'PATCH') {
        return jsonResponse({ webhook: { id: 'w1', taskName: 'patched', provider: 'generic', paused: false, disabled: false } });
      }
      if (parsed.pathname === '/api/webhooks/w1' && init.method === 'DELETE') return new Response(null, { status: 204 });
      if (parsed.pathname === '/api/webhooks/w1/rotate' && init.method === 'POST') {
        return jsonResponse({ webhook: { id: 'w1', hasSecret: true } });
      }
      if (/^\/api\/webhooks\/w1\/(pause|resume|disable|enable)$/.test(parsed.pathname) && init.method === 'POST') {
        return jsonResponse({ ok: true, webhook: { id: 'w1' } });
      }
      if (parsed.pathname === '/api/deliveries') {
        return jsonResponse({ deliveries: [{ id: 'd1', webhookId: 'w1', deliveryId: 'dl1', status: 'failed' }] });
      }
      if (parsed.pathname === '/api/tokens' && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ tokens: [{ id: 't1', taskName: 'nightly', label: 'ci' }] });
      }
      if (parsed.pathname === '/api/tokens' && init.method === 'POST') {
        return jsonResponse(
          { token: { id: 't2', taskName: 'nightly', label: 'ci', createdAt: '2026-02-01T00:00:00.000Z' }, plaintext: 'sched_SECRET' },
          201,
        );
      }
      if (parsed.pathname === '/api/tokens/t1/revoke' && init.method === 'POST') {
        return jsonResponse({ ok: true, id: 't1', revokedAt: '2026-02-02T00:00:00.000Z' });
      }
      return jsonResponse({ error: 'not found' }, 404);
    });

    expect(await client.listWebhooks()).toEqual([
      { id: 'w1', taskName: 'nightly', provider: 'generic', paused: false, disabled: false },
    ]);
    expect((await client.createWebhook({ taskName: 'fresh', provider: 'github', secret: 's3cr3t' })).id).toBe('w2');
    expect((await client.updateWebhook('w1', { taskName: 'patched' })).taskName).toBe('patched');
    await client.deleteWebhook('w1');
    await client.pauseWebhook('w1');
    await client.resumeWebhook('w1');
    await client.disableWebhook('w1');
    await client.enableWebhook('w1');
    expect((await client.rotateWebhookSecret('w1', 'new-secret')).id).toBe('w1');
    expect(await client.listDeliveries({ webhookId: 'w1', status: 'failed', limit: 10, offset: 20 })).toHaveLength(1);
    expect(await client.listTriggerTokens()).toEqual([{ id: 't1', taskName: 'nightly', label: 'ci' }]);
    const issued = await client.createTriggerToken({ taskName: 'nightly', label: 'ci', expiresAt: '2026-03-01T00:00:00.000Z' });
    expect(issued.plaintext).toBe('sched_SECRET');
    expect(issued.token.id).toBe('t2');
    await client.revokeTriggerToken('t1');

    expect(routes).toEqual([
      { method: 'GET', url: '/api/webhooks' },
      { method: 'POST', url: '/api/webhooks', body: { taskName: 'fresh', provider: 'github', secret: 's3cr3t' } },
      { method: 'PATCH', url: '/api/webhooks/w1', body: { taskName: 'patched' } },
      { method: 'DELETE', url: '/api/webhooks/w1' },
      { method: 'POST', url: '/api/webhooks/w1/pause' },
      { method: 'POST', url: '/api/webhooks/w1/resume' },
      { method: 'POST', url: '/api/webhooks/w1/disable' },
      { method: 'POST', url: '/api/webhooks/w1/enable' },
      { method: 'POST', url: '/api/webhooks/w1/rotate', body: { secret: 'new-secret' } },
      { method: 'GET', url: '/api/deliveries?webhookId=w1&status=failed&limit=10&offset=20' },
      { method: 'GET', url: '/api/tokens' },
      { method: 'POST', url: '/api/tokens', body: { taskName: 'nightly', label: 'ci', expiresAt: '2026-03-01T00:00:00.000Z' } },
      { method: 'POST', url: '/api/tokens/t1/revoke' },
    ]);
  });

  it('sources/secrets/policy methods hit the right routes and methods (task:5793)', async () => {
    const routes: Array<{ method: string; url: string; body?: unknown }> = [];
    const { client } = clientWith(async (url, init) => {
      const parsed = new URL(url, 'http://localhost');
      routes.push({
        method: init.method ?? 'GET',
        url: parsed.pathname + parsed.search,
        ...(init.body !== undefined ? { body: JSON.parse(String(init.body)) } : {}),
      });
      if (parsed.pathname === '/api/tasks') return jsonResponse({ tasks: [{ name: 't1', runner: 'http', origin: 'source:src1' }] });
      if (parsed.pathname === '/api/sources' && (init.method ?? 'GET') === 'GET') return jsonResponse({ sources: [{ id: 'src1', type: 'http', state: 'ok' }] });
      if (parsed.pathname === '/api/sources/src1/refresh') return jsonResponse({ outcome: 'applied' });
      if (parsed.pathname === '/api/sources/src1/tasks') return jsonResponse({ tasks: [{ name: 'src1:t1', drifted: true }] });
      if (parsed.pathname.startsWith('/api/sources/src1/tasks/t1/')) return jsonResponse({ task: { name: 'src1:t1' }, ok: true });
      if (parsed.pathname === '/api/sources/src1/purge') return jsonResponse({ purged: ['src1:t1'] });
      if (parsed.pathname === '/api/sources/src1/tokens' && (init.method ?? 'GET') === 'GET') return jsonResponse({ tokens: [{ id: 'tok1', label: 'ci' }] });
      if (parsed.pathname === '/api/sources/src1/tokens' && init.method === 'POST') return jsonResponse({ token: 'PLAINTEXT', id: 'tok2', label: 'ci' });
      if (parsed.pathname === '/api/sources/src1/tokens' && init.method === 'DELETE') return new Response(null, { status: 204 });
      if (parsed.pathname === '/api/secrets') return jsonResponse({ secrets: [{ name: 'api-key' }] });
      if (parsed.pathname === '/api/policy') return jsonResponse({ global: { runners: {} }, drift: false });
      return jsonResponse({ error: 'not found' }, 404);
    });

    expect(await client.listTasks()).toEqual([{ name: 't1', runner: 'http', origin: 'source:src1' }]);
    expect((await client.listSources())[0]!.state).toBe('ok');
    expect(await client.refreshSource('src1')).toMatchObject({ outcome: 'applied' });
    expect(await client.listSourceTasks('src1')).toEqual([{ name: 'src1:t1', drifted: true }]);
    await client.acceptSourceTask('src1', 't1');
    await client.rejectSourceTask('src1', 't1');
    await client.pinSourceTask('src1', 't1');
    await client.unpinSourceTask('src1', 't1');
    await client.purgeSourceTasks('src1');
    expect(await client.listSourceTokens('src1')).toEqual([{ id: 'tok1', label: 'ci' }]);
    expect(await client.issueSourceToken('src1', 'ci')).toEqual({ id: 'tok2', token: 'PLAINTEXT', label: 'ci' });
    await client.revokeSourceToken('src1', 'tok1');
    expect(await client.listSecrets()).toEqual([{ name: 'api-key' }]);
    expect(await client.getPolicy()).toEqual({ global: { runners: {} }, drift: false });

    expect(routes).toEqual(
      expect.arrayContaining([
        { method: 'POST', url: '/api/sources/src1/refresh' },
        { method: 'POST', url: '/api/sources/src1/tasks/t1/accept' },
        { method: 'POST', url: '/api/sources/src1/tasks/t1/reject' },
        { method: 'POST', url: '/api/sources/src1/tasks/t1/pin' },
        { method: 'DELETE', url: '/api/sources/src1/tasks/t1/pin' },
        { method: 'DELETE', url: '/api/sources/src1/purge' },
        { method: 'POST', url: '/api/sources/src1/tokens', body: { label: 'ci' } },
        { method: 'DELETE', url: '/api/sources/src1/tokens?tokenId=tok1' },
        { method: 'GET', url: '/api/secrets' },
        { method: 'GET', url: '/api/policy' },
      ]),
    );
  });
});

describe('admin adapter — outbound webhooks (task:6083, canon C15)', () => {
  it('maps the outbound surface: subscriptions, actions, rotate, events, deliveries, stats', async () => {
    const routes: Array<{ method: string; url: string; body?: unknown }> = [];
    const { client } = clientWith((url, init) => {
      const parsed = new URL(url, 'http://localhost');
      const method = init.method ?? 'GET';
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      routes.push({ method, url: parsed.pathname + parsed.search, ...(body !== undefined ? { body } : {}) });
      if (parsed.pathname === '/api/outbound/subscriptions' && method === 'GET') return jsonResponse({ subscriptions: [{ id: 'sub_1' }] });
      if (parsed.pathname === '/api/outbound/subscriptions' && method === 'POST') {
        return jsonResponse({ subscription: { id: 'sub_new' }, secret: 'whsec_NEW' }, 201);
      }
      if (parsed.pathname === '/api/outbound/subscriptions/sub_1' && method === 'PATCH') {
        return jsonResponse({ subscription: { id: 'sub_1', timeoutMs: 5000 } });
      }
      if (parsed.pathname === '/api/outbound/subscriptions/sub_1' && method === 'DELETE') {
        return jsonResponse({ deleted: true, cancelledDeliveries: 2 });
      }
      if (/^\/api\/outbound\/subscriptions\/sub_1\/(pause|resume|disable|enable)$/.test(parsed.pathname)) {
        return jsonResponse({ subscription: { id: 'sub_1', paused: parsed.pathname.endsWith('/pause') } });
      }
      if (parsed.pathname === '/api/outbound/subscriptions/sub_1/rotate') {
        return jsonResponse({ id: 'sub_1', secret: 'whsec_ROT', previousSecretExpiresAt: '2026-02-02T00:00:00.000Z' });
      }
      if (parsed.pathname === '/api/outbound/event-types') return jsonResponse({ types: [{ type: 'run.failed', contractVersion: 1, description: 'x' }] });
      if (parsed.pathname === '/api/outbound/events') return jsonResponse({ events: [{ id: 'evt_1' }], nextCursor: null });
      if (parsed.pathname === '/api/outbound/deliveries') return jsonResponse({ deliveries: [{ id: 'dlv_1' }], nextCursor: 'c1' });
      if (parsed.pathname === '/api/outbound/deliveries/dlv_1') return jsonResponse({ delivery: { id: 'dlv_1', status: 'dead' } });
      if (parsed.pathname === '/api/outbound/deliveries/dlv_1/resubmit') return jsonResponse({ delivery: { id: 'dlv_1', status: 'pending' } });
      if (parsed.pathname === '/api/outbound/deliveries/dlv_1/discard') return jsonResponse({ delivery: { id: 'dlv_1', status: 'discarded' } });
      if (parsed.pathname === '/api/outbound/stats') {
        return jsonResponse({ pending: 1, inflight: 0, dead: 2, oldestPendingAt: null, oldestDeadAt: null, subscriptions: 1, deadBySubscription: { sub_1: 2 } });
      }
      return jsonResponse({ error: 'not found' }, 404);
    });

    expect(await client.listOutboundSubscriptions()).toEqual([{ id: 'sub_1' }]);
    expect(await client.createOutboundSubscription({ url: 'https://a.test/h', types: ['run.failed'], headers: { 'X-A': '1' } })).toEqual({
      subscription: { id: 'sub_new' },
      secret: 'whsec_NEW',
    });
    expect(await client.updateOutboundSubscription('sub_1', { timeoutMs: 5000 })).toEqual({ id: 'sub_1', timeoutMs: 5000 });
    expect(await client.deleteOutboundSubscription('sub_1')).toEqual({ deleted: true, cancelledDeliveries: 2 });
    expect((await client.outboundSubscriptionAction('sub_1', 'pause')).paused).toBe(true);
    expect(await client.rotateOutboundSubscriptionSecret('sub_1')).toMatchObject({ id: 'sub_1', secret: 'whsec_ROT' });
    expect(await client.listOutboundEventTypes()).toEqual([{ type: 'run.failed', contractVersion: 1, description: 'x' }]);
    expect(await client.listOutboundEvents({ type: 'run.failed', limit: 10, cursor: 'abc' })).toEqual({ events: [{ id: 'evt_1' }], nextCursor: null });
    expect(await client.listOutboundDeliveries({ subscriptionId: 'sub_1', status: 'dead', eventType: 'run.failed' })).toEqual({
      deliveries: [{ id: 'dlv_1' }],
      nextCursor: 'c1',
    });
    expect(await client.getOutboundDelivery('dlv_1')).toEqual({ id: 'dlv_1', status: 'dead' });
    expect(await client.resubmitOutboundDelivery('dlv_1')).toEqual({ id: 'dlv_1', status: 'pending' });
    expect(await client.discardOutboundDelivery('dlv_1')).toEqual({ id: 'dlv_1', status: 'discarded' });
    expect(await client.getOutboundStats()).toMatchObject({ dead: 2 });

    expect(routes).toEqual(
      expect.arrayContaining([
        { method: 'GET', url: '/api/outbound/subscriptions' },
        { method: 'POST', url: '/api/outbound/subscriptions', body: { url: 'https://a.test/h', types: ['run.failed'], headers: { 'X-A': '1' } } },
        { method: 'PATCH', url: '/api/outbound/subscriptions/sub_1', body: { timeoutMs: 5000 } },
        { method: 'DELETE', url: '/api/outbound/subscriptions/sub_1' },
        { method: 'POST', url: '/api/outbound/subscriptions/sub_1/pause' },
        { method: 'POST', url: '/api/outbound/subscriptions/sub_1/rotate' },
        { method: 'GET', url: '/api/outbound/events?type=run.failed&limit=10&cursor=abc' },
        { method: 'GET', url: '/api/outbound/deliveries?subscriptionId=sub_1&status=dead&eventType=run.failed' },
        { method: 'GET', url: '/api/outbound/deliveries/dlv_1' },
        { method: 'POST', url: '/api/outbound/deliveries/dlv_1/resubmit' },
        { method: 'POST', url: '/api/outbound/deliveries/dlv_1/discard' },
        { method: 'GET', url: '/api/outbound/stats' },
      ]),
    );
  });
});
