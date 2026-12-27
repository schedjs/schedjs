// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTimeInputController } from '@ui-sdk/vue/time-input';
import TimeInputVue from '../items/time-input/vue/time-input.vue';

beforeEach(() => {
  (Element.prototype as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [];
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
  (Element.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  (Element.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('time-input item (Vue)', () => {
  it('renders hour and minute segments for the value, with a named root', async () => {
    const wrapper = mount(TimeInputVue as never, { props: { defaultValue: '09:30', hourCycle: 24 }, attachTo: document.body } as never);
    await nextTick();
    const el = wrapper.element as HTMLElement;
    const group = el.closest('[data-slot="time-input"]') ?? el.querySelector('[data-slot="time-input"]');
    expect(group).toBeTruthy();
    expect(group!.getAttribute('role')).toBe('group');
    const segments = [...el.querySelectorAll<HTMLInputElement>('input[aria-label]')];
    expect(segments.map((s) => s.getAttribute('aria-label'))).toEqual(['hour', 'minute']);
    expect(segments.map((s) => s.value)).toEqual(['09', '30']);
    expect(el.querySelector<HTMLInputElement>('input[type="hidden"]')!.value).toBe('09:30');
    wrapper.unmount();
  });

  it('reports changes through the controller and updates the segments', async () => {
    const onValueChange = vi.fn();
    const controller = createTimeInputController();
    const wrapper = mount(TimeInputVue as never, {
      props: { controller, onValueChange, hourCycle: 24 },
      attachTo: document.body,
    } as never);
    await nextTick();
    const el = wrapper.element as HTMLElement;
    expect([...el.querySelectorAll<HTMLInputElement>('input[aria-label]')].map((s) => s.value)).toEqual(['', '']);

    controller.setValue('14:45');
    await nextTick();
    expect(onValueChange).toHaveBeenCalled();
    expect([...el.querySelectorAll<HTMLInputElement>('input[aria-label]')].map((s) => s.value)).toEqual(['14', '45']);
    wrapper.unmount();
  });
});
