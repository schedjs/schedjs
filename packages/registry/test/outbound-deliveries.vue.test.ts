// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import OutboundDeliveries from '../items/outbound-deliveries/vue/outbound-deliveries.vue';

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
  { id: 's1', url: 'https://alerts.example/hook' },
  { id: 's2', url: 'https://slow.example/hook' },
];

const DELIVERIES = [
  {
    id: 'dlv_1',
    eventId: 'evt_1',
    subscriptionId: 's1',
    status: 'dead',
    attempts: 10,
    lastStatusCode: 500,
    lastError: 'server error',
    nextAttemptAt: '2026-01-01T01:00:00.000Z',
  },
  { id: 'dlv_2', eventId: 'evt_2', subscriptionId: 's2', status: 'delivered', attempts: 1, lastStatusCode: 200 },
];

const DETAIL = {
  ...DELIVERIES[0]!,
  attemptLog: [
    { n: 1, at: '2026-01-01T00:00:00.000Z', statusCode: 500, durationMs: 120, error: 'server error', responseBody: 'oops' },
    { n: 2, at: '2026-01-01T00:05:00.000Z', statusCode: null, durationMs: null, error: 'timeout', responseBody: null },
  ],
  event: {
    id: 'evt_1',
    type: 'run.failed',
    occurredAt: '2026-01-01T00:00:00.000Z',
    payload: { type: 'run.failed', taskName: 'nightly' },
  },
};

function mountDeliveries(props: Record<string, unknown> = {}) {
  wrapper = mount(OutboundDeliveries as never, {
    props: { deliveries: DELIVERIES, subscriptions: SUBS, detail: DETAIL, ...props },
    attachTo: document.body,
  } as never);
  return wrapper;
}

function btn(root: ReturnType<typeof mount>, text: string) {
  const hit = root.findAll('button').find((b) => b.text().trim() === text);
  if (!hit) throw new Error(`button "${text}" not found`);
  return hit;
}

