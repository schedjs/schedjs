// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { OutboundDeliveries } from '../items/outbound-deliveries/react/outbound-deliveries.js';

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

const SUBS = [
  { id: 's1', url: 'https://alerts.example/hook' },
  { id: 's2', url: 'https://slow.example/hook' },
];

const DELIVERIES = [
  {
    id: 'dlv_1',
    eventId: 'evt_1',
    subscriptionId: 's1',
    status: 'dead',
    attempts: 10,
    lastStatusCode: 500,
    lastError: 'server error',
    nextAttemptAt: '2026-01-01T01:00:00.000Z',
  },
  {
    id: 'dlv_2',
    eventId: 'evt_2',
    subscriptionId: 's2',
    status: 'delivered',
    attempts: 1,
    lastStatusCode: 200,
  },
];

const DETAIL = {
  ...DELIVERIES[0]!,
  attemptLog: [
    { n: 1, at: '2026-01-01T00:00:00.000Z', statusCode: 500, durationMs: 120, error: 'server error', responseBody: 'oops' },
    { n: 2, at: '2026-01-01T00:05:00.000Z', statusCode: null, durationMs: null, error: 'timeout', responseBody: null },
  ],
  event: {
    id: 'evt_1',
    type: 'run.failed',
    occurredAt: '2026-01-01T00:00:00.000Z',
    payload: { type: 'run.failed', taskName: 'nightly' },
  },
};

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(
      createElement(OutboundDeliveries as never, {
        deliveries: DELIVERIES,
        subscriptions: SUBS,
        detail: DETAIL,
        ...props,
      } as never),
    );
  });
  return container;
}

function button(el: HTMLElement | Element, text: string): HTMLButtonElement {
  const hit = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!hit) throw new Error(`button "${text}" not found`);
  return hit as HTMLButtonElement;
}

