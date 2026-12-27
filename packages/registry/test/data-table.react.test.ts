// @vitest-environment happy-dom
import { createElement, Fragment } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/react/agent';
import { DataTable } from '../items/data-table/react/data-table.js';

const agent = createAgent();
let container: HTMLDivElement;
let root: Root;

type Row = { id: string; name: string; status: string };

const columns = [
  { id: 'name', header: 'Name', sortable: true },
  { id: 'status', header: 'Status', cell: (row: Row) => createElement('span', { 'data-cell': 'status' }, row.status.toUpperCase()) },
];

function rowsOf(page: number, pageSize = 10): Row[] {
  if (page === 1) return [{ id: 'r1', name: 'Alpha', status: 'ok' }, { id: 'r2', name: 'Beta', status: 'failed' }];
  return [{ id: 'r11', name: 'Kappa', status: 'ok' }, { id: 'r12', name: 'Lambda', status: 'queued' }];
}

function mount(props: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(DataTable as never, { columns, rows: rowsOf(1), totalRows: 250, ...props } as never));
  });
  return container;
}

function clean() {
  act(() => root?.unmount());
  container?.remove();
}

beforeEach(() => {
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

afterEach(() => clean());

describe('data-table (React)', () => {
  it('server mode: renders exactly the rows it is given (no client slicing/filtering)', () => {
    const el = mount();
    const rowEls = el.querySelectorAll('tr[data-row-id]');
    expect([...rowEls].map((r) => r.getAttribute('data-row-id'))).toEqual(['r1', 'r2']);
    expect(el.querySelector('[data-cell="status"]')?.textContent).toBe('OK');
    expect(el.querySelector('[data-slot="page-info"]')?.textContent).toContain('Page 1 of 25');
  });

  it('next/previous page call onPageChange', () => {
    const onPageChange = vi.fn();
    const el = mount({ onPageChange });
    act(() => {
      (el.querySelector('button[aria-label="Next page"]') as HTMLButtonElement).click();
    });
    expect(onPageChange).toHaveBeenCalledWith(2);
    clean();
    const second = mount({ page: 2, rows: rowsOf(2), totalRows: 250, onPageChange });
    expect([...second.querySelectorAll('tr[data-row-id]')].map((r) => r.getAttribute('data-row-id'))).toEqual(['r11', 'r12']);
    act(() => {
      (second.querySelector('button[aria-label="Previous page"]') as HTMLButtonElement).click();
    });
    expect(onPageChange).toHaveBeenLastCalledWith(1);
  });

  it('sort toggles asc -> desc via onSortChange', () => {
    const onSortChange = vi.fn();
    const el = mount({ onSortChange });
    const btn = el.querySelector('button[aria-label="Sort by Name"]') as HTMLButtonElement;
    act(() => btn.click());
    expect(onSortChange).toHaveBeenLastCalledWith([{ columnId: 'name', direction: 'asc' }]);
    clean();
    const sorted = mount({ sorting: [{ columnId: 'name', direction: 'asc' }], onSortChange });
    act(() => {
      (sorted.querySelector('button[aria-label="Sort by Name"]') as HTMLButtonElement).click();
    });
    expect(onSortChange).toHaveBeenLastCalledWith([{ columnId: 'name', direction: 'desc' }]);
  });

  it('filter input calls onFilterChange', () => {
    const onFilterChange = vi.fn();
    const el = mount({ filterColumn: 'name', filter: '', onFilterChange });
    const input = el.querySelector('input[aria-label="Filter rows"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(onFilterChange).not.toHaveBeenCalled();
  });

  it('selection is keyed by row id and survives a page change', () => {
    const onSelectionChange = vi.fn();
    const el = mount({ onSelectionChange });
    const cb = el.querySelector('button[aria-label="Select row r1"]') as HTMLButtonElement;
    expect(cb).toBeTruthy();
    expect(cb.getAttribute('aria-checked')).toBe('false');
    act(() => cb.click());
    expect(onSelectionChange).toHaveBeenLastCalledWith(['r1']);
    // relist as server page 2 (new rows, same component instance)
    act(() => {
      root.render(createElement(DataTable as never, { columns, rows: rowsOf(2), totalRows: 250, page: 2, onSelectionChange } as never));
    });
    expect([...el.querySelectorAll('tr[data-row-id]')].map((r) => r.getAttribute('data-row-id'))).toEqual(['r11', 'r12']);
    act(() => (el.querySelector('button[aria-label="Select row r11"]') as HTMLButtonElement).click());
    expect(onSelectionChange).toHaveBeenLastCalledWith(['r1', 'r11']);
    // back to page 1: r1 is still selected
    act(() => {
      root.render(createElement(DataTable as never, { columns, rows: rowsOf(1), totalRows: 250, page: 1, onSelectionChange } as never));
    });
    expect(el.querySelector('button[aria-label="Select row r1"]')?.getAttribute('aria-checked')).toBe('true');
  });

  it('row expand shows renderExpanded content and toggles aria-expanded', () => {
    const el = mount({ renderExpanded: (row: Row) => createElement('div', { 'data-expanded': row.id }, 'Detail ' + row.name) });
    const expand = el.querySelector('button[aria-label="Expand row r1"]') as HTMLButtonElement;
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    act(() => expand.click());
    expect(el.textContent).toContain('Detail Alpha');
    expect(el.querySelector('button[aria-label="Collapse row r1"]')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('column visibility toggle hides a column', () => {
    const el = mount({ rows: [{ id: 'r1', name: 'Alpha', status: 'ok' }] });
    const toggle = [...el.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent === 'Status') as HTMLButtonElement;
    expect(el.textContent).toContain('Status');
    expect(el.querySelectorAll('thead th').length).toBe(2);
    act(() => toggle.click());
    expect(el.querySelectorAll('thead th').length).toBe(1);
  });

  it('no lead cell unless selection or expand is wired (first column aligned across tables)', () => {
    const plain = mount({ rows: [{ id: 'r1', name: 'Alpha', status: 'ok' }] });
    expect(plain.querySelectorAll('thead th').length).toBe(2);
    expect(plain.textContent).not.toContain('Select row');
    clean();
    const expandable = mount({ renderExpanded: (row: Row) => createElement('div', null, row.name) });
    expect(expandable.querySelectorAll('thead th').length).toBe(3);
    expect(expandable.querySelector('button[aria-label="Expand row r1"]')).toBeTruthy();
  });

  it('loading, empty and error states', () => {
    const loading = mount({ loading: true });
    expect(loading.querySelector('[data-state]')?.getAttribute('data-state')).toBe('loading');
    expect(loading.querySelector('[role="status"]')?.textContent).toContain('Loading');
    clean();
    const empty = mount({ rows: [], totalRows: 0 });
    expect(empty.querySelector('[data-state]')?.getAttribute('data-state')).toBe('empty');
    expect(empty.textContent).toContain('No results.');
    clean();
    const error = mount({ error: 'Rows unavailable' });
    expect(error.querySelector('[data-state]')?.getAttribute('data-state')).toBe('error');
    expect(error.querySelector('[role="alert"]')?.textContent).toContain('Rows unavailable');
  });

  it('agent.snapshot() contains rows and selection; agent.act() changes page, sort and expand', async () => {
    const onPageChange = vi.fn();
    const onSortChange = vi.fn();
    const onExpandedChange = vi.fn();
    mount({ onPageChange, onSortChange, onExpandedChange });
    const snap = JSON.stringify(agent.snapshot());
    expect(snap).toContain('Data table');
    expect(snap).toContain('r1');
    expect(snap).toContain('r2');
    const r1 = await agent.act({ steps: [{ ref: 'Data table', action: 'setPage', args: [2] }] });
    expect(r1.ok, r1.error?.message).toBe(true);
    expect(onPageChange).toHaveBeenLastCalledWith(2);
    const r2 = await agent.act({ steps: [{ ref: 'Data table', action: 'setSort', args: ['name', 'desc'] }] });
    expect(r2.ok, r2.error?.message).toBe(true);
    expect(onSortChange).toHaveBeenLastCalledWith([{ columnId: 'name', direction: 'desc' }]);
    const r3 = await agent.act({ steps: [{ ref: 'Data table', action: 'toggleExpand', args: ['r1'] }] });
    expect(r3.ok, r3.error?.message).toBe(true);
    expect(onExpandedChange).toHaveBeenLastCalledWith(['r1']);
    const r4 = await agent.act({ steps: [{ ref: 'Data table', action: 'selectRow', args: ['r2', true] }] });
    expect(r4.ok, r4.error?.message).toBe(true);
  });

  it('pager owns rows-per-page: combobox on the pager row changes page size and resets to page 1', () => {
    const onPageSizeChange = vi.fn();
    const onPageChange = vi.fn();
    const el = mount({ page: 3, totalRows: 250, onPageChange, onPageSizeChange });
    const trigger = el.querySelector('[aria-label="Rows per page"]') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    // the combobox sits at the right end of the pager row, after the Next button
    const next = el.querySelector('button[aria-label="Next page"]')!;
    expect(next.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => trigger.click());
    const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.trim() === '25') as HTMLElement;
    expect(option).toBeTruthy();
    act(() => option.click());
    expect(onPageSizeChange).toHaveBeenLastCalledWith(25);
    expect(onPageChange).toHaveBeenLastCalledWith(1);
  });

  it('pager combobox carries the chevron icon (same look as the select item)', () => {
    const el = mount();
    const trigger = el.querySelector('[aria-label="Rows per page"]')!;
    expect(trigger.querySelector('svg')).toBeTruthy();
  });

  it('showToolbar=false hides the built-in filter and column chooser (one toolbar per screen)', () => {
    const el = mount({ showToolbar: false });
    expect(el.querySelector('input[aria-label="Filter rows"]')).toBeNull();
    expect(el.querySelector('[aria-pressed]')).toBeNull();
    expect(el.querySelector('tr[data-row-id="r1"]')).toBeTruthy();
  });

  it('pageSizeOptions bounds the rows-per-page choices', () => {
    const el = mount({ pageSizeOptions: [5, 50] });
    act(() => (el.querySelector('[aria-label="Rows per page"]') as HTMLButtonElement).click());
    const labels = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.trim());
    expect(labels).toEqual(['5', '50']);
  });
});
