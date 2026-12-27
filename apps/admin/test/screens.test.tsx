// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

interface OverviewCall {
  method: string;
  path: string;
  query: string;
}

function stubOverviewApi(
  overrides: {
    healthError?: number;
    runsError?: number;
    me?: { kind: string; role: string; login?: string };
    policyDrift?: boolean;
  } = {},
) {
  const state = { paused: false, pausedAt: null as string | null };
  const calls: OverviewCall[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    calls.push({ method, path: url.pathname, query: url.search });
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

    if (url.pathname === '/api/me') return json({ subject: overrides.me ?? { kind: 'user', role: 'admin', login: 'root' } });
    if (url.pathname === '/api/health') {
      if (overrides.healthError) return json({ error: 'boom' }, overrides.healthError);
      return json({ ok: true, version: '9.9.9' });
    }
    if (url.pathname === '/api/queue' && method === 'GET') return json({ paused: state.paused, pausedAt: state.pausedAt });
    if (url.pathname === '/api/queue/pause' && method === 'POST') {
      state.paused = true;
      state.pausedAt = '2026-02-01T00:00:00.000Z';
      return json({ ok: true, paused: true, pausedAt: state.pausedAt });
    }
    if (url.pathname === '/api/queue/resume' && method === 'POST') {
      state.paused = false;
      state.pausedAt = null;
      return json({ ok: true, paused: false, pausedAt: null });
    }
    if (url.pathname === '/api/runs') {
      if (overrides.runsError) return json({ error: 'runs down' }, overrides.runsError);
      const status = url.searchParams.get('status');
      if (status === 'running') {
        return json({
          runs: [{ id: 'r1', taskName: 'nightly', runner: 'docker', status: 'running', startedAt: '2026-02-01T01:00:00.000Z' }],
        });
      }
      if (status === 'queued') {
        return json({ runs: [{ id: 'q1', taskName: 'later', runner: 'docker', status: 'queued', startedAt: '2026-02-01T01:01:00.000Z' }] });
      }
      if (status === 'failed') {
        return json({ runs: [{ id: 'f1', taskName: 'broken', runner: 'http', status: 'failed', startedAt: '2026-02-01T01:02:00.000Z' }] });
      }
      return json({ runs: [] });
    }
    if (url.pathname === '/api/schedules') return json({ schedules: [] });
    if (url.pathname === '/api/tasks') return json({ tasks: [] });
    if (url.pathname === '/api/sources') {
      return json({
        sources: [
          { id: 'src1', type: 'http', state: 'ok', policyDrift: true },
          { id: 'src2', type: 'http', state: 'ok', policyDrift: false },
        ],
      });
    }
    if (url.pathname === '/api/secrets') return json({ secrets: [] });
    if (url.pathname === '/api/policy') return json({ global: null, drift: overrides.policyDrift ?? false });
    if (url.pathname === '/api/webhooks') return json({ webhooks: [] });
    if (url.pathname === '/api/deliveries') return json({ deliveries: [] });
    if (url.pathname === '/api/tokens') return json({ tokens: [] });
    return json({ error: 'not found' }, 404);
  });
  return { impl, calls, state };
}


async function mountOverview() {
  window.history.replaceState(null, '', '/overview');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => {
    root.render(<AdminApp config={{ apiBase: '/api', token: 'admin-key', refreshMs: 0, appBase: '/' }} />);
  });
  return container;
}


interface WebhookRow {
  id: string;
  taskName: string;
  provider: string;
  providerConfig?: Record<string, unknown>;
  paused: boolean;
  disabled: boolean;
  disabledBy?: string | null;
  fileManaged?: boolean;
  hasSecret?: boolean;
  dedupKey?: string | null;
  priority?: number;
  previousSecretExpiresAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

interface DeliveryRow {
  id: string;
  webhookId: string;
  deliveryId: string;
  receivedAt: string;
  status: string;
  reason?: string | null;
  reasonCode?: string | null;
  payloadSize?: number;
  runIds?: string[];
  runIdsTruncated?: boolean;
}

interface WebhookCall {
  method: string;
  path: string;
  query: string;
  body?: unknown;
}

function stubWebhooksApi(
  initialWebhooks: WebhookRow[],
  initialDeliveries: DeliveryRow[],
  overrides: { createError?: number; me?: { kind: string; role: string; login?: string } } = {},
) {
  const webhooks: WebhookRow[] = initialWebhooks.map((w) => ({ ...w }));
  const deliveries = initialDeliveries.map((d) => ({ ...d }));
  const calls: WebhookCall[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, query: url.search, ...(body !== undefined ? { body } : {}) });
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

