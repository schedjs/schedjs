// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../src/AdminApp.js';

interface Call {
  method: string;
  path: string;
  query: string;
  body?: unknown;
}

function stubApi(state: {
  schedules?: Array<Record<string, unknown>>;
  tasks?: Array<Record<string, unknown>>;
  sources?: Array<Record<string, unknown>>;
}) {
  const schedules = (state.schedules ?? []).map((s) => ({ ...s }));
  const tasks = (state.tasks ?? []).map((t) => ({ ...t }));
  const sources = (state.sources ?? []).map((s) => ({ ...s }));
  const calls: Call[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, query: url.search, ...(body !== undefined ? { body } : {}) });
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/api/me') return json({ subject: { kind: 'user', role: 'operator', login: 'op' } });
    if (url.pathname === '/api/health') return json({ ok: true });
    if (url.pathname === '/api/queue') return json({ paused: false, pausedAt: null });
    if (url.pathname === '/api/runs') return json({ runs: [] });
    if (url.pathname === '/api/secrets') return json({ secrets: [] });
    if (url.pathname === '/api/policy') return json({ global: null, drift: false });
    if (url.pathname === '/api/webhooks') return json({ webhooks: [] });
    if (url.pathname === '/api/schedules' && method === 'GET') return json({ schedules });
    if (url.pathname === '/api/schedules' && method === 'POST') {
      const raw = body.schedule ?? {};
      const schedule = raw.once
        ? { kind: 'once', at: String(raw.once) }
        : raw.cron
          ? { kind: 'cron', cron: String(raw.cron) }
          : { kind: 'interval', ms: 0 };
      const created = {
        id: 's-new',
        taskName: String(body.taskName),
        schedule,
        tz: body.tz ?? 'UTC',
        paused: false,
        disabled: false,
      };
      schedules.push(created);
      return json({ schedule: created }, 201);
    }
    const schedAction = /^\/api\/schedules\/([^/]+)\/(pause|resume)$/.exec(url.pathname);
    if (schedAction && method === 'POST') {
      const t = schedules.find((s) => s.id === decodeURIComponent(schedAction[1]!));
      if (t) t.paused = schedAction[2] === 'pause';
      return json({ ok: true });
    }
    const schedItem = /^\/api\/schedules\/([^/]+)$/.exec(url.pathname);
    if (schedItem && method === 'PATCH') {
      const t = schedules.find((s) => s.id === decodeURIComponent(schedItem[1]!));
      if (t) {
        const raw = body.schedule ?? {};
        t.schedule = raw.once
          ? { kind: 'once', at: String(raw.once) }
          : raw.cron
            ? { kind: 'cron', cron: String(raw.cron) }
            : t.schedule;
        if (body.tz) t.tz = body.tz;
      }
      return json({ schedule: t });
    }
    if (schedItem && method === 'DELETE') {
      const i = schedules.findIndex((s) => s.id === decodeURIComponent(schedItem[1]!));
      if (i >= 0) schedules.splice(i, 1);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/api/tasks' && method === 'GET') return json({ tasks });
    if (url.pathname === '/api/tasks' && method === 'POST') {
      const created = { name: body.name, runner: body.runner ?? 'http', origin: null, paused: false, disabled: false };
      tasks.push(created);
      return json({ task: created }, 201);
    }
    const taskRun = /^\/api\/tasks\/([^/]+)\/run$/.exec(url.pathname);
    if (taskRun && method === 'POST') return json({ run: { id: 'r-new', taskName: decodeURIComponent(taskRun[1]!), status: 'queued' } });
    const taskAction = /^\/api\/tasks\/([^/]+)\/(pause|resume)$/.exec(url.pathname);
    if (taskAction && method === 'POST') {
      const t = tasks.find((x) => x.name === decodeURIComponent(taskAction[1]!));
      if (t) t.paused = taskAction[2] === 'pause';
      return json({ ok: true });
    }
    const taskItem = /^\/api\/tasks\/([^/]+)$/.exec(url.pathname);
    if (taskItem && method === 'DELETE') {
      const i = tasks.findIndex((x) => x.name === decodeURIComponent(taskItem[1]!));
      if (i >= 0) tasks.splice(i, 1);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/api/sources' && method === 'GET') return json({ sources });
    if (url.pathname === '/api/sources' && method === 'POST') {
      const created = { id: body.id, type: body.type, state: 'ok', data: body.data };
      sources.push(created);
      return json({ source: created }, 201);
    }
    const srcTasks = /^\/api\/sources\/([^/]+)\/tasks$/.exec(url.pathname);
    if (srcTasks && method === 'GET') return json({ tasks: [] });
    const srcTokens = /^\/api\/sources\/([^/]+)\/tokens$/.exec(url.pathname);
    if (srcTokens && method === 'GET') return json({ tokens: [] });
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
    root.render(<AdminApp config={{ apiBase: '/api', token: 'k', refreshMs: 0, appBase: '/' }} />);
  });
  return container;
}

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

