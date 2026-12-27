// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import { nextRuns as headlessNextRuns } from '@schedjs/ui-headless';
import UpcomingRuns from '../items/upcoming-runs/vue/upcoming-runs.vue';

const agent = createAgent();
let wrapper: ReturnType<typeof mount> | null = null;

function mountBlock(props: Record<string, unknown> = {}) {
  wrapper = mount(UpcomingRuns as never, { props, attachTo: document.body } as never);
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

const FROM = new Date('2026-01-01T00:00:00Z');
const expectedIso = (cron: string, opts: { count?: number; timezone?: string; from?: Date } = {}) =>
  headlessNextRuns(cron, { count: opts.count ?? 5, timezone: opts.timezone ?? 'UTC', from: opts.from ?? FROM }).map((d) =>
    d.toISOString(),
  );

describe('upcoming-runs (Vue)', () => {
  it('renders N ascending runs matching the shared calculation', () => {
    const w = mountBlock({ cron: '*/15 * * * *', timezone: 'UTC', from: FROM });
    expect(w.findAll('time').map((t) => t.attributes('datetime'))).toEqual(expectedIso('*/15 * * * *'));
    expect(w.find('[data-state]').attributes('data-state')).toBe('ready');
    expect(w.find('ul').attributes('aria-label')).toBe('Upcoming runs: */15 * * * *');
  });

  it('count, timezone and from change the list', () => {
    const a = mountBlock({ cron: '0 9 * * *', timezone: 'UTC', count: 2, from: FROM });
    expect(a.findAll('time').map((t) => t.attributes('datetime'))).toEqual(
      expectedIso('0 9 * * *', { count: 2, timezone: 'UTC' }),
    );
    a.unmount();
    wrapper = null;
    const b = mountBlock({ cron: '0 9 * * *', timezone: 'Europe/Moscow', count: 1, from: FROM });
    expect(b.findAll('time').map((t) => t.attributes('datetime'))).toEqual(
      expectedIso('0 9 * * *', { count: 1, timezone: 'Europe/Moscow' }),
    );
  });

  it('supports the deprecated schedule alias', () => {
    const w = mountBlock({ schedule: '0 * * * *', timezone: 'UTC', count: 1, from: FROM });
    expect(w.findAll('time').map((t) => t.attributes('datetime'))).toEqual(expectedIso('0 * * * *', { count: 1 }));
  });

  it('shows empty, error and loading states', () => {
    const empty = mountBlock({ cron: '' });
    expect(empty.find('[data-state]').attributes('data-state')).toBe('empty');
    expect(empty.text()).toContain('No upcoming runs');
    empty.unmount();
    wrapper = null;

    const bad = mountBlock({ cron: 'not a cron' });
    expect(bad.find('[data-state]').attributes('data-state')).toBe('error');
    expect(bad.find('[role="alert"]').text().length).toBeGreaterThan(0);
    bad.unmount();
    wrapper = null;

    const loading = mountBlock({ cron: '*/5 * * * *', loading: true });
    expect(loading.find('[data-state]').attributes('data-state')).toBe('loading');
    expect(loading.find('[role="status"]').text()).toContain('Loading');
    loading.unmount();
    wrapper = null;

    const explicit = mountBlock({ cron: '*/5 * * * *', error: 'Schedule service down' });
    expect(explicit.find('[role="alert"]').text()).toContain('Schedule service down');
  });

  it('agent.snapshot() sees the list', () => {
    const w = mountBlock({ cron: '*/15 * * * *', timezone: 'UTC', from: FROM });
    const snap = JSON.stringify(agent.snapshot());
    expect(snap).toContain('Upcoming runs: */15 * * * *');
    expect(snap).toContain(w.find('time').attributes('datetime'));
  });
});