    if (url.pathname === '/api/me') return json({ subject: overrides.me ?? { kind: 'user', role: 'admin', login: 'root' } });
    if (url.pathname === '/api/health') return json({ ok: true });
    if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
    if (url.pathname === '/api/runs') return json({ runs: [] });
    if (url.pathname === '/api/schedules') return json({ schedules: [] });
    if (url.pathname === '/api/tasks') return json({ tasks: [] });
    if (url.pathname === '/api/sources') return json({ sources: [] });
    if (url.pathname === '/api/secrets') return json({ secrets: [] });
    if (url.pathname === '/api/policy') return json({ global: null, drift: false });

    if (url.pathname === '/api/webhooks' && method === 'GET') return json({ webhooks });
    if (url.pathname === '/api/webhooks' && method === 'POST') {
      if (overrides.createError) return json({ error: `dedupKey '${body.dedupKey}' is already in use` }, overrides.createError);
      const created: WebhookRow = {
        id: 'w-new',
        taskName: String(body.taskName),
        provider: String(body.provider),
        providerConfig: body.providerConfig ?? {},
        paused: false,
        disabled: false,
        hasSecret: true,
        dedupKey: body.dedupKey ?? null,
        priority: body.priority ?? 0,
        createdAt: '2026-02-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      };
      webhooks.push(created);
      return json({ webhook: created }, 201);
    }
    const action = /^\/api\/webhooks\/([^/]+)\/(pause|resume|disable|enable|rotate)$/.exec(url.pathname);
    if (action && method === 'POST') {
      const target = webhooks.find((w) => w.id === decodeURIComponent(action[1]!));
      if (!target) return json({ error: 'not found' }, 404);
      if (target.fileManaged) return json({ error: 'file-managed' }, 400);
      if (action[2] === 'pause') target.paused = true;
      if (action[2] === 'resume') target.paused = false;
      if (action[2] === 'disable') target.disabled = true;
      if (action[2] === 'enable') target.disabled = false;
      if (action[2] === 'rotate') target.previousSecretExpiresAt = '2026-02-02T00:00:00.000Z';
      return json({ ok: true, webhook: target });
    }
    const item = /^\/api\/webhooks\/([^/]+)$/.exec(url.pathname);
    if (item && method === 'PATCH') {
      const target = webhooks.find((w) => w.id === decodeURIComponent(item[1]!));
      if (!target) return json({ error: 'not found' }, 404);
      if (target.fileManaged) return json({ error: 'file-managed' }, 400);
      const { secret: _secret, ...patch } = (body ?? {}) as Record<string, unknown>;
      Object.assign(target, patch);
      return json({ webhook: target });
    }
    if (item && method === 'DELETE') {
      const idx = webhooks.findIndex((w) => w.id === decodeURIComponent(item[1]!));
      if (idx < 0) return json({ error: 'not found' }, 404);
      if (webhooks[idx]!.fileManaged) return json({ error: 'file-managed' }, 400);
      webhooks.splice(idx, 1);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/api/deliveries' && method === 'GET') {
      const webhookId = url.searchParams.get('webhookId');
      const status = url.searchParams.get('status');
      const limit = Number(url.searchParams.get('limit') ?? '50');
      const offset = Number(url.searchParams.get('offset') ?? '0');
      const filtered = deliveries.filter(
        (d) => (webhookId === null || d.webhookId === webhookId) && (status === null || d.status === status),
      );
      return json({ deliveries: filtered.slice(offset, offset + limit) });
    }
    if (url.pathname === '/api/tokens') return json({ tokens: [] });
    return json({ error: 'not found' }, 404);
  });
  return { impl, calls, webhooks };
}


async function mountWebhooks(path = '/webhooks') {
  window.history.replaceState(null, '', path);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => {
    root.render(<AdminApp config={{ apiBase: '/api', token: 'admin-key', refreshMs: 0, appBase: '/' }} />);
  });
  return container;
}


