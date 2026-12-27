// @vitest-environment happy-dom
import { h } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CreateDialog, { DialogActions } from '../items/create-dialog/vue/create-dialog.vue';

let wrapper: ReturnType<typeof mount> | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('create-dialog (Vue)', () => {
  it('renders title, description, corner close button and slots', () => {
    wrapper = mount(CreateDialog as never, {
      props: { id: 'keys-new', title: 'New key', description: 'Shown once' },
      slots: {
        default: () => [h('input', { 'aria-label': 'Name' }), h(DialogActions, null, () => 'Cancel')],
      },
      attachTo: document.body,
    } as never);
    const dialog = wrapper.find('dialog');
    expect(dialog.exists()).toBe(true);
    expect(dialog.attributes('aria-labelledby')).toBe('keys-new-heading');
    expect(wrapper.find('#keys-new-heading').text()).toBe('New key');
    expect(wrapper.text()).toContain('Shown once');
    expect(wrapper.find('button[aria-label="Close"]').exists()).toBe(true);
    expect(wrapper.find('[aria-label="Name"]').exists()).toBe(true);
  });

  it('Close click emits close; string note becomes the alert surface', async () => {
    const onClose = vi.fn();
    wrapper = mount(CreateDialog as never, {
      props: { id: 'x', title: 'T', note: 'keys: name taken', onClose },
      slots: { default: () => 'body' },
      attachTo: document.body,
    } as never);
    expect(wrapper.find('[role="alert"]').text()).toContain('keys: name taken');
    await wrapper.find('button[aria-label="Close"]').trigger('click');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
