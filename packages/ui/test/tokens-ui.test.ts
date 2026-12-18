// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import { SchedTokens, type TokenRow } from '../src/sched-tokens.js';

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

const mkToken = (over: Partial<TokenRow> = {}): TokenRow => ({
  id: 'tok-12345678',
  taskName: 'deploy',
  label: 'ci',
  createdAt: '2026-12-17T12:00:00Z',
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  ...over,
});

const baseState = {
  base: '/api',
  token: 'tok',
  refreshMs: 0,
  tokens: [],
  taskName: '',
  label: '',
  createdPlaintext: null,
  createError: '',
  error: '',
};

describe('sched-tokens (task:5565)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  it('renders token list with state, create form, and revoke only for active tokens', () => {
    const out = renderInto(SchedTokens.prototype, {
      ...baseState,
      tokens: [
        mkToken(),
        mkToken({ id: 'tok-revoked-1', label: 'old', revokedAt: '2026-12-17T13:00:00Z' }),
      ],
    });
    const text = out.textContent ?? '';
    expect(text).toContain('Tokens');
    expect(text).toContain('deploy');
    expect(text).toContain('ci');
    expect(text).toContain('active');
    expect(text).toContain('revoked');
    expect(out.querySelector('.token-create')).not.toBeNull();
    expect(out.querySelectorAll('.token-revoke')).toHaveLength(1);
  });

  it('shows the one-time plaintext banner after create', () => {
    const out = renderInto(SchedTokens.prototype, { ...baseState, createdPlaintext: 'plain-xyz' });
    const banner = out.querySelector('.token-plaintext');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain('shown once');
    expect(banner!.textContent).toContain('plain-xyz');
  });

  it('load() GETs /tokens with auth', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(jsonResponse({ tokens: [mkToken()] }));
    const el = stateful<SchedTokens>(SchedTokens.prototype, baseState);
    await el.load();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/tokens?limit=100');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tokens?limit=100',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer tok' }) }),
    );
    expect(el.tokens).toHaveLength(1);
  });

  it('create() POSTs /tokens, keeps plaintext once and reloads the list', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ token: { id: 'tok-1' }, plaintext: 'plain-xyz' }, 201);
      return jsonResponse({ tokens: [mkToken({ id: 'tok-1', taskName: 'deploy', label: 'ci' })] });
    });
    const el = stateful<SchedTokens>(SchedTokens.prototype, { ...baseState, taskName: 'deploy', label: 'ci' });
    await el.create();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/tokens');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ taskName: 'deploy', label: 'ci' });
    expect(el.createdPlaintext).toBe('plain-xyz');
    expect(el.taskName).toBe('');
    expect(el.tokens).toHaveLength(1);
  });

  it('create() validates empty fields without calling the api', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const el = stateful<SchedTokens>(SchedTokens.prototype, baseState);
    await el.create();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(el.createError).toMatch(/required/);
  });

  it('revoke() POSTs /tokens/:id/revoke and reloads', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ ok: true });
      return jsonResponse({ tokens: [mkToken({ revokedAt: '2026-12-17T13:00:00Z' })] });
    });
    const el = stateful<SchedTokens>(SchedTokens.prototype, baseState);
    await el.revoke('tok-12345678');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/tokens/tok-12345678/revoke');
    expect(fetchMock.mock.calls[0]![1]).toEqual(expect.objectContaining({ method: 'POST' }));
    expect(el.tokens[0]!.revokedAt).not.toBeNull();
  });
});
