// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

interface UserRow {
  id: string;
  login: string;
  role: 'admin' | 'operator' | 'viewer';
  createdAt?: string;
  disabledAt?: string | null;
  lastLoginAt?: string | null;
}

interface Stub {
  users: UserRow[];
  calls: Array<{ method: string; path: string; body?: unknown }>;
}

function stubUsersApi(
  initial: UserRow[],
  overrides: {
    createError?: number;
    updateError?: number;
    me?: { kind: string; role: string; login?: string };
  } = {},
) {
  const users: UserRow[] = initial.map((u) => ({ ...u }));
  const calls: Stub['calls'] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, ...(body !== undefined ? { body } : {}) });
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    const noContent = () => new Response(null, { status: 204 });

    if (url.pathname === '/api/me') return json({ subject: overrides.me ?? { kind: 'user', role: 'admin', login: 'root' } });
    if (url.pathname === '/api/health') return json({ ok: true });
    if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
    if (url.pathname === '/api/runs') return json({ runs: [] });
    if (url.pathname === '/api/schedules') return json({ schedules: [] });
    if (url.pathname === '/api/tasks') return json({ tasks: [] });
    if (url.pathname === '/api/sources') return json({ sources: [] });
    if (url.pathname === '/api/secrets') return json({ secrets: [] });
    if (url.pathname === '/api/policy') return json({ global: null, drift: false });
    if (url.pathname === '/api/users' && method === 'GET') return json({ users });
    if (url.pathname === '/api/users' && method === 'POST') {
      if (overrides.createError) {
        const code = overrides.createError === 400 ? 'bad-request' : 'login-exists';
        return json({ error: code }, overrides.createError);
      }
      const created: UserRow = { id: 'u-new', login: body.login, role: body.role, createdAt: '2026-02-01T00:00:00.000Z', disabledAt: null, lastLoginAt: null };
      users.push(created);
      return json({ user: created }, 201);
    }
    const userMatch = /^\/api\/users\/([^/]+)(?:\/(password|sessions\/revoke))?$/.exec(url.pathname);
    if (userMatch) {
      const id = decodeURIComponent(userMatch[1]!);
      const action = userMatch[2] ?? '';
      const target = users.find((u) => u.id === id);
      if (action === 'password' && method === 'POST') return noContent();
      if (action === 'sessions/revoke' && method === 'POST') return noContent();
      if (method === 'PUT') {
        if (overrides.updateError) return json({ error: 'last-admin' }, overrides.updateError);
        if (target) {
          if (typeof body.role === 'string') target.role = body.role;
          if (typeof body.disabled === 'boolean') target.disabledAt = body.disabled ? '2026-02-01T00:00:00.000Z' : null;
        }
        return json({ user: target });
      }
    }
    return json({ error: 'not found' }, 404);
  });
  return { impl, calls, users };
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

