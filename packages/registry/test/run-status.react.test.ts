// @vitest-environment happy-dom
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { RunStatus } from '../items/run-status/react/run-status.js';

const agent = createAgent();
let container: HTMLDivElement;
let root: Root;

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(RunStatus, props));
  });
  return container;
}

beforeEach(() => {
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
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe('run-status (React)', () => {
  it('renders all five statuses with text and tone tokens', () => {
    const cases: Array<[string, string, string]> = [
      ['queued', 'Queued', 'muted'],
      ['running', 'Running', 'info'],
      ['succeeded', 'Succeeded', 'success'],
      ['failed', 'Failed', 'error'],
      ['cancelled', 'Cancelled', 'neutral'],
    ];
    for (const [status, label, tone] of cases) {
      const el = mount({ status });
      const rootEl = el.querySelector('[data-status]')!;
      expect(rootEl.getAttribute('data-status')).toBe(status);
      expect(rootEl.getAttribute('data-tone')).toBe(tone);
      expect(el.textContent).toContain(label);
      act(() => root.unmount());
      el.remove();
    }
  });

  it('shows attempt and retry when present', () => {
    const el = mount({ status: 'failed', attempt: 3, retryOf: 'run-0' });
    expect(el.textContent).toContain('Failed · attempt 3 · retry');
  });

  it('shows progressbar only when progress applies', () => {
    const el = mount({ status: 'running', progress: 42 });
    const bar = el.querySelector('[role="progressbar"]')!;
    expect(bar).toBeTruthy();
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    // the fill visualizes the percentage (task:5856)
    const fill = bar.querySelector('[data-slot="run-status-progress-fill"]') as HTMLElement | null;
    expect(fill).toBeTruthy();
    expect(fill!.style.width).toBe('42%');
    act(() => root.unmount());
    el.remove();

    const queued = mount({ status: 'queued', progress: 50 });
    expect(queued.querySelector('[role="progressbar"]')).toBeNull();
    act(() => root.unmount());
    queued.remove();

    // terminal statuses never show the progress stripe (task:5856)
    for (const status of ['succeeded', 'failed', 'cancelled']) {
      const done = mount({ status, progress: 100 });
      expect(done.querySelector('[role="progressbar"]'), status).toBeNull();
      act(() => root.unmount());
      done.remove();
    }
  });

  it('covers loading, empty, error and disabled states', () => {
    const loading = mount({ loading: true });
    expect(loading.querySelector('[data-state]')?.getAttribute('data-state')).toBe('loading');
    expect(loading.textContent).toContain('Loading…');
    act(() => root.unmount());
    loading.remove();

    const empty = mount({ status: undefined });
    expect(empty.querySelector('[data-status]')?.getAttribute('data-status')).toBe('queued');
    act(() => root.unmount());
    empty.remove();

    const error = mount({ error: 'Status unavailable' });
    expect(error.querySelector('[data-state]')?.getAttribute('data-state')).toBe('error');
    expect(error.textContent).toContain('Status unavailable');
    act(() => root.unmount());
    error.remove();

    const disabled = mount({ status: 'succeeded', disabled: true });
    expect(disabled.querySelector('[data-state]')?.getAttribute('data-state')).toBe('disabled');
  });

  it('applies size variants', () => {
    const el = mount({ status: 'running', size: 'sm' });
    expect(el.querySelector('[data-size]')?.getAttribute('data-size')).toBe('sm');
    expect(el.querySelector('.sched-run-status')?.className).toContain('text-xs');
  });

  it('agent.snapshot() sees the status', () => {
    mount({ status: 'failed' });
    const snap = agent.snapshot();
    const entry = snap.find((e) => (e.label ?? '').includes('Run status: Failed'));
    expect(entry, JSON.stringify(snap)).toBeTruthy();
  });
});