interface TokenRow {
  id: string;
  taskName: string;
  label: string;
  createdAt?: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
  lastUsedAt?: string | null;
}

interface TokenCall {
  method: string;
  path: string;
  query: string;
  body?: unknown;
}

function stubTokensApi(
  initial: TokenRow[],
  overrides: { createError?: number; listError?: number; me?: { kind: string; role: string; login?: string } } = {},
) {
  const tokens: TokenRow[] = initial.map((t) => ({ ...t }));
  const calls: TokenCall[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, query: url.search, ...(body !== undefined ? { body } : {}) });
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

    if (url.pathname === '/api/me') return json({ subject: overrides.me ?? { kind: 'user', role: 'admin', login: 'root' } });
    if (url.pathname === '/api/health') return json({ ok: true });
    if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
    if (url.pathname === '/api/runs') return json({ runs: [] });
    if (url.pathname === '/api/schedules') return json({ schedules: [] });
    if (url.pathname === '/api/tasks') return json({ tasks: [] });
    if (url.pathname === '/api/sources') return json({ sources: [] });
    if (url.pathname === '/api/secrets') return json({ secrets: [] });
    if (url.pathname === '/api/policy') return json({ global: null, drift: false });
    if (url.pathname === '/api/tokens' && method === 'GET') {
      if (overrides.listError) return json({ error: 'forbidden' }, overrides.listError);
      return json({ tokens });
    }
    if (url.pathname === '/api/tokens' && method === 'POST') {
      if (overrides.createError) return json({ error: 'bad-request' }, overrides.createError);
      const created: TokenRow = {
        id: 't-new',
        taskName: String(body.taskName),
        label: String(body.label),
        createdAt: '2026-02-01T00:00:00.000Z',
        expiresAt: body.expiresAt ?? null,
        revokedAt: null,
        lastUsedAt: null,
      };
      tokens.push(created);
      return json({ token: created, plaintext: 'sched_TOKEN-ONE-TIME' }, 201);
    }
    const revoke = /^\/api\/tokens\/([^/]+)\/revoke$/.exec(url.pathname);
    if (revoke && method === 'POST') {
      const target = tokens.find((t) => t.id === decodeURIComponent(revoke[1]!));
      if (target) target.revokedAt = '2026-02-02T00:00:00.000Z';
      return json({ ok: true, id: decodeURIComponent(revoke[1]!), revokedAt: '2026-02-02T00:00:00.000Z' });
    }
    return json({ error: 'not found' }, 404);
  });
  return { impl, calls, tokens };
}


async function mountTokens(path = '/tokens') {
  window.history.replaceState(null, '', path);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => {
    root.render(<AdminApp config={{ apiBase: '/api', token: 'admin-key', refreshMs: 0, appBase: '/' }} />);
  });
  return container;
}




async function until(check: () => unknown, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (check()) return;
    } catch {
      /* keep polling */
    }
    if (Date.now() > deadline) {
      check();
      throw new Error('until timed out: ' + (document.body.textContent ?? '').slice(-400));
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

function text(): string {
  return document.body.textContent ?? '';
}

function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function typeInto(el: HTMLInputElement, value: string) {
  await act(async () => {
    setInput(el, value);
  });
}

async function click(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
}

function buttonByText(scope: ParentNode, label: string): HTMLButtonElement {
  const btn = [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim().includes(label));
  expect(btn, 'button ' + label).toBeTruthy();
  return btn as HTMLButtonElement;
}

function webhookRow(container: HTMLElement, id: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`tr[data-row-id="${id}"]`);
  expect(el, 'webhook row ' + id).toBeTruthy();
  return el!;
}

