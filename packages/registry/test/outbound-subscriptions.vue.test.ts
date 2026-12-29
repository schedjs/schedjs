// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import OutboundSubscriptions from '../items/outbound-subscriptions/vue/outbound-subscriptions.vue';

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
  { id: 's2', url: 'https://slow.example/hook', types: ['run.failed'], paused: true, disabled: false },
  {
    id: 's3',
    url: 'https://gone.example/hook',
    types: ['run.failed'],
    paused: false,
    disabled: true,
    disabledBy: 'gone',
    previousSecretExpiresAt: '2026-01-02T00:00:00.000Z',
  },
  { id: 's4', url: 'https://file.example/hook', types: ['run.failed'], paused: false, disabled: false, fileManaged: true },
  {
    id: 's5',
    url: 'https://both.example/hook',
    types: ['run.failed'],
    paused: true,
    disabled: true,
    disabledBy: 'auto',
  },
];

function mountSubs(props: Record<string, unknown> = {}) {
  wrapper = mount(OutboundSubscriptions as never, {
    props: { subscriptions: SUBS, ...props },
    attachTo: document.body,
  } as never);
  return wrapper;
}

beforeEach(() => stubs());
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('outbound-subscriptions (Vue)', () => {
  it('renders rows: url, types, state, dead count, secret and file-managed', () => {
    const w = mountSubs({ stats: { deadBySubscription: { s1: 2 } } });
    const row = w.find('[data-subscription-id="s1"]');
    expect(row.text()).toContain('https://alerts.example/hook');
    expect(row.text()).toContain('run.failed, run.succeeded');
    expect(row.text()).toContain('active');
    expect(row.text()).toContain('secret set');
    expect(w.find('[data-dead-id="s1"]').text()).toContain('2');
    expect(w.find('[data-subscription-id="s2"]').text()).toContain('paused');
    const gone = w.find('[data-subscription-id="s3"]');
    expect(gone.text()).toContain('disabled (gone)');
    expect(gone.text()).toContain('previous secret until 2026-01-02T00:00:00.000Z');
    const file = w.find('[data-subscription-id="s4"]');
    expect(file.text()).toContain('file-managed');
    expect(file.findAll('button').length).toBe(0);
    // paused and disabled are independent flags: both are shown, mirroring the admin surface
    expect(w.find('[data-subscription-id="s5"]').text()).toContain('disabled (auto), paused');
  });

  it('covers loading, empty and error states', () => {
    const loading = mountSubs({ loading: true });
    expect(loading.text()).toContain('Loading subscriptions…');
    loading.unmount();
    wrapper = null;

    const empty = mountSubs({ subscriptions: [] });
    expect(empty.text()).toContain('No outbound subscriptions.');
    expect(empty.find('[data-state]').attributes('data-state')).toBe('empty');
    empty.unmount();
    wrapper = null;

    const err = mountSubs({ error: 'boom' });
    expect(err.find('[data-state]').attributes('data-state')).toBe('error');
    expect(err.text()).toContain('boom');
  });

  it('mutations emit events: lifecycle, rotate and two-step delete', async () => {
    const w = mountSubs({});
    const row = w.find('[data-subscription-id="s2"]');
    const click = async (
      root: { findAll: (selector: string) => Array<{ text: () => string; trigger: (event: string) => Promise<void> }> },
      text: string,
    ) => {
      const btn = root.findAll('button').find((b) => b.text().trim() === text);
      if (!btn) throw new Error(`button "${text}" not found`);
      await btn.trigger('click');
    };

    await click(row, 'Resume');
    expect(w.emitted('action')?.at(-1)).toEqual(['s2', 'resume']);
    await click(row, 'Disable');
    expect(w.emitted('action')?.at(-1)).toEqual(['s2', 'disable']);
    await click(row, 'Rotate secret');
    expect(w.emitted('rotate')?.at(-1)).toEqual(['s2']);
    await click(row, 'Delete');
    expect(w.emitted('delete')).toBeUndefined();
    await click(row, 'Confirm delete');
    expect(w.emitted('delete')?.at(-1)).toEqual(['s2']);
    await click(w, 'Refresh');
    expect(w.emitted('refresh')?.length).toBe(1);
    await click(w, 'New subscription');
    expect(w.emitted('create')?.length).toBe(1);
  });

  it('canMutate=false locks every mutation button', async () => {
    const w = mountSubs({ canMutate: false });
    const row = w.find('[data-subscription-id="s1"]');
    const pause = row.findAll('button').find((b) => b.text().trim() === 'Pause')!;
    expect((pause.element as HTMLButtonElement).disabled).toBe(true);
    const create = w.findAll('button').find((b) => b.text().trim() === 'New subscription')!;
    expect((create.element as HTMLButtonElement).disabled).toBe(true);
    await pause.trigger('click');
    expect(w.emitted('action')).toBeUndefined();
  });

  it('root is the only data-state carrier and busy gates the agent refresh (task:6126)', async () => {
    const onRefresh = vi.fn();
    const w = mountSubs({ busy: true, onRefresh });
    expect(w.findAll('[data-state]')).toHaveLength(1);
    expect(w.find('[data-state]').attributes('data-state')).toBe('ready');
    const res = await agent.act({ steps: [{ ref: 'Outbound subscriptions', action: 'refresh' }] });
    expect(res.ok, res.error?.message).toBe(true);
    expect(w.emitted('refresh')).toBeUndefined();
  });

  it('agent sees subscriptions and can drive lifecycle / rotate / delete', async () => {
    const w = mountSubs({});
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
    expect(w.emitted('refresh')?.length).toBe(1);
    expect(w.emitted('action')?.at(-1)).toEqual(['s1', 'pause']);
    expect(w.emitted('rotate')?.at(-1)).toEqual(['s1']);
    expect(w.emitted('delete')?.at(-1)).toEqual(['s2']);
  });
});
