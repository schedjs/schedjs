// @vitest-environment happy-dom
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { RunLog } from '../items/run-log/react/run-log.js';

type Row = { id: string };
function stubs() {
  (HTMLElement.prototype as unknown as { showPopover: () => void }).showPopover = () => {};
  (HTMLElement.prototype as unknown as { hidePopover: () => void }).hidePopover = () => {};
  (Element.prototype as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [];
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
  (Element.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  (Element.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
  (HTMLElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
const log10k = (extra = 0) => Array.from({ length: 10000 + extra }, (_, i) => 'line ' + i + (i >= 10000 ? ' extra' : ''));

const agent = createAgent();
let container: HTMLDivElement;
let root: Root;
function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(RunLog as never, props as never));
  });
  return container;
}
function render(props: Record<string, unknown>) {
  act(() => {
    root.render(createElement(RunLog as never, props as never));
  });
}
function clean() {
  act(() => root?.unmount());
  container?.remove();
}
beforeEach(() => stubs());
afterEach(() => clean());

describe('run-log (React)', () => {
  it('virtualizes 10k lines: only a window of nodes renders', () => {
    const t0 = performance.now();
    const el = mount({ entries: log10k() });
    const ms = performance.now() - t0;
    const nodes = el.querySelectorAll('[data-line-index]');
    expect(nodes.length).toBeGreaterThan(0);
    expect(nodes.length).toBeLessThanOrEqual(60);
    expect(ms).toBeLessThan(500);
    expect(el.textContent).toContain('line 0');
  });

  it('scroll region is keyboard focusable (axe scrollable-region-focusable)', () => {
    const el = mount({ entries: log10k() });
    const scroller = el.querySelector('[data-slot="run-log-scroll"]')!;
    expect(scroller.getAttribute('tabindex')).toBe('0');
    expect(scroller.getAttribute('role')).toBe('log');
  });

  it('scroll changes the rendered window; append keeps position when follow is off', () => {
    const el = mount({ entries: log10k(), follow: false });
    const scroller = el.querySelector('[data-slot="run-log-scroll"]') as HTMLDivElement;
    scroller.scrollTop = 1000;
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
    });
    const beforeFirst = Number(el.querySelector('[data-line-index]')?.getAttribute('data-line-index'));
    expect(beforeFirst).toBeGreaterThan(0);
    render({ entries: log10k(100), follow: false });
    expect(scroller.scrollTop).toBe(1000);
    const afterFirst = Number(el.querySelector('[data-line-index]')?.getAttribute('data-line-index'));
    expect(Math.abs(afterFirst - beforeFirst)).toBeLessThanOrEqual(2);
    expect(el.textContent).toContain('10100 lines');
  });

  it('follow jumps to the bottom and toggles via onFollowChange', () => {
    const onFollowChange = vi.fn();
    const el = mount({ entries: log10k(), follow: false, onFollowChange });
    const btn = el.querySelector('button[aria-pressed]') as HTMLButtonElement;
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    act(() => btn.click());
    expect(onFollowChange).toHaveBeenLastCalledWith(true);
    render({ entries: log10k(200), follow: true });
    const scroller = el.querySelector('[data-slot="run-log-scroll"]') as HTMLDivElement;
    expect(scroller.scrollTop).toBe(Math.max(0, 10200 * 20 - 240));
  });

  it('loading, empty and error states', () => {
    const loading = mount({ loading: true });
    expect(loading.querySelector('[data-state]')?.getAttribute('data-state')).toBe('loading');
    expect(loading.querySelector('[role="status"]')?.textContent).toContain('Loading');
    clean();
    const empty = mount({ entries: [] });
    expect(empty.querySelector('[data-state]')?.getAttribute('data-state')).toBe('empty');
    expect(empty.textContent).toContain('No log entries.');
    clean();
    const error = mount({ error: 'Log unavailable' });
    expect(error.querySelector('[data-state]')?.getAttribute('data-state')).toBe('error');
    expect(error.querySelector('[role="alert"]')?.textContent).toContain('Log unavailable');
  });

  it('agent.snapshot() sees the log; act() toggles follow and load more', async () => {
    const onFollowChange = vi.fn();
    const onLoadMore = vi.fn();
    mount({ entries: log10k(), follow: false, onFollowChange, onLoadMore });
    const snap = JSON.stringify(agent.snapshot());
    expect(snap).toContain('Run log');
    expect(snap).toMatch(/"component":"run-log"/);
    expect(snap).toMatch(/"more":200|line 0/);
    const r1 = await agent.act({ steps: [{ ref: 'Run log', action: 'toggleFollow' }] });
    expect(r1.ok, r1.error?.message).toBe(true);
    expect(onFollowChange).toHaveBeenLastCalledWith(true);
    const r2 = await agent.act({ steps: [{ ref: 'Run log', action: 'loadMore' }] });
    expect(r2.ok, r2.error?.message).toBe(true);
    expect(onLoadMore).toHaveBeenCalled();
  });
});
