// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { QueueHealth } from '../items/queue-health/react/queue-health.js';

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

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(QueueHealth as never, props as never));
  });
  return container;
}

beforeEach(() => stubs());
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe('queue-health (React)', () => {
  it('shows active/queued/concurrency and paused state', () => {
    const el = mount({ queue: { active: 2, queued: 7, paused: true, concurrency: 4, progress: 40 } });
    const rootEl = el.querySelector('[data-paused]')!;
    expect(rootEl.getAttribute('data-paused')).toBe('true');
    expect(rootEl.getAttribute('data-state')).toBe('paused');
    expect(el.textContent).toContain('Active2');
    expect(el.textContent).toContain('Queued7');
    expect(el.textContent).toContain('Concurrency4');
    expect(el.querySelector('[data-slot="queue-health-state"]')!.textContent).toBe('paused');
    const bar = el.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('40');
    expect((bar.querySelector('[data-slot="queue-health-progress-fill"]') as HTMLElement).style.width).toBe('40%');
  });

  it('pause/resume buttons call callbacks and reflect disabled state', () => {
    const onPause = vi.fn();
    const onResume = vi.fn();
    const el = mount({ queue: { active: 1, queued: 0, paused: false }, onPause, onResume });
    const buttons = [...el.querySelectorAll('button')];
    const pause = buttons.find((b) => b.textContent === 'Pause') as HTMLButtonElement;
    const resume = buttons.find((b) => b.textContent === 'Resume') as HTMLButtonElement;
    expect(resume.disabled).toBe(true);
    act(() => pause.click());
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onResume).not.toHaveBeenCalled();
    act(() => root.unmount());

    const pausedEl = mount({ queue: { active: 0, queued: 3, paused: true }, onPause, onResume });
    const pausedButtons = [...pausedEl.querySelectorAll('button')];
    const pause2 = pausedButtons.find((b) => b.textContent === 'Pause') as HTMLButtonElement;
    const resume2 = pausedButtons.find((b) => b.textContent === 'Resume') as HTMLButtonElement;
    expect(pause2.disabled).toBe(true);
    expect(resume2.disabled).toBe(false);
    act(() => resume2.click());
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('covers loading, empty, error and disabled states', () => {
    const loading = mount({ loading: true });
    expect(loading.querySelector('[data-state]')!.getAttribute('data-state')).toBe('loading');
    expect(loading.textContent).toContain('Loading queue…');
    act(() => root.unmount());
    loading.remove();

    const empty = mount({ queue: { active: 0, queued: 0, paused: false } });
    expect(empty.querySelector('[data-state]')!.getAttribute('data-state')).toBe('empty');
    expect(empty.textContent).toContain('Queue is empty.');
    act(() => root.unmount());
    empty.remove();

    const error = mount({ error: 'queue unavailable' });
    expect(error.querySelector('[data-state]')!.getAttribute('data-state')).toBe('error');
    expect(error.textContent).toContain('queue unavailable');
    act(() => root.unmount());
    error.remove();

    const disabled = mount({ queue: { active: 1, queued: 1 }, disabled: true });
    for (const b of [...disabled.querySelectorAll('button')]) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('agent sees the queue and can pause/resume', async () => {
    const onPause = vi.fn();
    const onResume = vi.fn();
    mount({ queue: { active: 3, queued: 4, paused: false, concurrency: 2 }, onPause, onResume });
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
