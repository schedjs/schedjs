// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import { deliveriesQuery, SchedWebhooks, type DeliveryRow, type WebhookRow } from '../src/sched-webhooks.js';

function stateful<T>(proto: object, state: Partial<T>): T {
  const obj = { ...state } as object;
  Object.setPrototypeOf(obj, proto);
  return obj as T;
}

function renderInto<T>(proto: { render(): unknown }, state: Partial<T>): HTMLElement {
  const instance = stateful(proto, state) as { render(): unknown };
  const container = document.createElement('div');
  render(instance.render() as never, container);
  return container;
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const mkWebhook = (over: Partial<WebhookRow> = {}): WebhookRow => ({
  id: 'wh-1',
  taskName: 'deploy',
  provider: 'github',
  paused: false,
  disabled: false,
  disabledBy: null,
  fileManaged: false,
  hasSecret: true,
  priority: 0,
  dedupKey: null,
  previousSecretExpiresAt: null,
  filter: null,
  template: null,
  ...over,
});

const mkDelivery = (over: Partial<DeliveryRow> = {}): DeliveryRow => ({
  id: 'd1',
  webhookId: 'wh-1',
  deliveryId: 'del-1',
  receivedAt: '2026-12-17T12:00:00Z',
  status: 'failed',
  reason: 'task not found',
  reasonCode: 'task-missing',
  payloadDigest: 'sha256:abcdef0123456789abcdef',
  payloadSize: 42,
  scheduleId: 'wh:wh-1:del-1',
  runIds: [],
  ...over,
});

const baseState = {
  base: '/api',
  token: 'tok',
  refreshMs: 0,
  limit: 100,
  webhooks: [],
  deliveries: [],
  selectedWebhookId: undefined,
  statusFilter: undefined,
  rotateId: null,
  rotateSecret: '',
  rotateError: '',
  error: '',
};

describe('sched-webhooks (task:5565)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  it('renders the webhook list with state badges and secret flag; rotate only for runtime webhooks', () => {
    const out = renderInto(SchedWebhooks.prototype, {
      ...baseState,
      webhooks: [
        mkWebhook({ id: 'wh-active', taskName: 'deploy' }),
        mkWebhook({ id: 'wh-paused', taskName: 'sync', paused: true, fileManaged: true, previousSecretExpiresAt: '2026-12-18T12:00:00Z' }),
        mkWebhook({ id: 'wh-dis', taskName: 'digest', disabled: true, disabledBy: 'sync', hasSecret: false }),
      ],
    });
    const text = out.textContent ?? '';
    expect(text).toContain('wh-active');
    expect(text).toContain('deploy');
    expect(text).toContain('github');
    expect(text).toContain('▶ active');
    expect(text).toContain('🔴 paused');
    expect(text).toContain('⛔ disabled');
    expect(text).toContain('secret ✓');
    expect(text).toContain('no secret');
    expect(text).toContain('file');
    expect(text).toContain('old until');
    // rotate button only on runtime webhooks (fileManaged ones are 400 file-managed)
    expect(out.querySelectorAll('.rotate-btn')).toHaveLength(2);
    expect(out.querySelectorAll('.pause-btn')).toHaveLength(2);
    expect(out.querySelectorAll('.resume-btn')).toHaveLength(1);
    expect(out.querySelectorAll('.enable-btn')).toHaveLength(1);
    expect(out.querySelectorAll('.disable-btn')).toHaveLength(2);
  });

  it('hides the rotate button for file-managed webhooks (server answers 400 file-managed)', () => {
    const fileOnly = renderInto(SchedWebhooks.prototype, {
      ...baseState,
      webhooks: [mkWebhook({ id: 'wh-file', fileManaged: true })],
    });
    expect(fileOnly.querySelectorAll('.rotate-btn')).toHaveLength(0);
    const runtimeOnly = renderInto(SchedWebhooks.prototype, {
      ...baseState,
      webhooks: [mkWebhook({ id: 'wh-rt', fileManaged: false })],
    });
    expect(runtimeOnly.querySelectorAll('.rotate-btn')).toHaveLength(1);
  });

  it('renders the delivery journal: verdict, reason/reasonCode, digest and copyable run ids from runIds', () => {
    const out = renderInto(SchedWebhooks.prototype, {
      ...baseState,
      deliveries: [
        mkDelivery({ runIds: ['run-1234567890abcdef'] }),
        mkDelivery({
          id: 'd2',
          deliveryId: 'del-2',
          status: 'filtered',
          reason: null,
          reasonCode: null,
          payloadDigest: 'sha256:ffff',
          runIds: [],
        }),
      ],
    });
    const text = out.textContent ?? '';
    expect(text).toContain('failed');
    expect(text).toContain('task not found');
    expect(text).toContain('task-missing');
    expect(text).toContain('sha256:abcdef0123456');
    expect(text).toContain('42B');
    expect(text).toContain('filtered');
    expect(out.querySelector('a.run-link')).toBeNull();
    const id = out.querySelector('.run-id') as HTMLElement | null;
    expect(id).not.toBeNull();
    expect(id!.getAttribute('title')).toBe('run run-1234567890abcdef');
    expect(id!.textContent).toContain('run-1234');
  });

  it('deliveriesQuery encodes limit/webhookId/status and drops empty filters', () => {
    expect(deliveriesQuery({ limit: 50 })).toBe('/deliveries?limit=50');
    expect(deliveriesQuery({ limit: 25, webhookId: 'wh-1', status: 'rejected' })).toBe(
      '/deliveries?limit=25&webhookId=wh-1&status=rejected',
    );
    expect(deliveriesQuery({ limit: 50, webhookId: '', status: undefined })).toBe('/deliveries?limit=50');
  });

  it('load() fetches /webhooks and /deliveries with auth', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/webhooks')
        ? jsonResponse({ webhooks: [mkWebhook()] })
        : jsonResponse({ deliveries: [mkDelivery({ runIds: ['r1'] })] }),
    );
    const el = stateful<SchedWebhooks>(SchedWebhooks.prototype, baseState);
    await el.load();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/webhooks?limit=100');
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/deliveries?limit=50');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/webhooks?limit=100',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer tok' }) }),
    );
    expect(el.webhooks).toHaveLength(1);
    expect(el.deliveries).toHaveLength(1);
  });

  it('selectWebhook + setStatusFilter scope the deliveries journal', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async () => jsonResponse({ deliveries: [] }));
    const el = stateful<SchedWebhooks>(SchedWebhooks.prototype, baseState);
    await el.selectWebhook('wh-1');
    expect(el.selectedWebhookId).toBe('wh-1');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/deliveries?limit=50&webhookId=wh-1');

    await el.setStatusFilter('rejected');
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/deliveries?limit=50&webhookId=wh-1&status=rejected');

    await el.selectWebhook('wh-1'); // toggle off
    expect(el.selectedWebhookId).toBeUndefined();
    expect(fetchMock.mock.calls[2]![0]).toBe('/api/deliveries?limit=50&status=rejected');
  });

  it('act() POSTs the transition and reloads webhooks+deliveries', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ ok: true });
      if (url.includes('/webhooks')) return jsonResponse({ webhooks: [mkWebhook({ paused: true })] });
      return jsonResponse({ deliveries: [] });
    });
    const el = stateful<SchedWebhooks>(SchedWebhooks.prototype, baseState);
    await el.act('wh-1', 'pause');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/webhooks/wh-1/pause');
    expect(fetchMock.mock.calls[0]![1]).toEqual(expect.objectContaining({ method: 'POST' }));
    expect(el.webhooks[0]!.paused).toBe(true);
    expect(el.error).toBe('');
  });

  it('submitRotate POSTs the new secret and surfaces 400 errors (e.g. file-managed)', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ ok: true });
      if (url.includes('/webhooks')) return jsonResponse({ webhooks: [] });
      return jsonResponse({ deliveries: [] });
    });
    const el = stateful<SchedWebhooks>(SchedWebhooks.prototype, {
      ...baseState,
      rotateId: 'wh-1',
      rotateSecret: 'new-secret',
    });
    await el.submitRotate();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/webhooks/wh-1/rotate');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ secret: 'new-secret' });
    expect(el.rotateId).toBeNull();

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(jsonResponse({ error: 'file-managed' }, 400));
    const denied = stateful<SchedWebhooks>(SchedWebhooks.prototype, {
      ...baseState,
      rotateId: 'wh-file',
      rotateSecret: 'new-secret',
    });
    await denied.submitRotate();
    expect(denied.rotateError).toBe('file-managed');
    expect(denied.rotateId).toBe('wh-file');
  });

  it('a /webhooks failure still refreshes the deliveries journal and clears the rotate secret on disconnect', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/webhooks')) return jsonResponse({ error: 'boom' }, 500);
      return jsonResponse({ deliveries: [] });
    });
    const el = stateful<SchedWebhooks>(SchedWebhooks.prototype, { ...baseState, rotateId: 'wh-1', rotateSecret: 's3' });
    await el.load();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/deliveries'))).toBe(true);
    el.disconnectedCallback();
    expect(el.rotateSecret).toBe('');
    expect(el.rotateId).toBeNull();
  });

  it('renders the rotate panel when rotateId is set', () => {
    const out = renderInto(SchedWebhooks.prototype, { ...baseState, rotateId: 'wh-1', rotateSecret: 's' });
    const panel = out.querySelector('.rotate-panel');
    expect(panel).not.toBeNull();
    expect(panel!.textContent).toContain('wh-1');
    expect(out.querySelector('.rotate-confirm')).not.toBeNull();
  });
});
