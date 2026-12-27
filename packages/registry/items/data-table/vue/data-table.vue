<!--
  Provenance: origin=graffa@bfb1834c5, license=MIT, Copyright (c) 2023 shadcn
  Adapted for sched: server-mode TanStack Table v9 + ui-sdk DOM + agent bridge.
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

export type DataTableSort = { columnId: string; direction: "asc" | "desc" };
type Summary = { id: string; cells: Record<string, string> };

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

export const { Root: DataTableRoot } = createParts(dataTablePrimitive, { root: "div" });

export interface DataTableColumn<TRow = Record<string, unknown>> {
  id: string;
  header: string;
  sortable?: boolean;
  cell?: (row: TRow) => VNode | string;
}

export interface Props<TRow = Record<string, unknown>> {
  columns?: DataTableColumn<TRow>[];
  rows?: TRow[];
  totalRows?: number;
  page?: number;
  pageSize?: number;
  sorting?: DataTableSort[];
  filter?: string;
  filterColumn?: string;
  getRowId?: (row: TRow, index: number) => string;
  renderExpanded?: (row: TRow) => VNode | string;
  emptyLabel?: string;
  loading?: boolean;
  error?: string;
  /** Rows-per-page choices of the built-in pager combobox. Default: 10, 25, 50, 100. */
  pageSizeOptions?: number[];
  /** Hide the built-in filter/column-chooser row when the screen draws one toolbar itself. */
  showToolbar?: boolean;
}
</script>

<script setup lang="ts" generic="TRow extends Record<string, unknown>">
import { computed, defineComponent, getCurrentInstance, ref, type VNode } from "vue";
import { Button } from "@ui-sdk/vue/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/vue/checkbox";
import { Input } from "@ui-sdk/vue/input";
import { Select, SelectContent, SelectItem, SelectItemText, SelectTrigger, SelectValue } from "@ui-sdk/vue/select";
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from "@lucide/vue";
import { useTable, type ColumnDef } from "@tanstack/vue-table";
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

const CellView = defineComponent({
  props: { render: { type: Function, required: true }, row: { type: Object, required: true } },
  setup(p) {
    return () => (p.render as (row: TRow) => VNode | string)(p.row as TRow);
  },
});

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

const props = withDefaults(defineProps<Props<TRow>>(), {
  columns: () => [],
  rows: () => [],
  emptyLabel: "No results.",
  loading: false,
  pageSizeOptions: () => [10, 25, 50, 100],
  showToolbar: true,
});

const emit = defineEmits<{
  (event: "pageChange", page: number): void;
  (event: "pageSizeChange", pageSize: number): void;
  (event: "sortChange", sorting: DataTableSort[]): void;
  (event: "filterChange", filter: string): void;
  (event: "selectionChange", ids: string[]): void;
  (event: "expandedChange", ids: string[]): void;
}>();

const internalPage = ref(props.page ?? 1);
const internalPageSize = ref(props.pageSize ?? 10);
const internalSorting = ref<DataTableSort[]>(props.sorting ?? []);
const internalFilter = ref(props.filter ?? "");
const selected = ref<string[]>([]);
const expanded = ref<string[]>([]);
const hidden = ref<string[]>([]);

const effectiveTotal = computed(() => props.totalRows ?? props.rows.length);
const currentPageSize = computed(() => props.pageSize ?? internalPageSize.value);
const pageSizeChoices = computed(() => (props.pageSizeOptions.length > 0 ? props.pageSizeOptions : PAGE_SIZES));
const pageCount = computed(() => pageCountOf(effectiveTotal.value, currentPageSize.value));
const currentPage = computed(() => Math.min(Math.max(1, props.page ?? internalPage.value), pageCount.value));
const currentSorting = computed(() => props.sorting ?? internalSorting.value);
const currentFilter = computed(() => props.filter ?? internalFilter.value);

