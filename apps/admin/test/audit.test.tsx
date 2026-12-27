// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

interface AuditRow {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  sourceId?: string | null;
  taskName?: string | null;
  detail?: string | null;
}

interface Call {
  method: string;
  path: string;
  query: string;
}

function stubAuditApi(
  events: AuditRow[],
  overrides: { status?: number; me?: { kind: string; role: string; login?: string } } = {},
) {
  const calls: Call[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    calls.push({ method, path: url.pathname, query: url.search });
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
    if (url.pathname === '/api/audit') {
      if (overrides.status) return json({ error: 'forbidden' }, overrides.status);
      const actor = url.searchParams.get('actor');
      const action = url.searchParams.get('action');
      const filtered = events.filter(
        (e) => (actor === null || e.actor === actor) && (action === null || e.action === action),
      );
      return json({ events: filtered });
    }
    return json({ error: 'not found' }, 404);
  });
  return { impl, calls };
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

async function mountAudit() {
  window.history.replaceState(null, '', '/access/audit');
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
  const btn = [...scope.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
  expect(btn, 'button ' + label).toBeTruthy();
  return btn as HTMLButtonElement;
}

describe('Audit screen (task:5855)', () => {
  it('lists audit events with at, actor, action, target and detail; empty state works', async () => {
    const { impl } = stubAuditApi([
      {
        id: 'a1',
        at: '2026-02-01T10:00:00.000Z',
        actor: 'user:u1',
        action: 'key.issue',
        taskName: 'nightly',
        detail: '{"result":"viewer"}',
      },
      { id: 'a2', at: '2026-02-01T11:00:00.000Z', actor: null, action: 'auth.login.fail', sourceId: 'src1', detail: null },
    ]);
    vi.stubGlobal('fetch', impl);
    const container = await mountAudit();

    await until(() => container.querySelector('tr[data-row-id="a1"]'));
    const row1 = container.querySelector('tr[data-row-id="a1"]')!;
    expect(row1.textContent).toContain('2026-02-01 10:00:00Z');
    expect(row1.textContent).toContain('user:u1');
    expect(row1.textContent).toContain('key.issue');
    expect(row1.textContent).toContain('nightly');
    // detail lives in the expanded row
    await click(container.querySelector('button[aria-label="Expand row a1"]')!);
    await until(() => container.querySelector('[data-expanded-for="a1"]'));
    // detail is pretty-printed JSON inside the expanded row
    expect(container.querySelector('[data-expanded-for="a1"]')!.textContent).toContain('"result": "viewer"');
    const row2 = container.querySelector('tr[data-row-id="a2"]')!;
    expect(row2.textContent).toContain('auth.login.fail');
    expect(row2.textContent).toContain('src1');
  });

  it('empty audit shows a friendly state and no rows', async () => {
    const { impl } = stubAuditApi([]);
    vi.stubGlobal('fetch', impl);
    const container = await mountAudit();
    await until(() => text().includes('No audit events.'));
    expect(container.querySelector('tr[data-row-id]')).toBeNull();
  });

  it('filters map to actor/action/limit query params; from/to are date pickers', async () => {
    const { impl, calls } = stubAuditApi([
      { id: 'a1', at: '2026-02-01T10:00:00.000Z', actor: 'user:u1', action: 'key.issue' },
      { id: 'a2', at: '2026-02-01T11:00:00.000Z', actor: 'user:u2', action: 'key.revoke' },
    ]);
    vi.stubGlobal('fetch', impl);
    const container = await mountAudit();
    await until(() => container.querySelector('tr[data-row-id="a1"]'));

    const form = container.querySelector('#audit-filter')!;
    expect(form.querySelectorAll('[data-slot="date-picker-field"]').length).toBe(2);
    await typeInto(form.querySelector<HTMLInputElement>('#audit-filter-actor')!, 'user:u1');
    await typeInto(form.querySelector<HTMLInputElement>('#audit-filter-action')!, 'key.issue');
    await typeInto(form.querySelector<HTMLInputElement>('#audit-filter-limit')!, '25');

    await until(() =>
      calls.some(
        (c) =>
          c.method === 'GET' &&
          c.path === '/api/audit' &&
          c.query.includes('actor=user%3Au1') &&
          c.query.includes('action=key.issue') &&
          c.query.includes('limit=25'),
      ),
    );
    await until(() => !container.querySelector('tr[data-row-id="a2"]'));
    expect(container.querySelector('tr[data-row-id="a1"]')).toBeTruthy();
  });

  it('rejects a bad limit client-side and Reset clears filters', async () => {
    const { impl, calls } = stubAuditApi([{ id: 'a1', at: '2026-02-01T10:00:00.000Z', actor: 'user:u1', action: 'key.issue' }]);
    vi.stubGlobal('fetch', impl);
    const container = await mountAudit();
    await until(() => container.querySelector('tr[data-row-id="a1"]'));
    const form = container.querySelector('#audit-filter')!;
    const before = calls.filter((c) => c.path === '/api/audit').length;

    await typeInto(form.querySelector<HTMLInputElement>('#audit-filter-limit')!, '0');
    await until(() => container.querySelector('[data-testid="audit-filter-error"]'));
    expect(container.querySelector('[data-testid="audit-filter-error"]')!.textContent).toContain('limit');
    expect(calls.filter((c) => c.path === '/api/audit').length).toBe(before);

    await typeInto(form.querySelector<HTMLInputElement>('#audit-filter-limit')!, '');
    await typeInto(form.querySelector<HTMLInputElement>('#audit-filter-actor')!, 'user:u1');
    await until(() => calls.filter((c) => c.path === '/api/audit' && c.query.includes('actor=')).length > 0);
    await click(buttonByText(form, 'Reset'));
    await until(() => calls.filter((c) => c.path === '/api/audit' && c.query === '').length > 0);
  });

  it('API error is shown and operator never calls GET /audit', async () => {
    const { impl } = stubAuditApi([], { status: 403 });
    vi.stubGlobal('fetch', impl);
    const container = await mountAudit();
    await until(() => container.querySelector('[data-testid="audit-load-error"]'));
    expect(container.querySelector('[data-testid="audit-load-error"]')!.textContent).toContain('forbidden');

    await act(async () => roots.pop()!.root.unmount());
    document.body.innerHTML = '';
    const op = stubAuditApi([], { me: { kind: 'user', role: 'operator', login: 'op' } });
    vi.stubGlobal('fetch', op.impl);
    const c2 = await mountAudit();
    await until(() => c2.querySelector('[data-testid="subject-role"]'));
    expect(op.calls.some((c) => c.path === '/api/audit')).toBe(false);
    expect(text()).toContain('Access denied');
  });
});
