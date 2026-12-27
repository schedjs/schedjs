// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import ScheduleForm from '../items/schedule-form/vue/schedule-form.vue';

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

function mountForm(props: Record<string, unknown> = {}) {
  wrapper = mount(ScheduleForm as never, {
    props: { from: '2026-01-01T00:00:00.000Z', ...props },
    attachTo: document.body,
  } as never);
  return wrapper;
}

beforeEach(() => stubs());
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

const crons = (w: ReturnType<typeof mount>) => w.findAll('li[data-upcoming-at]').map((li) => li.attributes('data-upcoming-at'));

describe('schedule-form (Vue)', () => {
  it('valid cron shows description and upcoming runs; submit emits cron+timezone', async () => {
    const w = mountForm({ defaultCron: '0 9 * * *', timezone: 'UTC' });
    expect(w.text()).toContain('Every day at 09:00');
    expect(w.text()).toContain('timezone UTC');
    expect(crons(w)).toEqual(['2026-01-01T09:00:00.000Z', '2026-01-02T09:00:00.000Z', '2026-01-03T09:00:00.000Z']);
    await w.find('form').trigger('submit');
    expect(w.emitted('submit')?.at(-1)).toEqual([{ cron: '0 9 * * *', timezone: 'UTC' }]);
  });

  it('invalid cron blocks submit and shows a validation error', async () => {
    const w = mountForm({ defaultCron: 'bad cron' });
    expect((w.find('[data-slot="schedule-error"]').text() ?? '').length).toBeGreaterThan(0);
    expect(crons(w)).toEqual([]);
    expect((w.find('button[type="submit"]').element as HTMLButtonElement).disabled).toBe(true);
    await w.find('form').trigger('submit');
    expect(w.emitted('submit')).toBeUndefined();
    expect(w.find('[data-state]').attributes('data-state')).toBe('invalid');
  });

  it('typing a cron emits cronChange; loading/error/disabled states render', async () => {
    const w = mountForm({ defaultCron: '' });
    await w.find('input[aria-label="Cron expression"]').setValue('*/15 * * * *');
    expect(w.emitted('cronChange')?.at(-1)).toEqual(['*/15 * * * *']);
    expect(w.text()).toContain('Every 15 minutes');
    expect(crons(w).length).toBe(3);
    w.unmount();
    wrapper = null;

    const dis = mountForm({ defaultCron: '0 9 * * *', disabled: true });
    expect((dis.find('button[type="submit"]').element as HTMLButtonElement).disabled).toBe(true);
    expect(dis.find('[data-state]').attributes('data-state')).toBe('disabled');
    dis.unmount();
    wrapper = null;

    const loading = mountForm({ defaultCron: '0 9 * * *', loading: true });
    expect(loading.text()).toContain('Loading schedule…');
    loading.unmount();
    wrapper = null;

    const err = mountForm({ defaultCron: '0 9 * * *', error: 'server down' });
    expect(err.text()).toContain('server down');
    expect(err.find('[data-state]').attributes('data-state')).toBe('error');
  });

  it('agent can set the cron and submit the form', async () => {
    const w = mountForm({ defaultCron: '' });
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Schedule form'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    const res = await agent.act({
      steps: [
        { ref: 'Schedule form', action: 'setCron', args: ['0 9 * * *'] },
        { ref: 'Schedule form', action: 'submit' },
      ],
    });
    expect(res.ok, res.error?.message).toBe(true);
    expect(w.emitted('submit')?.at(-1)).toEqual([{ cron: '0 9 * * *', timezone: 'UTC' }]);
  });
});
