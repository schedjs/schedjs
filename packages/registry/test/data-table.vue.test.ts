// @vitest-environment happy-dom
import { h } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import DataTable from '../items/data-table/vue/data-table.vue';

const agent = createAgent();
let wrapper: ReturnType<typeof mount> | null = null;

type Row = { id: string; name: string; status: string };
const columns = [
  { id: 'name', header: 'Name', sortable: true },
  { id: 'status', header: 'Status' },
];
function rowsOf(page: number): Row[] {
  if (page === 1) return [{ id: 'r1', name: 'Alpha', status: 'ok' }, { id: 'r2', name: 'Beta', status: 'failed' }];
  return [{ id: 'r11', name: 'Kappa', status: 'ok' }, { id: 'r12', name: 'Lambda', status: 'queued' }];
}

function mountTable(props: Record<string, unknown> = {}) {
  wrapper = mount(DataTable as never, {
    props: { columns, rows: rowsOf(1), totalRows: 250, ...props },
    attachTo: document.body,
  } as never);
  return wrapper;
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

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('data-table (Vue)', () => {
  it('server mode: renders exactly the rows it is given', () => {
    const w = mountTable();
    expect(w.findAll('tr[data-row-id]').map((r) => r.attributes('data-row-id'))).toEqual(['r1', 'r2']);
    expect(w.find('[data-slot="page-info"]').text()).toContain('Page 1 of 25');
  });

  it('next/previous page emit pageChange', async () => {
    const onPageChange = vi.fn();
    const w = mountTable({ onPageChange });
    await w.find('button[aria-label="Next page"]').trigger('click');
    expect(onPageChange).toHaveBeenLastCalledWith(2);
    await w.setProps({ page: 2, rows: rowsOf(2) });
    expect(w.findAll('tr[data-row-id]').map((r) => r.attributes('data-row-id'))).toEqual(['r11', 'r12']);
    await w.find('button[aria-label="Previous page"]').trigger('click');
    expect(onPageChange).toHaveBeenLastCalledWith(1);
  });

  it('sort toggles asc -> desc via sortChange', async () => {
    const onSortChange = vi.fn();
    const w = mountTable({ onSortChange });
    await w.find('button[aria-label="Sort by Name"]').trigger('click');
    expect(onSortChange).toHaveBeenLastCalledWith([{ columnId: 'name', direction: 'asc' }]);
    await w.find('button[aria-label="Sort by Name"]').trigger('click');
    expect(onSortChange).toHaveBeenLastCalledWith([{ columnId: 'name', direction: 'desc' }]);
  });

  it('selection is keyed by row id and survives a page change', async () => {
    const onSelectionChange = vi.fn();
    const w = mountTable({ onSelectionChange });
    const cb = w.find('button[aria-label="Select row r1"]');
    expect(cb.exists()).toBe(true);
    expect(cb.attributes('aria-checked')).toBe('false');
    await cb.trigger('click');
    expect(onSelectionChange).toHaveBeenLastCalledWith(['r1']);
    await w.setProps({ page: 2, rows: rowsOf(2) });
    expect(w.findAll('tr[data-row-id]').map((r) => r.attributes('data-row-id'))).toEqual(['r11', 'r12']);
    await w.find('button[aria-label="Select row r11"]').trigger('click');
    expect(onSelectionChange).toHaveBeenLastCalledWith(['r1', 'r11']);
    await w.setProps({ page: 1, rows: rowsOf(1) });
    expect(w.find('button[aria-label="Select row r1"]').attributes('aria-checked')).toBe('true');
  });

  it('row expand shows renderExpanded content and toggles aria-expanded', async () => {
    const w = mountTable({ renderExpanded: (row: Row) => h('div', { 'data-expanded': row.id }, 'Detail ' + row.name) });
    const expand = w.find('button[aria-label="Expand row r1"]');
    expect(expand.attributes('aria-expanded')).toBe('false');
    await expand.trigger('click');
    expect(w.text()).toContain('Detail Alpha');
    expect(w.find('button[aria-label="Collapse row r1"]').attributes('aria-expanded')).toBe('true');
  });

  it('column visibility toggle hides a column', async () => {
    const w = mountTable({ rows: [{ id: 'r1', name: 'Alpha', status: 'ok' }] });
    const toggle = w.findAll('button[aria-pressed]').find((b) => b.text() === 'Status')!;
    expect(w.findAll('thead th').length).toBe(2);
    await toggle.trigger('click');
    expect(w.findAll('thead th').length).toBe(1);
  });

  it('no lead cell unless selection or expand is wired (first column aligned across tables)', () => {
    const plain = mountTable({ rows: [{ id: 'r1', name: 'Alpha', status: 'ok' }] });
    expect(plain.findAll('thead th').length).toBe(2);
    expect(plain.text()).not.toContain('Select row');
    plain.unmount();
    wrapper = null;
    const expandable = mountTable({ renderExpanded: (row: Row) => h('div', null, row.name) });
    expect(expandable.findAll('thead th').length).toBe(3);
    expect(expandable.find('button[aria-label="Expand row r1"]').exists()).toBe(true);
  });

  it('loading, empty and error states', () => {
    const loading = mountTable({ loading: true });
    expect(loading.find('[data-state]').attributes('data-state')).toBe('loading');
    expect(loading.find('[role="status"]').text()).toContain('Loading');
    loading.unmount();
    wrapper = null;
    const empty = mountTable({ rows: [], totalRows: 0 });
    expect(empty.find('[data-state]').attributes('data-state')).toBe('empty');
    expect(empty.text()).toContain('No results.');
    empty.unmount();
    wrapper = null;
    const error = mountTable({ error: 'Rows unavailable' });
    expect(error.find('[data-state]').attributes('data-state')).toBe('error');
    expect(error.find('[role="alert"]').text()).toContain('Rows unavailable');
  });

  it('filterColumn routes the filter input through the table column filter and emits filterChange', async () => {
    const onFilterChange = vi.fn();
    const w = mountTable({ filterColumn: 'name', filter: '', onFilterChange });
    const input = w.find('input[aria-label="Filter rows"]');
    expect(input.exists()).toBe(true);
    expect(onFilterChange).not.toHaveBeenCalled();
    await input.setValue('alp');
    expect(onFilterChange).toHaveBeenLastCalledWith('alp');
  });

  it('agent.snapshot() contains rows; agent.act() changes page, sort and expand', async () => {
    const onPageChange = vi.fn();
    const onSortChange = vi.fn();
    const onExpandedChange = vi.fn();
    mountTable({ onPageChange, onSortChange, onExpandedChange });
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
  });

  it('pager owns rows-per-page: combobox on the pager row emits pageSizeChange and resets to page 1', async () => {
    const onPageSizeChange = vi.fn();
    const onPageChange = vi.fn();
    const w = mountTable({ page: 3, onPageChange, onPageSizeChange });
    const trigger = w.find('[aria-label="Rows per page"]');
    expect(trigger.exists()).toBe(true);
    const next = w.find('button[aria-label="Next page"]').element;
    expect(next.compareDocumentPosition(trigger.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await trigger.trigger('click');
    const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.trim() === '25') as HTMLElement;
    expect(option).toBeTruthy();
    option.click();
    await w.vm.$nextTick();
    expect(onPageSizeChange).toHaveBeenLastCalledWith(25);
    expect(onPageChange).toHaveBeenLastCalledWith(1);
  });

  it('pager combobox carries the chevron icon (same look as the select item)', () => {
    const w = mountTable();
    const trigger = w.find('[aria-label="Rows per page"]');
    expect(trigger.find('svg').exists()).toBe(true);
  });

  it('showToolbar=false hides the built-in filter and column chooser (one toolbar per screen)', () => {
    const w = mountTable({ showToolbar: false });
    expect(w.find('input[aria-label="Filter rows"]').exists()).toBe(false);
    expect(w.find('[aria-pressed]').exists()).toBe(false);
    expect(w.find('tr[data-row-id="r1"]').exists()).toBe(true);
  });

  it('pageSizeOptions bounds the rows-per-page choices', async () => {
    const w = mountTable({ pageSizeOptions: [5, 50] });
    await w.find('[aria-label="Rows per page"]').trigger('click');
    const labels = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.trim());
    expect(labels).toEqual(['5', '50']);
  });
});
