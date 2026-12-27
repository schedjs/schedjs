// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { TokensList } from '../items/tokens-list/react/tokens-list.js';

const agent = createAgent();
let container: HTMLDivElement;
let root: Root;

function stubs() {
  (HTMLElement.prototype as unknown as { showPopover: () => void }).showPopover = () => {};
  (HTMLElement.prototype as unknown as { hidePopover: () => void }).hidePopover = () => {};
  (Element.prototype as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [];
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
  (Element.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  (Element.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const TOKENS = [
  { id: 't1', label: 'ci', taskName: 'nightly', createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, revokedAt: null },
  { id: 't2', label: 'old', taskName: 'nightly', createdAt: '2025-01-01T00:00:00.000Z', lastUsedAt: null, revokedAt: '2026-01-01T00:00:00.000Z' },
];

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(TokensList as never, { tokens: TOKENS, ...props } as never));
  });
  return container;
}

beforeEach(() => stubs());
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe('tokens-list (React)', () => {
  it('renders tokens with label/task/dates and revoked marker; covers states', () => {
    const el = mount({});
    const active = el.querySelector('[data-token-id="t1"]')!;
    expect(active.textContent).toContain('ci');
    expect(active.textContent).toContain('task nightly');
    expect(active.textContent).toContain('2026-01-01T00:00:00.000Z');
    expect(el.querySelector('[data-token-id="t2"]')!.textContent).toContain('revoked');
    act(() => root.unmount());
    el.remove();

    const empty = mount({ tokens: [] });
    expect(empty.textContent).toContain('No tokens.');
    act(() => root.unmount());
    empty.remove();

    const err = mount({ error: 'boom' });
    expect(err.querySelector('[data-state]')!.getAttribute('data-state')).toBe('error');
    act(() => root.unmount());
    err.remove();

    const loading = mount({ loading: true });
    expect(loading.textContent).toContain('Loading tokens…');
  });

  it('revoke is two-step with confirmation', () => {
    const onRevoke = vi.fn();
    const el = mount({ onRevoke });
    const btn = () =>
      [...el.querySelector('[data-token-id="t1"]')!.querySelectorAll('button')].find(
        (b) => b.textContent === 'Revoke' || b.textContent === 'Confirm revoke',
      )!;
    act(() => btn().click());
    expect(btn().textContent).toBe('Confirm revoke');
    expect(onRevoke).not.toHaveBeenCalled();
    act(() => btn().click());
    expect(onRevoke).toHaveBeenCalledWith('t1');
    expect(el.querySelector('[data-token-id="t2"]')!.querySelector('button')).toBeNull();
  });

  it('agent revokes a token and sees the list', async () => {
    const onRevoke = vi.fn();
    mount({ onRevoke });
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Tokens list'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    const res = await agent.act({ steps: [{ ref: 'Tokens list', action: 'revoke', args: ['t1'] }] });
    expect(res.ok, res.error?.message).toBe(true);
    expect(onRevoke).not.toHaveBeenCalled();
    const res2 = await agent.act({ steps: [{ ref: 'Tokens list', action: 'revoke', args: ['t1'] }] });
    expect(res2.ok, res2.error?.message).toBe(true);
    expect(onRevoke).toHaveBeenCalledWith('t1');
  });
});