function handlePage(next: number) {
  const bounded = Math.min(Math.max(1, Math.floor(next)), pageCount.value);
  if (props.page === undefined) internalPage.value = bounded;
  emit("pageChange", bounded);
}
// one rows-per-page control for every table: a new page size goes back to page 1
function handlePageSize(next: number) {
  if (props.pageSize === undefined) internalPageSize.value = next;
  emit("pageSizeChange", next);
  handlePage(1);
}
function handleSorting(next: DataTableSort[]) {
  if (props.sorting === undefined) internalSorting.value = next;
  emit("sortChange", next);
}
function handleFilter(next: string) {
  if (props.filter === undefined) internalFilter.value = next;
  emit("filterChange", next);
}
function handleSelection(ids: string[]) {
  selected.value = ids;
  emit("selectionChange", ids);
}
function handleExpanded(ids: string[]) {
  expanded.value = ids;
  emit("expandedChange", ids);
}

const rowIdOf = (row: TRow, index: number) => (props.getRowId ? props.getRowId(row, index) : String(row.id ?? index));

const columnDefs = computed(
  () =>
    props.columns.map((column) => ({
      id: column.id,
      accessorFn: (row: TRow) => row[column.id],
      header: column.header,
    })) as unknown as ColumnDef<typeof dataTableFeatures, TRow>[],
);

const table = useTable({
  features: dataTableFeatures,
  columns: columnDefs as never,
  data: computed(() => props.rows) as never,
  getRowId: (row: TRow, index: number) => rowIdOf(row, index),
  manualPagination: true,
  manualSorting: true,
  manualFiltering: true,
  rowCount: computed(() => effectiveTotal.value),
  // React parity: when filterColumn is set, the filter lives in the table's
  // column filters (state.columnFilters) and flows back through
  // onColumnFiltersChange -> filterChange.
  state: computed(() => ({
    columnFilters: props.filterColumn ? [{ id: props.filterColumn, value: currentFilter.value }] : [],
  })) as never,
  onColumnFiltersChange: (updater: unknown) => {
    const prev = props.filterColumn ? [{ id: props.filterColumn, value: currentFilter.value }] : [];
    const next = (typeof updater === "function" ? (updater as (p: unknown) => unknown)(prev) : updater) as Array<{
      id: string;
      value: unknown;
    }>;
    const value = Array.isArray(next) ? next.find((f) => f.id === props.filterColumn)?.value : "";
    handleFilter(typeof value === "string" ? value : "");
  },
} as never);

function onFilterInput(value: string) {
  if (props.filterColumn) {
    const column = (table as unknown as { getColumn?: (id: string) => { setFilterValue?: (v: string) => void } | undefined }).getColumn?.(
      props.filterColumn,
    );
    if (column?.setFilterValue) {
      column.setFilterValue(value);
      return;
    }
  }
  handleFilter(value);
}

const tableRows = computed(() => table.getRowModel().rows);
const visibleDefs = computed(() => props.columns.filter((c) => !hidden.value.includes(c.id)));
// the select/expand lead cell exists only when a screen uses it (React parity)
const instance = getCurrentInstance();
const hasSelection = computed(() =>
  Object.keys(instance?.vnode.props ?? {}).some((k) => /^onSelection-?[Cc]hange$/.test(k)),
);
const hasLeadCell = computed(() => props.renderExpanded !== undefined || hasSelection.value);
const colCount = computed(() => visibleDefs.value.length + (hasLeadCell.value ? 1 : 0));
// data col: 16px from the table edge; with a lead cell the 16px sits on the chevron side
const firstColClass = computed(() => (hasLeadCell.value ? "p-2" : "py-2 pl-4 pr-2"));

