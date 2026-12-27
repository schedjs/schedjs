// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Alert } from '../items/alert/react/alert.js';

let container: HTMLDivElement;
let root: Root;

function mount(node: unknown) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(node as never));
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe('alert (React)', () => {
  it('renders one error surface with role=alert, icon and message', () => {
    const el = mount(createElement(Alert, { 'data-testid': 'note' }, 'queue: request failed'));
    const box = el.querySelector('[role="alert"]') as HTMLElement;
    expect(box).toBeTruthy();
    expect(box.getAttribute('data-testid')).toBe('note');
    expect(box.textContent).toContain('queue: request failed');
    expect(box.querySelector('svg')).toBeTruthy();
    expect(box.className).toContain('text-destructive');
  });

  it('keeps a custom className on the same surface', () => {
    const el = mount(createElement(Alert, { className: 'mt-2' }, 'boom'));
    expect(el.querySelector('[role="alert"]')!.className).toContain('mt-2');
  });
});
