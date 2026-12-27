// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { RunsBlock, RUNS_BLOCK_MAX_BULK } from '../items/runs-block/react/runs-block.js';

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

const ROWS = [
  { id: 'r1', taskName: 'nightly', runner: 'http', status: 'failed' },
  { id: 'r2', taskName: 'warmup', runner: 'docker', status: 'running' },
];

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(RunsBlock as never, { rows: ROWS, ...props } as never));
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

describe('runs-block (React)', () => {
  it('renders rows and covers loading/empty/error states', () => {
    const el = mount({});
    expect(el.querySelector('[data-run-id="r1"]')!.textContent).toContain('nightly');
    expect(el.querySelector('[data-run-id="r2"]')!.textContent).toContain('running');
    act(() => root.unmount());
    el.remove();

    const empty = mount({ rows: [] });
    expect(empty.textContent).toContain('No runs.');
    act(() => root.unmount());
    empty.remove();

    const error = mount({ error: 'boom' });
    expect(error.textContent).toContain('boom');
    expect(error.querySelector('[data-state]')!.getAttribute('data-state')).toBe('error');
    act(() => root.unmount());
    error.remove();

    const loading = mount({ loading: true });
    expect(loading.textContent).toContain('Loading runs…');
  });

  it('filters emit onFilterChange, paging emits onPageChange', () => {
    const onFilterChange = vi.fn();
    const onPageChange = vi.fn();
    const el = mount({ onFilterChange, onPageChange, page: 1, hasMore: true });
    const select = el.querySelector<HTMLSelectElement>('select[aria-label="Status filter"]')!;
    act(() => {
      select.value = 'failed';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onFilterChange).toHaveBeenLastCalledWith({ status: 'failed' });
    setInput(el.querySelector<HTMLInputElement>('input[aria-label="Task filter"]')!, 'nightly');
    act(() => {
      el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onFilterChange).toHaveBeenLastCalledWith({ status: 'failed', task: 'nightly' });
    const next = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Next')!;
    act(() => next.click());
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it('bulk cancel/retry pass selected ids (capped at 100)', () => {
    const onBulkCancel = vi.fn();
    const onBulkRetry = vi.fn();
    const el = mount({ onBulkCancel, onBulkRetry });
    const cancel = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Cancel selected') as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    const box = el.querySelector<HTMLInputElement>('input[aria-label="Select r1"]')!;
    act(() => box.click());
    const box2 = el.querySelector<HTMLInputElement>('input[aria-label="Select r2"]')!;
    act(() => box2.click());
    act(() => ([...el.querySelectorAll('button')].find((b) => b.textContent === 'Cancel selected') as HTMLButtonElement).click());
    expect(onBulkCancel).toHaveBeenCalledWith(['r1', 'r2']);
    act(() => ([...el.querySelectorAll('button')].find((b) => b.textContent === 'Retry selected') as HTMLButtonElement).click());
    expect(onBulkRetry).toHaveBeenCalledWith(['r1', 'r2']);
    expect(RUNS_BLOCK_MAX_BULK).toBe(100);
  });

  it('delete is two-step: first click arms (sure?), second click calls onDelete', () => {
    const onDelete = vi.fn();
    const el = mount({ onDelete });
    const row = () => el.querySelector('[data-run-id="r1"]')!;
    const del = () => [...row().querySelectorAll('button')].find((b) => b.textContent === 'Delete' || b.textContent === 'sure?')!;
    act(() => del().click());
    expect(del().textContent).toBe('sure?');
    expect(onDelete).not.toHaveBeenCalled();
    act(() => del().click());
    expect(onDelete).toHaveBeenCalledWith('r1');
  });

  it('auto-refresh calls onRefresh on the refreshMs interval', async () => {
    const onRefresh = vi.fn();
    const el = mount({ refreshMs: 15, onRefresh });
    const deadline = Date.now() + 1500;
    while (onRefresh.mock.calls.length < 2 && Date.now() < deadline) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }
    expect(onRefresh.mock.calls.length).toBeGreaterThanOrEqual(2);
    act(() => root.unmount());
    el.remove();
  });

  it('agent sees the runs action surface', async () => {
    const onBulkCancel = vi.fn();
    const el = mount({ onBulkCancel });
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Runs block'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    expect((entry as { actions?: string[] }).actions).toEqual(expect.arrayContaining(['refresh', 'bulkCancel', 'bulkRetry']));
    const box = el.querySelector<HTMLInputElement>('input[aria-label="Select r1"]')!;
    act(() => box.click());
    const res = await agent.act({ steps: [{ ref: 'Runs block', action: 'bulkCancel' }] });
    expect(res.ok, res.error?.message).toBe(true);
    expect(onBulkCancel).toHaveBeenCalledWith(['r1']);
  });
});
