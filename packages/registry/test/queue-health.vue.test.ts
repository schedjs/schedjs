// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import QueueHealth from '../items/queue-health/vue/queue-health.vue';

const agent = createAgent();
let wrapper: ReturnType<typeof mount> | null = null;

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

function mountQueue(props: Record<string, unknown> = {}) {
  wrapper = mount(QueueHealth as never, { props, attachTo: document.body } as never);
  return wrapper;
}

beforeEach(() => stubs());
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('queue-health (Vue)', () => {
  it('shows active/queued/concurrency and paused state', () => {
    const w = mountQueue({ queue: { active: 2, queued: 7, paused: true, concurrency: 4, progress: 40 } });
    const rootEl = w.find('[data-paused]');
    expect(rootEl.attributes('data-paused')).toBe('true');
    expect(rootEl.attributes('data-state')).toBe('paused');
    expect(w.text()).toContain('Active2');
    expect(w.text()).toContain('Queued7');
    expect(w.text()).toContain('Concurrency4');
    expect(w.find('[data-slot="queue-health-state"]').text()).toBe('paused');
    const bar = w.find('[role="progressbar"]');
    expect(bar.attributes('aria-valuenow')).toBe('40');
    expect((bar.find('[data-slot="queue-health-progress-fill"]').element as HTMLElement).style.width).toBe('40%');
  });

  it('pause/resume buttons emit events and reflect disabled state', async () => {
    const w = mountQueue({ queue: { active: 1, queued: 0, paused: false } });
    const buttons = w.findAll('button');
    const pause = buttons.find((b) => b.text() === 'Pause')!;
    const resume = buttons.find((b) => b.text() === 'Resume')!;
    expect((resume.element as HTMLButtonElement).disabled).toBe(true);
    await pause.trigger('click');
    expect(w.emitted('pause')?.length).toBe(1);
    expect(w.emitted('resume')).toBeUndefined();
    w.unmount();
    wrapper = null;

    const pausedW = mountQueue({ queue: { active: 0, queued: 3, paused: true } });
    const pausedButtons = pausedW.findAll('button');
    const pause2 = pausedButtons.find((b) => b.text() === 'Pause')!;
    const resume2 = pausedButtons.find((b) => b.text() === 'Resume')!;
    expect((pause2.element as HTMLButtonElement).disabled).toBe(true);
    expect((resume2.element as HTMLButtonElement).disabled).toBe(false);
    await resume2.trigger('click');
    expect(pausedW.emitted('resume')?.length).toBe(1);
  });

  it('covers loading, empty, error and disabled states', () => {
    const loading = mountQueue({ loading: true });
    expect(loading.find('[data-state]').attributes('data-state')).toBe('loading');
    expect(loading.text()).toContain('Loading queue…');
    loading.unmount();
    wrapper = null;

    const empty = mountQueue({ queue: { active: 0, queued: 0, paused: false } });
    expect(empty.find('[data-state]').attributes('data-state')).toBe('empty');
    expect(empty.text()).toContain('Queue is empty.');
    empty.unmount();
    wrapper = null;

    const error = mountQueue({ error: 'queue unavailable' });
    expect(error.find('[data-state]').attributes('data-state')).toBe('error');
    expect(error.text()).toContain('queue unavailable');
    error.unmount();
    wrapper = null;

    const disabled = mountQueue({ queue: { active: 1, queued: 1 }, disabled: true });
    for (const b of disabled.findAll('button')) expect((b.element as HTMLButtonElement).disabled).toBe(true);
  });

  it('agent sees the queue and can pause/resume', async () => {
    const onPause = vi.fn();
    const onResume = vi.fn();
    mountQueue({ queue: { active: 3, queued: 4, paused: false, concurrency: 2 }, onPause, onResume });
    const snap = agent.snapshot();
    const entry = snap.find((e) => (e.label ?? '').includes('Queue health'));
    expect(entry, JSON.stringify(snap)).toBeTruthy();
    expect((entry as { actions?: string[] }).actions).toEqual(expect.arrayContaining(['pause', 'resume']));
    const paused = await agent.act({ steps: [{ ref: 'Queue health', action: 'pause' }] });
    expect(paused.ok, paused.error?.message).toBe(true);
    expect(onPause).toHaveBeenCalledTimes(1);
    const resumed = await agent.act({ steps: [{ ref: 'Queue health', action: 'resume' }] });
    expect(resumed.ok, resumed.error?.message).toBe(true);
    expect(onResume).toHaveBeenCalledTimes(1);
  });
});
