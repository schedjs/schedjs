// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

interface KeyRow {
  id: string;
  label: string;
  prefix?: string;
  scope: 'trigger' | 'viewer' | 'operator' | 'admin';
  taskName?: string | null;
  subjectUserId?: string | null;
  createdAt?: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
  lastUsedAt?: string | null;
}

interface Call {
  method: string;
  path: string;
  query: string;
  body?: unknown;
}

function stubKeysApi(initial: KeyRow[], overrides: { issueError?: number } = {}) {
  const keys: KeyRow[] = initial.map((k) => ({ ...k }));
  const calls: Call[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, query: url.search, ...(body !== undefined ? { body } : {}) });
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

    if (url.pathname === '/api/me') return json({ subject: { kind: 'user', role: 'admin', login: 'root' } });
    if (url.pathname === '/api/health') return json({ ok: true });
    if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
    if (url.pathname === '/api/runs') return json({ runs: [] });
    if (url.pathname === '/api/schedules') return json({ schedules: [] });
    if (url.pathname === '/api/tasks') return json({ tasks: [] });
    if (url.pathname === '/api/sources') return json({ sources: [] });
    if (url.pathname === '/api/secrets') return json({ secrets: [] });
    if (url.pathname === '/api/policy') return json({ global: null, drift: false });
    if (url.pathname === '/api/keys' && method === 'GET') {
      const scope = url.searchParams.get('scope');
      const taskName = url.searchParams.get('taskName');
      const subjectUserId = url.searchParams.get('subjectUserId');
      const filtered = keys.filter(
        (k) =>
          (scope === null || k.scope === scope) &&
          (taskName === null || k.taskName === taskName) &&
          (subjectUserId === null || k.subjectUserId === subjectUserId),
      );
      return json({ keys: filtered });
    }
    if (url.pathname === '/api/keys' && method === 'POST') {
      if (overrides.issueError) return json({ error: 'bad-request' }, overrides.issueError);
      const created: KeyRow = {
        id: 'k-new',
        label: body.label,
        prefix: 'abcd1234',
        scope: body.scope,
        taskName: body.taskName ?? null,
        createdAt: '2026-02-01T00:00:00.000Z',
        expiresAt: body.expiresAt ?? null,
        revokedAt: null,
        lastUsedAt: null,
      };
      keys.push(created);
      return json({ key: created, plaintext: 'sched_ONE-TIME-SECRET' }, 201);
    }
    const revoke = /^\/api\/keys\/([^/]+)\/revoke$/.exec(url.pathname);
    if (revoke && method === 'POST') {
      const target = keys.find((k) => k.id === decodeURIComponent(revoke[1]!));
      if (target) target.revokedAt = '2026-02-02T00:00:00.000Z';
      return new Response(null, { status: 204 });
    }
    return json({ error: 'not found' }, 404);
  });
  return { impl, calls, keys };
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

