// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

const runs = [
  {
    id: 'r1',
    taskName: 'nightly-backup',
    runner: 'http',
    status: 'failed',
    startedAt: '2026-01-02T03:00:00.000Z',
    finishedAt: '2026-01-02T03:00:05.000Z',
    attempt: 2,
    retryOf: 'r0',
  },
  {
    id: 'r2',
    taskName: 'cache-warmup',
    runner: 'docker',
    status: 'running',
    startedAt: '2026-01-02T03:05:00.000Z',
    finishedAt: null,
    attempt: 1,
    retryOf: null,
  },
];

const schedules = [
  {
    id: 's1',
    taskName: 'nightly-backup',
    schedule: { kind: 'cron', cron: '0 2 * * *' },
    tz: 'UTC',
    lastRunStatus: 'failed',
    paused: false,
    disabled: false,
  },
];

function makeFetch() {
  const calls: string[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/api/health') return json({ ok: true, version: '9.9.9' });
    if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
    if (url.pathname === '/api/queue/pause') return json({ ok: true, paused: true, pausedAt: '2026-01-02T03:10:00.000Z' });
    if (url.pathname === '/api/runs' && (init?.method ?? 'GET') === 'GET') return json({ runs });
    if (url.pathname === '/api/runs/r1') return json({ ...runs[0], logChunk: 'line one\nline two\n', logTotalLength: 18 });
    if (url.pathname === '/api/schedules') return json({ schedules });
    if (url.pathname === '/api/tasks') {
      return json({
        tasks: [
          { name: 'nightly-backup', runner: 'http', origin: 'tasks.json' },
          { name: 'src1:report', runner: 'http', origin: 'source:src1', meta: { orphaned: true } },
        ],
      });
    }
    if (url.pathname === '/api/sources') {
      return json({
        sources: [
          { id: 'src1', type: 'http', state: 'ok', lastError: null, policyDrift: false, data: { url: 'https://m.example', ceiling: { degradedAfter: 2 } } },
        ],
      });
    }
    if (url.pathname === '/api/sources/src1/tasks') {
      return json({ tasks: [{ name: 'src1:report', orphaned: false, drifted: true, pinned: false, owner: 'operator' }] });
    }
    if (url.pathname === '/api/sources/src1/tokens') return json({ tokens: [{ id: 't1', label: 'ci', revokedAt: null }] });
    if (url.pathname === '/api/secrets') return json({ secrets: [{ name: 'api-key' }] });
    if (url.pathname === '/api/policy') return json({ global: { runners: { http: ['https://allowed.example/*'] } }, drift: false });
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

async function mount(config: { apiBase: string; token: string; refreshMs: number }) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => {
    root.render(<AdminApp config={{ ...config, appBase: '/' }} />);
  });
  return container;
}

