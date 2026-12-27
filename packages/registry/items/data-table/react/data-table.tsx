/**
 * Provenance: origin=graffa@bfb1834c5, license=MIT, Copyright (c) 2023 shadcn
 * Adapted for sched: server-mode TanStack Table v9 + ui-sdk DOM + agent bridge.
 */
"use client";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectItemText, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from "lucide-react";
import { useTable, type ColumnDef, type RowData } from "@tanstack/react-table";
import {
  columnFilteringFeature,
  columnVisibilityFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_includesString,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_text,
  tableFeatures,
} from "@tanstack/table-core";

const dataTableFeatures = tableFeatures({
  columnFilteringFeature,
  columnVisibilityFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortedRowModel: createSortedRowModel(),
  filterFns: { includesString: filterFn_includesString },
  sortFns: { alphanumeric: sortFn_alphanumeric, text: sortFn_text },
});

export interface DataTableSort {
  columnId: string;
  direction: "asc" | "desc";
}

export interface DataTableColumn<TRow extends Record<string, unknown>> {
  id: string;
  header: string;
  cell?: (row: TRow) => ReactNode;
  sortable?: boolean;
}

export interface DataTableProps<TRow extends Record<string, unknown>> {
  columns: DataTableColumn<TRow>[];
  rows: TRow[];
  totalRows?: number;
  page?: number;
  pageSize?: number;
  sorting?: DataTableSort[];
  filter?: string;
  filterColumn?: string;
  getRowId?: (row: TRow, index: number) => string;
  renderExpanded?: (row: TRow) => ReactNode;
  emptyLabel?: string;
  loading?: boolean;
  error?: string;
  /** Rows-per-page choices of the built-in pager combobox. Default: 10, 25, 50, 100. */
  pageSizeOptions?: number[];
  /** Hide the built-in filter/column-chooser row when the screen draws one toolbar itself. */
  showToolbar?: boolean;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  onSortChange?: (sorting: DataTableSort[]) => void;
  onFilterChange?: (filter: string) => void;
  onSelectionChange?: (ids: string[]) => void;
  onExpandedChange?: (ids: string[]) => void;
}

type Summary = { id: string; cells: Record<string, string> };

/** Rows-per-page choices of the built-in pager. */
const PAGE_SIZES = [10, 25, 50, 100];

const PAGER_SELECT =
  "flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-[10px] bg-background px-3 text-start text-[13px] text-foreground outline-none select-none " +
  "shadow-[0_0_0_1px_var(--select-line,var(--input)),0_1px_2px_rgb(0_0_0/0.05)] hover:[--select-line:var(--muted-foreground)] " +
  "data-open:[--select-line:var(--ring)] focus-visible:[--select-line:var(--ring)] " +
  "[&>svg:last-child]:ms-auto [&>svg:last-child]:size-4 [&>svg:last-child]:shrink-0 [&>svg:last-child]:text-muted-foreground";

const PAGER_SELECT_CONTENT =
  "z-50 m-0 flex min-w-[8rem] flex-col rounded-[14px] bg-popover p-1.5 text-popover-foreground outline-none " +
  "shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_12px_32px_-8px_rgb(0_0_0/0.18)]";

const PAGER_SELECT_ITEM =
  "group/item relative flex min-h-8 cursor-default items-center gap-2 rounded-[8px] px-2 py-1.5 text-[13px] leading-4 outline-none select-none " +
  "data-highlighted:bg-accent data-highlighted:text-accent-foreground";

type DataTableOptions = {
  page?: number | undefined;
  pageSize?: number | undefined;
  totalRows?: number | undefined;
  sorting?: DataTableSort[] | undefined;
  filter?: string | undefined;
  selected?: string[] | undefined;
  expanded?: string[] | undefined;
  hidden?: string[] | undefined;
  rows?: Summary[] | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  emptyLabel?: string | undefined;
  onPageChange?: ((page: number) => void) | undefined;
  onSortChange?: ((sorting: DataTableSort[]) => void) | undefined;
  onFilterChange?: ((filter: string) => void) | undefined;
  onSelectionChange?: ((ids: string[]) => void) | undefined;
  onExpandedChange?: ((ids: string[]) => void) | undefined;
};