async function mountKeys(path = '/access/keys') {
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
  const btn = [...scope.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
  expect(btn, 'button ' + label).toBeTruthy();
  return btn as HTMLButtonElement;
}

function pickSegment(scope: ParentNode, label: string) {
  const item = [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  expect(item, 'segment ' + label).toBeTruthy();
  return item!;
}

describe('Keys screen (task:5854)', () => {
  it('lists key metadata with scope/state and no hash or plaintext', async () => {
    const { impl } = stubKeysApi([
      { id: 'k1', label: 'ci-runner', prefix: 'aaaa1111', scope: 'trigger', taskName: 'nightly', expiresAt: null, revokedAt: null },
      { id: 'k2', label: 'readonly', prefix: 'bbbb2222', scope: 'viewer', expiresAt: '2026-01-01T00:00:00.000Z', revokedAt: '2025-12-31T00:00:00.000Z' },
      { id: 'k3', label: 'stale', prefix: 'cccc3333', scope: 'admin', expiresAt: '2020-01-01T00:00:00.000Z', revokedAt: null },
    ]);
    vi.stubGlobal('fetch', impl);
    const container = await mountKeys();

    await until(() => container.querySelector('tr[data-row-id="k1"]'));
    const triggerRow = container.querySelector('tr[data-row-id="k1"]')!;
    expect(triggerRow.textContent).toContain('trigger');
    expect(triggerRow.textContent).toContain('nightly');
    expect(triggerRow.textContent).toContain('sched_aaaa1111*****');
    expect(container.querySelector('tr[data-row-id="k2"]')!.textContent).toContain('sched_bbbb2222*****');
    const viewerRow = container.querySelector('tr[data-row-id="k2"]')!;
    expect(viewerRow.textContent).toContain('viewer');
    expect(viewerRow.textContent).toMatch(/revoked/i);
    expect(container.querySelector('tr[data-row-id="k3"]')!.textContent).toContain('expired');
    expect(text()).not.toContain('keyHash');
    // the masked key column carries the scheme + stored prefix only — never a secret body
    expect(text()).not.toMatch(/sched_(tk|ak)_[A-Za-z0-9_-]{20,}/);
  });

  it('applies the scope filter as soon as a segment is picked (no Apply needed)', async () => {
    const { impl, calls } = stubKeysApi([
      { id: 'k1', label: 'ci-runner', scope: 'trigger', taskName: 'nightly' },
      { id: 'k2', label: 'readonly', scope: 'viewer' },
      { id: 'k3', label: 'boss', scope: 'admin' },
    ]);
    vi.stubGlobal('fetch', impl);
    const container = await mountKeys();
    await until(() => container.querySelector('tr[data-row-id="k2"]'));

    const filterForm = container.querySelector('#keys-filter')!;
    await click(pickSegment(filterForm, 'admin'));

    await until(() => calls.some((c) => c.method === 'GET' && c.path === '/api/keys' && c.query.includes('scope=admin')));
    await until(() => container.querySelector('tr[data-row-id="k3"]') && !container.querySelector('tr[data-row-id="k2"]'));
  });

  it('filters keys by scope and taskName through query params', async () => {
    const { impl, calls } = stubKeysApi([
      { id: 'k1', label: 'ci-runner', scope: 'trigger', taskName: 'nightly' },
      { id: 'k2', label: 'readonly', scope: 'viewer' },
    ]);
    vi.stubGlobal('fetch', impl);
    const container = await mountKeys();
    await until(() => container.querySelector('tr[data-row-id="k2"]'));

    const filterForm = container.querySelector('#keys-filter')!;
    await click(pickSegment(filterForm, 'trigger'));
    await typeInto(filterForm.querySelector<HTMLInputElement>('#keys-filter-task')!, 'nightly');

    await until(() =>
      calls.some((c) => c.method === 'GET' && c.path === '/api/keys' && c.query.includes('scope=trigger') && c.query.includes('taskName=nightly')),
    );
    await until(() => !container.querySelector('tr[data-row-id="k2"]'));
    expect(container.querySelector('tr[data-row-id="k1"]')).toBeTruthy();

    await typeInto(filterForm.querySelector<HTMLInputElement>('#keys-filter-subject')!, 'u-42');
    await until(() =>
      calls.some(
        (c) =>
          c.method === 'GET' &&
          c.path === '/api/keys' &&
          c.query.includes('scope=trigger') &&
          c.query.includes('taskName=nightly') &&
          c.query.includes('subjectUserId=u-42'),
      ),
    );
  });

  it('trigger key requires taskName client-side; created key plaintext is shown once and then discarded', async () => {
    const { impl, calls } = stubKeysApi([]);
    vi.stubGlobal('fetch', impl);
    const container = await mountKeys('/access/keys/new');
    await until(() => container.querySelector('#keys-create'));

    const form = container.querySelector('#keys-create')!;
    await typeInto(form.querySelector<HTMLInputElement>('#key-label')!, 'my-key');
    await click(pickSegment(form, 'trigger'));
    await click(buttonByText(form, 'Issue key'));

    await until(() => container.querySelector('[data-testid="keys-create-error"]'));
    expect(container.querySelector('[data-testid="keys-create-error"]')!.textContent).toContain('taskName');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/keys')).toBe(false);

    await typeInto(form.querySelector<HTMLInputElement>('#key-task')!, 'nightly');
    await click(buttonByText(form, 'Issue key'));

    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/keys'));
    const createCall = calls.find((c) => c.method === 'POST' && c.path === '/api/keys')!;
    expect(createCall.body).toEqual({ label: 'my-key', scope: 'trigger', taskName: 'nightly' });

    // plaintext is shown exactly once in the reveal panel
    await until(() => container.querySelector('[data-testid="issued-secret-panel"]'));
    expect(container.querySelector<HTMLInputElement>('[data-testid="issued-secret-panel"] input')!.value).toContain(
      'sched_ONE-TIME-SECRET',
    );

    // closing the panel drops the plaintext for good
    await click(buttonByText(container.querySelector('[data-testid="issued-secret-panel"]')!, 'Close'));
    expect(text()).not.toContain('sched_ONE-TIME-SECRET');
    expect(container.querySelector('[data-testid="issued-secret-panel"]')).toBeNull();
  });

  it('role key create omits taskName/expiresAt when unset; server 400 shows a readable error', async () => {
    const state = { issueError: 0 };
    const { impl, calls } = stubKeysApi([], state);
    vi.stubGlobal('fetch', impl);
    const container = await mountKeys('/access/keys/new');
    await until(() => container.querySelector('#keys-create'));

    const form = container.querySelector('#keys-create')!;
    await typeInto(form.querySelector<HTMLInputElement>('#key-label')!, 'ops-key');
    await click(pickSegment(form, 'operator'));
    await click(buttonByText(form, 'Issue key'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/keys'));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ label: 'ops-key', scope: 'operator' });
    await click(buttonByText(container.querySelector('[data-testid="issued-secret-panel"]')!, 'Close'));
    // closing the reveal closes the create dialog; reopen it for the next attempt
    await until(() => !container.querySelector('[data-testid="keys-new-dialog"]'));
    await click(buttonByText(container.querySelector('#keys')!, 'New key'));
    await until(() => container.querySelector('#keys-create'));
    const reopenForm = container.querySelector('#keys-create')!;

    // server rejects with 400 → readable message, no plaintext panel
    (state as { issueError: number }).issueError = 400;
    await typeInto(reopenForm.querySelector<HTMLInputElement>('#key-label')!, 'bad-key');
    await click(buttonByText(reopenForm, 'Issue key'));
    await until(() => container.querySelector('[data-testid="keys-note"]'));
    expect(container.querySelector('[data-testid="keys-note"]')!.textContent).toMatch(/invalid input/i);
    expect(container.querySelector('[data-testid="issued-secret-panel"]')).toBeNull();
  });

  it('expiry is a date picker field, not a free-text ISO input', async () => {
    const { impl } = stubKeysApi([]);
    vi.stubGlobal('fetch', impl);
    const container = await mountKeys('/access/keys/new');
    await until(() => container.querySelector('#keys-create'));
    const form = container.querySelector('#keys-create')!;
    expect(form.querySelector('#key-expires')).toBeNull();
    expect(form.querySelector('[data-slot="date-picker-field"]')).toBeTruthy();
  });

  it('the one-time secret is dropped when leaving the Keys screen', async () => {
    const { impl } = stubKeysApi([]);
    vi.stubGlobal('fetch', impl);
    const container = await mountKeys('/access/keys/new');
    await until(() => container.querySelector('#keys-create'));
    const form = container.querySelector('#keys-create')!;
    await typeInto(form.querySelector<HTMLInputElement>('#key-label')!, 'tmp');
    await click(buttonByText(form, 'Issue key'));
    await until(() => container.querySelector('[data-testid="issued-secret-panel"]'));

    await act(async () => {
      window.history.pushState(null, '', '/overview');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('#overview'));
    await act(async () => {
      window.history.pushState(null, '', '/access/keys/new');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('#keys-create'));
    expect(container.querySelector('[data-testid="issued-secret-panel"]')).toBeNull();
    expect(text()).not.toContain('sched_ONE-TIME-SECRET');
  });

  it('revoke is two-step: first click arms, second click posts /keys/{id}/revoke', async () => {
    const { impl, calls } = stubKeysApi([{ id: 'k1', label: 'ci-runner', scope: 'trigger', taskName: 'nightly' }]);
    vi.stubGlobal('fetch', impl);
    const container = await mountKeys();
    await until(() => container.querySelector('tr[data-row-id="k1"]'));

    const row = () => container.querySelector('tr[data-row-id="k1"]')!;
    await click(buttonByText(row(), 'Revoke'));
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/revoke'))).toBe(false);

    await click(buttonByText(row(), 'Confirm revoke'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/keys/k1/revoke'));
    await until(() => row().textContent?.match(/revoked/i));
  });
});
