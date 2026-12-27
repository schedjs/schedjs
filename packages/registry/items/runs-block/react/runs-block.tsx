/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { useEffect, useRef, useState } from "react";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";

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
  rows?: RunsBlockRow[] | undefined;
  totalRows?: number | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
  hasMore?: boolean | undefined;
  selectedIds?: string[] | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  disabled?: boolean | undefined;
  onRefresh?: (() => void) | undefined;
  onBulkCancel?: ((ids: string[]) => void) | undefined;
  onBulkRetry?: ((ids: string[]) => void) | undefined;
  onDelete?: ((id: string) => void) | undefined;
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

const { Root } = createParts(runsBlockPrimitive, { root: "div" });

export interface RunsBlockProps {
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
  onFilterChange?: (filters: RunsBlockFilters) => void;
  onPageChange?: (page: number) => void;
  onBulkCancel?: (ids: string[]) => void;
  onBulkRetry?: (ids: string[]) => void;
  onDelete?: (id: string) => void;
  onRefresh?: () => void;
}

export function RunsBlock({
  rows = [],
  totalRows,
  page = 1,
  pageSize = 10,
  hasMore = false,
  filters,
  refreshMs = 0,
  loading = false,
  error,
  disabled = false,
  onFilterChange,
  onPageChange,
  onBulkCancel,
  onBulkRetry,
  onDelete,
  onRefresh,
}: RunsBlockProps) {
  const [status, setStatus] = useState(filters?.status ?? "");
  const [task, setTask] = useState(filters?.task ?? "");
  const [runner, setRunner] = useState(filters?.runner ?? "");
  const [since, setSince] = useState(filters?.since ?? "");
  const [until, setUntil] = useState(filters?.until ?? "");
  const [selected, setSelected] = useState<string[]>([]);
  const [armedId, setArmedId] = useState<string | null>(null);
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useEffect(() => {
    if (refreshMs <= 0) return;
    const timer = setInterval(() => {
      if (disabledRef.current) return;
      refreshRef.current?.();
    }, refreshMs);
    return () => clearInterval(timer);
  }, [refreshMs]);

  useEffect(
    () => () => {
      if (armTimer.current) clearTimeout(armTimer.current);
    },
    [],
  );

  function emitFilters(next: Partial<RunsBlockFilters>) {
    const base: RunsBlockFilters = {};
    const s = (next.status ?? status).trim();
    const t = (next.task ?? task).trim();
    const r = (next.runner ?? runner).trim();
    const f = (next.since ?? since).trim();
    const u = (next.until ?? until).trim();
    if (s) base.status = s;
    if (t) base.task = t;
    if (r) base.runner = r;
    if (f) base.since = f;
    if (u) base.until = u;
    onFilterChange?.(base);
  }

  function toggle(id: string) {
    if (disabled) return;
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].slice(0, RUNS_BLOCK_MAX_BULK)));
  }

  function armDelete(id: string) {
    if (disabled) return;
    if (armedId === id) {
      if (armTimer.current) clearTimeout(armTimer.current);
      setArmedId(null);
      onDelete?.(id);
      return;
    }
    setArmedId(id);
    if (armTimer.current) clearTimeout(armTimer.current);
    armTimer.current = setTimeout(() => setArmedId(null), 3000);
  }

  const visibleIds = new Set(rows.map((row) => row.id));
  const bulkIds = selected.filter((id) => visibleIds.has(id)).slice(0, RUNS_BLOCK_MAX_BULK);
  const state = loading ? "loading" : error ? "error" : rows.length === 0 ? "empty" : "ready";

  return (
    <Root
      rows={rows}
      totalRows={totalRows ?? rows.length}
      page={page}
      pageSize={pageSize}
      hasMore={hasMore}
      selectedIds={selected}
      loading={loading}
      error={error ?? ""}
      disabled={disabled}
      onRefresh={onRefresh}
      onBulkCancel={onBulkCancel}
      onBulkRetry={onBulkRetry}
      onDelete={onDelete}
      className="sched-runs-block flex flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
    >
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          emitFilters({});
        }}
      >
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Status
          <select
            aria-label="Status filter"
            className="h-8 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
            value={status}
            disabled={disabled}
            onChange={(e) => {
              setStatus(e.target.value);
              emitFilters({ status: e.target.value });
            }}
          >
            {["", "queued", "running", "succeeded", "failed", "cancelled"].map((s) => (
              <option key={s} value={s}>
                {s === "" ? "all" : s}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Task
          <Input
            aria-label="Task filter"
            placeholder="task name"
            className="h-8 w-36 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
            value={task}
            disabled={disabled}
            onValueChange={(value: string) => {
              setTask(value);
              emitFilters({ task: value });
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Runner
          <Input
            aria-label="Runner filter"
            placeholder="runner"
            className="h-8 w-28 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
            value={runner}
            disabled={disabled}
            onValueChange={(value: string) => {
              setRunner(value);
              emitFilters({ runner: value });
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Since
          <Input
            aria-label="Since filter"
            placeholder="ISO-8601"
            className="h-8 w-36 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
            value={since}
            disabled={disabled}
            onValueChange={(value: string) => {
              setSince(value);
              emitFilters({ since: value });
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Until
          <Input
            aria-label="Until filter"
            placeholder="ISO-8601"
            className="h-8 w-36 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
            value={until}
            disabled={disabled}
            onValueChange={(value: string) => {
              setUntil(value);
              emitFilters({ until: value });
            }}
          />
        </label>
        <Button
          type="submit"
          disabled={disabled}
          className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
        >
          Apply filters
        </Button>
      </form>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">{bulkIds.length} selected</span>
        <Button
          type="button"
          disabled={disabled || bulkIds.length === 0}
          className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
          onClick={() => onBulkCancel?.(bulkIds)}
        >
          Cancel selected
        </Button>
        <Button
          type="button"
          disabled={disabled || bulkIds.length === 0}
          className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
          onClick={() => onBulkRetry?.(bulkIds)}
        >
          Retry selected
        </Button>
        <Button
          type="button"
          disabled={disabled}
          className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
          onClick={() => onRefresh?.()}
        >
          Refresh
        </Button>
      </div>

      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading runs…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No runs.</p>
      ) : (
        <div className="flex flex-col">
          {rows.map((row) => (
            <div
              key={row.id}
              data-run-id={row.id}
              data-state={state}
              className="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
            >
              <input
                type="checkbox"
                aria-label={`Select ${row.id}`}
                checked={selected.includes(row.id)}
                disabled={disabled}
                onChange={() => toggle(row.id)}
              />
              <span className="font-medium text-foreground">{row.taskName}</span>
              <span className="text-muted-foreground">{row.status}</span>
              {row.runner ? <span className="text-xs text-muted-foreground">{row.runner}</span> : null}
              <span className="flex-1" />
              <Button
                type="button"
                disabled={disabled}
                className="inline-flex h-7 items-center rounded-[8px] border border-border bg-background px-2 text-xs font-medium text-destructive disabled:opacity-50"
                onClick={() => armDelete(row.id)}
              >
                {armedId === row.id ? "sure?" : "Delete"}
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2 text-sm">
        <Button
          type="button"
          disabled={disabled || page <= 1}
          className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
          onClick={() => onPageChange?.(page - 1)}
        >
          Prev
        </Button>
        <span data-slot="runs-page" className="text-muted-foreground">
          page {page}
        </span>
        <Button
          type="button"
          disabled={disabled || !hasMore}
          className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
          onClick={() => onPageChange?.(page + 1)}
        >
          Next
        </Button>
      </div>
    </Root>
  );
}

export default RunsBlock;
