<!--
  Provenance: origin=own-work, license=MIT
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

export interface RunsBlockRow {
  id: string;
  taskName: string;
  runner?: string;
  status: string;
  startedAt?: string;
  finishedAt?: string | null;
}

export interface RunsBlockFilters {
  status?: string;
  task?: string;
  runner?: string;
  since?: string;
  until?: string;
}

export const RUNS_BLOCK_MAX_BULK = 100;

type RunsBlockOptions = {
  rows?: RunsBlockRow[];
  totalRows?: number;
  page?: number;
  pageSize?: number;
  hasMore?: boolean;
  selectedIds?: string[];
  loading?: boolean;
  error?: string;
  disabled?: boolean;
  onRefresh?: () => void;
  onBulkCancel?: (ids: string[]) => void;
  onBulkRetry?: (ids: string[]) => void;
  onDelete?: (id: string) => void;
};

function normalizeRuns(o: RunsBlockOptions) {
  const rows = Array.isArray(o.rows) ? o.rows : [];
  const selected = Array.isArray(o.selectedIds) ? o.selectedIds.filter((id) => typeof id === "string") : [];
  const page = typeof o.page === "number" && o.page >= 1 ? Math.floor(o.page) : 1;
  return {
    rows,
    totalRows: typeof o.totalRows === "number" && o.totalRows >= 0 ? Math.floor(o.totalRows) : rows.length,
    page,
    pageSize: typeof o.pageSize === "number" && o.pageSize >= 1 ? Math.floor(o.pageSize) : 10,
    hasMore: o.hasMore ?? false,
    selectedIds: selected,
    loading: o.loading ?? false,
    errorText: typeof o.error === "string" ? o.error : "",
    disabled: o.disabled ?? false,
  };
}

const runsBlockPrimitive = definePrimitive({
  name: "runs-block",
  options: {
    rows: "value",
    totalRows: "number",
    page: "number",
    pageSize: "number",
    hasMore: "boolean",
    selectedIds: "value",
    loading: "boolean",
    error: "string",
    disabled: "boolean",
    onRefresh: "action",
    onBulkCancel: "action",
    onBulkRetry: "action",
    onDelete: "action",
  },
  state: (options: RunsBlockOptions) => normalizeRuns(options),
  sync: (options: RunsBlockOptions) => normalizeRuns(options),
  api: (context) => ({
    refresh() {
      context.options().onRefresh?.();
    },
    bulkCancel() {
      const ids = (context.store.get().selectedIds ?? []).slice(0, RUNS_BLOCK_MAX_BULK);
      if (ids.length > 0) context.options().onBulkCancel?.(ids);
    },
    bulkRetry() {
      const ids = (context.store.get().selectedIds ?? []).slice(0, RUNS_BLOCK_MAX_BULK);
      if (ids.length > 0) context.options().onBulkRetry?.(ids);
    },
  }),
  slots: (slot) => ({
    root: slot({
      role: "region",
      attrs: (state) => ({
        "data-state": state.loading ? "loading" : state.errorText ? "error" : state.rows.length === 0 ? "empty" : "ready",
        "data-count": String(state.rows.length),
        "data-selected": String(state.selectedIds.length),
        "aria-label": "Runs block",
      }),
    }),
  }),
  agent: { actions: ["refresh", "bulkCancel", "bulkRetry"] },
});

export const { Root: RunsBlockRoot } = createParts(runsBlockPrimitive, { root: "div" });
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { Button } from "@ui-sdk/vue/button";
import { Input } from "@ui-sdk/vue/input";

export interface Props {
  rows?: RunsBlockRow[];
  totalRows?: number;
  page?: number;
  pageSize?: number;
  hasMore?: boolean;
  filters?: RunsBlockFilters;
  refreshMs?: number;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  rows: () => [],
  page: 1,
  pageSize: 10,
  hasMore: false,
  refreshMs: 0,
  loading: false,
  disabled: false,
});
const emit = defineEmits<{
  (event: "filterChange", filters: RunsBlockFilters): void;
  (event: "pageChange", page: number): void;
  (event: "bulkCancel", ids: string[]): void;
  (event: "bulkRetry", ids: string[]): void;
  (event: "delete", id: string): void;
  (event: "refresh"): void;
}>();

const status = ref(props.filters?.status ?? "");
const task = ref(props.filters?.task ?? "");
const runner = ref(props.filters?.runner ?? "");
const since = ref(props.filters?.since ?? "");
const until = ref(props.filters?.until ?? "");
const selected = ref<string[]>([]);
const armedId = ref<string | null>(null);
let armTimer: ReturnType<typeof setTimeout> | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  if (props.refreshMs > 0) refreshTimer = setInterval(() => emit("refresh"), props.refreshMs);
});
onBeforeUnmount(() => {
  if (armTimer) clearTimeout(armTimer);
  if (refreshTimer) clearInterval(refreshTimer);
});

function emitFilters(next: Partial<RunsBlockFilters>) {
  const base: RunsBlockFilters = {};
  const s = (next.status ?? status.value).trim();
  const t = (next.task ?? task.value).trim();
  const r = (next.runner ?? runner.value).trim();
  const f = (next.since ?? since.value).trim();
  const u = (next.until ?? until.value).trim();
  if (s) base.status = s;
  if (t) base.task = t;
  if (r) base.runner = r;
  if (f) base.since = f;
  if (u) base.until = u;
  emit("filterChange", base);
}

