// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import RunLog from '../items/run-log/vue/run-log.vue';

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
let wrapper: ReturnType<typeof mount> | null = null;
function mountLog(props: Record<string, unknown> = {}) {
  wrapper = mount(RunLog as never, { props, attachTo: document.body } as never);
  return wrapper;
}
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});
beforeEach(() => stubs());

describe('run-log (Vue)', () => {
  it('virtualizes 10k lines: only a window of nodes renders', () => {
    const t0 = performance.now();
    const w = mountLog({ entries: log10k() });
    const ms = performance.now() - t0;
    const nodes = w.findAll('[data-line-index]');
    expect(nodes.length).toBeGreaterThan(0);
    expect(nodes.length).toBeLessThanOrEqual(60);
    // window bound (<=60 nodes) is the real assertion; the time budget only
    // catches a non-virtualized 10k render and stays generous for loaded CI.
    expect(ms).toBeLessThan(2000);
    expect(w.text()).toContain('line 0');
  });

  it('scroll region is keyboard focusable (axe scrollable-region-focusable)', () => {
    const w = mountLog({ entries: log10k() });
    const scroller = w.find('[data-slot="run-log-scroll"]');
    expect(scroller.attributes('tabindex')).toBe('0');
    expect(scroller.attributes('role')).toBe('log');
  });

  it('scroll changes the window; append keeps scrollTop when follow is off', async () => {
    const w = mountLog({ entries: log10k(), follow: false });
    await w.vm.$nextTick();
    const scroller = w.find('[data-slot="run-log-scroll"]').element as HTMLDivElement;
    scroller.scrollTop = 1000;
    scroller.dispatchEvent(new Event('scroll'));
    await w.vm.$nextTick();
    const beforeFirst = Number(w.find('[data-line-index]').attributes('data-line-index'));
    expect(beforeFirst).toBeGreaterThan(0);
    await w.setProps({ entries: log10k(100) });
    expect(scroller.scrollTop).toBe(1000);
    const afterFirst = Number(w.find('[data-line-index]').attributes('data-line-index'));
    expect(Math.abs(afterFirst - beforeFirst)).toBeLessThanOrEqual(2);
    expect(w.text()).toContain('10100 lines');
  });

  it('follow jumps to the bottom and emits followChange', async () => {
    const onFollowChange = vi.fn();
    const w = mountLog({ entries: log10k(), follow: false, onFollowChange });
    const btn = w.find('button[aria-pressed]');
    expect(btn.attributes('aria-pressed')).toBe('false');
    await btn.trigger('click');
    expect(onFollowChange).toHaveBeenLastCalledWith(true);
    await w.setProps({ follow: true, entries: log10k(200) });
    await w.vm.$nextTick();
    const scroller = w.find('[data-slot="run-log-scroll"]').element as HTMLDivElement;
    expect(scroller.scrollTop).toBe(Math.max(0, 10200 * 20 - 240));
  });

  it('loading, empty and error states', () => {
    const loading = mountLog({ loading: true });
    expect(loading.find('[data-state]').attributes('data-state')).toBe('loading');
    expect(loading.find('[role="status"]').text()).toContain('Loading');
    loading.unmount();
    wrapper = null;
    const empty = mountLog({ entries: [] });
    expect(empty.find('[data-state]').attributes('data-state')).toBe('empty');
    expect(empty.text()).toContain('No log entries.');
    empty.unmount();
    wrapper = null;
    const error = mountLog({ error: 'Log unavailable' });
    expect(error.find('[data-state]').attributes('data-state')).toBe('error');
    expect(error.find('[role="alert"]').text()).toContain('Log unavailable');
  });

  it('shows the Load more button only when a loadMore listener is provided (React parity)', () => {
    const plain = mountLog({ entries: log10k() });
    expect(plain.text()).not.toContain('Load more');
    plain.unmount();
    wrapper = null;
    const withHandler = mountLog({ entries: log10k(), onLoadMore: () => {} });
    expect(withHandler.text()).toContain('Load more');
  });

  it('agent.snapshot() sees the log; act() toggles follow and load more', async () => {
    const onFollowChange = vi.fn();
    const onLoadMore = vi.fn();
    mountLog({ entries: log10k(), follow: false, onFollowChange, onLoadMore });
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