const roots: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(async () => {
  for (const { root, container } of roots.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('Overview screen (task:5860)', () => {
  it('shows health, queue, what runs now, failures in the last 24h and source drift', async () => {
    const { impl, calls } = stubOverviewApi({ policyDrift: false });
    vi.stubGlobal('fetch', impl);
    const container = await mountOverview();

    await until(() => container.querySelector('[data-testid="overview-health"]'));
    expect(container.querySelector('#overview')).toBeTruthy();
    expect(container.querySelector('[data-testid="overview-health"]')!.textContent).toMatch(/healthy/i);
    expect(container.querySelector('[data-testid="overview-health"]')!.textContent).toContain('9.9.9');
    expect(container.querySelector('[data-testid="overview-queue-state"]')!.textContent).toMatch(/active/i);

    await until(() => container.querySelector('[data-testid="overview-running"]')!.textContent?.includes('nightly'));
    expect(container.querySelector('[data-testid="overview-running"]')!.textContent).toContain('docker');
    await until(() => container.querySelector('[data-testid="overview-failed"]')!.textContent?.includes('broken'));
    expect(container.querySelector('[data-testid="overview-queued"]')!.textContent).toContain('1');

    await until(() => container.querySelector('[data-testid="overview-drift"]')!.textContent?.includes('src1'));
    const drift = container.querySelector('[data-testid="overview-drift"]')!.textContent ?? '';
    expect(drift).not.toContain('src2');

    const failedCall = calls.find((c) => c.path === '/api/runs' && c.query.includes('status=failed'));
    expect(failedCall).toBeTruthy();
    expect(failedCall!.query).toContain('since=');
    expect(calls.some((c) => c.path === '/api/runs' && c.query.includes('status=running'))).toBe(true);
    expect(calls.some((c) => c.path === '/api/runs' && c.query.includes('status=queued'))).toBe(true);
  });

  it('pauses and resumes the queue from the Overview card', async () => {
    const { impl, calls } = stubOverviewApi();
    vi.stubGlobal('fetch', impl);
    const container = await mountOverview();
    await until(() => container.querySelector('[data-testid="overview-queue-state"]'));

    const card = () => container.querySelector('#overview')!;
    await click(buttonByText(card(), 'Pause'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/queue/pause'));
    await until(() => container.querySelector('[data-testid="overview-queue-state"]')!.textContent?.match(/paused/i));

    await click(buttonByText(card(), 'Resume'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/queue/resume'));
    await until(() => container.querySelector('[data-testid="overview-queue-state"]')!.textContent?.match(/active/i));
  });

  it('viewer sees the picture but queue controls are disabled', async () => {
    const { impl, calls } = stubOverviewApi({ me: { kind: 'user', role: 'viewer', login: 'watcher' } });
    vi.stubGlobal('fetch', impl);
    const container = await mountOverview();
    await until(() => container.querySelector('[data-testid="overview-queue-state"]'));
    const pause = buttonByText(container.querySelector('#overview')!, 'Pause');
    expect(pause.disabled).toBe(true);
    await click(pause);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/queue/pause')).toBe(false);
  });

  it('shows unreachable health and runs errors readably', async () => {
    const { impl } = stubOverviewApi({ healthError: 503, runsError: 500 });
    vi.stubGlobal('fetch', impl);
    const container = await mountOverview();
    await until(() => container.querySelector('[data-testid="overview-health"]')!.textContent?.match(/unreachable/i));
    await until(() => container.querySelector('[data-testid="overview-error"]'));
    expect(container.querySelector('[data-testid="overview-error"]')!.textContent).toMatch(/runs down/i);
  });
});

const baseWebhooks: WebhookRow[] = [
  {
    id: 'w1',
    taskName: 'nightly',
    provider: 'github',
    paused: false,
    disabled: false,
    hasSecret: true,
    dedupKey: 'gh-nightly',
    priority: 5,
    previousSecretExpiresAt: '2026-02-02T00:00:00.000Z',
    createdAt: '2026-02-01T00:00:00.000Z',
  },
];

describe('Webhooks screen (task:5861)', () => {
  it('lists webhooks with states and shows secret-free metadata only', async () => {
    const { impl } = stubWebhooksApi(
      [
        ...baseWebhooks,
        { id: 'w2', taskName: 'paused-one', provider: 'generic', paused: true, disabled: false, hasSecret: true },
        { id: 'w3', taskName: 'file-one', provider: 'stripe', paused: false, disabled: true, disabledBy: 'sync', fileManaged: true, hasSecret: true },
      ],
      [],
    );
    vi.stubGlobal('fetch', impl);
    const container = await mountWebhooks();

    await until(() => container.querySelector('tr[data-row-id="w1"]'));
    expect(container.querySelector('#webhooks')).toBeTruthy();
    const w1 = webhookRow(container, 'w1');
    expect(w1.textContent).toContain('nightly');
    expect(w1.textContent).toContain('github');
    expect(w1.textContent).toContain('gh-nightly');
    expect(w1.textContent).toContain('priority 5');
    expect(w1.textContent).toMatch(/previous secret until/i);
    expect(webhookRow(container, 'w2').textContent).toMatch(/paused/i);
    const w3 = webhookRow(container, 'w3');
    expect(w3.textContent).toMatch(/disabled/i);
    expect(w3.textContent).toMatch(/file-managed/i);
    expect(text()).not.toContain('secret=');
  });

  it('creates a webhook with client validation and posts the right body', async () => {
    const { impl, calls } = stubWebhooksApi([], []);
    vi.stubGlobal('fetch', impl);
    const container = await mountWebhooks('/webhooks/new');
    await until(() => container.querySelector('#webhooks-create'));

    const form = container.querySelector('#webhooks-create')!;
    await click(buttonByText(form, 'Create webhook'));
    await until(() => container.querySelector('[data-testid="webhooks-create-error"]'));
    expect(container.querySelector('[data-testid="webhooks-create-error"]')!.textContent).toContain('taskName');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/webhooks')).toBe(false);

    await typeInto(form.querySelector<HTMLInputElement>('#webhook-task')!, 'fresh');
    await click(buttonByText(form, 'github'));
    await typeInto(form.querySelector<HTMLInputElement>('#webhook-secret')!, 'top-secret-value');
    await typeInto(form.querySelector<HTMLInputElement>('#webhook-priority')!, '3');
    await typeInto(form.querySelector<HTMLInputElement>('#webhook-dedup')!, 'dedup-1');
    await click(buttonByText(form, 'Create webhook'));

    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/webhooks'));
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/webhooks')!.body).toEqual({
      taskName: 'fresh',
      provider: 'github',
      secret: 'top-secret-value',
      priority: 3,
      dedupKey: 'dedup-1',
    });
    await until(() => container.querySelector('tr[data-row-id="w-new"]'));
    expect(text()).not.toContain('top-secret-value');
  });

  it('maps server create errors (busy dedupKey) to a readable note', async () => {
    const { impl } = stubWebhooksApi([], [], { createError: 400 });
    vi.stubGlobal('fetch', impl);
    const container = await mountWebhooks('/webhooks/new');
    await until(() => container.querySelector('#webhooks-create'));
    const form = container.querySelector('#webhooks-create')!;
    await typeInto(form.querySelector<HTMLInputElement>('#webhook-task')!, 'fresh');
    await typeInto(form.querySelector<HTMLInputElement>('#webhook-secret')!, 's3cret');
    await typeInto(form.querySelector<HTMLInputElement>('#webhook-dedup')!, 'busy');
    await click(buttonByText(form, 'Create webhook'));
    await until(() => container.querySelector('[data-testid="webhooks-note"]'));
    expect(container.querySelector('[data-testid="webhooks-note"]')!.textContent).toContain('already in use');
  });

  it('edits a webhook via PATCH and sends a new secret only when filled', async () => {
    const { impl, calls } = stubWebhooksApi(baseWebhooks, []);
    vi.stubGlobal('fetch', impl);
    const container = await mountWebhooks('/webhooks/w1');
    const edit = () => container.querySelector('[data-testid="webhook-edit"]')!;
    await until(edit);
    await typeInto(edit().querySelector<HTMLInputElement>('#webhook-edit-task')!, 'renamed');
    await typeInto(edit().querySelector<HTMLInputElement>('#webhook-edit-priority')!, '9');
    await typeInto(edit().querySelector<HTMLInputElement>('#webhook-edit-secret')!, 'new-edit-secret');
    await click(buttonByText(edit(), 'Save'));

    await until(() => calls.some((c) => c.method === 'PATCH' && c.path === '/api/webhooks/w1'));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({
      taskName: 'renamed',
      priority: 9,
      secret: 'new-edit-secret',
    });
    await until(() => container.querySelector('#webhooks-detail-heading')?.textContent?.includes('renamed'));
    expect(text()).not.toContain('new-edit-secret');
  });

  it('pauses/resumes, disables/enables and rotates the secret', async () => {
    const { impl, calls } = stubWebhooksApi(baseWebhooks, []);
    vi.stubGlobal('fetch', impl);
    const container = await mountWebhooks('/webhooks/w1');
    const detail = () => container.querySelector('#webhooks-detail')!;
    await until(() => detail()?.textContent?.includes('nightly'));

    await click(buttonByText(detail(), 'Pause'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/webhooks/w1/pause'));
    await until(() => detail().textContent?.match(/paused/i));

    await click(buttonByText(detail(), 'Resume'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/webhooks/w1/resume'));

    await click(buttonByText(detail(), 'Disable'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/webhooks/w1/disable'));
    await click(buttonByText(detail(), 'Enable'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/webhooks/w1/enable'));

    const rotate = () => container.querySelector('[data-testid="webhook-rotate"]')!;
    await until(rotate);
    await click(buttonByText(rotate(), 'Confirm rotate'));
    await until(() => container.querySelector('[data-testid="webhook-rotate-error"]'));
    expect(calls.some((c) => c.path === '/api/webhooks/w1/rotate')).toBe(false);

    await typeInto(rotate().querySelector<HTMLInputElement>('#webhook-rotate-secret')!, 'brand-new-secret');
    await click(buttonByText(rotate(), 'Confirm rotate'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/webhooks/w1/rotate'));
    expect(calls.find((c) => c.path === '/api/webhooks/w1/rotate')!.body).toEqual({ secret: 'brand-new-secret' });
    await until(() => detail().textContent?.match(/previous secret until/i));
    expect(text()).not.toContain('brand-new-secret');
  });

  it('deletes a webhook only after the second (confirm) click, one armed row at a time', async () => {
    const two: WebhookRow[] = [
      ...baseWebhooks,
      { id: 'w2', taskName: 'second', provider: 'generic', paused: false, disabled: false, hasSecret: true },
    ];
    const { impl, calls } = stubWebhooksApi(two, []);
    vi.stubGlobal('fetch', impl);
    const container = await mountWebhooks();
    await until(() => container.querySelector('tr[data-row-id="w2"]'));

    // delete lives on the entity page and needs the second (confirm) click
    await click(webhookRow(container, 'w2').querySelector('a')!);
    await until(() => container.querySelector('#webhooks-detail-heading')?.textContent?.includes('second'));
    const detail = () => container.querySelector('#webhooks-detail')!;
    await click(buttonByText(detail(), 'Delete'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await click(buttonByText(detail(), 'Confirm delete'));
    await until(() => calls.some((c) => c.method === 'DELETE' && c.path === '/api/webhooks/w2'));
    await until(() => container.querySelector('#webhooks') && !container.querySelector('tr[data-row-id="w2"]'));
    expect(container.querySelector('tr[data-row-id="w1"]')).toBeTruthy();
    expect(calls.some((c) => c.path === '/api/webhooks/w1' && c.method === 'DELETE')).toBe(false);
  });

  it('file-managed webhooks cannot be mutated from the UI', async () => {
    const fileManaged: WebhookRow[] = [
      { id: 'w3', taskName: 'file-one', provider: 'stripe', paused: false, disabled: false, fileManaged: true, hasSecret: true },
    ];
    const { impl, calls } = stubWebhooksApi(fileManaged, []);
    vi.stubGlobal('fetch', impl);
    const container = await mountWebhooks('/webhooks/w3');
    await until(() => container.querySelector('#webhooks-detail-heading')?.textContent?.includes('file-one'));
    const w3 = container.querySelector('#webhooks-detail')!;
    for (const label of ['Pause', 'Disable', 'Delete']) {
      expect(buttonByText(w3, label).disabled, label).toBe(true);
    }
    // no edit/rotate forms for file-managed webhooks
    expect(container.querySelector('[data-testid="webhook-edit"]')).toBeNull();
    expect(container.querySelector('[data-testid="webhook-rotate"]')).toBeNull();
    expect(w3.textContent).toMatch(/file-managed/i);
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('viewer sees the list but mutation controls are disabled', async () => {
    const { impl, calls } = stubWebhooksApi(baseWebhooks, [], { me: { kind: 'user', role: 'viewer', login: 'watcher' } });
    vi.stubGlobal('fetch', impl);
    const container = await mountWebhooks();
    await until(() => container.querySelector('tr[data-row-id="w1"]'));
    expect(buttonByText(container.querySelector('#webhooks')!, 'New webhook').disabled).toBe(true);
    // the create form stays locked for a viewer
    await act(async () => {
      window.history.pushState(null, '', '/webhooks/new');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('#webhooks-create'));
    const form = container.querySelector('#webhooks-create')!;
    expect(buttonByText(form, 'Create webhook').disabled).toBe(true);
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('shows the delivery journal with status filter and paging', async () => {
    const deliveries: DeliveryRow[] = Array.from({ length: 12 }, (_, i) => ({
      id: `d${i + 1}`,
      webhookId: 'w1',
      deliveryId: `dl-${i + 1}`,
      receivedAt: `2026-02-01T00:${String(i).padStart(2, '0')}:00.000Z`,
      status: i === 0 ? 'failed' : 'scheduled',
      reason: i === 0 ? 'bad signature' : null,
      reasonCode: i === 0 ? 'bad-schema' : null,
      payloadSize: 128,
      runIds: ['r1'],
    }));
    const { impl, calls } = stubWebhooksApi(baseWebhooks, deliveries);
    vi.stubGlobal('fetch', impl);
    const container = await mountWebhooks('/webhooks/w1');
    await until(() => container.querySelector('tr[data-row-id="d1"]'));
    expect(calls.some((c) => c.path === '/api/deliveries' && c.query.includes('webhookId=w1'))).toBe(true);
    const journal = container.querySelector('[data-testid="webhook-deliveries"]')!;
    expect(container.querySelector('tr[data-row-id="d1"]')!.textContent).toContain('dl-1');
    expect(journal.textContent).toContain('failed');
    expect(journal.textContent).toContain('bad signature');
    expect(journal.querySelector('[data-slot="page-info"]')!.textContent).toContain('Page 1 of 2 (11 rows)');

    // page 2 (12 rows total, page size 10 → hasMore on page 1)
    await click(buttonByText(journal, 'Next'));
    await until(() => calls.some((c) => c.path === '/api/deliveries' && c.query.includes('offset=10')));
    await until(() => journal.querySelector('[data-slot="page-info"]')!.textContent?.includes('Page 2'));

    // status filter resets to page 1 and passes status=
    await click(buttonByText(journal, 'failed'));
    await until(() => calls.some((c) => c.path === '/api/deliveries' && c.query.includes('status=failed')));
    await until(
      () =>
        container.querySelector('tr[data-row-id="d1"]') &&
        !container.querySelector('tr[data-row-id="d2"]') &&
        journal.querySelector('[data-slot="page-info"]')!.textContent?.includes('Page 1'),
    );
  });
});

describe('Tokens screen (task:5862)', () => {
  it('lists trigger tokens via the tokens-list item with no plaintext material', async () => {
    const { impl } = stubTokensApi([
      { id: 't1', taskName: 'nightly', label: 'ci-runner', createdAt: '2026-02-01T00:00:00.000Z', lastUsedAt: null },
      { id: 't2', taskName: 'cleanup', label: 'old', createdAt: '2026-01-01T00:00:00.000Z', revokedAt: '2026-01-05T00:00:00.000Z' },
    ]);
    vi.stubGlobal('fetch', impl);
    const container = await mountTokens();

    await until(() => container.querySelector('tr[data-row-id="t1"]'));
    expect(container.querySelector('#tokens')).toBeTruthy();
    expect(text()).toContain('ci-runner');
    expect(text()).toContain('nightly');
    expect(container.querySelector('tr[data-row-id="t2"]')!.textContent).toMatch(/revoked/i);
    expect(text()).not.toContain('tokenHash');
    expect(text()).not.toContain('sched_TOKEN');
  });

  it('create validates taskName/label client-side, then shows the plaintext once', async () => {
    const { impl, calls } = stubTokensApi([]);
    vi.stubGlobal('fetch', impl);
    const container = await mountTokens('/tokens/new');
    await until(() => container.querySelector('#tokens-create'));

    const form = container.querySelector('#tokens-create')!;
    await click(buttonByText(form, 'Issue token'));
    await until(() => container.querySelector('[data-testid="tokens-create-error"]'));
    expect(container.querySelector('[data-testid="tokens-create-error"]')!.textContent).toContain('taskName');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/tokens')).toBe(false);

    await typeInto(form.querySelector<HTMLInputElement>('#token-task')!, 'nightly');
    await typeInto(form.querySelector<HTMLInputElement>('#token-label')!, 'ci');
    await click(buttonByText(form, 'Issue token'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/tokens'));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ taskName: 'nightly', label: 'ci' });

    await until(() => container.querySelector('[data-testid="issued-secret-panel"]'));
    expect(container.querySelector<HTMLInputElement>('[data-testid="issued-secret-panel"] input')!.value).toContain(
      'sched_TOKEN-ONE-TIME',
    );

    await click(buttonByText(container.querySelector('[data-testid="issued-secret-panel"]')!, 'Close'));
    expect(text()).not.toContain('sched_TOKEN-ONE-TIME');
    expect(container.querySelector('[data-testid="issued-secret-panel"]')).toBeNull();
  });

  it('the one-time token plaintext is dropped when leaving the Tokens screen', async () => {
    const { impl } = stubTokensApi([]);
    vi.stubGlobal('fetch', impl);
    const container = await mountTokens('/tokens/new');
    await until(() => container.querySelector('#tokens-create'));
    const form = container.querySelector('#tokens-create')!;
    await typeInto(form.querySelector<HTMLInputElement>('#token-task')!, 'nightly');
    await typeInto(form.querySelector<HTMLInputElement>('#token-label')!, 'ci');
    await click(buttonByText(form, 'Issue token'));
    await until(() => container.querySelector('[data-testid="issued-secret-panel"]'));

    await act(async () => {
      window.history.pushState(null, '', '/overview');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('#overview'));
    await act(async () => {
      window.history.pushState(null, '', '/tokens/new');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('#tokens-create'));
    expect(container.querySelector('[data-testid="issued-secret-panel"]')).toBeNull();
    expect(text()).not.toContain('sched_TOKEN-ONE-TIME');
  });

  it('revoke is two-step in the tokens-list item and posts /tokens/{id}/revoke', async () => {
    const { impl, calls } = stubTokensApi([
      { id: 't1', taskName: 'nightly', label: 'ci-runner', createdAt: '2026-02-01T00:00:00.000Z', revokedAt: null },
    ]);
    vi.stubGlobal('fetch', impl);
    const container = await mountTokens();
    await until(() => container.querySelector('tr[data-row-id="t1"]'));

    const row = () => container.querySelector('tr[data-row-id="t1"]')!;
    await click(buttonByText(row(), 'Revoke'));
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/revoke'))).toBe(false);

    await click(buttonByText(row(), 'Confirm revoke'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/tokens/t1/revoke'));
    await until(() => row().textContent?.match(/revoked/i));
  });

  it('server errors are shown readably', async () => {
    const { impl } = stubTokensApi([], { createError: 400 });
    vi.stubGlobal('fetch', impl);
    const container = await mountTokens('/tokens/new');
    await until(() => container.querySelector('#tokens-create'));
    const form = container.querySelector('#tokens-create')!;
    await typeInto(form.querySelector<HTMLInputElement>('#token-task')!, 'nightly');
    await typeInto(form.querySelector<HTMLInputElement>('#token-label')!, 'ci');
    await click(buttonByText(form, 'Issue token'));
    await until(() => container.querySelector('[data-testid="tokens-note"]'));
    expect(container.querySelector('[data-testid="tokens-note"]')!.textContent).toMatch(/invalid input/i);
    expect(container.querySelector('[data-testid="issued-secret-panel"]')).toBeNull();
  });

  it('non-admin deep link shows Access denied, hides the nav item and never fetches /tokens', async () => {
    const { impl, calls } = stubTokensApi([], { me: { kind: 'user', role: 'viewer', login: 'watcher' } });
    vi.stubGlobal('fetch', impl);
    const container = await mountTokens();
    await until(() => container.querySelector('#access-denied'));
    expect(text()).toContain('requires the admin role');
    expect(calls.some((c) => c.path === '/api/tokens')).toBe(false);
    const links = [...container.querySelectorAll('a')].map((a) => a.textContent ?? '');
    expect(links.some((l) => l.includes('Tokens'))).toBe(false);
    expect(links.some((l) => l.includes('Webhooks'))).toBe(true);
  });
});
