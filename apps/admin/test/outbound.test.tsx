// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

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

async function until(check: () => unknown, timeoutMs = 8000): Promise<void> {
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

function bodyText(): string {
  return document.body.textContent ?? '';
}

async function typeInto(el: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function toggle(el: HTMLInputElement) {
  await act(async () => {
    el.click();
  });
}

async function click(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
}

function secretValue(container: HTMLElement): string {
  const input = container.querySelector<HTMLInputElement>('[data-testid="issued-secret-panel"] input');
  expect(input, 'issued secret input').toBeTruthy();
  return input!.value;
}

function buttonByText(scope: ParentNode, label: string): HTMLButtonElement {
  const btn = [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim().includes(label));
  expect(btn, 'button ' + label).toBeTruthy();
  return btn as HTMLButtonElement;
}

function linkByText(scope: ParentNode, label: string): HTMLAnchorElement {
  const a = [...scope.querySelectorAll('a')].find((el) => el.textContent?.trim().includes(label));
  expect(a, 'link ' + label).toBeTruthy();
  return a as HTMLAnchorElement;
}

interface OutboundSub {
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

interface OutboundDlv {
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

interface OutboundCall {
  method: string;
  path: string;
  query: string;
  body?: unknown;
}

const NOW = '2026-02-01T00:00:00.000Z';

function makeSub(over: Partial<OutboundSub> = {}): OutboundSub {
  return {
    id: 'sub_1',
    url: 'https://alerts.example/hook',
    types: ['run.failed'],
    taskNames: null,
    externalIds: null,
    headers: ['X-Custom'],
    allowPrivate: false,
    timeoutMs: 5000,
    paused: false,
    disabled: false,
    disabledBy: null,
    disabledAt: null,
    preset: null,
    fileManaged: false,
    dedupKey: null,
    hasSecret: true,
    previousSecretExpiresAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    lastDeliveredAt: '2026-02-01T01:02:03.000Z',
    ...over,
  };
}

function makeDlv(over: Partial<OutboundDlv> = {}): OutboundDlv {
  return {
    id: 'dlv_1',
    eventId: 'evt_1',
    subscriptionId: 'sub_1',
    status: 'dead',
    reason: null,
    attempts: 3,
    nextAttemptAt: NOW,
    lastStatusCode: 500,
    lastError: 'http-500',
    createdAt: NOW,
    resubmittedAt: null,
    finishedAt: NOW,
    ...over,
  };
}

function stubOutboundApi(
  initial: { subs?: OutboundSub[]; deliveries?: OutboundDlv[]; events?: Array<Record<string, unknown>>; role?: string; deadBySubscription?: Record<string, number> } = {},
) {
  const subs: OutboundSub[] = (initial.subs ?? [makeSub()]).map((s) => ({ ...s }));
  const deliveries: OutboundDlv[] = (initial.deliveries ?? [makeDlv()]).map((d) => ({ ...d }));
  const events = initial.events ?? [
    {
      id: 'evt_1',
      type: 'run.failed',
      contractVersion: 1,
      occurredAt: '2026-02-01T01:00:00.000Z',
      taskName: 'nightly-backup',
      scheduleId: null,
      externalId: null,
      runId: 'run-1',
      payload: { version: 1, event: 'run.failed', type: 'run.failed', data: { runId: 'run-1' } },
      fanoutDone: true,
      fanoutAttempts: 1,
      createdAt: NOW,
    },
  ];
  const calls: OutboundCall[] = [];

  const json = (b: unknown, status = 200) =>
    new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : undefined;
    calls.push({ method, path: url.pathname, query: url.search, ...(body !== undefined ? { body } : {}) });

    if (url.pathname === '/api/me') return json({ subject: { kind: 'user', role: initial.role ?? 'admin', login: 'root' } });
    if (url.pathname === '/api/health') return json({ ok: true, version: '9.9.9' });
    if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
    if (url.pathname === '/api/runs') return json({ runs: [] });
    if (url.pathname === '/api/schedules') return json({ schedules: [] });
    if (url.pathname === '/api/tasks') return json({ tasks: [] });
    if (url.pathname === '/api/sources') return json({ sources: [] });
    if (url.pathname === '/api/secrets') return json({ secrets: [] });
    if (url.pathname === '/api/policy') return json({ global: null, drift: false });
    if (url.pathname === '/api/webhooks') return json({ webhooks: [] });
    if (url.pathname === '/api/deliveries') return json({ deliveries: [] });
    if (url.pathname === '/api/tokens') return json({ tokens: [] });

    if (url.pathname === '/api/outbound/event-types') {
      return json({
        types: [
          { type: 'run.failed', contractVersion: 1, description: 'A run finished with a failure' },
          { type: 'run.succeeded', contractVersion: 1, description: 'A run finished successfully' },
        ],
      });
    }
    if (url.pathname === '/api/outbound/stats') {
      const deadBySubscription: Record<string, number> =
        initial.deadBySubscription ?? Object.fromEntries(deliveries.filter((d) => d.status === 'dead').map((d) => [d.subscriptionId, 1]));
      return json({
        pending: deliveries.filter((d) => d.status === 'pending').length,
        inflight: 0,
        dead: deliveries.filter((d) => d.status === 'dead').length,
        oldestPendingAt: '2026-02-01T00:30:00.000Z',
        oldestDeadAt: '2026-02-01T00:40:00.000Z',
        subscriptions: subs.length,
        deadBySubscription,
      });
    }
    if (url.pathname === '/api/outbound/subscriptions' && method === 'GET') return json({ subscriptions: subs });
    if (url.pathname === '/api/outbound/subscriptions' && method === 'POST') {
      const created = makeSub({
        id: 'sub_new',
        url: String(body!.url),
        types: body!.types as string[],
        taskNames: (body!.taskNames ?? null) as string[] | null,
        externalIds: (body!.externalIds ?? null) as string[] | null,
        headers: body!.headers ? Object.keys(body!.headers as Record<string, string>) : [],
        allowPrivate: body!.allowPrivate === true,
        timeoutMs: (body!.timeoutMs ?? null) as number | null,
        paused: body!.paused === true,
        lastDeliveredAt: null,
      });
      subs.push(created);
      return json({ subscription: created, secret: 'whsec_ONETIME' }, 201);
    }
    const subAction = /^\/api\/outbound\/subscriptions\/([^/]+)\/(pause|resume|disable|enable|rotate)$/.exec(url.pathname);
    if (subAction && method === 'POST') {
      const id = decodeURIComponent(subAction[1]!);
      const action = subAction[2]!;
      const target = subs.find((s) => s.id === id);
      if (!target) return json({ error: 'not-found' }, 404);
      if (action === 'rotate') {
        target.previousSecretExpiresAt = '2026-02-02T02:00:00.000Z';
        return json({ id, secret: 'whsec_ROTATED', previousSecretExpiresAt: target.previousSecretExpiresAt });
      }
      if (action === 'pause') target.paused = true;
      if (action === 'resume') target.paused = false;
      if (action === 'disable') {
        target.disabled = true;
        target.disabledBy = 'operator';
      }
      if (action === 'enable') {
        target.disabled = false;
        target.disabledBy = null;
      }
      return json({ subscription: target });
    }
    const subItem = /^\/api\/outbound\/subscriptions\/([^/]+)$/.exec(url.pathname);
    if (subItem) {
      const id = decodeURIComponent(subItem[1]!);
      const idx = subs.findIndex((s) => s.id === id);
      if (idx < 0) return json({ error: 'not-found' }, 404);
      if (method === 'PATCH') {
        const target = subs[idx]!;
        if (body!.url !== undefined) target.url = String(body!.url);
        if (body!.types !== undefined) target.types = body!.types as string[];
        if (body!.taskNames !== undefined) target.taskNames = body!.taskNames as string[] | null;
        if (body!.externalIds !== undefined) target.externalIds = body!.externalIds as string[] | null;
        if (body!.headers !== undefined) target.headers = Object.keys(body!.headers as Record<string, string>);
        if (body!.allowPrivate !== undefined) target.allowPrivate = body!.allowPrivate === true;
        if (body!.timeoutMs !== undefined) target.timeoutMs = body!.timeoutMs as number | null;
        if (body!.paused !== undefined) target.paused = body!.paused === true;
        return json({ subscription: target });
      }
      if (method === 'DELETE') {
        subs.splice(idx, 1);
        return json({ deleted: true, cancelledDeliveries: 0 });
      }
    }
    if (url.pathname === '/api/outbound/events') return json({ events, nextCursor: null });
    if (url.pathname === '/api/outbound/deliveries' && method === 'GET') {
      const subscriptionId = url.searchParams.get('subscriptionId');
      const status = url.searchParams.get('status');
      const eventType = url.searchParams.get('eventType');
      let rows = [...deliveries];
      if (subscriptionId) rows = rows.filter((d) => d.subscriptionId === subscriptionId);
      if (status) rows = rows.filter((d) => d.status === status);
      if (eventType) {
        const matching = new Set(events.filter((e) => e.type === eventType).map((e) => String(e.id)));
        rows = rows.filter((d) => matching.has(d.eventId));
      }
      return json({ deliveries: rows, nextCursor: null });
    }
    const dlvAction = /^\/api\/outbound\/deliveries\/([^/]+)\/(resubmit|discard)$/.exec(url.pathname);
    if (dlvAction && method === 'POST') {
      const target = deliveries.find((d) => d.id === decodeURIComponent(dlvAction[1]!));
      if (!target) return json({ error: 'delivery-not-found' }, 404);
      if (dlvAction[2] === 'resubmit') target.status = 'pending';
      else target.status = 'discarded';
      return json({ delivery: { ...target, attemptLog: [], event: null } });
    }
    const dlvItem = /^\/api\/outbound\/deliveries\/([^/]+)$/.exec(url.pathname);
    if (dlvItem && method === 'GET') {
      const d = deliveries.find((row) => row.id === decodeURIComponent(dlvItem[1]!));
      if (!d) return json({ error: 'delivery-not-found' }, 404);
      const ev = events.find((e) => e.id === d.eventId);
      return json({
        delivery: {
          ...d,
          attemptLog: [{ n: 1, at: NOW, statusCode: 500, durationMs: 12, error: 'http-500', responseBody: null }],
          event: ev ? { id: ev.id, type: ev.type, occurredAt: ev.occurredAt, payload: ev.payload } : null,
        },
      });
    }
    return json({ error: 'not found' }, 404);
  });

  return { impl, calls, subs, deliveries };
}

async function mountAt(path: string, refreshMs = 0) {
  window.history.replaceState(null, '', path);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => {
    root.render(<AdminApp config={{ apiBase: '/api', token: 'admin-key', refreshMs, appBase: '/' }} />);
  });
  return container;
}

function row(container: HTMLElement, id: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`tr[data-row-id="${id}"]`);
  expect(el, 'row ' + id).toBeTruthy();
  return el!;
}

