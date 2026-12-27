/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import {
  clampProgress,
  isRunStatus,
  isRetry,
  runStatusTone,
  statusLabel,
  type RunStatus as RunStatusValue,
  type RunStatusTone,
} from "@schedjs/ui-headless";

type RunStatusOptions = {
  status?: string;
  attempt?: number;
  retryOf?: string;
  progress?: number;
  size?: string;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
};

const OPTION_KINDS = {
  status: "string",
  attempt: "number",
  retryOf: "string",
  progress: "number",
  size: "string",
  loading: "boolean",
  error: "string",
  disabled: "boolean",
} as const;

function normalizeState(o: RunStatusOptions) {
  return {
    status: isRunStatus(o.status) ? o.status : "queued",
    attempt: typeof o.attempt === "number" && o.attempt >= 1 ? Math.floor(o.attempt) : 1,
    retry: typeof o.retryOf === "string" && o.retryOf.length > 0,
    progress: typeof o.progress === "number" && o.progress >= 0 ? clampProgress(o.progress) : null,
    size: o.size === "sm" || o.size === "lg" ? o.size : "md",
    loading: o.loading ?? false,
    error: typeof o.error === "string" ? o.error : "",
    disabled: o.disabled ?? false,
  };
}

const runStatusPrimitive = definePrimitive({
  name: "run-status",
  options: OPTION_KINDS,
  state: (options: RunStatusOptions) => normalizeState(options),
  sync: (options: RunStatusOptions) => normalizeState(options),
  api: () => ({}),
  slots: (slot) => ({
    root: slot({
      role: "status",
      attrs: (state) => ({
        "data-status": state.status,
        "data-tone": runStatusTone(state.status),
        "data-size": state.size,
        "data-state": state.loading ? "loading" : state.error ? "error" : state.disabled ? "disabled" : "ready",
        "aria-label": `Run status: ${state.loading ? "loading" : state.error ? "error" : statusLabel(state.status)}`,
      }),
    }),
    progress: slot({
      // progress only while actually running: terminal statuses (succeeded/failed/cancelled)
      // and queued never show the stripe (task:5856)
      present: (state) => state.progress !== null && !state.loading && !state.error && state.status === "running",
      attrs: (state) => ({
        "data-slot": "run-status-progress",
        role: "progressbar",
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-valuenow": String(state.progress ?? 0),
        "aria-label": `${statusLabel(state.status)} progress`,
      }),
    }),
  }),
  agent: { actions: [] },
});

const { Root, Progress } = createParts(runStatusPrimitive, { root: "div", progress: "div" });

const TONE_CLASSES: Record<RunStatusTone, string> = {
  muted: "border-border bg-muted text-muted-foreground",
  info: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200",
  success: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  error: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200",
  neutral: "border-border bg-secondary text-secondary-foreground",
};

const SIZE_CLASSES: Record<string, string> = {
  sm: "px-1.5 py-0 text-xs",
  md: "px-2 py-0.5 text-xs",
  lg: "px-2.5 py-0.5 text-sm",
};

export interface RunStatusProps {
  status?: RunStatusValue;
  attempt?: number;
  retryOf?: string;
  progress?: number;
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  error?: string;
  disabled?: boolean;
}

export function RunStatus({
  status = "queued",
  attempt = 1,
  retryOf,
  progress,
  size = "md",
  loading = false,
  error,
  disabled = false,
}: RunStatusProps) {
  const value: RunStatusValue = isRunStatus(status) ? status : "queued";
  const pct = clampProgress(progress) ?? 0;
  const tone = runStatusTone(value);
  const text = loading
    ? "Loading…"
    : error
      ? error
      : isRetry({ attempt, retryOf })
        ? `${statusLabel(value)} · attempt ${attempt} · retry`
        : statusLabel(value);
  return (
    <Root
      status={value}
      attempt={attempt}
      retryOf={retryOf ?? ""}
      progress={progress ?? -1}
      size={size}
      loading={loading}
      error={error ?? ""}
      disabled={disabled}
      className={`sched-run-status inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border font-medium before:inline-block before:size-1.5 before:shrink-0 before:rounded-full before:bg-current ${TONE_CLASSES[tone]} ${SIZE_CLASSES[size] ?? SIZE_CLASSES.md}`}
    >
      <span data-slot="run-status-label">{text}</span>
      <Progress className="h-1 w-12 overflow-hidden rounded-full bg-current/20">
        <span
          data-slot="run-status-progress-fill"
          aria-hidden="true"
          className="block h-full rounded-full bg-current transition-[width]"
          style={{ width: `${pct}%` }}
        />
      </Progress>
    </Root>
  );
}

export default RunStatus;
