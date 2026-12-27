// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import CronField from '../items/cron-field/vue/cron-field.vue';

declare global {
  // eslint-disable-next-line no-var
  var __UI_SDK_STRICT__: boolean | undefined;
}

const agent = createAgent();
let wrapper: ReturnType<typeof mount> | null = null;

function mountField(props: Record<string, unknown> = {}) {
  wrapper = mount(CronField as never, { props, attachTo: document.body } as never);
  return wrapper;
}

beforeEach(() => {
  globalThis.__UI_SDK_STRICT__ = true;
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

describe('cron-field (Vue)', () => {
  it('renders a named input with description and upcoming runs', () => {
    const w = mountField();
    expect(w.find('input').exists()).toBe(true);
    expect(w.text()).toContain('Every 15 minutes');
    expect(w.findAll('ul[aria-label="Upcoming runs"] li').length).toBe(3);
    const snap = agent.snapshot();
    expect(snap.find((e) => e.label === 'Cron expression'), JSON.stringify(snap)).toBeTruthy();
  });

  it('agent changes the value and the description + runs follow', async () => {
    const w = mountField();
    const result = await agent.act({
      steps: [{ ref: 'Cron expression', action: 'setValue', args: ['0 9 * * *'] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
    await w.vm.$nextTick();
    expect(w.text()).toContain('Every day at 09:00');
    expect((w.find('input').element as HTMLInputElement).value).toBe('0 9 * * *');
  });

  it('invalid cron shows an error and aria-invalid', async () => {
    const w = mountField();
    await agent.act({ steps: [{ ref: 'Cron expression', action: 'setValue', args: ['bad cron'] }] });
    await w.vm.$nextTick();
    expect(w.find('input').attributes('aria-invalid')).toBe('true');
    expect(w.text()).toMatch(/error|alias|resolve|invalid/i);
    expect(w.findAll('ul[aria-label="Upcoming runs"] li').length).toBe(0);
  });

  it('empty value shows the empty hint', () => {
    const w = mountField({ defaultValue: '' });
    expect(w.text()).toContain('Enter a cron expression.');
    expect(w.find('[data-state]').attributes('data-state')).toBe('empty');
  });

  it('loading state shows status text and data-state', () => {
    const w = mountField({ loading: true });
    expect(w.find('[data-state]').attributes('data-state')).toBe('loading');
    expect(w.find('[role="status"]').text()).toContain('Loading');
  });

  it('explicit error prop shows the error text', () => {
    const w = mountField({ error: 'Server rejected the cron' });
    expect(w.text()).toContain('Server rejected the cron');
    expect(w.find('[data-state]').attributes('data-state')).toBe('error');
  });

  it('disabled blocks agent.act', async () => {
    const w = mountField({ disabled: true, defaultValue: '*/15 * * * *' });
    const result = await agent.act({
      steps: [{ ref: 'Cron expression', action: 'setValue', args: ['0 9 * * *'] }],
    });
    expect(result.ok).toBe(false);
    await w.vm.$nextTick();
    expect((w.find('input').element as HTMLInputElement).value).toBe('*/15 * * * *');
  });
});
