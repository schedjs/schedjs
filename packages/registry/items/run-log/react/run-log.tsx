/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { useEffect, useRef } from "react";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { Button } from "@ui-sdk/react/button";
import { ChevronDownIcon } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";

type RunLogOptions = {
  entries?: unknown[] | undefined;
  follow?: boolean | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  emptyLabel?: string | undefined;
  onLoadMore?: (() => void) | undefined;
  onFollowChange?: ((follow: boolean) => void) | undefined;
};

function normalizeLog(o: RunLogOptions) {
  const lines = (o.entries ?? []).map((e) => (typeof e === "string" ? e : String((e as { text?: unknown })?.text ?? "")));
  return {
    lines,
    follow: o.follow ?? false,
    loading: o.loading ?? false,
    errorText: typeof o.error === "string" ? o.error : "",
    emptyLabel: o.emptyLabel ?? "No log entries.",
  };
}

const runLogPrimitive = definePrimitive({
  name: "run-log",
  options: {
    entries: "value",
    follow: "boolean",
    loading: "boolean",
    error: "string",
    emptyLabel: "string",
    onLoadMore: "action",
    onFollowChange: "action",
  },
  state: (options: RunLogOptions) => normalizeLog(options),
  sync: (options: RunLogOptions) => normalizeLog(options),
  api: (context) => ({
    items: () =>
      context.store.get().lines.slice(0, 200).map((line, index) => ({ value: `line-${index}`, label: line.slice(0, 80) || `line ${index + 1}` })),
    setFollow(follow: boolean) {
      const next = follow === true;
      context.store.set({ follow: next });
      context.options().onFollowChange?.(next);
    },
    toggleFollow() {
      const next = !context.store.get().follow;
      context.store.set({ follow: next });
      context.options().onFollowChange?.(next);
    },
    loadMore() {
      context.options().onLoadMore?.();
    },
  }),
  slots: (slot) => ({
    root: slot({
      role: "log",
      attrs: (state) => ({
        "data-state": state.loading ? "loading" : state.errorText ? "error" : state.lines.length === 0 ? "empty" : "ready",
        "data-follow": String(state.follow),
        "data-count": String(state.lines.length),
        "aria-label": "Run log",
      }),
    }),
  }),
  agent: { actions: ["setFollow", "toggleFollow", "loadMore"], items: (api) => api.items() },
});

const { Root } = createParts(runLogPrimitive, { root: "div" });

export interface RunLogProps {
  entries?: Array<string | { text: string }>;
  follow?: boolean;
  virtual?: boolean;
  height?: number;
  loading?: boolean;
  error?: string;
  emptyLabel?: string;
  onLoadMore?: () => void;
  onFollowChange?: (follow: boolean) => void;
}

export function RunLog({
  entries = [],
  follow = false,
  virtual = true,
  height = 240,
  loading = false,
  error,
  emptyLabel = "No log entries.",
  onLoadMore,
  onFollowChange,
}: RunLogProps) {
  const lines = entries.map((e) => (typeof e === "string" ? e : e.text));
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 20,
    overscan: 5,
    initialRect: { width: 600, height },
    observeElementRect: (_instance: unknown, cb: (rect: { width: number; height: number }) => void) => {
      cb({ width: 600, height });
      return () => {};
    },
  });
  const items = virtual ? virtualizer.getVirtualItems() : lines.map((_, index) => ({ index, key: index, start: index * 20 }));

  useEffect(() => {
    if (follow && scrollRef.current) {
      scrollRef.current.scrollTop = Math.max(0, lines.length * 20 - height);
    }
  }, [follow, lines.length, height]);

  return (
    <Root
      entries={lines}
      follow={follow}
      loading={loading}
      error={error ?? ""}
      emptyLabel={emptyLabel}
      onLoadMore={onLoadMore}
      onFollowChange={onFollowChange}
      className="sched-run-log flex flex-col gap-2"
    >
      <div className="flex items-center gap-2 text-sm">
        <Button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-foreground"
          aria-pressed={follow}
          onClick={() => onFollowChange?.(!follow)}
        >
          <ChevronDownIcon aria-hidden="true" className="inline size-3" />
          {follow ? "Following" : "Follow"}
        </Button>
        {onLoadMore ? (
          <Button type="button" className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-foreground" onClick={() => onLoadMore()}>
            Load more
          </Button>
        ) : null}
        <span className="text-muted-foreground">{lines.length} lines</span>
      </div>
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">Loading log…</p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">{error}</p>
      ) : lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">{emptyLabel}</p>
      ) : (
        <div
          ref={scrollRef}
          data-slot="run-log-scroll"
          role="log"
          tabIndex={0}
          aria-label="Run log lines"
          className="overflow-auto rounded-md border border-border bg-muted font-mono text-sm"
          style={{ height: `${height}px` }}
        >
          <div data-slot="run-log-canvas" style={{ height: `${lines.length * 20}px`, position: "relative" }}>
            {items.map((item) => (
              <div
                key={item.index}
                data-line-index={item.index}
                className="whitespace-pre px-3 text-foreground"
                style={{ position: "absolute", top: 0, left: 0, right: 0, height: "20px", transform: `translateY(${item.start}px)` }}
              >
                {lines[item.index]}
              </div>
            ))}
          </div>
        </div>
      )}
    </Root>
  );
}

export default RunLog;
