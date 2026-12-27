// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { ScheduleForm } from '../items/schedule-form/react/schedule-form.js';

const agent = createAgent();
let container: HTMLDivElement;
let root: Root;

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

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(ScheduleForm as never, { from: '2026-01-01T00:00:00.000Z', ...props } as never));
  });
  return container;
}

function setInput(el: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => stubs());
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

const crons = (el: HTMLElement) => [...el.querySelectorAll('li[data-upcoming-at]')].map((li) => li.getAttribute('data-upcoming-at'));

describe('schedule-form (React)', () => {
  it('valid cron shows description and upcoming runs; submit passes cron+timezone', () => {
    const onSubmit = vi.fn();
    const el = mount({ defaultCron: '0 9 * * *', timezone: 'UTC', onSubmit });
    expect(el.textContent).toContain('Every day at 09:00');
    expect(el.textContent).toContain('timezone UTC');
    expect(crons(el)).toEqual(['2026-01-01T09:00:00.000Z', '2026-01-02T09:00:00.000Z', '2026-01-03T09:00:00.000Z']);
    act(() => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(onSubmit).toHaveBeenCalledWith({ cron: '0 9 * * *', timezone: 'UTC' });
  });

  it('invalid cron blocks submit and shows a validation error', () => {
    const onSubmit = vi.fn();
    const el = mount({ defaultCron: 'bad cron', onSubmit });
    expect(el.querySelector('[data-slot="schedule-error"]')!.textContent!.length).toBeGreaterThan(0);
    expect(crons(el)).toEqual([]);
    const submit = el.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    act(() => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(el.querySelector('[data-state]')!.getAttribute('data-state')).toBe('invalid');
  });

  it('typing a cron calls onCronChange; loading/error/disabled states render', () => {
    const onCronChange = vi.fn();
    const el = mount({ defaultCron: '', onCronChange });
    setInput(el.querySelector<HTMLInputElement>('input[aria-label="Cron expression"]')!, '*/15 * * * *');
    expect(onCronChange).toHaveBeenCalledWith('*/15 * * * *');
    expect(el.textContent).toContain('Every 15 minutes');
    expect(crons(el).length).toBe(3);
    act(() => root.unmount());
    el.remove();

    const dis = mount({ defaultCron: '0 9 * * *', disabled: true });
    expect(dis.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    expect(dis.querySelector('[data-state]')!.getAttribute('data-state')).toBe('disabled');
    act(() => root.unmount());
    dis.remove();

    const loading = mount({ defaultCron: '0 9 * * *', loading: true });
    expect(loading.textContent).toContain('Loading schedule…');
    act(() => root.unmount());
    loading.remove();

    const err = mount({ defaultCron: '0 9 * * *', error: 'server down' });
    expect(err.textContent).toContain('server down');
    expect(err.querySelector('[data-state]')!.getAttribute('data-state')).toBe('error');
  });

  it('agent can set the cron and submit the form', async () => {
    const onSubmit = vi.fn();
    mount({ defaultCron: '', onSubmit });
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Schedule form'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    const res = await agent.act({
      steps: [
        { ref: 'Schedule form', action: 'setCron', args: ['0 9 * * *'] },
        { ref: 'Schedule form', action: 'submit' },
      ],
    });
    expect(res.ok, res.error?.message).toBe(true);
    expect(onSubmit).toHaveBeenCalledWith({ cron: '0 9 * * *', timezone: 'UTC' });
  });
});