beforeEach(() => stubs());
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe('outbound-deliveries (React)', () => {
  it('renders rows with subscription url, status, attempts and last response', () => {
    const el = mount({});
    const row = el.querySelector('[data-delivery-id="dlv_1"]')!;
    expect(row.textContent).toContain('https://alerts.example/hook');
    expect(row.textContent).toContain('dead');
    expect(row.textContent).toContain('10');
    expect(row.textContent).toContain('500');
    expect(row.textContent).toContain('server error');
    expect(el.querySelector('[data-delivery-id="dlv_2"]')!.textContent).toContain('delivered');
    expect(el.querySelector('[data-state]')!.getAttribute('data-state')).toBe('ready');
    // the root is the single data-state carrier (no duplicate on the inner list, task:6126)
    expect(el.querySelectorAll('[data-state]')).toHaveLength(1);
  });

  it('covers loading, empty and error states', () => {
    const loading = mount({ loading: true });
    expect(loading.textContent).toContain('Loading deliveries…');
    act(() => root.unmount());
    loading.remove();

    const empty = mount({ deliveries: [], detail: null });
    expect(empty.textContent).toContain('No deliveries.');
    expect(empty.querySelector('[data-state]')!.getAttribute('data-state')).toBe('empty');
    act(() => root.unmount());
    empty.remove();

    const err = mount({ error: 'boom' });
    expect(err.querySelector('[data-state]')!.getAttribute('data-state')).toBe('error');
    expect(err.textContent).toContain('boom');
  });

  it('filters emit onFilterChange with only set keys', () => {
    const onFilterChange = vi.fn();
    const el = mount({ onFilterChange, filter: { status: 'dead' } });
    const status = el.querySelector<HTMLSelectElement>('select[aria-label="Delivery status filter"]')!;
    expect(status.value).toBe('dead');
    act(() => {
      status.value = 'delivered';
      status.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onFilterChange).toHaveBeenLastCalledWith({ status: 'delivered' });

    const sub = el.querySelector<HTMLSelectElement>('select[aria-label="Subscription filter"]')!;
    act(() => {
      sub.value = 's2';
      sub.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onFilterChange).toHaveBeenLastCalledWith({ status: 'dead', subscriptionId: 's2' });

    const type = el.querySelector<HTMLInputElement>('input[aria-label="Event type filter"]')!;
    act(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(type, 'run.failed');
      type.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onFilterChange).toHaveBeenLastCalledWith({ status: 'dead', eventType: 'run.failed' });
  });

  it('renders detail: payload and attemptLog as text, resubmit/discard only for dead', () => {
    const onResubmit = vi.fn();
    const onDiscard = vi.fn();
    const onSelect = vi.fn();
    const onRefresh = vi.fn();
    const el = mount({ onResubmit, onDiscard, onSelect, onRefresh });

    const detail = el.querySelector('[data-detail-id="dlv_1"]')!;
    expect(detail.textContent).toContain('"taskName": "nightly"');
    expect(el.querySelector('[data-slot="delivery-payload"]')!.innerHTML).toContain('run.failed');
    const log = el.querySelector('[data-slot="attempt-log"]')!;
    expect(log.textContent).toContain('#1');
    expect(log.textContent).toContain('500');
    expect(log.textContent).toContain('oops');
    expect(log.textContent).toContain('timeout');

    act(() => button(detail, 'Resubmit').click());
    expect(onResubmit).toHaveBeenCalledWith('dlv_1');
    act(() => button(detail, 'Discard').click());
    expect(onDiscard).toHaveBeenCalledWith('dlv_1');

    act(() => button(el.querySelector('[data-delivery-id="dlv_2"]')!, 'Detail').click());
    expect(onSelect).toHaveBeenCalledWith('dlv_2');
    act(() => button(el, 'Refresh').click());
    expect(onRefresh).toHaveBeenCalled();
  });

  it('hides resubmit/discard when the delivery is not dead or canMutate=false', () => {
    const deliveredDetail = { ...DETAIL, id: 'dlv_2', status: 'delivered' };
    const el = mount({ detail: deliveredDetail });
    const detail = el.querySelector('[data-detail-id="dlv_2"]')!;
    expect(detail.textContent).not.toContain('Resubmit');
    expect(detail.textContent).not.toContain('Discard');
    act(() => root.unmount());
    el.remove();

    const locked = mount({ canMutate: false });
    const lockedDetail = locked.querySelector('[data-detail-id="dlv_1"]')!;
    expect(button(lockedDetail, 'Resubmit').disabled).toBe(true);
    expect(button(lockedDetail, 'Discard').disabled).toBe(true);
  });

  it('agent sees deliveries and can filter / select / resubmit', async () => {
    const onFilterChange = vi.fn();
    const onSelect = vi.fn();
    const onResubmit = vi.fn();
    const onRefresh = vi.fn();
    mount({ onFilterChange, onSelect, onResubmit, onRefresh });
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Outbound deliveries'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    const res = await agent.act({
      steps: [
        { ref: 'Outbound deliveries', action: 'refresh' },
        { ref: 'Outbound deliveries', action: 'setStatus', args: ['dead'] },
        { ref: 'Outbound deliveries', action: 'setSubscription', args: ['s1'] },
        { ref: 'Outbound deliveries', action: 'select', args: ['dlv_1'] },
        { ref: 'Outbound deliveries', action: 'resubmit', args: ['dlv_1'] },
        // only dead deliveries are resubmittable (dlv_2 is delivered)
        { ref: 'Outbound deliveries', action: 'resubmit', args: ['dlv_2'] },
      ],
    });
    expect(res.ok, res.error?.message).toBe(true);
    expect(onRefresh).toHaveBeenCalled();
    expect(onFilterChange).toHaveBeenCalledWith({ status: 'dead' });
    expect(onFilterChange).toHaveBeenLastCalledWith({ status: 'dead', subscriptionId: 's1' });
    expect(onSelect).toHaveBeenCalledWith('dlv_1');
    expect(onResubmit).toHaveBeenCalledTimes(1);
    expect(onResubmit).toHaveBeenCalledWith('dlv_1');
  });

  it('agent resubmit/discard fall back to a dead detail when the row is off-page', async () => {
    const onResubmit = vi.fn();
    const onDiscard = vi.fn();
    mount({ deliveries: [DELIVERIES[1]], detail: DETAIL, onResubmit, onDiscard });
    const res = await agent.act({
      steps: [
        { ref: 'Outbound deliveries', action: 'resubmit', args: ['dlv_1'] },
        { ref: 'Outbound deliveries', action: 'discard', args: ['dlv_1'] },
        { ref: 'Outbound deliveries', action: 'resubmit', args: ['dlv_2'] },
      ],
    });
    expect(res.ok, res.error?.message).toBe(true);
    expect(onResubmit).toHaveBeenCalledTimes(1);
    expect(onResubmit).toHaveBeenCalledWith('dlv_1');
    expect(onDiscard).toHaveBeenCalledWith('dlv_1');
  });
});
