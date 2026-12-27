/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { Button } from "@ui-sdk/react/button";
import { clampProgress } from "@schedjs/ui-headless";

export interface QueueSnapshot {
  active?: number;
  queued?: number;
  paused?: boolean;
  concurrency?: number;
  progress?: number | null;
}

type QueueHealthOptions = {
  active?: number | undefined;
  queued?: number | undefined;
  paused?: boolean | undefined;
  concurrency?: number | undefined;
  progress?: number | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  disabled?: boolean | undefined;
  onPause?: (() => void) | undefined;
  onResume?: (() => void) | undefined;
};

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function normalizeQueue(o: QueueHealthOptions) {
  return {
    active: count(o.active),
    queued: count(o.queued),
    concurrency: count(o.concurrency),
    paused: o.paused ?? false,
    progress: typeof o.progress === "number" && Number.isFinite(o.progress) ? clampProgress(o.progress) : null,
    loading: o.loading ?? false,
    errorText: typeof o.error === "string" ? o.error : "",
    disabled: o.disabled ?? false,
  };
}

const queueHealthPrimitive = definePrimitive({
  name: "queue-health",
  options: {
    active: "number",
    queued: "number",
    paused: "boolean",
    concurrency: "number",
    progress: "number",
    loading: "boolean",
    error: "string",
    disabled: "boolean",
    onPause: "action",
    onResume: "action",
  },
  state: (options: QueueHealthOptions) => normalizeQueue(options),
  sync: (options: QueueHealthOptions) => normalizeQueue(options),
  api: (context) => ({
    pause() {
      if (context.options().disabled) return;
      context.store.set({ paused: true });
      context.options().onPause?.();
    },
    resume() {
      if (context.options().disabled) return;
      context.store.set({ paused: false });
      context.options().onResume?.();
    },
  }),
  slots: (slot) => ({
    root: slot({
      role: "group",
      attrs: (state) => ({
        "data-state": state.loading
          ? "loading"
          : state.errorText
            ? "error"
            : state.paused
              ? "paused"
              : state.active === 0 && state.queued === 0
                ? "empty"
                : "ready",
        "data-paused": String(state.paused),
        "data-disabled": state.disabled ? "" : undefined,
        "aria-label": "Queue health",
      }),
    }),
    progress: slot({
      present: (state) => state.progress !== null && !state.loading && !state.errorText,
      attrs: (state) => ({
        "data-slot": "queue-health-progress",
        role: "progressbar",
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-valuenow": String(state.progress ?? 0),
        "aria-label": "Queue progress",
      }),
    }),
  }),
  agent: { actions: ["pause", "resume"] },
});

const { Root, Progress } = createParts(queueHealthPrimitive, { root: "div", progress: "div" });

export interface QueueHealthProps {
  queue?: QueueSnapshot | null;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
  onPause?: () => void;
  onResume?: () => void;
}

export function QueueHealth({
  queue,
  loading = false,
  error,
  disabled = false,
  onPause,
  onResume,
}: QueueHealthProps) {
  const active = count(queue?.active);
  const queued = count(queue?.queued);
  const concurrency = count(queue?.concurrency);
  const paused = queue?.paused ?? false;
  const progress = typeof queue?.progress === "number" ? queue.progress : undefined;
  const pct = clampProgress(progress) ?? 0;
  const empty = !loading && !error && !paused && active === 0 && queued === 0;
  return (
    <Root
      active={active}
      queued={queued}
      paused={paused}
      concurrency={concurrency}
      progress={progress ?? -1}
      loading={loading}
      error={error ?? ""}
      disabled={disabled}
      onPause={onPause}
      onResume={onResume}
      className="sched-queue-health flex max-w-md flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">Queue</span>
        <span data-slot="queue-health-state" className="text-xs font-medium text-muted-foreground">
          {loading ? "Loading…" : paused ? "paused" : "active"}
        </span>
      </div>
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading queue…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : (
        <>
          <dl className="flex flex-wrap gap-4 text-sm">
            <div className="flex flex-col">
              <dt className="text-xs text-muted-foreground">Active</dt>
              <dd data-slot="queue-active" className="font-medium text-foreground">{active}</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-muted-foreground">Queued</dt>
              <dd data-slot="queue-queued" className="font-medium text-foreground">{queued}</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-muted-foreground">Concurrency</dt>
              <dd data-slot="queue-concurrency" className="font-medium text-foreground">{concurrency}</dd>
            </div>
          </dl>
          <Progress className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <span
              data-slot="queue-health-progress-fill"
              aria-hidden="true"
              className="block h-full rounded-full bg-primary transition-[width]"
              style={{ width: `${pct}%` }}
            />
          </Progress>
          {empty ? <p className="text-sm text-muted-foreground">Queue is empty.</p> : null}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              disabled={disabled || paused}
              className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
              onClick={() => onPause?.()}
            >
              Pause
            </Button>
            <Button
              type="button"
              disabled={disabled || !paused}
              className="inline-flex h-8 items-center rounded-[9px] border border-primary bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-50"
              onClick={() => onResume?.()}
            >
              Resume
            </Button>
          </div>
        </>
      )}
    </Root>
  );
}

export default QueueHealth;
