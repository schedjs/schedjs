// @vitest-environment happy-dom
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { nextRuns as headlessNextRuns } from '@schedjs/ui-headless';
import { UpcomingRuns } from '../items/upcoming-runs/react/upcoming-runs.js';

const agent = createAgent();
let container: HTMLDivElement;
let root: Root;

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(UpcomingRuns, props));
  });
  return container;
}

function clean() {
  act(() => root?.unmount());
  container?.remove();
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

afterEach(() => clean());

const FROM = new Date('2026-01-01T00:00:00Z');
const expectedIso = (cron: string, opts: { count?: number; timezone?: string; from?: Date } = {}) =>
  headlessNextRuns(cron, { count: opts.count ?? 5, timezone: opts.timezone ?? 'UTC', from: opts.from ?? FROM }).map((d) =>
    d.toISOString(),
  );

describe('upcoming-runs (React)', () => {
  it('renders N ascending runs matching the shared calculation', () => {
    const el = mount({ cron: '*/15 * * * *', timezone: 'UTC', from: FROM });
    const times = [...el.querySelectorAll('time')].map((t) => t.getAttribute('datetime'));
    expect(times).toEqual(expectedIso('*/15 * * * *'));
    expect(el.querySelector('[data-state]')?.getAttribute('data-state')).toBe('ready');
    expect(el.querySelector('ul')?.getAttribute('aria-label')).toBe('Upcoming runs: */15 * * * *');
  });

  it('count, timezone and from change the list', () => {
    const a = mount({ cron: '0 9 * * *', timezone: 'UTC', count: 2, from: FROM });
    expect([...a.querySelectorAll('time')].map((t) => t.getAttribute('datetime'))).toEqual(
      expectedIso('0 9 * * *', { count: 2, timezone: 'UTC' }),
    );
    clean();
    const b = mount({ cron: '0 9 * * *', timezone: 'Europe/Moscow', count: 1, from: FROM });
    expect([...b.querySelectorAll('time')].map((t) => t.getAttribute('datetime'))).toEqual(
      expectedIso('0 9 * * *', { count: 1, timezone: 'Europe/Moscow' }),
    );
    clean();
    const later = new Date('2026-01-01T10:00:00Z');
    const c = mount({ cron: '0 9 * * *', timezone: 'UTC', count: 1, from: later });
    expect([...c.querySelectorAll('time')].map((t) => t.getAttribute('datetime'))).toEqual(
      expectedIso('0 9 * * *', { count: 1, timezone: 'UTC', from: later }),
    );
  });

  it('supports the deprecated schedule alias', () => {
    const el = mount({ schedule: '0 * * * *', timezone: 'UTC', count: 1, from: FROM });
    expect([...el.querySelectorAll('time')].map((t) => t.getAttribute('datetime'))).toEqual(
      expectedIso('0 * * * *', { count: 1 }),
    );
  });

  it('shows empty, error and loading states', () => {
    const empty = mount({ cron: '' });
    expect(empty.querySelector('[data-state]')?.getAttribute('data-state')).toBe('empty');
    expect(empty.textContent).toContain('No upcoming runs');
    clean();

    const emptyCustom = mount({ cron: '', emptyLabel: 'Nothing scheduled' });
    expect(emptyCustom.textContent).toContain('Nothing scheduled');
    clean();

    const bad = mount({ cron: 'not a cron' });
    expect(bad.querySelector('[data-state]')?.getAttribute('data-state')).toBe('error');
    expect(bad.querySelector('[role="alert"]')?.textContent?.length).toBeGreaterThan(0);
    clean();

    const loading = mount({ cron: '*/5 * * * *', loading: true });
    expect(loading.querySelector('[data-state]')?.getAttribute('data-state')).toBe('loading');
    expect(loading.querySelector('[role="status"]')?.textContent).toContain('Loading');
    clean();

    const explicit = mount({ cron: '*/5 * * * *', error: 'Schedule service down' });
    expect(explicit.querySelector('[role="alert"]')?.textContent).toContain('Schedule service down');
  });

  it('agent.snapshot() sees the list', () => {
    const el = mount({ cron: '*/15 * * * *', timezone: 'UTC', from: FROM });
    const snap = JSON.stringify(agent.snapshot());
    expect(snap).toContain('Upcoming runs: */15 * * * *');
    const firstIso = el.querySelector('time')?.getAttribute('datetime');
    expect(snap).toContain(firstIso);
  });
});