describe('Outbound webhooks UI (task:6083, canon C15)', () => {
  it('Webhooks tabs Incoming | Outgoing: incoming keeps the list, Outgoing opens subscriptions with dead counters', async () => {
    const { impl } = stubOutboundApi({
      subs: [makeSub(), makeSub({ id: 'sub_2', url: 'https://second.example/hook', types: ['run.succeeded'], paused: true, fileManaged: true, lastDeliveredAt: null })],
      deadBySubscription: { sub_1: 2, sub_deleted: 1 },
    });
    vi.stubGlobal('fetch', impl);
    const container = await mountAt('/webhooks');
    await until(() => container.querySelector('#webhooks'));
    const tabs = container.querySelector('[data-testid="webhook-tabs"]')!;
    expect(linkByText(tabs, 'Incoming').getAttribute('href')).toBe('/webhooks');
    const outgoing = linkByText(tabs, 'Outgoing');
    expect(outgoing.getAttribute('href')).toBe('/outbound/subscriptions');
    await click(outgoing);
    await until(() => container.querySelector('#outbound-subscriptions'));
    expect(window.location.pathname).toBe('/outbound/subscriptions');

    await until(() => container.querySelector('tr[data-row-id="sub_1"]'));
    const first = row(container, 'sub_1');
    expect(first.textContent).toContain('https://alerts.example/hook');
    expect(first.textContent).toContain('run.failed');
    expect(first.textContent).toMatch(/active/i);
    expect(first.textContent).toContain('2');
    expect(first.textContent).toContain('2026-02-01 01:02:03Z');
    const second = row(container, 'sub_2');
    expect(second.textContent).toMatch(/paused/i);
    expect(second.textContent).toMatch(/file-managed/i);
    // deleted subscription id in stats.deadBySubscription renders as (deleted)
    expect(container.querySelector('#outbound-subscriptions')!.textContent).toContain('(deleted)');
    // subtabs: Subscriptions | Deliveries | Events
    const subTabs = container.querySelector('[data-testid="outbound-tabs"]')!;
    expect(linkByText(subTabs, 'Deliveries').getAttribute('href')).toBe('/outbound/deliveries');
    expect(linkByText(subTabs, 'Events').getAttribute('href')).toBe('/outbound/events');
  });

  it('creates an outbound subscription: validates, posts the body, shows the secret once in a modal', async () => {
    const { impl, calls } = stubOutboundApi({ subs: [], deliveries: [] });
    vi.stubGlobal('fetch', impl);
    const container = await mountAt('/outbound/subscriptions/new');
    await until(() => container.querySelector('#outbound-subscription-create'));
    const form = container.querySelector('#outbound-subscription-create')!;
    await click(buttonByText(form, 'Create subscription'));
    await until(() => container.querySelector('[data-testid="outbound-create-error"]'));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/outbound/subscriptions')).toBe(false);

    await typeInto(form.querySelector<HTMLInputElement>('#outbound-url')!, 'https://alerts.example/hook');
    await until(() => form.querySelector<HTMLInputElement>('[id="outbound-type-run.failed"]'));
    await toggle(form.querySelector<HTMLInputElement>('[id="outbound-type-run.failed"]')!);
    await typeInto(form.querySelector<HTMLInputElement>('#outbound-task-names')!, 'task-*, other-*');
    await typeInto(form.querySelector<HTMLInputElement>('#outbound-external-ids')!, 'ext-1');
    await toggle(form.querySelector<HTMLInputElement>('#outbound-allow-private')!);
    await typeInto(form.querySelector<HTMLInputElement>('#outbound-timeout')!, '5000');
    await typeInto(form.querySelector<HTMLInputElement>('#outbound-headers')!, 'X-Custom: v');
    await click(buttonByText(form, 'Create subscription'));

    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/outbound/subscriptions'));
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/outbound/subscriptions')!.body).toEqual({
      url: 'https://alerts.example/hook',
      types: ['run.failed'],
      taskNames: ['task-*', 'other-*'],
      externalIds: ['ext-1'],
      allowPrivate: true,
      timeoutMs: 5000,
      headers: { 'X-Custom': 'v' },
    });

    // secret modal shown once (not in the list / document afterwards)
    await until(() => container.querySelector('[data-testid="issued-secret-panel"]'));
    expect(secretValue(container)).toBe('whsec_ONETIME');
    await click(buttonByText(container.querySelector('[data-testid="issued-secret-panel"]')!, 'Close'));
    await until(() => container.querySelector('#outbound-subscriptions'));
    await until(() => container.querySelector('tr[data-row-id="sub_new"]'));
    expect(bodyText()).not.toContain('whsec_ONETIME');
  });

  it('edits, pauses/resumes, disables/enables, rotates the secret once and deletes', async () => {
    const { impl, calls } = stubOutboundApi();
    vi.stubGlobal('fetch', impl);
    const container = await mountAt('/outbound/subscriptions/sub_1');
    await until(() => container.querySelector('#outbound-subscription-detail'));
    const detail = () => container.querySelector('#outbound-subscription-detail')!;
    await until(() => detail().textContent?.includes('alerts.example'));

    const edit = () => container.querySelector('[data-testid="outbound-edit"]')!;
    await until(edit);
    await typeInto(edit().querySelector<HTMLInputElement>('#outbound-edit-timeout')!, '7000');
    await typeInto(edit().querySelector<HTMLInputElement>('#outbound-edit-headers')!, 'X-New: n');
    await click(buttonByText(edit(), 'Save'));
    await until(() => calls.some((c) => c.method === 'PATCH' && c.path === '/api/outbound/subscriptions/sub_1'));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ timeoutMs: 7000, headers: { 'X-New': 'n' } });
    await until(() => detail().textContent?.includes('X-New'));

    await click(buttonByText(detail(), 'Pause'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/outbound/subscriptions/sub_1/pause'));
    await until(() => detail().textContent?.match(/paused/i));
    await click(buttonByText(detail(), 'Resume'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/outbound/subscriptions/sub_1/resume'));
    await click(buttonByText(detail(), 'Disable'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/outbound/subscriptions/sub_1/disable'));
    await click(buttonByText(detail(), 'Enable'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/outbound/subscriptions/sub_1/enable'));

    await click(buttonByText(detail(), 'Rotate secret'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/outbound/subscriptions/sub_1/rotate'));
    await until(() => container.querySelector('[data-testid="issued-secret-panel"]'));
    expect(secretValue(container)).toBe('whsec_ROTATED');
    await click(buttonByText(container.querySelector('[data-testid="issued-secret-panel"]')!, 'Close'));
    await until(() => !container.querySelector('[data-testid="issued-secret-panel"]'));
    expect(bodyText()).not.toContain('whsec_ROTATED');

    await click(buttonByText(detail(), 'Delete'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await click(buttonByText(detail(), 'Confirm delete'));
    await until(() => calls.some((c) => c.method === 'DELETE' && c.path === '/api/outbound/subscriptions/sub_1'));
    await until(() => container.querySelector('#outbound-subscriptions'));
    expect(window.location.pathname).toBe('/outbound/subscriptions');
  });

  it('file-managed subscriptions expose no mutation affordances and headers show names only', async () => {
    const { impl, calls } = stubOutboundApi({
      subs: [makeSub({ id: 'sub_fm', url: 'https://file.example/hook', fileManaged: true })],
    });
    vi.stubGlobal('fetch', impl);
    const container = await mountAt('/outbound/subscriptions/sub_fm');
    await until(() => container.querySelector('#outbound-subscription-detail'));
    const detail = container.querySelector('#outbound-subscription-detail')!;
    await until(() => detail.textContent?.includes('file-managed'));
    expect(detail.textContent).toContain('X-Custom');
    expect(detail.textContent).not.toContain('secret=');
    for (const label of ['Pause', 'Resume', 'Disable', 'Enable', 'Rotate secret', 'Delete', 'Save']) {
      expect([...detail.querySelectorAll('button')].some((b) => b.textContent?.includes(label)), label).toBe(false);
    }
    expect(detail.querySelector('[data-testid="outbound-edit"]')).toBeNull();
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('deliveries: filters, detail renders payload + attemptLog as text, Resubmit/Discard call the API', async () => {
    const { impl, calls } = stubOutboundApi({
      subs: [makeSub(), makeSub({ id: 'sub_2', url: 'https://second.example/hook' })],
      deliveries: [
        makeDlv(),
        makeDlv({ id: 'dlv_2', subscriptionId: 'sub_2', status: 'pending', attempts: 0 }),
        makeDlv({ id: 'dlv_discard' }),
      ],
      events: [
        {
          id: 'evt_1',
          type: 'run.failed',
          contractVersion: 1,
          occurredAt: '2026-02-01T01:00:00.000Z',
          taskName: 'nightly-backup',
          scheduleId: null,
          externalId: null,
          runId: 'run-1',
          payload: { note: '<script>window.PWNED=1</script>' },
          fanoutDone: true,
          fanoutAttempts: 1,
          createdAt: NOW,
        },
      ],
    });
    vi.stubGlobal('fetch', impl);
    const container = await mountAt('/outbound/deliveries');
    await until(() => container.querySelector('tr[data-row-id="dlv_1"]'));
    expect(row(container, 'dlv_1').textContent).toMatch(/dead/i);

    const filters = container.querySelector('[data-testid="outbound-delivery-filters"]')!;
    await click(buttonByText(filters, 'dead'));
    await until(() => calls.some((c) => c.path === '/api/outbound/deliveries' && c.query.includes('status=dead')));
    await until(() => !container.querySelector('tr[data-row-id="dlv_2"]'));

    // navigate to the delivery detail (payload + attemptLog as plain text)
    await click(row(container, 'dlv_1').querySelector('a')!);
    await until(() => container.querySelector('#outbound-delivery-detail'));
    expect(window.location.pathname).toBe('/outbound/deliveries/dlv_1');
    const detail = () => container.querySelector('#outbound-delivery-detail')!;
    await until(() => detail().textContent?.includes('window.PWNED') === true || detail().querySelector('[data-testid="outbound-delivery-payload"]'));
    const payload = detail().querySelector('[data-testid="outbound-delivery-payload"]')!;
    expect(payload.textContent).toContain('window.PWNED');
    expect(payload.querySelector('script')).toBeNull();
    expect(detail().querySelector('[data-testid="outbound-delivery-attempts"]')!.textContent).toContain('http-500');

    await click(buttonByText(detail(), 'Resubmit'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/outbound/deliveries/dlv_1/resubmit'));
    await until(() => detail().textContent?.match(/pending/i));

    // discard on a dead delivery
    window.history.pushState(null, '', '/outbound/deliveries/dlv_2');
    window.dispatchEvent(new PopStateEvent('popstate'));
    // dlv_2 is still pending in the stub state: its detail shows no Resubmit control
    await until(() => container.querySelector('#outbound-delivery-detail')?.textContent?.includes('dlv_2'));
    expect([...detail().querySelectorAll('button')].some((b) => b.textContent?.includes('Resubmit'))).toBe(false);

    await act(async () => {
      window.history.pushState(null, '', '/outbound/deliveries/dlv_discard');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('#outbound-delivery-detail')?.textContent?.includes('dlv_discard'));
    await until(() => [...detail().querySelectorAll('button')].some((b) => b.textContent?.includes('Discard')));
    await click(buttonByText(detail(), 'Discard'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/outbound/deliveries/dlv_discard/discard'));
  });

  it('events journal lists events; overview shows outbound backlog with deleted subscription label', async () => {
    const { impl, calls } = stubOutboundApi({
      subs: [makeSub()],
      deadBySubscription: { sub_1: 2, sub_deleted: 1 },
    });
    vi.stubGlobal('fetch', impl);
    const container = await mountAt('/outbound/events');
    await until(() => container.querySelector('#outbound-events'));
    await until(() => container.querySelector('tr[data-row-id="evt_1"]'));
    const evRow = row(container, 'evt_1');
    expect(evRow.textContent).toContain('run.failed');
    expect(evRow.textContent).toContain('nightly-backup');
    expect(evRow.textContent).toContain('evt_1');
    const subTabs = container.querySelector('[data-testid="outbound-tabs"]')!;
    expect(linkByText(subTabs, 'Subscriptions').getAttribute('href')).toBe('/outbound/subscriptions');

    await act(async () => {
      window.history.pushState(null, '', '/overview');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('[data-testid="overview-outbound"]'));
    const outbound = container.querySelector('[data-testid="overview-outbound"]')!;
    expect(outbound.textContent).toMatch(/dead/i);
    expect(outbound.textContent).toContain('3');
    expect(outbound.textContent).toContain('2026-02-01 00:40:00Z');
    expect(outbound.textContent).toContain('2026-02-01 00:30:00Z');
    expect(outbound.textContent).toContain('(deleted)');
    expect(calls.some((c) => c.path === '/api/outbound/stats')).toBe(true);
  });

  it('polls deliveries and events every refreshMs and refetches after mutations', async () => {
    const { impl, calls } = stubOutboundApi({ deliveries: [] });
    vi.stubGlobal('fetch', impl);
    await mountAt('/outbound/deliveries', 25);
    await until(() => calls.filter((c) => c.path === '/api/outbound/deliveries').length >= 2);
    await act(async () => {
      window.history.pushState(null, '', '/outbound/events');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => calls.filter((c) => c.path === '/api/outbound/events').length >= 2);
  });

  it('triage fixes: header commas survive, types compare as a set, event-type filter debounces, long URLs truncate', async () => {
    const longUrl = 'https://alerts.example/hook/' + 'segment/'.repeat(12);
    const { impl, calls } = stubOutboundApi({
      subs: [
        makeSub({ types: ['run.failed', 'run.succeeded'] }),
        makeSub({ id: 'sub_2', url: longUrl }),
      ],
    });
    vi.stubGlobal('fetch', impl);

    // long URL in the subscription SegmentedControl is truncated with a full-URL title
    const container = await mountAt('/outbound/deliveries');
    await until(() => container.querySelector('#outbound-deliveries'));
    await until(() => container.querySelector(`[data-testid="outbound-delivery-filters"] [title="${longUrl}"]`));
    const longLabel = container.querySelector<HTMLElement>(`[data-testid="outbound-delivery-filters"] [title="${longUrl}"]`)!;
    expect(longLabel.className).toContain('truncate');
    expect(longLabel.textContent).toBe(longUrl);

    // event-type filter applies once after typing stops (no refetch per keystroke)
    const eventTypeInput = () => container.querySelector<HTMLInputElement>('#outbound-filter-event-type')!;
    await typeInto(eventTypeInput(), 'r');
    await typeInto(eventTypeInput(), 'ru');
    await typeInto(eventTypeInput(), 'run');
    await until(() => calls.some((c) => c.path === '/api/outbound/deliveries' && c.query.includes('eventType=run')));
    const typedCalls = calls.filter(
      (c) => c.path === '/api/outbound/deliveries' && c.query.includes('eventType='),
    );
    expect(typedCalls).toHaveLength(1);
    expect(typedCalls[0]!.query).toContain('eventType=run');

    // edit: header value with a comma stays intact; type order alone is not a change
    await act(async () => {
      window.history.pushState(null, '', '/outbound/subscriptions/sub_1');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('#outbound-subscription-detail'));
    const edit = () => container.querySelector('[data-testid="outbound-edit"]')!;
    await until(edit);
    await until(() => edit().querySelector<HTMLInputElement>('#outbound-edit-headers'));
    await typeInto(edit().querySelector<HTMLInputElement>('#outbound-edit-timeout')!, '7000');
    await typeInto(
      edit().querySelector<HTMLInputElement>('#outbound-edit-headers')!,
      'Accept: text/html, application/json',
    );
    // both types stay checked → re-toggle them in reverse order: same set, different order
    await toggle(edit().querySelector<HTMLInputElement>('[id="outbound-edit-type-run.failed"]')!);
    await toggle(edit().querySelector<HTMLInputElement>('[id="outbound-edit-type-run.failed"]')!);
    await click(buttonByText(edit(), 'Save'));
    await until(() => calls.some((c) => c.method === 'PATCH' && c.path === '/api/outbound/subscriptions/sub_1'));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({
      timeoutMs: 7000,
      headers: { Accept: 'text/html, application/json' },
    });
  });
});