function pageCountOf(totalRows: number, pageSize: number): number {
  return Math.max(1, Math.ceil(Math.max(0, totalRows) / Math.max(1, pageSize)));
}

function normalize(o: DataTableOptions) {
  const pageSize = typeof o.pageSize === "number" && o.pageSize >= 1 ? Math.floor(o.pageSize) : 10;
  const rows = o.rows ?? [];
  const totalRows = typeof o.totalRows === "number" && o.totalRows >= 0 ? o.totalRows : rows.length;
  const page = Math.min(Math.max(1, typeof o.page === "number" ? Math.floor(o.page) : 1), pageCountOf(totalRows, pageSize));
  return {
    page,
    pageSize,
    totalRows,
    sorting: o.sorting ?? [],
    filter: o.filter ?? "",
    selected: o.selected ?? [],
    expanded: o.expanded ?? [],
    hidden: o.hidden ?? [],
    rows,
    loading: o.loading ?? false,
    errorText: typeof o.error === "string" ? o.error : "",
    emptyLabel: o.emptyLabel ?? "No results.",
  };
}

const dataTablePrimitive = definePrimitive({
  name: "data-table",
  options: {
    page: "number",
    pageSize: "number",
    totalRows: "number",
    sorting: "value",
    filter: "string",
    selected: "list",
    expanded: "list",
    hidden: "list",
    rows: "value",
    loading: "boolean",
    error: "string",
    emptyLabel: "string",
    onPageChange: "action",
    onSortChange: "action",
    onFilterChange: "action",
    onSelectionChange: "action",
    onExpandedChange: "action",
  },
  state: (options: DataTableOptions) => normalize(options),
  sync: (options: DataTableOptions) => normalize(options),
  api: (context) => ({
    items: () =>
      context.store.get().rows.map((row) => ({ value: row.id, label: `${row.id}: ${Object.values(row.cells).join(" ")}` })),
    setPage(page: number) {
      const s = context.store.get();
      const total = typeof context.options().totalRows === "number" ? context.options().totalRows : s.rows.length;
      const next = Math.min(Math.max(1, Math.floor(Number(page) || 1)), pageCountOf(total ?? 0, s.pageSize));
      context.store.set({ page: next });
      context.options().onPageChange?.(next);
    },
    setSort(columnId: string, direction?: string) {
      const current = context.store.get().sorting;
      const existing = current.find((s) => s.columnId === columnId);
      const nextDir = direction === "asc" || direction === "desc" ? direction : existing?.direction === "asc" ? "desc" : "asc";
      const next = [...current.filter((s) => s.columnId !== columnId), { columnId, direction: nextDir as "asc" | "desc" }];
      context.store.set({ sorting: next });
      context.options().onSortChange?.(next);
    },
    setFilter(value: string) {
      const next = String(value ?? "");
      context.store.set({ filter: next });
      context.options().onFilterChange?.(next);
    },
    toggleExpand(id: string) {
      const current = context.store.get().expanded;
      const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
      context.store.set({ expanded: next });
      context.options().onExpandedChange?.(next);
    },
    selectRow(id: string, selected?: boolean) {
      const current = context.store.get().selected;
      const shouldSelect = selected === undefined ? !current.includes(id) : selected === true;
      const next = shouldSelect ? (current.includes(id) ? current : [...current, id]) : current.filter((x) => x !== id);
      context.store.set({ selected: next });
      context.options().onSelectionChange?.(next);
    },
  }),
  slots: (slot) => ({
    root: slot({
      attrs: (state) => ({
        "data-state": state.loading ? "loading" : state.errorText ? "error" : state.rows.length === 0 ? "empty" : "ready",
        "data-page": String(state.page),
        "data-selected": String(state.selected.length),
        "data-sort": state.sorting.map((s) => `${s.columnId}:${s.direction}`).join(","),
        "data-filter": state.filter,
        "aria-label": "Data table",
      }),
    }),
  }),
  agent: {
    actions: ["setPage", "setSort", "setFilter", "toggleExpand", "selectRow"],
    items: (api) => api.items(),
  },
});

const { Root } = createParts(dataTablePrimitive, { root: "div" });