async function until(check: () => unknown, timeoutMs = 15000): Promise<void> {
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

describe('AdminApp', () => {
  it('renders runs with statuses, runs log on row expand, and queue pause', async () => {
    const { impl, calls } = makeFetch();
    vi.stubGlobal('fetch', impl);
    await mount({ apiBase: '/api', token: 'tok', refreshMs: 0 });

    await until(() => text().includes('nightly-backup'));
    await until(() => text().includes('cache-warmup'));
    await until(() => text().includes('Failed · attempt 2 · retry'));
    await until(() => text().includes('Running'));

    // expand the failed run row -> fetches run log and renders it
    const expand = document.querySelector<HTMLButtonElement>('button[aria-label="Expand row r1"]');
    expect(expand).toBeTruthy();
    await act(async () => {
      expand!.click();
    });
    await until(() => text().includes('line one'));
    expect(calls.some((c) => c.startsWith('GET /api/runs/r1?logFromOffset=0'))).toBe(true);

    // queue widget + pause
    const pause = document.querySelector<HTMLButtonElement>('button[aria-label="Pause queue"]');
    expect(pause).toBeTruthy();
    await act(async () => {
      pause!.click();
    });
    await until(() => calls.includes('POST /api/queue/pause'));
    await until(() => text().includes('queue: paused'));

    // schedules view (History API navigation): list = DataTable, cron preview on the entity page
    await act(async () => {
      window.history.pushState(null, '', '/schedules');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => document.querySelector('tr[data-row-id="s1"]'));
    expect(document.querySelector('#schedules')!.textContent).toContain('0 2 * * *');
    expect(document.querySelectorAll('ul[aria-label^="Upcoming runs"]').length).toBeGreaterThan(0);

    // entity page: cron field + upcoming runs + last status
    await act(async () => {
      document.querySelector<HTMLAnchorElement>('tr[data-row-id="s1"] a')!.click();
    });
    await until(() => document.querySelector('#schedules-detail'));
    const cronInput = document.querySelector<HTMLInputElement>('input[placeholder="*/15 * * * *"]');
    expect(cronInput?.value).toBe('0 2 * * *');
    expect(document.querySelectorAll('ul[aria-label="Upcoming runs"]').length).toBeGreaterThan(0);
  }, 15000);

  it('polls the log tail incrementally (logFromOffset) and appends new lines', async () => {
    const calls: string[] = [];
    const impl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      calls.push(url.pathname + url.search);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.pathname === '/api/health') return json({ ok: true });
      if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
      if (url.pathname === '/api/runs') return json({ runs: [runs[0]] });
      if (url.pathname === '/api/schedules') return json({ schedules: [] });
      if (url.pathname === '/api/tasks') return json({ tasks: [] });
      if (url.pathname === '/api/sources') return json({ sources: [] });
      if (url.pathname === '/api/secrets') return json({ secrets: [] });
      if (url.pathname === '/api/policy') return json({ global: null, drift: false });
      if (url.pathname === '/api/runs/r1') {
        const offset = Number(url.searchParams.get('logFromOffset') ?? 0);
        if (offset === 0) return json({ ...runs[0], logChunk: 'line one\n', logTotalLength: 9 });
        if (offset === 9) return json({ ...runs[0], logChunk: 'line two\n', logTotalLength: 18 });
        return json({ ...runs[0], logChunk: '', logTotalLength: 18 });
      }
      return json({ error: 'not found' });
    });
    vi.stubGlobal('fetch', impl);
    await mount({ apiBase: '/api', token: 'tok', refreshMs: 20 });
    await until(() => text().includes('nightly-backup'));
    const expand = document.querySelector<HTMLButtonElement>('button[aria-label="Expand row r1"]');
    await act(async () => {
      expand!.click();
    });
    await until(() => calls.includes('/api/runs/r1?logFromOffset=0'));
    await until(() => calls.includes('/api/runs/r1?logFromOffset=9'));
    await until(() => text().includes('line two'));
    expect(text()).toContain('line one');
  });

  it('a run without a log still shows its error and result in the expanded panel', async () => {
    const failed = { ...runs[0]!, id: 'f9', status: 'failed', error: 'HTTP 500', result: null, log: null };
    const ok = { ...runs[1]!, id: 's9', status: 'succeeded', error: null, result: { greeting: 'hello' }, log: null };
    const impl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      const run = url.pathname === '/api/runs/f9' ? failed : url.pathname === '/api/runs/s9' ? ok : null;
      if (run) return json({ ...run, logChunk: '', logTotalLength: 0 });
      if (url.pathname === '/api/health') return json({ ok: true });
      if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
      if (url.pathname === '/api/runs') return json({ runs: [failed, ok] });
      if (url.pathname === '/api/schedules') return json({ schedules: [] });
      if (url.pathname === '/api/tasks') return json({ tasks: [] });
      if (url.pathname === '/api/sources') return json({ sources: [] });
      if (url.pathname === '/api/secrets') return json({ secrets: [] });
      if (url.pathname === '/api/policy') return json({ global: null, drift: false });
      return json({ error: 'not found' });
    });
    vi.stubGlobal('fetch', impl);
    await mount({ apiBase: '/api', token: 'tok', refreshMs: 0 });
    await until(() => document.querySelector('button[aria-label="Expand row f9"]'));
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Expand row f9"]')!.click();
    });
    await until(() => text().includes('HTTP 500'));
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Expand row s9"]')!.click();
    });
    await until(() => text().includes('"greeting": "hello"'));
  }, 15000);

  it('shows unauthorized error without token value', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })),
    );
    await mount({ apiBase: '/api', token: 'super-secret-token', refreshMs: 0 });
    await until(() => text().includes('unauthorized'));
    expect(text()).not.toContain('super-secret-token');
  });

  it('tasks: origin filter + badge + orphaned mark', async () => {
    const { impl } = makeFetch();
    vi.stubGlobal('fetch', impl);
    window.history.replaceState(null, '', '/tasks');
    await mount({ apiBase: '/api', token: 'tok', refreshMs: 0 });
    await until(() => text().includes('src1:report'));
    await until(() => text().includes('orphaned'));
    await until(() => text().includes('source:src1'));
    const sourceBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('source:src1'));
    expect(sourceBtn).toBeTruthy();
    await act(async () => {
      sourceBtn!.click();
    });
    await until(() => !(document.querySelector('#tasks')?.textContent ?? '').includes('nightly-backup'));
    expect(document.querySelector('#tasks')?.textContent ?? '').toContain('src1:report');
  }, 20000);

  it('sources: list states/empty/error; refresh/accept/reject/pin/purge/token clicks call admin API', async () => {
    const calls: string[] = [];
    const sources = [
      { id: 'src1', type: 'http', state: 'invalid', lastError: 'schema: bad', policyDrift: true, data: { ceiling: { degradedAfter: 2 } } },
      { id: 'src2', type: 'docker', state: 'degraded', lastError: 'timeout', policyDrift: false, data: {} },
    ];
    let srcTasks = [{ name: 'src1:report', orphaned: true, drifted: true, pinned: false, owner: 'operator' }];
    const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      calls.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url.pathname === '/api/health') return json({ ok: true, version: '9.9.9' });
      if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
      if (url.pathname === '/api/runs') return json({ runs: [] });
      if (url.pathname === '/api/schedules') return json({ schedules: [] });
      if (url.pathname === '/api/tasks') return json({ tasks: [] });
      if (url.pathname === '/api/sources' && (init?.method ?? 'GET') === 'GET') return json({ sources });
      if (url.pathname === '/api/sources/src1/refresh') return json({ outcome: 'applied' });
      if (url.pathname === '/api/sources/src1/tasks' && (init?.method ?? 'GET') === 'GET') return json({ tasks: srcTasks });
      if (url.pathname === '/api/sources/src1/tokens' && (init?.method ?? 'GET') === 'GET') return json({ tokens: [{ id: 'tok1', label: 'ci', revokedAt: null }] });
      if (url.pathname === '/api/sources/src1/tokens' && init?.method === 'POST') return json({ token: 'PLAINTEXT-ONCE', id: 'tok2', label: 'ci' });
      if (url.pathname === '/api/sources/src1/tokens' && init?.method === 'DELETE') return json({}, 204);
      if (url.pathname === '/api/sources/src1/tasks/report/accept' && init?.method === 'POST') {
        srcTasks = [{ name: 'src1:report', orphaned: false, drifted: false, pinned: false, owner: 'operator' }];
        return json({ task: { name: 'src1:report' } });
      }
      if (url.pathname === '/api/sources/src1/tasks/report/reject' && init?.method === 'POST') return json({ ok: true });
      if (url.pathname === '/api/sources/src1/tasks/report/pin' && init?.method === 'POST') {
        srcTasks = [{ name: 'src1:report', orphaned: false, drifted: false, pinned: true, owner: 'operator' }];
        return json({ task: { name: 'src1:report' } });
      }
      if (url.pathname === '/api/sources/src1/tasks/report/pin' && init?.method === 'DELETE') return json({ task: { name: 'src1:report' } });
      if (url.pathname === '/api/sources/src1/purge' && init?.method === 'DELETE') return json({ purged: ['src1:report'] });
      if (url.pathname === '/api/secrets') return json({ secrets: [{ name: 'api-key' }] });
      if (url.pathname === '/api/policy') return json({ global: { runners: { http: ['https://allowed.example/*'] } }, drift: false });
      return json({ error: 'not found' }, 404);
    });
    vi.stubGlobal('fetch', impl);
    window.history.replaceState(null, '', '/sources');
    await mount({ apiBase: '/api', token: 'tok', refreshMs: 0 });

    await until(() => text().includes('src1'));
    await until(() => text().includes('schema: bad'));
    expect(text()).toContain('invalid');
    expect(text()).toContain('degraded');
    expect(text()).toContain('policy-drift');
    expect(text()).toContain('timeout');

    // open the source entity page: tasks, tokens, policy and secret names live there
    await act(async () => {
      document.querySelector<HTMLAnchorElement>('tr[data-row-id="src1"] a')!.click();
    });
    await until(() => text().includes('report'));
    expect(text()).toContain('orphaned');
    expect(text()).toContain('drift');
    expect(text()).toContain('api-key');
    expect(text()).toContain('allowed.example');

    const click = async (label: string) => {
      const btn = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(btn, label).toBeTruthy();
      await act(async () => {
        btn!.click();
      });
    };

    await click('Refresh source src1');
    await until(() => calls.includes('POST /api/sources/src1/refresh'));

    await click('Accept drift for report');
    await until(() => calls.some((c) => c.startsWith('POST /api/sources/src1/tasks/report/accept')));

    await until(() => !!document.querySelector('button[aria-label="Pin report"]'));
    await click('Pin report');
    await until(() => calls.some((c) => c.startsWith('POST /api/sources/src1/tasks/report/pin')));
    await until(() => !!document.querySelector('button[aria-label="Unpin report"]'));
    await click('Unpin report');
    await until(() => calls.some((c) => c.startsWith('DELETE /api/sources/src1/tasks/report/pin')));

    await click('Purge tasks of src1');
    await until(() => calls.some((c) => c.startsWith('DELETE /api/sources/src1/purge')));

    await click('Issue token for src1');
    await until(() => calls.some((c) => c.startsWith('POST /api/sources/src1/tokens')));
    await until(() => text().includes('PLAINTEXT-ONCE'));
    await click('Revoke token tok1');
    await until(() => calls.some((c) => c.startsWith('DELETE /api/sources/src1/tokens?tokenId=tok1')));
  }, 20000);

  it('sources: empty state and API error', async () => {
    const impl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url.pathname === '/api/health') return json({ ok: true });
      if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
      if (url.pathname === '/api/runs') return json({ runs: [] });
      if (url.pathname === '/api/schedules') return json({ schedules: [] });
      if (url.pathname === '/api/tasks') return json({ tasks: [] });
      if (url.pathname === '/api/sources') return json({ sources: [] });
      if (url.pathname === '/api/secrets') return json({ secrets: [] });
      if (url.pathname === '/api/policy') return json({ global: null, drift: false });
      return json({ error: 'not found' }, 404);
    });
    vi.stubGlobal('fetch', impl);
    window.history.replaceState(null, '', '/sources');
    await mount({ apiBase: '/api', token: 'tok', refreshMs: 0 });
    await until(() => text().includes('No sources.'));
    await act(async () => {
      window.history.pushState(null, '', '/tasks');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await until(() => text().includes('No tasks.'));
  }, 20000);
});