function toggle(id: string) {
  if (props.disabled) return;
  selected.value = selected.value.includes(id)
    ? selected.value.filter((x) => x !== id)
    : [...selected.value, id].slice(0, RUNS_BLOCK_MAX_BULK);
}

function armDelete(id: string) {
  if (props.disabled) return;
  if (armedId.value === id) {
    if (armTimer) clearTimeout(armTimer);
    armedId.value = null;
    emit("delete", id);
    return;
  }
  armedId.value = id;
  if (armTimer) clearTimeout(armTimer);
  armTimer = setTimeout(() => (armedId.value = null), 3000);
}

const bulkIds = computed(() => {
  const visible = new Set(props.rows.map((row) => row.id));
  return selected.value.filter((id) => visible.has(id)).slice(0, RUNS_BLOCK_MAX_BULK);
});
const state = computed(() => (props.loading ? "loading" : props.error ? "error" : props.rows.length === 0 ? "empty" : "ready"));
</script>

<template>
  <RunsBlockRoot
    :rows="rows"
    :total-rows="totalRows ?? rows.length"
    :page="page"
    :page-size="pageSize"
    :has-more="hasMore"
    :selected-ids="selected"
    :loading="loading"
    :error="error ?? ''"
    :disabled="disabled"
    :on-refresh="() => emit('refresh')"
    :on-bulk-cancel="(ids: string[]) => emit('bulkCancel', ids)"
    :on-bulk-retry="(ids: string[]) => emit('bulkRetry', ids)"
    :on-delete="(id: string) => emit('delete', id)"
    class="sched-runs-block flex flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
  >
    <form class="flex flex-wrap items-end gap-2" @submit.prevent="emitFilters({})">
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Status
        <select
          aria-label="Status filter"
          class="h-8 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
          :value="status"
          :disabled="disabled"
          @change="(e: Event) => { status = (e.target as HTMLSelectElement).value; emitFilters({ status }); }"
        >
          <option v-for="s in ['', 'queued', 'running', 'succeeded', 'failed', 'cancelled']" :key="s" :value="s">
            {{ s === "" ? "all" : s }}
          </option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Task
        <Input
          aria-label="Task filter"
          placeholder="task name"
          class="h-8 w-36 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
          :model-value="task"
          :disabled="disabled"
          @update:model-value="(value: string) => { task = value; emitFilters({ task: value }); }"
        />
      </label>
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Runner
        <Input
          aria-label="Runner filter"
          placeholder="runner"
          class="h-8 w-28 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
          :model-value="runner"
          :disabled="disabled"
          @update:model-value="(value: string) => { runner = value; emitFilters({ runner: value }); }"
        />
      </label>
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Since
        <Input
          aria-label="Since filter"
          placeholder="ISO-8601"
          class="h-8 w-36 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
          :model-value="since"
          :disabled="disabled"
          @update:model-value="(value: string) => { since = value; emitFilters({ since: value }); }"
        />
      </label>
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Until
        <Input
          aria-label="Until filter"
          placeholder="ISO-8601"
          class="h-8 w-36 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
          :model-value="until"
          :disabled="disabled"
          @update:model-value="(value: string) => { until = value; emitFilters({ until: value }); }"
        />
      </label>
      <Button
        type="submit"
        :disabled="disabled"
        class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
      >
        Apply filters
      </Button>
    </form>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <span class="text-muted-foreground">{{ bulkIds.length }} selected</span>
      <Button
        type="button"
        :disabled="disabled || bulkIds.length === 0"
        class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
        @click="emit('bulkCancel', bulkIds)"
      >
        Cancel selected
      </Button>
      <Button
        type="button"
        :disabled="disabled || bulkIds.length === 0"
        class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
        @click="emit('bulkRetry', bulkIds)"
      >
        Retry selected
      </Button>
      <Button
        type="button"
        :disabled="disabled"
        class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
        @click="emit('refresh')"
      >
        Refresh
      </Button>
    </div>

    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading runs…</p>
    <p v-else-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-else-if="rows.length === 0" class="text-sm text-muted-foreground">No runs.</p>
    <div v-else class="flex flex-col">
      <div
        v-for="row in rows"
        :key="row.id"
        :data-run-id="row.id"
        :data-state="state"
        class="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
      >
        <input
          type="checkbox"
          :aria-label="`Select ${row.id}`"
          :checked="selected.includes(row.id)"
          :disabled="disabled"
          @change="toggle(row.id)"
        />
        <span class="font-medium text-foreground">{{ row.taskName }}</span>
        <span class="text-muted-foreground">{{ row.status }}</span>
        <span v-if="row.runner" class="text-xs text-muted-foreground">{{ row.runner }}</span>
        <span class="flex-1" />
        <Button
          type="button"
          :disabled="disabled"
          class="inline-flex h-7 items-center rounded-[8px] border border-border bg-background px-2 text-xs font-medium text-destructive disabled:opacity-50"
          @click="armDelete(row.id)"
        >
          {{ armedId === row.id ? "sure?" : "Delete" }}
        </Button>
      </div>
    </div>

    <div class="flex items-center gap-2 text-sm">
      <Button
        type="button"
        :disabled="disabled || page <= 1"
        class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
        @click="emit('pageChange', page - 1)"
      >
        Prev
      </Button>
      <span data-slot="runs-page" class="text-muted-foreground">page {{ page }}</span>
      <Button
        type="button"
        :disabled="disabled || !hasMore"
        class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
        @click="emit('pageChange', page + 1)"
      >
        Next
      </Button>
    </div>
  </RunsBlockRoot>
</template>
