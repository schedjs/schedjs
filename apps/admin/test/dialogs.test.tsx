// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

function stubApi() {
  const calls: Call[] = [];
  const keys = [
    { id: 'k1', label: 'ci-runner', prefix: 'aaaa1111', scope: 'trigger', taskName: 'nightly', revokedAt: null },
    { id: 'k2', label: 'readonly', prefix: 'bbbb2222', scope: 'viewer', revokedAt: null },
  ];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, ...(body !== undefined ? { body } : {}) });
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/api/me') return json({ subject: { kind: 'user', role: 'admin', login: 'root' } });
    if (url.pathname === '/api/health') return json({ ok: true, version: '1.0.0' });
    if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
    if (url.pathname === '/api/runs') return json({ runs: [] });
    if (url.pathname === '/api/schedules') return json({ schedules: [] });
    if (url.pathname === '/api/tasks') return json({ tasks: [] });
    if (url.pathname === '/api/sources') return json({ sources: [] });
    if (url.pathname === '/api/secrets') return json({ secrets: [] });
    if (url.pathname === '/api/policy') return json({ global: null, drift: false });
    if (url.pathname === '/api/users' && method === 'GET') return json({ users: [] });
    if (url.pathname === '/api/users' && method === 'POST') {
      return json({ user: { id: 'u-new', login: body.login, role: body.role, disabled: false } }, 201);
    }
    if (url.pathname === '/api/keys' && method === 'GET') return json({ keys });
    if (url.pathname === '/api/keys' && method === 'POST') {
      return json(
        {
          key: { id: 'k-new', label: body.label, scope: body.scope, revokedAt: null },
          plaintext: 'sched_ONE-TIME-SECRET',
        },
        201,
      );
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

async function mount(path: string) {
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

async function click(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
}

async function typeInto(el: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buttonByText(scope: ParentNode, label: string): HTMLButtonElement {
  const btn = [...scope.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
  expect(btn, 'button ' + label).toBeTruthy();
  return btn as HTMLButtonElement;
}

function isOpenDialog(el: Element | null): boolean {
  return !!el && el.hasAttribute('open');
}

describe('create dialogs', () => {
  it('the list "New key" button opens a dialog over the list and issues a key with a one-time copy-to-clipboard secret', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { impl, calls } = stubApi();
    vi.stubGlobal('fetch', impl);
    const container = await mount('/access/keys');
    await until(() => container.querySelector('tr[data-row-id="k1"]'));

    await click(buttonByText(container.querySelector('#keys')!, 'New key'));
    await until(() => isOpenDialog(container.querySelector('[data-testid="keys-new-dialog"]')));
    // the list stays mounted behind the dialog — create is not a page swap
    expect(container.querySelector('tr[data-row-id="k1"]')).toBeTruthy();

    const form = container.querySelector('#keys-create')!;
    await typeInto(form.querySelector<HTMLInputElement>('#key-label')!, 'ci-key');
    await click(buttonByText(form, 'Issue key'));

    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/keys'));
    const panel = await (async () => {
      await until(() => container.querySelector('[data-testid="issued-secret-panel"]'));
      return container.querySelector('[data-testid="issued-secret-panel"]')!;
    })();
    expect(panel.querySelector<HTMLInputElement>('input')!.value).toContain('sched_ONE-TIME-SECRET');

    await click(panel.querySelector('[aria-label="Copy to clipboard"]')!);
    expect(writeText).toHaveBeenCalledWith('sched_ONE-TIME-SECRET');
    await until(() => panel.querySelector('[title="Copied"]'));

    // closing the reveal drops the plaintext and the dialog
    await click(buttonByText(panel, 'Close'));
    await until(() => !container.querySelector('[data-testid="keys-new-dialog"]'));
    expect(document.body.textContent ?? '').not.toContain('sched_ONE-TIME-SECRET');
  });

  it('creating a user happens in a dialog and closes it on success', async () => {
    const { impl, calls } = stubApi();
    vi.stubGlobal('fetch', impl);
    const container = await mount('/access/users');
    await until(() => container.querySelector('#users'));

    await click(buttonByText(container.querySelector('#users')!, 'New user'));
    await until(() => isOpenDialog(container.querySelector('[data-testid="users-new-dialog"]')));

    const form = container.querySelector('#users-create')!;
    await typeInto(form.querySelector<HTMLInputElement>('#new-user-login')!, 'dave');
    await typeInto(form.querySelector<HTMLInputElement>('#new-user-password')!, 'twelve-chars-pass');
    await click(buttonByText(form, 'Create user'));

    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/users'));
    await until(() => !container.querySelector('[data-testid="users-new-dialog"]'));
  });

  it('Escape closes the create dialog without creating anything', async () => {
    const { impl, calls } = stubApi();
    vi.stubGlobal('fetch', impl);
    const container = await mount('/access/keys');
    await until(() => container.querySelector('tr[data-row-id="k1"]'));
    await click(buttonByText(container.querySelector('#keys')!, 'New key'));
    await until(() => isOpenDialog(container.querySelector('[data-testid="keys-new-dialog"]')));

    const dialog = container.querySelector('[data-testid="keys-new-dialog"]')!;
    await act(async () => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    await until(() => !container.querySelector('[data-testid="keys-new-dialog"]'));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});
