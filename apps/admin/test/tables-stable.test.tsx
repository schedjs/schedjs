// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

let roots: Array<{ root: Root; container: HTMLDivElement }> = [];

afterEach(() => {
  for (const r of roots) {
    act(() => r.root.unmount());
    r.container.remove();
  }
  roots = [];
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

async function until(check: () => unknown, timeoutMs = 2000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('until: timeout');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

describe('tables stay stable (task: no flicker + one data mechanism)', () => {
  it('a background poll never unmounts the table or shows the loading row, and no table has a ghost lead column', async () => {
    let tasksCalls = 0;
    let releasePoll: (() => void) | null = null;
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    const impl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/me') return json({ subject: { kind: 'user', role: 'admin', login: 'root' } });
      if (url.pathname === '/api/health') return json({ ok: true });
      if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
      if (url.pathname === '/api/runs') return json({ runs: [] });
      if (url.pathname === '/api/schedules') return json({ schedules: [] });
      if (url.pathname === '/api/tasks') {
        tasksCalls++;
        if (tasksCalls >= 2) {
          await new Promise<void>((resolve) => {
            releasePoll = resolve;
          });
        }
        return json({ tasks: [{ name: 'pipeline', runner: 'http', origin: null, paused: false, disabled: false }] });
      }
      if (url.pathname === '/api/sources') return json({ sources: [] });
      if (url.pathname === '/api/secrets') return json({ secrets: [] });
      if (url.pathname === '/api/policy') return json({ global: null, drift: false });
      return json({ error: 'not found' });
    });
    vi.stubGlobal('fetch', impl);
    window.history.replaceState(null, '', '/tasks');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ root, container });
    await act(async () => {
      root.render(<AdminApp config={{ apiBase: '/api', token: 'admin-key', refreshMs: 40, appBase: '/' }} />);
    });

    await until(() => container.querySelector('tr[data-row-id]'));
    const table = container.querySelector('table');
    expect(table).toBeTruthy();

    // a refresh is in flight — the table node and its rows must survive it
    await until(() => tasksCalls >= 2 && releasePoll !== null);
    expect(container.querySelector('table')).toBe(table);
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.textContent).toContain('pipeline');

    // first column is the data column everywhere — no empty select/expand lead cell
    const headers = [...container.querySelectorAll('table thead th')].map((th) => th.textContent);
    expect(headers[0]).toBe('Task');
    expect(container.querySelector('button[aria-label^="Select row"]')).toBeNull();

    await act(async () => {
      releasePoll?.();
      await Promise.resolve();
    });
  });
});