function toggleSort(columnId: string) {
  const active = currentSorting.value.find((s) => s.columnId === columnId);
  const direction: "asc" | "desc" = active?.direction === "asc" ? "desc" : "asc";
  handleSorting([...currentSorting.value.filter((s) => s.columnId !== columnId), { columnId, direction }]);
}
function toggleExpand(id: string) {
  handleExpanded(expanded.value.includes(id) ? expanded.value.filter((x) => x !== id) : [...expanded.value, id]);
}
function toggleSelected(id: string, next: boolean) {
  handleSelection(next ? (selected.value.includes(id) ? selected.value : [...selected.value, id]) : selected.value.filter((x) => x !== id));
}
function toggleColumn(columnId: string) {
  hidden.value = hidden.value.includes(columnId) ? hidden.value.filter((x) => x !== columnId) : [...hidden.value, columnId];
}

const summaries = computed(() =>
  props.rows.map((row, index) => {
    const cells: Record<string, string> = {};
    for (const column of props.columns) {
      const value = row[column.id];
      cells[column.id] = value === undefined || value === null ? "" : String(value);
    }
    return { id: rowIdOf(row, index), cells };
  }),
);
</script>

<template>
  <DataTableRoot
    :page="currentPage"
    :page-size="currentPageSize"
    :total-rows="effectiveTotal"
    :sorting="currentSorting"
    :filter="currentFilter"
    :selected="selected"
    :expanded="expanded"
    :hidden="hidden"
    :rows="summaries"
    :loading="loading"
    :error="error ?? ''"
    :empty-label="emptyLabel"
    :on-page-change="handlePage"
    :on-sort-change="handleSorting"
    :on-filter-change="handleFilter"
    :on-selection-change="handleSelection"
    :on-expanded-change="handleExpanded"
    class="sched-data-table flex w-full flex-col gap-3"
  >
    <div v-if="showToolbar" class="flex flex-wrap items-center gap-2">
      <Input
        aria-label="Filter rows"
        class="max-w-sm rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground"
        placeholder="Filter…"
        :value="currentFilter"
        @value-change="(value: string) => onFilterInput(value)"
      />
      <div class="flex flex-wrap items-center gap-1" aria-label="Columns">
        <Button
          v-for="column in columns"
          :key="column.id"
          type="button"
          class="rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
          :aria-pressed="!hidden.includes(column.id)"
          @click="toggleColumn(column.id)"
        >
          {{ column.header }}
        </Button>
      </div>
    </div>

    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading rows…</p>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <div class="overflow-x-auto rounded-md border border-border">
      <table data-slot="table" class="w-full text-sm" :aria-busy="loading">
        <thead data-slot="table-header" class="border-b border-border">
          <tr data-slot="table-row">
            <th v-if="hasLeadCell" data-slot="table-head" class="w-0 p-2 text-left" />
            <th
              v-for="column in visibleDefs"
              :key="column.id"
              data-slot="table-head"
              class="text-left font-medium"
              :class="column.id === visibleDefs[0]?.id ? firstColClass : 'p-2'"
            >
              <Button
                v-if="column.sortable"
                type="button"
                class="inline-flex items-center gap-1 rounded px-1 py-0.5 text-left"
                :aria-label="`Sort by ${column.header}`"
                :data-sort="currentSorting.find((s) => s.columnId === column.id)?.direction ?? 'none'"
                @click="toggleSort(column.id)"
              >
                {{ column.header }}
                <ChevronUpIcon v-if="currentSorting.find((s) => s.columnId === column.id)?.direction === 'asc'" aria-hidden="true" class="inline size-3" />
                <ChevronDownIcon v-else-if="currentSorting.find((s) => s.columnId === column.id)?.direction === 'desc'" aria-hidden="true" class="inline size-3" />
              </Button>
              <template v-else>{{ column.header }}</template>
            </th>
          </tr>
        </thead>
        <tbody data-slot="table-body">
          <tr v-if="tableRows.length === 0" data-slot="table-row">
            <td data-slot="table-cell" :colspan="colCount" class="p-4 text-center text-muted-foreground">
              {{ loading ? 'Loading rows…' : emptyLabel }}
            </td>
          </tr>
          <template v-else>
            <template v-for="row in tableRows" :key="row.id">
              <tr
                data-slot="table-row"
                :data-row-id="row.id"
                :data-state="selected.includes(row.id) ? 'selected' : undefined"
                class="border-b border-border last:border-0"
              >
                <td v-if="hasLeadCell" data-slot="table-cell" class="w-0 whitespace-nowrap py-2 pl-4 pr-0">
                  <Button
                    v-if="renderExpanded"
                    type="button"
                    :aria-label="`${expanded.includes(row.id) ? 'Collapse' : 'Expand'} row ${row.id}`"
                    :aria-expanded="expanded.includes(row.id)"
                    class="rounded px-1 py-0.5 text-sm"
                    @click="toggleExpand(row.id)"
                  >
                    <ChevronDownIcon v-if="expanded.includes(row.id)" aria-hidden="true" class="inline size-3" />
                    <ChevronRightIcon v-else aria-hidden="true" class="inline size-3" />
                  </Button>
                  <Checkbox
                    v-if="hasSelection"
                    :aria-label="`Select row ${row.id}`"
                    :checked="selected.includes(row.id)"
                    @checked-change="(next) => toggleSelected(row.id, next === true)"
                  >
                    <CheckboxIndicator>✓</CheckboxIndicator>
                  </Checkbox>
                </td>
                <td
                  v-for="column in visibleDefs"
                  :key="column.id"
                  data-slot="table-cell"
                  :class="column.id === visibleDefs[0]?.id ? firstColClass : 'p-2'"
                >
                  <CellView v-if="column.cell" :render="column.cell" :row="row.original" />
                  <template v-else>{{ String((row.original as TRow)[column.id] ?? '') }}</template>
                </td>
              </tr>
              <tr v-if="expanded.includes(row.id) && renderExpanded" data-slot="table-row" :data-expanded-for="row.id">
                <td data-slot="table-cell" :colspan="colCount" class="bg-muted p-2">
                  <CellView :render="renderExpanded" :row="row.original" />
                </td>
              </tr>
            </template>
          </template>
        </tbody>
      </table>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <Button
        type="button"
        class="rounded-md border border-border bg-background px-2 py-1 text-foreground"
        aria-label="Previous page"
        :disabled="currentPage <= 1"
        @click="handlePage(currentPage - 1)"
      >
        Previous
      </Button>
      <span data-slot="page-info">Page {{ currentPage }} of {{ pageCount }} ({{ effectiveTotal }} rows)</span>
      <Button
        type="button"
        class="rounded-md border border-border bg-background px-2 py-1 text-foreground"
        aria-label="Next page"
        :disabled="currentPage >= pageCount"
        @click="handlePage(currentPage + 1)"
      >
        Next
      </Button>
      <span class="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap text-muted-foreground">
        <span class="whitespace-nowrap">Rows per page</span>
        <span class="w-20 shrink-0">
          <Select
            :value="String(currentPageSize)"
            @value-change="(next: unknown) => {
              if (typeof next !== 'string') return;
              const parsed = Number(next);
              if (Number.isInteger(parsed) && parsed >= 1) handlePageSize(parsed);
            }"
          >
            <SelectTrigger aria-label="Rows per page" :class="PAGER_SELECT">
              <SelectValue :placeholder="String(currentPageSize)" />
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m5 6.5 3-3 3 3M5 9.5l3 3 3-3" />
              </svg>
            </SelectTrigger>
            <SelectContent :class="PAGER_SELECT_CONTENT">
              <SelectItem v-for="n in pageSizeChoices" :key="n" :value="String(n)" :class="PAGER_SELECT_ITEM">
                <SelectItemText>{{ String(n) }}</SelectItemText>
              </SelectItem>
            </SelectContent>
          </Select>
        </span>
      </span>
    </div>
  </DataTableRoot>
</template>