beforeEach(() => stubs());
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('outbound-deliveries (Vue)', () => {
  it('renders rows with subscription url, status, attempts and last response', () => {
    const w = mountDeliveries({});
    const row = w.find('[data-delivery-id="dlv_1"]');
    expect(row.text()).toContain('https://alerts.example/hook');
    expect(row.text()).toContain('dead');
    expect(row.text()).toContain('10');
    expect(row.text()).toContain('500');
    expect(row.text()).toContain('server error');
    expect(w.find('[data-delivery-id="dlv_2"]').text()).toContain('delivered');
    expect(w.find('[data-state]').attributes('data-state')).toBe('ready');
  });

  it('covers loading, empty and error states', () => {
    const loading = mountDeliveries({ loading: true });
    expect(loading.text()).toContain('Loading deliveries…');
    loading.unmount();
    wrapper = null;

    const empty = mountDeliveries({ deliveries: [], detail: null });
    expect(empty.text()).toContain('No deliveries.');
    expect(empty.find('[data-state]').attributes('data-state')).toBe('empty');
    empty.unmount();
    wrapper = null;

    const err = mountDeliveries({ error: 'boom' });
    expect(err.find('[data-state]').attributes('data-state')).toBe('error');
    expect(err.text()).toContain('boom');
  });

  it('filters emit filterChange with only set keys', async () => {
    const w = mountDeliveries({ filter: { status: 'dead' } });
    const status = w.find('select[aria-label="Delivery status filter"]');
    expect((status.element as HTMLSelectElement).value).toBe('dead');
    await status.setValue('delivered');
    expect(w.emitted('filterChange')?.at(-1)).toEqual([{ status: 'delivered' }]);
    await w.find('select[aria-label="Subscription filter"]').setValue('s2');
    expect(w.emitted('filterChange')?.at(-1)).toEqual([{ status: 'dead', subscriptionId: 's2' }]);
    await w.find('input[aria-label="Event type filter"]').setValue('run.failed');
    expect(w.emitted('filterChange')?.at(-1)).toEqual([{ status: 'dead', eventType: 'run.failed' }]);
  });

  it('renders detail: payload and attemptLog as text, resubmit/discard only for dead', async () => {
    const w = mountDeliveries({});
    const detail = w.find('[data-detail-id="dlv_1"]');
    expect(detail.text()).toContain('"taskName": "nightly"');
    expect(w.find('[data-slot="delivery-payload"]').html()).toContain('run.failed');
    const log = w.find('[data-slot="attempt-log"]');
    expect(log.text()).toContain('#1');
    expect(log.text()).toContain('500');
    expect(log.text()).toContain('oops');
    expect(log.text()).toContain('timeout');

    await btn(detail as never, 'Resubmit').trigger('click');
    expect(w.emitted('resubmit')?.at(-1)).toEqual(['dlv_1']);
    await btn(detail as never, 'Discard').trigger('click');
    expect(w.emitted('discard')?.at(-1)).toEqual(['dlv_1']);
    await btn(w.find('[data-delivery-id="dlv_2"]') as never, 'Detail').trigger('click');
    expect(w.emitted('select')?.at(-1)).toEqual(['dlv_2']);
    await btn(w, 'Refresh').trigger('click');
    expect(w.emitted('refresh')?.length).toBe(1);
  });

  it('hides resubmit/discard when the delivery is not dead or canMutate=false', () => {
    const w = mountDeliveries({ detail: { ...DETAIL, id: 'dlv_2', status: 'delivered' } });
    const detail = w.find('[data-detail-id="dlv_2"]');
    expect(detail.text()).not.toContain('Resubmit');
    expect(detail.text()).not.toContain('Discard');
    w.unmount();
    wrapper = null;

    const locked = mountDeliveries({ canMutate: false });
    const lockedDetail = locked.find('[data-detail-id="dlv_1"]');
    expect((btn(lockedDetail as never, 'Resubmit').element as HTMLButtonElement).disabled).toBe(true);
    expect((btn(lockedDetail as never, 'Discard').element as HTMLButtonElement).disabled).toBe(true);
  });

  it('agent sees deliveries and can filter / select / resubmit', async () => {
    const w = mountDeliveries({});
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Outbound deliveries'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    const res = await agent.act({
      steps: [
        { ref: 'Outbound deliveries', action: 'refresh' },
        { ref: 'Outbound deliveries', action: 'setStatus', args: ['dead'] },
        { ref: 'Outbound deliveries', action: 'setSubscription', args: ['s1'] },
        { ref: 'Outbound deliveries', action: 'select', args: ['dlv_1'] },
        { ref: 'Outbound deliveries', action: 'resubmit', args: ['dlv_1'] },
        // only dead deliveries are resubmittable (dlv_2 is delivered)
        { ref: 'Outbound deliveries', action: 'resubmit', args: ['dlv_2'] },
      ],
    });
    expect(res.ok, res.error?.message).toBe(true);
    expect(w.emitted('refresh')?.length).toBe(1);
    expect(w.emitted('filterChange')?.at(-2)).toEqual([{ status: 'dead' }]);
    expect(w.emitted('filterChange')?.at(-1)).toEqual([{ status: 'dead', subscriptionId: 's1' }]);
    expect(w.emitted('select')?.at(-1)).toEqual(['dlv_1']);
    expect(w.emitted('resubmit')?.length).toBe(1);
    expect(w.emitted('resubmit')?.at(-1)).toEqual(['dlv_1']);
  });

  it('agent resubmit/discard fall back to a dead detail when the row is off-page', async () => {
    const w = mountDeliveries({ deliveries: [DELIVERIES[1]], detail: DETAIL });
    const res = await agent.act({
      steps: [
        { ref: 'Outbound deliveries', action: 'resubmit', args: ['dlv_1'] },
        { ref: 'Outbound deliveries', action: 'discard', args: ['dlv_1'] },
        { ref: 'Outbound deliveries', action: 'resubmit', args: ['dlv_2'] },
      ],
    });
    expect(res.ok, res.error?.message).toBe(true);
    expect(w.emitted('resubmit')?.length).toBe(1);
    expect(w.emitted('resubmit')?.at(-1)).toEqual(['dlv_1']);
    expect(w.emitted('discard')?.at(-1)).toEqual(['dlv_1']);
  });
});
