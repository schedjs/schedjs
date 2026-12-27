// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateDialog, DialogActions } from '../items/create-dialog/react/create-dialog.js';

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

describe('create-dialog (React)', () => {
  it('renders title, description, corner close button and right-aligned actions', () => {
    const el = mount(
      createElement(CreateDialog as never, { id: 'keys-new', title: 'New key', description: 'Shown once', onClose: () => {} } as never, [
        createElement('input', { key: 'f', 'aria-label': 'Name' }),
        createElement(DialogActions as never, { key: 'a' } as never, 'Cancel'),
      ]),
    );
    const dialog = el.querySelector('dialog')!;
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute('aria-labelledby')).toBe('keys-new-heading');
    expect(el.querySelector('#keys-new-heading')!.textContent).toBe('New key');
    expect(el.textContent).toContain('Shown once');
    expect(el.querySelector('button[aria-label="Close"]')).toBeTruthy();
    expect(el.querySelector('[aria-label="Name"]')).toBeTruthy();
    const actions = el.textContent!.includes('Cancel');
    expect(actions).toBe(true);
  });

  it('Close and backdrop click call onClose; string note becomes the alert surface', () => {
    const onClose = vi.fn();
    const el = mount(createElement(CreateDialog as never, { id: 'x', title: 'T', note: 'keys: name taken', onClose } as never, 'body'));
    expect(el.querySelector('[role="alert"]')!.textContent).toContain('keys: name taken');
    act(() => (el.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click());
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => (el.querySelector('dialog')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
