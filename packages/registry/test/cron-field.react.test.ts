// @vitest-environment happy-dom
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { CronField } from '../items/cron-field/react/cron-field.js';

declare global {
  // eslint-disable-next-line no-var
  var __UI_SDK_STRICT__: boolean | undefined;
}

const agent = createAgent();
let container: HTMLDivElement;
let root: Root;

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(CronField, props));
  });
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
  act(() => root?.unmount());
  container?.remove();
});

describe('cron-field (React)', () => {
  it('renders a named input with description and upcoming runs', () => {
    mount();
    const input = container.querySelector('input')!;
    expect(input).toBeTruthy();
    expect(container.textContent).toContain('Every 15 minutes');
    expect(container.querySelectorAll('ul[aria-label="Upcoming runs"] li').length).toBe(3);
    const snap = agent.snapshot();
    const entry = snap.find((e) => e.label === 'Cron expression');
    expect(entry, JSON.stringify(snap)).toBeTruthy();
  });

  it('agent changes the value and the description + runs follow', async () => {
    mount();
    const result = await agent.act({
      steps: [{ ref: 'Cron expression', action: 'setValue', args: ['0 9 * * *'] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
    expect(container.textContent).toContain('Every day at 09:00');
    expect((container.querySelector('input') as HTMLInputElement).value).toBe('0 9 * * *');
  });

  it('invalid cron shows an error and aria-invalid', async () => {
    mount();
    await agent.act({ steps: [{ ref: 'Cron expression', action: 'setValue', args: ['bad cron'] }] });
    const input = container.querySelector('input')!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(container.textContent).toMatch(/error|alias|resolve|invalid/i);
    expect(container.querySelectorAll('ul[aria-label="Upcoming runs"] li').length).toBe(0);
  });

  it('empty value shows the empty hint', async () => {
    mount({ defaultValue: '' });
    expect(container.textContent).toContain('Enter a cron expression.');
    expect(container.querySelector('[data-state]')?.getAttribute('data-state')).toBe('empty');
  });

  it('loading state shows status text and data-state', () => {
    mount({ loading: true });
    expect(container.querySelector('[data-state]')?.getAttribute('data-state')).toBe('loading');
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Loading');
  });

  it('explicit error prop shows the error text', () => {
    mount({ error: 'Server rejected the cron' });
    expect(container.textContent).toContain('Server rejected the cron');
    expect(container.querySelector('[data-state]')?.getAttribute('data-state')).toBe('error');
  });

  it('disabled blocks agent.act', async () => {
    mount({ disabled: true, defaultValue: '*/15 * * * *' });
    const result = await agent.act({
      steps: [{ ref: 'Cron expression', action: 'setValue', args: ['0 9 * * *'] }],
    });
    expect(result.ok).toBe(false);
    expect((container.querySelector('input') as HTMLInputElement).value).toBe('*/15 * * * *');
  });
});
