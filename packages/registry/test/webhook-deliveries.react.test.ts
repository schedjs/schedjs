// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { WebhookDeliveries } from '../items/webhook-deliveries/react/webhook-deliveries.js';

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

const ROWS = [
  { id: 'd1', status: 'failed', attempts: 3, at: '2026-01-01T00:00:00.000Z' },
  { id: 'd2', status: 'delivered', attempts: 1, at: '2026-01-01T00:01:00.000Z' },
];

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(WebhookDeliveries as never, { deliveries: ROWS, ...props } as never));
  });
  return container;
}

beforeEach(() => stubs());
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe('webhook-deliveries (React)', () => {
  it('renders deliveries with status/attempts/time and covers states', () => {
    const el = mount({});
    const row = el.querySelector('[data-delivery-id="d1"]')!;
    expect(row.textContent).toContain('failed');
    expect(row.textContent).toContain('3');
    expect(row.textContent).toContain('2026-01-01T00:00:00.000Z');
    act(() => root.unmount());
    el.remove();

    const empty = mount({ deliveries: [] });
    expect(empty.textContent).toContain('No deliveries.');
    act(() => root.unmount());
    empty.remove();

    const err = mount({ error: 'boom' });
    expect(err.querySelector('[data-state]')!.getAttribute('data-state')).toBe('error');
    expect(err.textContent).toContain('boom');
    act(() => root.unmount());
    err.remove();

    const loading = mount({ loading: true });
    expect(loading.textContent).toContain('Loading deliveries…');
  });

  it('status filter and paging emit callbacks', () => {
    const onStatusChange = vi.fn();
    const onPageChange = vi.fn();
    const onRefresh = vi.fn();
    const el = mount({ onStatusChange, onPageChange, onRefresh, page: 1, hasMore: true });
    const select = el.querySelector<HTMLSelectElement>('select[aria-label="Delivery status filter"]')!;
    act(() => {
      select.value = 'failed';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onStatusChange).toHaveBeenCalledWith('failed');
    const next = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Next')!;
    act(() => next.click());
    expect(onPageChange).toHaveBeenCalledWith(2);
    const prev = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Prev') as HTMLButtonElement;
    expect(prev.disabled).toBe(true);
    act(() => ([...el.querySelectorAll('button')].find((b) => b.textContent === 'Refresh') as HTMLButtonElement).click());
    expect(onRefresh).toHaveBeenCalled();
  });

  it('agent sees deliveries and can set status / page', async () => {
    const onStatusChange = vi.fn();
    const onPageChange = vi.fn();
    mount({ onStatusChange, onPageChange, hasMore: true });
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Webhook deliveries'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    const res = await agent.act({
      steps: [
        { ref: 'Webhook deliveries', action: 'setStatus', args: ['failed'] },
        { ref: 'Webhook deliveries', action: 'nextPage' },
      ],
    });
    expect(res.ok, res.error?.message).toBe(true);
    expect(onStatusChange).toHaveBeenCalledWith('failed');
    expect(onPageChange).toHaveBeenCalledWith(2);
  });
});
