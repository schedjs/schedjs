// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import WebhookDeliveries from '../items/webhook-deliveries/vue/webhook-deliveries.vue';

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

const ROWS = [
  { id: 'd1', status: 'failed', attempts: 3, at: '2026-01-01T00:00:00.000Z' },
  { id: 'd2', status: 'delivered', attempts: 1, at: '2026-01-01T00:01:00.000Z' },
];

function mountDeliveries(props: Record<string, unknown> = {}) {
  wrapper = mount(WebhookDeliveries as never, { props: { deliveries: ROWS, ...props }, attachTo: document.body } as never);
  return wrapper;
}

beforeEach(() => stubs());
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('webhook-deliveries (Vue)', () => {
  it('renders deliveries with status/attempts/time and covers states', () => {
    const w = mountDeliveries({});
    const row = w.find('[data-delivery-id="d1"]');
    expect(row.text()).toContain('failed');
    expect(row.text()).toContain('3');
    expect(row.text()).toContain('2026-01-01T00:00:00.000Z');
    w.unmount();
    wrapper = null;

    const empty = mountDeliveries({ deliveries: [] });
    expect(empty.text()).toContain('No deliveries.');
    empty.unmount();
    wrapper = null;

    const err = mountDeliveries({ error: 'boom' });
    expect(err.find('[data-state]').attributes('data-state')).toBe('error');
    expect(err.text()).toContain('boom');
    err.unmount();
    wrapper = null;

    const loading = mountDeliveries({ loading: true });
    expect(loading.text()).toContain('Loading deliveries…');
  });

  it('status filter and paging emit events', async () => {
    const w = mountDeliveries({ page: 1, hasMore: true });
    await w.find('select[aria-label="Delivery status filter"]').setValue('failed');
    expect(w.emitted('statusChange')?.at(-1)).toEqual(['failed']);
    await w.findAll('button').find((b) => b.text() === 'Next')!.trigger('click');
    expect(w.emitted('pageChange')?.at(-1)).toEqual([2]);
    expect((w.findAll('button').find((b) => b.text() === 'Prev')!.element as HTMLButtonElement).disabled).toBe(true);
    await w.findAll('button').find((b) => b.text() === 'Refresh')!.trigger('click');
    expect(w.emitted('refresh')?.length).toBe(1);
  });

  it('agent sees deliveries and can set status / page', async () => {
    const w = mountDeliveries({ hasMore: true });
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Webhook deliveries'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    const res = await agent.act({
      steps: [
        { ref: 'Webhook deliveries', action: 'setStatus', args: ['failed'] },
        { ref: 'Webhook deliveries', action: 'nextPage' },
      ],
    });
    expect(res.ok, res.error?.message).toBe(true);
    expect(w.emitted('statusChange')?.at(-1)).toEqual(['failed']);
    expect(w.emitted('pageChange')?.at(-1)).toEqual([2]);
  });
});
