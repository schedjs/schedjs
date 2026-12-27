// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

interface StubState {
  meStatus: number;
  subject: { kind: string; role: string; login?: string; label?: string } | null;
  loginStatus?: number;
  role?: string;
}

interface Call {
  method: string;
  path: string;
  body?: unknown;
  credentials?: RequestCredentials;
  authorization?: string;
}

function stubApi(state: StubState) {
  const calls: Call[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      method,
      path: url.pathname + url.search,
      ...(parsedBody !== undefined ? { body: parsedBody } : {}),
      ...(init?.credentials !== undefined ? { credentials: init.credentials } : {}),
      ...(headers.authorization ? { authorization: headers.authorization } : {}),
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    if (url.pathname === '/api/auth/login' && method === 'POST') {
      if ((state.loginStatus ?? 200) !== 200) return json({ error: 'unauthorized' }, state.loginStatus!);
      state.meStatus = 200;
      state.subject = { kind: 'user', role: state.role ?? 'operator', login: String((parsedBody as { login?: string }).login ?? '') };
      return json({ user: { id: 'u1', login: state.subject.login } });
    }
    if (url.pathname === '/api/auth/logout' && method === 'POST') {
      state.meStatus = 401;
      state.subject = null;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/api/me') {
      if (state.meStatus !== 200 || state.subject === null) return json({ error: 'unauthorized' }, 401);
      return json({ subject: state.subject });
    }
    if (url.pathname === '/api/health') return json({ ok: true, version: '9.9.9' });
    if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
    if (url.pathname === '/api/runs') return json({ runs: [] });
    if (url.pathname === '/api/schedules') return json({ schedules: [] });
    if (url.pathname === '/api/tasks') return json({ tasks: [] });
    if (url.pathname === '/api/sources') return json({ sources: [] });
    if (url.pathname === '/api/secrets') return json({ secrets: [] });
    if (url.pathname === '/api/policy') return json({ global: null, drift: false });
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
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function mountAt(config: { apiBase: string; token: string; refreshMs: number }, path = '/') {
  window.history.replaceState(null, '', path);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => {
    root.render(<AdminApp config={{ ...config, appBase: '/' }} />);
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

async function fillLogin(login: string, password: string) {
  const loginInput = document.querySelector<HTMLInputElement>('#login-input');
  const passwordInput = document.querySelector<HTMLInputElement>('#password-input');
  expect(loginInput, 'login input').toBeTruthy();
  expect(passwordInput, 'password input').toBeTruthy();
  await act(async () => {
    setInput(loginInput!, login);
    setInput(passwordInput!, password);
  });
}

async function click(selectorOrEl: string | Element) {
  const el = typeof selectorOrEl === 'string' ? document.querySelector<HTMLElement>(selectorOrEl) : selectorOrEl;
  expect(el, 'clickable ' + String(selectorOrEl)).toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
  });
}

describe('auth shell (task:5852)', () => {
  it('shows the login form on 401 /me without a token, logs in via cookie and gates admin nav by role', async () => {
    const state: StubState = { meStatus: 401, subject: null, role: 'operator' };
    const { impl, calls } = stubApi(state);
    vi.stubGlobal('fetch', impl);

    const container = await mountAt({ apiBase: '/api', token: '', refreshMs: 0 });

    await until(() => container.querySelector('#login-input'));
    // no shell / admin nav leaks before login
    expect(container.querySelector('a[href="/access/users"]')).toBeNull();
    expect(container.querySelector('#runs')).toBeNull();

    await fillLogin('alice', 'correct-horse-battery');
    await click('button[type="submit"]');

    await until(() => container.querySelector('[data-testid="subject-role"]'));
    const loginCall = calls.find((c) => c.method === 'POST' && c.path === '/api/auth/login');
    expect(loginCall).toBeTruthy();
    expect(loginCall!.body).toEqual({ login: 'alice', password: 'correct-horse-battery' });
    expect(loginCall!.credentials).toBe('include');
    // cookie mode sends no Bearer header, before and after login
    const meCalls = calls.filter((c) => c.path === '/api/me');
    expect(meCalls.length).toBeGreaterThanOrEqual(2);
    expect(meCalls.at(-1)!.authorization).toBeUndefined();
    expect(meCalls.at(-1)!.credentials).toBe('include');

    // operator: shell rendered, role visible, admin group hidden
    await until(() => container.querySelector('a[href="/schedules"]'));
    expect(container.querySelector('#login-input')).toBeNull();
    expect(container.querySelector('[data-testid="subject-role"]')!.textContent).toContain('operator');
    expect(container.querySelector('[data-testid="subject-role"]')!.textContent).toContain('alice');
    expect(text()).not.toContain('Users');
    expect(text()).not.toContain('Audit');
    // password never rendered
    expect(text()).not.toContain('correct-horse-battery');
  });

  it('logout posts /auth/logout, clears state and returns to the login form', async () => {
    const state: StubState = { meStatus: 200, subject: { kind: 'user', role: 'admin', login: 'root' } };
    const { impl, calls } = stubApi(state);
    vi.stubGlobal('fetch', impl);

    const container = await mountAt({ apiBase: '/api', token: '', refreshMs: 0 });
    await until(() => container.querySelector('[data-testid="subject-role"]'));
    expect(container.querySelector('a[href="/access/users"]')).toBeTruthy();

    // user menu lives in the sidebar footer; sign out is inside it
    await click('[data-testid="user-menu-button"]');
    await until(() => container.querySelector('[data-testid="user-menu"]'));
    const signOut = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('sign out'));
    expect(signOut).toBeTruthy();
    await click(signOut!);

    await until(() => container.querySelector('#login-input'));
    const logoutCall = calls.find((c) => c.method === 'POST' && c.path === '/api/auth/logout');
    expect(logoutCall).toBeTruthy();
    expect(logoutCall!.credentials).toBe('include');
    expect(container.querySelector('a[href="/schedules"]')).toBeNull();
    expect(text()).not.toContain('root');
  });

  it('admin sees the Admin group; operator deep link to /access/users shows an access-denied view', async () => {
    const adminState: StubState = { meStatus: 200, subject: { kind: 'user', role: 'admin', login: 'root' } };
    const adminStub = stubApi(adminState);
    vi.stubGlobal('fetch', adminStub.impl);
    const adminContainer = await mountAt({ apiBase: '/api', token: '', refreshMs: 0 }, '/access/users');
    await until(() => adminContainer.querySelector('[data-testid="subject-role"]'));
    expect(adminContainer.querySelector('a[href="/access/users"]')).toBeTruthy();
    expect(text()).not.toContain('Access denied');
    await act(async () => roots.pop()!.root.unmount());
    document.body.innerHTML = '';

    const operatorState: StubState = { meStatus: 200, subject: { kind: 'user', role: 'operator', login: 'alice' } };
    const operatorStub = stubApi(operatorState);
    vi.stubGlobal('fetch', operatorStub.impl);
    const operatorContainer = await mountAt({ apiBase: '/api', token: '', refreshMs: 0 }, '/access/users');
    await until(() => operatorContainer.querySelector('[data-testid="subject-role"]'));
    expect(operatorContainer.querySelector('a[href="/access/users"]')).toBeNull();
    expect(text()).toContain('Access denied');
  });

  it('keys mode: a saved token never shows the login form even when /me is 401', async () => {
    const state: StubState = { meStatus: 401, subject: null };
    const { impl, calls } = stubApi(state);
    vi.stubGlobal('fetch', impl);

    const container = await mountAt({ apiBase: '/api', token: 'admin-secret', refreshMs: 0 });
    // no login form even in the transient checking phase
    expect(container.querySelector('#login-input')).toBeNull();
    await until(() => container.querySelector('a[href="/schedules"]'));
    expect(container.querySelector('#login-input')).toBeNull();
    const meCall = calls.find((c) => c.path === '/api/me');
    expect(meCall!.authorization).toBe('Bearer admin-secret');
    expect(text()).not.toContain('admin-secret');
  });


  it('keys mode: /me role viewer hides the Admin group in the shell', async () => {
    const state: StubState = { meStatus: 200, subject: { kind: 'key', role: 'viewer', label: 'ro' } };
    const { impl } = stubApi(state);
    vi.stubGlobal('fetch', impl);

    const container = await mountAt({ apiBase: '/api', token: 'viewer-key', refreshMs: 0 });
    await until(() => container.querySelector('[data-testid="subject-role"]'));
    expect(container.querySelector('[data-testid="subject-role"]')!.textContent).toContain('viewer');
    expect(container.querySelector('a[href="/access/users"]')).toBeNull();
    expect(text()).not.toContain('Audit');
  });

  it('viewer cookie session: admin tabs hidden, /access/keys denied, mutating controls disabled', async () => {
    const state: StubState = { meStatus: 200, subject: { kind: 'user', role: 'viewer', login: 'bob' } };
    const { impl } = stubApi(state);
    vi.stubGlobal('fetch', impl);

    const container = await mountAt({ apiBase: '/api', token: '', refreshMs: 0 }, '/access/keys');
    await until(() => container.querySelector('[data-testid="subject-role"]'));
    expect(text()).toContain('Access denied');
    // the admin-only placeholder is not rendered alongside the deny view
    expect(text()).not.toContain('API-ключи');
    expect(container.querySelector('a[href="/access/keys"]')).toBeNull();
    const pause = container.querySelector<HTMLButtonElement>('button[aria-label="Pause queue"]');
    expect(pause?.disabled).toBe(true);
  });

  it('sidebar collapses via the header trigger and the footer user menu opens/closes', async () => {
    const state: StubState = { meStatus: 200, subject: { kind: 'user', role: 'admin', login: 'root' } };
    const { impl } = stubApi(state);
    vi.stubGlobal('fetch', impl);
    // desktop viewport: happy-dom reports clientWidth 0 → the sidebar would think it is mobile
    const widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    try {
      const container = await mountAt({ apiBase: '/api', token: '', refreshMs: 0 });
      await until(() => container.querySelector('[data-testid="subject-role"]'));
      await until(() => container.querySelector<HTMLButtonElement>('button[aria-label="Collapse sidebar"]'));

      // top: app name; bottom: user block with role
      expect(container.querySelector('.sched-sidebar')!.textContent).toContain('sched');
      expect(container.querySelector('[data-testid="user-menu-button"]')!.textContent).toContain('root');
      // toolbar has no token/save field anymore
      expect(container.querySelector('#admin-token')).toBeNull();
      expect([...container.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'save')).toBe(false);

      const trigger = () => container.querySelector<HTMLButtonElement>('button[aria-label$="sidebar"]')!;
      expect(trigger().getAttribute('aria-label')).toBe('Collapse sidebar');
      await click(trigger());
      expect(container.querySelector('.sched-sidebar')!.hasAttribute('data-collapsed')).toBe(true);
      expect(trigger().getAttribute('aria-label')).toBe('Expand sidebar');
      await click(trigger());
      expect(container.querySelector('.sched-sidebar')!.hasAttribute('data-collapsed')).toBe(false);

      // user menu: opens with account info + sign out, closes on Escape
      expect(container.querySelector('[data-testid="user-menu"]')).toBeNull();
      await click('[data-testid="user-menu-button"]');
      const menu = container.querySelector('[data-testid="user-menu"]')!;
      expect(menu).toBeTruthy();
      // no technical chrome (api base, daemon version) in a user-facing menu
      expect(menu.textContent).not.toContain('api /api');
      expect(menu.textContent).not.toContain('daemon v');
      expect(menu.textContent?.toLowerCase()).toContain('sign out');
      // one divider only (no double rule after the technical block was dropped)
      expect(menu.querySelectorAll('[data-slot="separator"]').length).toBe(1);
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(container.querySelector('[data-testid="user-menu"]')).toBeNull();
    } finally {
      widthSpy.mockRestore();
    }
  });

  it('failed login keeps the form and shows the error', async () => {
    const state: StubState = { meStatus: 401, subject: null, loginStatus: 401 };
    const { impl } = stubApi(state);
    vi.stubGlobal('fetch', impl);

    const container = await mountAt({ apiBase: '/api', token: '', refreshMs: 0 });
    await until(() => container.querySelector('#login-input'));
    await fillLogin('alice', 'bad-password');
    await click('button[type="submit"]');

    await until(() => container.querySelector('[data-testid="login-error"]'));
    expect(container.querySelector('[data-testid="login-error"]')!.textContent).toContain('unauthorized');
    expect(container.querySelector('#login-input')).toBeTruthy();
    expect(text()).not.toContain('bad-password');
  });
});
