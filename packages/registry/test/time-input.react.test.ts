// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimeInput, createTimeInputController } from '../items/time-input/react/time-input.js';

let container: HTMLDivElement;
let root: Root;

function mount(node: unknown) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(node as never);
  });
  return container;
}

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
  act(() => root?.unmount());
  container?.remove();
  document.body.innerHTML = '';
});

describe('time-input item (React)', () => {
  it('renders hour and minute segments for the value, with a named root', () => {
    const el = mount(createElement(TimeInput, { defaultValue: '09:30', hourCycle: 24 } as never));
    const group = el.querySelector('[data-slot="time-input"]')!;
    expect(group).toBeTruthy();
    expect(group.getAttribute('role')).toBe('group');
    const segments = [...el.querySelectorAll<HTMLInputElement>('input[aria-label]')];
    expect(segments.map((s) => s.getAttribute('aria-label'))).toEqual(['hour', 'minute']);
    expect(segments.map((s) => s.value)).toEqual(['09', '30']);
    expect(el.textContent).toContain(':');
    expect(el.querySelector<HTMLInputElement>('input[type="hidden"]')!.value).toBe('09:30');
  });

  it('reports changes through the controller and updates the segments', () => {
    const onValueChange = vi.fn();
    const controller = createTimeInputController();
    const el = mount(createElement(TimeInput, { controller, onValueChange, hourCycle: 24 } as never));
    const segments = [...el.querySelectorAll<HTMLInputElement>('input[aria-label]')];
    expect(segments.map((s) => s.value)).toEqual(['', '']);

    act(() => {
      controller.setValue('14:45');
    });
    expect(onValueChange).toHaveBeenCalled();
    expect(onValueChange.mock.calls[0]![0]).toBe('14:45');
    expect([...el.querySelectorAll<HTMLInputElement>('input[aria-label]')].map((s) => s.value)).toEqual(['14', '45']);
  });
});
