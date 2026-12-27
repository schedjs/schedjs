// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';
import { parseRoute, routePath, appBaseFromApi } from '../src/router.js';

afterEach(() => {
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.pathname === '/api/health') return json({ ok: true });
      if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
      if (url.pathname === '/api/runs') return json({ runs: [] });
      if (url.pathname === '/api/schedules') return json({ schedules: [] });
      if (url.pathname === '/api/tasks') return json({ tasks: [] });
      if (url.pathname === '/api/sources') return json({ sources: [] });
      return json({});
    }),
  );
}

async function mountAt(path: string, search = '') {
  if (path !== '') window.history.replaceState(null, '', path + search);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<AdminApp config={{ apiBase: '/api', token: '', refreshMs: 0, appBase: appBaseFromApi('/api') }} />);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  return { container, root };
}

describe('router (decision:125)', () => {
  it('maps paths to routes and back, with embedded appBase', () => {
    expect(parseRoute('/', '/')).toBe('runs');
    expect(parseRoute('/overview', '/')).toBe('overview');
    expect(parseRoute('/access/users', '/')).toBe('access/users');
    expect(parseRoute('/unknown', '/')).toBe('runs');
    expect(parseRoute('/sched/access/keys', '/sched')).toBe('access/keys');
    expect(routePath('/', 'schedules')).toBe('/schedules');
    expect(routePath('/sched', 'access/keys')).toBe('/sched/access/keys');
  });
});

describe('AdminApp navigation', () => {
  it('renders sidebar links (no hash), switches via History API and marks aria-current', async () => {
    stubFetch();
    const { container, root } = await mountAt('/');
    const links = [...container.querySelectorAll('a')];
    const schedules = links.find((a) => a.textContent?.includes('Schedules'));
    expect(schedules?.getAttribute('href')).toBe('/schedules');
    await act(async () => {
      schedules!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(window.location.pathname).toBe('/schedules');
    expect(window.location.hash).toBe('');
    const active = [...container.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/schedules');
    expect(active?.getAttribute('aria-current')).toBe('page');
    // only the active view is in the DOM
    expect(container.querySelector('#schedules')).toBeTruthy();
    expect(container.querySelector('#runs')).toBeNull();
    await act(async () => root.unmount());
  });

  it('groups nav Monitor / Configure / Access / Admin', async () => {
    stubFetch();
    const { container, root } = await mountAt('/');
    const text = container.textContent ?? '';
    for (const label of ['Monitor', 'Configure', 'Access', 'Admin', 'Users', 'Keys', 'Audit', 'Webhooks', 'Tokens']) {
      expect(text, label).toContain(label);
    }
    await act(async () => root.unmount());
  });

  it('deep link renders the route view; popstate switches views', async () => {
    stubFetch();
    const { container, root } = await mountAt('/tasks');
    expect(container.querySelector('#tasks')).toBeTruthy();
    expect(container.querySelector('#runs')).toBeNull();
    await act(async () => {
      window.history.pushState(null, '', '/schedules');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(container.querySelector('#schedules')).toBeTruthy();
    expect(window.location.pathname).toBe('/schedules');
    await act(async () => root.unmount());
  });

  it('legacy #runs anchors are replaced with /runs', async () => {
    stubFetch();
    window.history.replaceState(null, '', '/#schedules');
    const { container, root } = await mountAt('');
    expect(window.location.pathname).toBe('/schedules');
    expect(window.location.hash).toBe('');
    expect(container.querySelector('#schedules')).toBeTruthy();
    await act(async () => root.unmount());
  });
});