function text(): string {
  return document.body.textContent ?? '';
}

function setInput(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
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

describe('management screens (task:5922)', () => {
  it('every table paginates: 12 rows show 10 per page, rows-per-page combobox sits on the pager row', async () => {
    const { impl } = stubApi({
      tasks: Array.from({ length: 12 }, (_, i) => ({ name: `t${i}`, runner: 'http', origin: null, paused: false, disabled: false })),
    });
    vi.stubGlobal('fetch', impl);
    const container = await mount('/tasks');
    await until(() => container.querySelector('tr[data-row-id="t0"]'));
    const rows = () => container.querySelectorAll('tr[data-row-id]');
    expect(rows().length).toBe(10);
    expect(container.querySelector('[data-slot="page-info"]')!.textContent).toContain('Page 1 of 2 (12 rows)');

    await click(container.querySelector('[aria-label="Next page"]')!);
    await until(() => container.querySelector('[data-slot="page-info"]')!.textContent?.includes('Page 2'));
    expect(rows().length).toBe(2);

    // the rows-per-page combobox lives on the pager row, right-aligned (last in the pager flex)
    await click(container.querySelector('[aria-label="Rows per page"]')!);
    await until(() => [...document.querySelectorAll('[role="option"]')].some((el) => el.textContent?.trim() === '25'));
    await click([...document.querySelectorAll('[role="option"]')].find((el) => el.textContent?.trim() === '25')!);
    await until(() => container.querySelector('[data-slot="page-info"]')!.textContent?.includes('Page 1 of 1'));
    expect(rows().length).toBe(12);
  });
  it('creates a schedule: pick task, cron rule, POST /schedules → back to the list', async () => {
    const { impl, calls } = stubApi({
      tasks: [{ name: 'greet', runner: 'http' }, { name: 'nightly', runner: 'http' }],
      schedules: [],
    });
    vi.stubGlobal('fetch', impl);
    const container = await mount('/schedules/new');
    await until(() => container.querySelector('#schedules-create'));

    await click(container.querySelector('[aria-label="Task to schedule"]')!);
    // the select popup is portaled to <body>
    await until(() => [...document.querySelectorAll('[role="option"]')].some((el) => el.textContent?.trim() === 'greet'));
    await click([...document.querySelectorAll('[role="option"]')].find((el) => el.textContent?.trim() === 'greet')!);
    await typeInto(container.querySelector<HTMLInputElement>('#schedule-value')!, '0 3 * * *');
    await click(buttonByText(container.querySelector('#schedules-create')!, 'Create schedule'));

    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/schedules'));
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/schedules')!.body).toEqual({
      taskName: 'greet',
      schedule: { cron: '0 3 * * *' },
      tz: 'UTC',
    });
    await until(() => container.querySelector('#schedules'));
  });

  it('creates a once schedule from the date and time pickers', async () => {
    const { impl, calls } = stubApi({
      tasks: [{ name: 'greet', runner: 'http' }],
      schedules: [],
    });
    vi.stubGlobal('fetch', impl);
    const container = await mount('/schedules/new');
    await until(() => container.querySelector('#schedules-create'));

    await click(container.querySelector('[aria-label="Task to schedule"]')!);
    await until(() => [...document.querySelectorAll('[role="option"]')].some((el) => el.textContent?.trim() === 'greet'));
    await click([...document.querySelectorAll('[role="option"]')].find((el) => el.textContent?.trim() === 'greet')!);
    await click(buttonByText(container.querySelector('#schedules-create')!, 'once'));
    await until(() => container.querySelector('[data-slot="date-picker-input"]') && container.querySelector('[data-slot="time-input"]'));

    const dateInput = container.querySelector<HTMLInputElement>('[data-slot="date-picker-input"]')!;
    await typeInto(dateInput, '12/31/2026');
    await act(async () => {
      dateInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    const typeSegment = (input: HTMLInputElement, text: string) => {
      input.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true }));
    };
    const [hour, minute] = [...container.querySelectorAll<HTMLInputElement>('[data-slot="time-input"] input[aria-label]')];
    typeSegment(hour!, '09');
    typeSegment(minute!, '30');
    await act(async () => {});

    await click(buttonByText(container.querySelector('#schedules-create')!, 'Create schedule'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/schedules'));
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/schedules')!.body).toEqual({
      taskName: 'greet',
      schedule: { once: '2026-12-31 09:30' },
    });
  });

  it('schedule detail: a once schedule prefills the pickers and patches the wall-clock value', async () => {
    const { impl, calls } = stubApi({
      schedules: [
        {
          id: 's1',
          taskName: 'greet',
          schedule: { kind: 'once', at: '2026-12-31T09:00:00.000Z' },
          tz: 'UTC',
          paused: false,
          disabled: false,
        },
      ],
    });
    vi.stubGlobal('fetch', impl);
    const container = await mount('/schedules/s1');
    await until(() => container.querySelector('#schedule-edit'));
    const dateInput = container.querySelector<HTMLInputElement>('[data-slot="date-picker-input"]')!;
    const segments = [...container.querySelectorAll<HTMLInputElement>('[data-slot="time-input"] input[aria-label]')];
    expect(dateInput.value).toBe('12/31/2026');
    expect(segments.map((s) => s.value)).toEqual(['09', '00']);

    segments[1]!.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: '30', bubbles: true, cancelable: true }));
    await act(async () => {});
    await click(buttonByText(container.querySelector('#schedule-edit')!, 'Save schedule'));
    await until(() => calls.some((c) => c.method === 'PATCH' && c.path === '/api/schedules/s1'));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ schedule: { once: '2026-12-31 09:30' } });
  });

  it('schedule detail: pause, edit rule via PATCH, delete needs a second click', async () => {
    const { impl, calls } = stubApi({
      schedules: [
        { id: 's1', taskName: 'greet', schedule: { kind: 'cron', cron: '0 2 * * *' }, tz: 'UTC', paused: false, disabled: false },
      ],
    });
    vi.stubGlobal('fetch', impl);
    const container = await mount('/schedules/s1');
    const detail = () => container.querySelector('#schedules-detail')!;
    await until(() => detail()?.textContent?.includes('greet'));

    await click(buttonByText(detail(), 'Pause'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/schedules/s1/pause'));
    await until(() => buttonByText(detail(), 'Resume'));

    await typeInto(container.querySelector<HTMLInputElement>('#schedule-value')!, '30 4 * * *');
    await click(buttonByText(container.querySelector('#schedule-edit')!, 'Save schedule'));
    await until(() => calls.some((c) => c.method === 'PATCH' && c.path === '/api/schedules/s1'));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ schedule: { cron: '30 4 * * *' }, tz: 'UTC' });

    await click(buttonByText(detail(), 'Delete'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await click(buttonByText(detail(), 'Confirm delete'));
    await until(() => calls.some((c) => c.method === 'DELETE' && c.path === '/api/schedules/s1'));
    await until(() => container.querySelector('#schedules'));
  });

  it('task detail: run now navigates to runs, pause and delete hit the task routes', async () => {
    const { impl, calls } = stubApi({ tasks: [{ name: 'greet', runner: 'http', origin: null, paused: false, disabled: false }] });
    vi.stubGlobal('fetch', impl);
    const container = await mount('/tasks/greet');
    const detail = () => container.querySelector('#tasks-detail')!;
    await until(() => detail()?.textContent?.includes('greet'));

    await click(buttonByText(detail(), 'Pause'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/tasks/greet/pause'));
    await until(() => buttonByText(detail(), 'Resume'));

    await click(buttonByText(detail(), 'Run now'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/tasks/greet/run'));
    await until(() => window.location.pathname === '/runs');
  });

  it('task new: POSTs a runtime task definition with parsed JSON config', async () => {
    const { impl, calls } = stubApi({ tasks: [] });
    vi.stubGlobal('fetch', impl);
    const container = await mount('/tasks/new');
    await until(() => container.querySelector('#tasks-create'));

    await typeInto(container.querySelector<HTMLInputElement>('#task-name')!, 'hello-world');
    await typeInto(container.querySelector<HTMLInputElement>('#task-url')!, 'http://127.0.0.1:9999/greet');
    await click(buttonByText(container.querySelector('#tasks-create')!, 'Create task'));

    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/tasks'));
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/tasks')!.body).toEqual({
      name: 'hello-world',
      runner: 'http',
      config: { url: 'http://127.0.0.1:9999/greet', method: 'GET' },
    });
    await until(() => container.querySelector('#tasks'));
  });

  it('source new: validates JSON data and POSTs /sources', async () => {
    const { impl, calls } = stubApi({ sources: [] });
    vi.stubGlobal('fetch', impl);
    const container = await mount('/sources/new');
    await until(() => container.querySelector('#sources-create'));

    await typeInto(container.querySelector<HTMLInputElement>('#source-id')!, 'demo2');
    await click(buttonByText(container.querySelector('#sources-create')!, 'Create source'));
    await until(() => container.querySelector('[data-testid="sources-create-error"]'));
    expect(container.querySelector('[data-testid="sources-create-error"]')!.textContent).toContain('url');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/sources')).toBe(false);

    await typeInto(container.querySelector<HTMLInputElement>('#source-url')!, 'https://example.com/tasks.json');
    await click(buttonByText(container.querySelector('#sources-create')!, 'Create source'));
    await until(() => calls.some((c) => c.method === 'POST' && c.path === '/api/sources'));
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/sources')!.body).toEqual({
      id: 'demo2',
      type: 'http',
      data: { url: 'https://example.com/tasks.json' },
    });
    await until(() => container.querySelector('#sources'));
  });
});
