// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import Alert from '../items/alert/vue/alert.vue';

let wrapper: ReturnType<typeof mount> | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('alert (Vue)', () => {
  it('renders one error surface with role=alert, icon and message', () => {
    wrapper = mount(Alert as never, { props: { class: 'mt-2', 'data-testid': 'note' }, slots: { default: () => 'queue: request failed' } } as never);
    const box = wrapper.find('[role="alert"]');
    expect(box.exists()).toBe(true);
    expect(box.attributes('data-testid')).toBe('note');
    expect(box.text()).toContain('queue: request failed');
    expect(box.find('svg').exists()).toBe(true);
    expect(box.attributes('class')).toContain('text-destructive');
    expect(box.attributes('class')).toContain('mt-2');
  });
});
