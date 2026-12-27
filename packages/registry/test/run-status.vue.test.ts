// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import RunStatus from '../items/run-status/vue/run-status.vue';

const agent = createAgent();
let wrapper: ReturnType<typeof mount> | null = null;

function mountStatus(props: Record<string, unknown> = {}) {
  wrapper = mount(RunStatus as never, { props, attachTo: document.body } as never);
  return wrapper;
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
  wrapper?.unmount();
  wrapper = null;
});

describe('run-status (Vue)', () => {
  it('renders all five statuses with text and tone tokens', () => {
    const cases: Array<[string, string, string]> = [
      ['queued', 'Queued', 'muted'],
      ['running', 'Running', 'info'],
      ['succeeded', 'Succeeded', 'success'],
      ['failed', 'Failed', 'error'],
      ['cancelled', 'Cancelled', 'neutral'],
    ];
    for (const [status, label, tone] of cases) {
      const w = mountStatus({ status });
      const rootEl = w.find('[data-status]');
      expect(rootEl.attributes('data-status')).toBe(status);
      expect(rootEl.attributes('data-tone')).toBe(tone);
      expect(w.text()).toContain(label);
      w.unmount();
      wrapper = null;
    }
  });

  it('shows attempt and retry when present', () => {
    const w = mountStatus({ status: 'failed', attempt: 3, retryOf: 'run-0' });
    expect(w.text()).toContain('Failed · attempt 3 · retry');
  });

  it('shows progressbar only when progress applies', () => {
    const w = mountStatus({ status: 'running', progress: 42 });
    const bar = w.find('[role="progressbar"]');
    expect(bar.exists()).toBe(true);
    expect(bar.attributes('aria-valuenow')).toBe('42');
    expect(bar.attributes('aria-valuemin')).toBe('0');
    expect(bar.attributes('aria-valuemax')).toBe('100');
    // the fill visualizes the percentage (task:5856)
    const fill = bar.find('[data-slot="run-status-progress-fill"]');
    expect(fill.exists()).toBe(true);
    expect((fill.element as HTMLElement).style.width).toBe('42%');
    w.unmount();
    wrapper = null;
    const queued = mountStatus({ status: 'queued', progress: 50 });
    expect(queued.find('[role="progressbar"]').exists()).toBe(false);
    queued.unmount();
    wrapper = null;

    // terminal statuses never show the progress stripe (task:5856)
    for (const status of ['succeeded', 'failed', 'cancelled']) {
      const done = mountStatus({ status, progress: 100 });
      expect(done.find('[role="progressbar"]').exists(), status).toBe(false);
      done.unmount();
      wrapper = null;
    }
  });

  it('covers loading, empty, error and disabled states', () => {
    const loading = mountStatus({ loading: true });
    expect(loading.find('[data-state]').attributes('data-state')).toBe('loading');
    expect(loading.text()).toContain('Loading…');
    loading.unmount();
    wrapper = null;

    const empty = mountStatus({ status: undefined });
    expect(empty.find('[data-status]').attributes('data-status')).toBe('queued');
    empty.unmount();
    wrapper = null;

    const error = mountStatus({ error: 'Status unavailable' });
    expect(error.find('[data-state]').attributes('data-state')).toBe('error');
    expect(error.text()).toContain('Status unavailable');
    error.unmount();
    wrapper = null;

    const disabled = mountStatus({ status: 'succeeded', disabled: true });
    expect(disabled.find('[data-state]').attributes('data-state')).toBe('disabled');
  });

  it('applies size variants', () => {
    const w = mountStatus({ status: 'running', size: 'sm' });
    expect(w.find('[data-size]').attributes('data-size')).toBe('sm');
    expect(w.find('.sched-run-status').classes().join(' ')).toContain('text-xs');
  });

  it('agent.snapshot() sees the status', () => {
    mountStatus({ status: 'failed' });
    const snap = agent.snapshot();
    const entry = snap.find((e) => (e.label ?? '').includes('Run status: Failed'));
    expect(entry, JSON.stringify(snap)).toBeTruthy();
  });
});