function summarize<TRow extends Record<string, unknown>>(
  rows: TRow[],
  columns: DataTableColumn<TRow>[],
  getRowId: (row: TRow, index: number) => string,
): Summary[] {
  return rows.map((row, index) => {
    const cells: Record<string, string> = {};
    for (const column of columns) {
      const value = row[column.id];
      cells[column.id] = value === undefined || value === null ? "" : String(value);
    }
    return { id: getRowId(row, index), cells };
  });
}

export function DataTable<TRow extends Record<string, unknown>>({
  columns,
  rows,
  totalRows,
  page,
  pageSize,
  sorting,
  filter,
  filterColumn,
  getRowId = (row, index) => String(row.id ?? index),
  renderExpanded,
  emptyLabel = "No results.",
  loading = false,
  error,
  pageSizeOptions = PAGE_SIZES,
  showToolbar = true,
  onPageChange,
  onPageSizeChange,
  onSortChange,
  onFilterChange,
  onSelectionChange,
  onExpandedChange,
}: DataTableProps<TRow>) {
  const [internalPage, setInternalPage] = useState(page ?? 1);
  const [internalPageSize, setInternalPageSize] = useState(pageSize ?? 10);
  const [internalSorting, setInternalSorting] = useState<DataTableSort[]>(sorting ?? []);
  const [internalFilter, setInternalFilter] = useState(filter ?? "");
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);

  const currentPage = page ?? internalPage;
  const currentPageSize = pageSize ?? internalPageSize;
  const currentSorting = sorting ?? internalSorting;
  const currentFilter = filter ?? internalFilter;
  const effectiveTotal = totalRows ?? rows.length;
  const pageSizeChoices = pageSizeOptions.length > 0 ? pageSizeOptions : PAGE_SIZES;

  function handlePage(next: number) {
    if (page === undefined) setInternalPage(next);
    onPageChange?.(next);
  }
  // one rows-per-page control for every table: a new page size goes back to page 1
  function handlePageSize(next: number) {
    if (pageSize === undefined) setInternalPageSize(next);
    onPageSizeChange?.(next);
    handlePage(1);
  }
  function handleSorting(next: DataTableSort[]) {
    if (sorting === undefined) setInternalSorting(next);
    onSortChange?.(next);
  }
  function handleFilter(next: string) {
    if (filter === undefined) setInternalFilter(next);
    onFilterChange?.(next);
  }

  const columnDefs = useMemo(
    () =>
      columns.map((column) => ({
        id: column.id,
        accessorFn: (row: TRow) => row[column.id],
        header: column.header,
      })) as unknown as ColumnDef<typeof dataTableFeatures, TRow & RowData>[],
    [columns],
  );

  const table = useTable({
    features: dataTableFeatures,
    columns: columnDefs,
    data: rows as unknown as (TRow & RowData)[],
    getRowId: (row: TRow & RowData, index: number) => getRowId(row as TRow, index),
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    rowCount: effectiveTotal,
    state: {
      pagination: { pageIndex: Math.max(0, currentPage - 1), pageSize: currentPageSize },
      sorting: currentSorting.map((s) => ({ id: s.columnId, desc: s.direction === "desc" })),
      columnFilters: filterColumn ? [{ id: filterColumn, value: currentFilter }] : [],
      columnVisibility: Object.fromEntries(columns.map((c) => [c.id, !hidden.includes(c.id)])),
      rowSelection: Object.fromEntries(selected.map((id) => [id, true])) as Record<string, true>,
    },
    onPaginationChange: (updater) => {
      const prev = { pageIndex: Math.max(0, currentPage - 1), pageSize: currentPageSize };
      const next = typeof updater === "function" ? updater(prev) : updater;
      handlePage(next.pageIndex + 1);
    },
    onSortingChange: (updater) => {
      const prev = currentSorting.map((s) => ({ id: s.columnId, desc: s.direction === "desc" }));
      const next = typeof updater === "function" ? updater(prev) : updater;
      handleSorting(next.map((s) => ({ columnId: s.id, direction: s.desc ? ("desc" as const) : ("asc" as const) })));
    },
    onColumnFiltersChange: (updater) => {
      const prev = filterColumn ? [{ id: filterColumn, value: currentFilter }] : [];
      const next = typeof updater === "function" ? updater(prev) : updater;
      const value = next.find((f) => f.id === filterColumn)?.value;
      handleFilter(typeof value === "string" ? value : "");
    },
    onColumnVisibilityChange: (updater) => {
      const prev = Object.fromEntries(columns.map((c) => [c.id, !hidden.includes(c.id)]));
      const next = typeof updater === "function" ? updater(prev) : updater;
      setHidden(columns.filter((c) => next[c.id] === false).map((c) => c.id));
    },
    onRowSelectionChange: (updater) => {
      const prev = Object.fromEntries(selected.map((id) => [id, true])) as Record<string, true>;
      const next = typeof updater === "function" ? updater(prev) : updater;
      const ids = Object.keys(next).filter((id) => next[id]);
      setSelected(ids);
      onSelectionChange?.(ids);
    },
  });

  const tableRows = table.getRowModel().rows;
  const visibleColumns = table.getVisibleLeafColumns().map((c) => c.id);
  const visibleDefs = columns.filter((c) => visibleColumns.includes(c.id));
  const summaries = summarize(rows, columns, getRowId);
  // the select/expand lead cell exists only when a screen uses it — otherwise
  // it is a dead empty column that shifts the first real column per table
  const hasLeadCell = renderExpanded !== undefined || onSelectionChange !== undefined;
  const colCount = visibleDefs.length + (hasLeadCell ? 1 : 0);
  // data col: 16px from the table edge; with a lead cell the 16px sits on the chevron side
  const firstColClass = hasLeadCell ? "p-2" : "py-2 pl-4 pr-2";

  function toggleExpand(id: string) {
    const next = expanded.includes(id) ? expanded.filter((x) => x !== id) : [...expanded, id];
    setExpanded(next);
    onExpandedChange?.(next);
  }

  return (
    <Root
      page={currentPage}
      pageSize={currentPageSize}
      totalRows={effectiveTotal}
      sorting={currentSorting}
      filter={currentFilter}
      selected={selected}
      expanded={expanded}
      hidden={hidden}
      rows={summaries}
      loading={loading}
      error={error ?? ""}
      emptyLabel={emptyLabel}
      onPageChange={handlePage}
      onSortChange={handleSorting}
      onFilterChange={handleFilter}
      onSelectionChange={(ids: string[]) => {
        setSelected(ids);
        onSelectionChange?.(ids);
      }}
      onExpandedChange={(ids: string[]) => {
        setExpanded(ids);
        onExpandedChange?.(ids);
      }}
      className="sched-data-table flex w-full flex-col gap-3"
    >
      {showToolbar ? (
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Filter rows"
          className="max-w-sm rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground"
          placeholder="Filter…"
          value={currentFilter}
          onValueChange={(value: string) => {
            if (filterColumn) table.getColumn(filterColumn)?.setFilterValue(value);
            else handleFilter(value);
          }}
        />
        <div className="flex flex-wrap items-center gap-1" aria-label="Columns">
          {columns.map((column) => (
            <Button
              key={column.id}
              type="button"
              className="rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
              aria-pressed={!hidden.includes(column.id)}
              onClick={() => table.getColumn(column.id)?.toggleVisibility()}
            >
              {column.header}
            </Button>
          ))}
        </div>
      </div>
      ) : null}

      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">Loading rows…</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">{error}</p>
      ) : null}
      <div className="overflow-x-auto rounded-md border border-border">
          <table data-slot="table" className="w-full text-sm" aria-busy={loading}>
            <thead data-slot="table-header" className="border-b border-border">
              <tr data-slot="table-row">
                {hasLeadCell ? <th data-slot="table-head" className="w-0 p-2 text-left" /> : null}
                {visibleDefs.map((column) => {
                  const active = currentSorting.find((s) => s.columnId === column.id);
                  return (
                    <th
                      key={column.id}
                      data-slot="table-head"
                      className={`${column.id === visibleDefs[0]?.id ? firstColClass : "p-2"} text-left font-medium`}
                    >
                      {column.sortable ? (
                        <Button
                          type="button"
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-left"
                          aria-label={`Sort by ${column.header}`}
                          data-sort={active?.direction ?? "none"}
                          onClick={() => table.getColumn(column.id)?.toggleSorting(active?.direction === "asc")}
                        >
                          {column.header}
                          {active?.direction === "asc" ? <ChevronUpIcon aria-hidden="true" className="inline size-3" /> : null}
                          {active?.direction === "desc" ? <ChevronDownIcon aria-hidden="true" className="inline size-3" /> : null}
                        </Button>
                      ) : (
                        column.header
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody data-slot="table-body">
              {tableRows.length === 0 ? (
                <tr data-slot="table-row">
                  <td data-slot="table-cell" colSpan={colCount} className="p-4 text-center text-muted-foreground">
                    {loading ? "Loading rows…" : emptyLabel}
                  </td>
                </tr>
              ) : (
                tableRows.map((row) => {
                  const id = row.id;
                  const original = row.original as unknown as TRow;
                  const isSelected = selected.includes(id);
                  const isExpanded = expanded.includes(id);
                  return (
                    <Fragment key={id}>
                      <tr data-slot="table-row" data-row-id={id} data-state={isSelected ? "selected" : undefined} className="border-b border-border last:border-0">
                        {hasLeadCell ? (
                          <td data-slot="table-cell" className="w-0 whitespace-nowrap py-2 pl-4 pr-0">
                            {renderExpanded ? (
                              <Button
                                type="button"
                                aria-label={`${isExpanded ? "Collapse" : "Expand"} row ${id}`}
                                aria-expanded={isExpanded}
                                className="rounded px-1 py-0.5 text-sm"
                                onClick={() => toggleExpand(id)}
                              >
                                {isExpanded ? (
                                  <ChevronDownIcon aria-hidden="true" className="inline size-3" />
                                ) : (
                                  <ChevronRightIcon aria-hidden="true" className="inline size-3" />
                                )}
                              </Button>
                            ) : null}
                            {onSelectionChange ? (
                              <Checkbox
                                aria-label={`Select row ${id}`}
                                checked={isSelected}
                                onCheckedChange={(checked: unknown) => row.toggleSelected(checked === true)}
                              >
                                <CheckboxIndicator>✓</CheckboxIndicator>
                              </Checkbox>
                            ) : null}
                          </td>
                        ) : null}
                        {visibleDefs.map((column) => (
                          <td
                            key={column.id}
                            data-slot="table-cell"
                            className={column.id === visibleDefs[0]?.id ? firstColClass : "p-2"}
                          >
                            {column.cell ? column.cell(original) : String(original[column.id] ?? "")}
                          </td>
                        ))}
                      </tr>
                      {isExpanded && renderExpanded ? (
                        <tr data-slot="table-row" data-expanded-for={id}>
                          <td data-slot="table-cell" colSpan={colCount} className="bg-muted p-2">
                            {renderExpanded(original)}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Button
          type="button"
          className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
          aria-label="Previous page"
          disabled={currentPage <= 1}
          onClick={() => table.previousPage()}
        >
          Previous
        </Button>
        <span data-slot="page-info">
          Page {currentPage} of {pageCountOf(effectiveTotal, currentPageSize)} ({effectiveTotal} rows)
        </span>
        <Button
          type="button"
          className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
          aria-label="Next page"
          disabled={currentPage >= pageCountOf(effectiveTotal, currentPageSize)}
          onClick={() => table.nextPage()}
        >
          Next
        </Button>
        <span className="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap text-muted-foreground">
          <span className="whitespace-nowrap">Rows per page</span>
          <span className="w-20 shrink-0">
            <Select
              value={String(currentPageSize)}
              onValueChange={(next: unknown) => {
                if (typeof next !== "string") return;
                const parsed = Number(next);
                if (Number.isInteger(parsed) && parsed >= 1) handlePageSize(parsed);
              }}
            >
              <SelectTrigger aria-label="Rows per page" className={PAGER_SELECT}>
                <SelectValue placeholder={String(currentPageSize)} />
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m5 6.5 3-3 3 3M5 9.5l3 3 3-3" />
                </svg>
              </SelectTrigger>
              <SelectContent className={PAGER_SELECT_CONTENT}>
                {pageSizeChoices.map((n) => (
                  <SelectItem key={n} value={String(n)} className={PAGER_SELECT_ITEM}>
                    <SelectItemText>{String(n)}</SelectItemText>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </span>
        </span>
      </div>
    </Root>
  );
}

export default DataTable;