async function mountUsers(path = '/access/users') {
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

describe('Users screen (task:5853)', () => {
  it('lists users with role/state and never renders password material', async () => {
    const { impl } = stubUsersApi([
      { id: 'u1', login: 'root', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', disabledAt: null, lastLoginAt: null },
      { id: 'u2', login: 'bob', role: 'viewer', createdAt: '2026-01-02T00:00:00.000Z', disabledAt: '2026-01-03T00:00:00.000Z', lastLoginAt: null },
    ]);
    vi.stubGlobal('fetch', impl);
    const container = await mountUsers();

    await until(() => container.querySelector('tr[data-row-id="u2"]'));
    expect(container.querySelector('tr[data-row-id="u1"]')!.textContent).toContain('admin');
    expect(container.querySelector('tr[data-row-id="u2"]')!.textContent).toContain('viewer');
    expect(container.querySelector('tr[data-row-id="u2"]')!.textContent).toContain('disabled');
    expect(text()).not.toContain('passwordHash');
    expect(text()).not.toContain('scrypt');
  });

  it('create user validates login and password length before calling the API', async () => {
    const { impl, calls } = stubUsersApi([{ id: 'u1', login: 'root', role: 'admin' }]);
    vi.stubGlobal('fetch', impl);
    const container = await mountUsers('/access/users/new');
    await until(() => container.querySelector('#users-create'));

    const login = container.querySelector<HTMLInputElement>('#new-user-login')!;
    const password = container.querySelector<HTMLInputElement>('#new-user-password')!;
    await typeInto(login, 'Bad Login');
    await typeInto(password, 'short');
    await click(buttonByText(container, 'Create user'));

    await until(() => container.querySelector('[data-testid="users-create-error"]'));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/users')).toBe(false);

    await typeInto(login, 'alice');
    await typeInto(password, 'long-enough-password');
    // pick operator role in the create form
    const createForm = container.querySelector('#users-create')!;
    const operatorItem = [...createForm.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'operator');
    expect(operatorItem).toBeTruthy();
    await click(operatorItem!);
    await click(buttonByText(createForm, 'Create user'));

    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/users'));
    const createCall = calls.find((c) => c.method === 'POST' && c.path === '/api/users')!;
    expect(createCall.body).toEqual({ login: 'alice', password: 'long-enough-password', role: 'operator' });
    // after a successful create the app returns to the list
    await until(() => container.querySelector('tr[data-row-id="u-new"]'));
    // the password is never kept in the DOM after creation
    expect(text()).not.toContain('long-enough-password');
  });

  it('role change, disable/enable, password reset and session revoke hit the right routes', async () => {
    const { impl, calls } = stubUsersApi([
      { id: 'u1', login: 'root', role: 'admin' },
      { id: 'u2', login: 'bob', role: 'viewer' },
    ]);
    vi.stubGlobal('fetch', impl);
    const container = await mountUsers('/access/users/u2');
    const detail = () => container.querySelector('#users-detail')!;
    await until(() => detail()?.textContent?.includes('bob'));

    // change bob's role to operator via the segmented control on the entity page
    const roleItem = [...detail().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'operator');
    await click(roleItem!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path === '/api/users/u2' && (c.body as { role?: string })?.role === 'operator'));

    // disable then enable
    await click(buttonByText(detail(), 'Disable'));
    await until(() => calls.some((c) => c.method === 'PUT' && c.path === '/api/users/u2' && (c.body as { disabled?: boolean })?.disabled === true));
    await until(() => buttonByText(detail(), 'Enable'));
    await click(buttonByText(detail(), 'Enable'));
    await until(() => calls.some((c) => c.method === 'PUT' && c.path === '/api/users/u2' && (c.body as { disabled?: boolean })?.disabled === false));

    // password reset: short password blocked client-side, valid one posted
    const pw = container.querySelector<HTMLInputElement>('#reset-password-u2')!;
    expect(pw).toBeTruthy();
    await typeInto(pw, 'too-short');
    await click(buttonByText(detail(), 'Save password'));
    expect(calls.some((c) => c.path === '/api/users/u2/password')).toBe(false);
    await until(() => container.querySelector('[data-testid="users-reset-error"]'));
    await typeInto(pw, 'new-long-password-1');
    await click(buttonByText(detail(), 'Save password'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/users/u2/password'));
    expect(calls.find((c) => c.path === '/api/users/u2/password')!.body).toEqual({ password: 'new-long-password-1' });

    // revoke sessions
    await click(buttonByText(detail(), 'Revoke sessions'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/users/u2/sessions/revoke'));

    // list row keeps the two row-level actions (sessions + disable/enable)
    await act(async () => {
      window.history.pushState(null, '', '/access/users');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('tr[data-row-id="u2"]'));
    const row = () => container.querySelector('tr[data-row-id="u2"]')!;
    await click(buttonByText(row(), 'Disable'));
    await until(() => calls.some((c) => c.method === 'PUT' && c.path === '/api/users/u2' && (c.body as { disabled?: boolean })?.disabled === true));
  });

  it('operator never calls GET /users (admin-only screen)', async () => {
    const { impl, calls } = stubUsersApi([{ id: 'u1', login: 'root', role: 'admin' }], {
      me: { kind: 'user', role: 'operator', login: 'op' },
    });
    vi.stubGlobal('fetch', impl);
    window.history.replaceState(null, '', '/access/users');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ root, container });
    await act(async () => {
      root.render(<AdminApp config={{ apiBase: '/api', token: 'k', refreshMs: 0, appBase: '/' }} />);
    });
    await until(() => container.querySelector('[data-testid="subject-role"]'));
    expect(calls.some((c) => c.path === '/api/users')).toBe(false);
    expect(text()).toContain('Access denied');
  });

  it('shows readable errors for duplicate login and last-admin conflicts', async () => {
    const errors = { createError: 409, updateError: 409 };
    const { impl } = stubUsersApi([{ id: 'u1', login: 'root', role: 'admin' }], errors);
    vi.stubGlobal('fetch', impl);
    const container = await mountUsers('/access/users/new');
    await until(() => container.querySelector('#users-create'));

    await typeInto(container.querySelector<HTMLInputElement>('#new-user-login')!, 'root');
    await typeInto(container.querySelector<HTMLInputElement>('#new-user-password')!, 'long-enough-password');
    await click(buttonByText(container, 'Create user'));
    await until(() => container.querySelector('[data-testid="users-note"]'));
    expect(container.querySelector('[data-testid="users-note"]')!.textContent).toMatch(/exists/i);

    // last-admin conflict on the list row action surfaces on the list screen
    await act(async () => {
      window.history.pushState(null, '', '/access/users');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('tr[data-row-id="u1"]'));
    await click(buttonByText(container.querySelector('tr[data-row-id="u1"]')!, 'Disable'));
    await until(() => container.querySelector('[data-testid="users-note"]')?.textContent?.match(/last active admin/i));

    // bad-request (400) maps to a readable validation message
    errors.createError = 400;
    await act(async () => {
      window.history.pushState(null, '', '/access/users/new');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => container.querySelector('#users-create'));
    await typeInto(container.querySelector<HTMLInputElement>('#new-user-login')!, 'carol');
    await typeInto(container.querySelector<HTMLInputElement>('#new-user-password')!, 'long-enough-password');
    await click(buttonByText(container, 'Create user'));
    await until(() => container.querySelector('[data-testid="users-note"]')?.textContent?.match(/invalid input/i));
  });
});
