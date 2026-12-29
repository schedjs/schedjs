// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { OutboundSubscriptions } from '../items/outbound-subscriptions/react/outbound-subscriptions.js';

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
  {
    id: 's1',
    url: 'https://alerts.example/hook',
    types: ['run.failed', 'run.succeeded'],
    paused: false,
    disabled: false,
    hasSecret: true,
    lastDeliveredAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 's2',
    url: 'https://slow.example/hook',
    types: ['run.failed'],
    paused: true,
    disabled: false,
  },
  {
    id: 's3',
    url: 'https://gone.example/hook',
    types: ['run.failed'],
    paused: false,
    disabled: true,
    disabledBy: 'gone',
    previousSecretExpiresAt: '2026-01-02T00:00:00.000Z',
  },
  {
    id: 's4',
    url: 'https://file.example/hook',
    types: ['run.failed'],
    paused: false,
    disabled: false,
    fileManaged: true,
  },
  {
    id: 's5',
    url: 'https://both.example/hook',
    types: ['run.failed'],
    paused: true,
    disabled: true,
    disabledBy: 'auto',
  },
];

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(OutboundSubscriptions as never, { subscriptions: SUBS, ...props } as never));
  });
  return container;
}

function button(el: HTMLElement, text: string): HTMLButtonElement {
  const hit = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!hit) throw new Error(`button "${text}" not found`);
  return hit as HTMLButtonElement;
}

beforeEach(() => stubs());
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe('outbound-subscriptions (React)', () => {
  it('renders rows: url, types, state, dead count, secret and file-managed', () => {
    const el = mount({ stats: { deadBySubscription: { s1: 2 } } });
    const row = el.querySelector('[data-subscription-id="s1"]')!;
    expect(row.textContent).toContain('https://alerts.example/hook');
    expect(row.textContent).toContain('run.failed, run.succeeded');
    expect(row.textContent).toContain('active');
    expect(row.textContent).toContain('secret set');
    expect(el.querySelector('[data-dead-id="s1"]')!.textContent).toContain('2');

    const paused = el.querySelector('[data-subscription-id="s2"]')!;
    expect(paused.textContent).toContain('paused');

    const gone = el.querySelector('[data-subscription-id="s3"]')!;
    expect(gone.textContent).toContain('disabled (gone)');
    expect(gone.textContent).toContain('previous secret until 2026-01-02T00:00:00.000Z');

    const file = el.querySelector('[data-subscription-id="s4"]')!;
    expect(file.textContent).toContain('file-managed');
    // file-managed rows expose no mutation buttons
    expect(file.querySelectorAll('button').length).toBe(0);

    // paused and disabled are independent flags: both are shown, mirroring the admin surface
    const both = el.querySelector('[data-subscription-id="s5"]')!;
    expect(both.textContent).toContain('disabled (auto), paused');
  });

  it('covers loading, empty and error states', () => {
    const loading = mount({ loading: true });
    expect(loading.textContent).toContain('Loading subscriptions…');
    act(() => root.unmount());
    loading.remove();

    const empty = mount({ subscriptions: [] });
    expect(empty.textContent).toContain('No outbound subscriptions.');
    expect(empty.querySelector('[data-state]')!.getAttribute('data-state')).toBe('empty');
    act(() => root.unmount());
    empty.remove();

    const err = mount({ error: 'boom' });
    expect(err.querySelector('[data-state]')!.getAttribute('data-state')).toBe('error');
    expect(err.textContent).toContain('boom');
  });

  it('mutations call callbacks: lifecycle, rotate and two-step delete', () => {
    const onAction = vi.fn();
    const onRotate = vi.fn();
    const onDelete = vi.fn();
    const onRefresh = vi.fn();
    const onCreate = vi.fn();
    const el = mount({ onAction, onRotate, onDelete, onRefresh, onCreate });
    const row = el.querySelector('[data-subscription-id="s2"]')! as HTMLElement;

    act(() => button(row, 'Resume').click());
    expect(onAction).toHaveBeenCalledWith('s2', 'resume');

    act(() => button(row, 'Disable').click());
    expect(onAction).toHaveBeenCalledWith('s2', 'disable');

    act(() => button(row, 'Rotate secret').click());
    expect(onRotate).toHaveBeenCalledWith('s2');

    act(() => button(row, 'Delete').click());
    expect(onDelete).not.toHaveBeenCalled();
    act(() => button(row, 'Confirm delete').click());
    expect(onDelete).toHaveBeenCalledWith('s2');

    act(() => button(el, 'Refresh').click());
    expect(onRefresh).toHaveBeenCalled();
    act(() => button(el, 'New subscription').click());
    expect(onCreate).toHaveBeenCalled();
  });

  it('canMutate=false locks every mutation button', () => {
    const onAction = vi.fn();
    const el = mount({ canMutate: false, onAction });
    const row = el.querySelector('[data-subscription-id="s1"]')! as HTMLElement;
    const pause = button(row, 'Pause');
    expect(pause.disabled).toBe(true);
    expect(button(el, 'New subscription').disabled).toBe(true);
    act(() => pause.click());
    expect(onAction).not.toHaveBeenCalled();
  });

  it('root is the only data-state carrier and busy gates the agent refresh (task:6126)', async () => {
    const el = mount({});
    const carriers = el.querySelectorAll('[data-state]');
    expect(carriers).toHaveLength(1);
    expect(carriers[0]!.getAttribute('data-state')).toBe('ready');
    act(() => root.unmount());
    el.remove();

    const onRefresh = vi.fn();
    const busyEl = mount({ busy: true, onRefresh });
    expect(button(busyEl, 'Refresh').disabled).toBe(true);
    const res = await agent.act({ steps: [{ ref: 'Outbound subscriptions', action: 'refresh' }] });
    expect(res.ok, res.error?.message).toBe(true);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('agent sees subscriptions and can drive lifecycle / rotate / delete', async () => {
    const onAction = vi.fn();
    const onRotate = vi.fn();
    const onDelete = vi.fn();
    const onRefresh = vi.fn();
    mount({ onAction, onRotate, onDelete, onRefresh });
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Outbound subscriptions'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    const res = await agent.act({
      steps: [
        { ref: 'Outbound subscriptions', action: 'refresh' },
        { ref: 'Outbound subscriptions', action: 'setAction', args: ['s1', 'pause'] },
        { ref: 'Outbound subscriptions', action: 'rotate', args: ['s1'] },
        { ref: 'Outbound subscriptions', action: 'remove', args: ['s2'] },
      ],
    });
    expect(res.ok, res.error?.message).toBe(true);
    expect(onRefresh).toHaveBeenCalled();
    expect(onAction).toHaveBeenCalledWith('s1', 'pause');
    expect(onRotate).toHaveBeenCalledWith('s1');
    expect(onDelete).toHaveBeenCalledWith('s2');
  });
});
