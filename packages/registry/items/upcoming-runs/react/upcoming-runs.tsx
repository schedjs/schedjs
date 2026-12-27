/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { nextRuns, validateCron } from "@schedjs/ui-headless";

type UpcomingRunsOptions = {
  cron?: string | undefined;
  schedule?: string | undefined;
  timezone?: string | undefined;
  count?: number | undefined;
  from?: Date | number | string | null | undefined;
  emptyLabel?: string | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
};

function computeUpcoming(o: UpcomingRunsOptions) {
  const expression = (o.cron ?? o.schedule ?? "").trim();
  const timezone = o.timezone ?? "UTC";
  const count = typeof o.count === "number" && o.count >= 1 ? Math.floor(o.count) : 5;
  const loading = o.loading ?? false;
  const explicitError = typeof o.error === "string" ? o.error : "";
  const emptyLabel = o.emptyLabel ?? "No upcoming runs";
  if (loading) {
    return { expression, timezone, count, loading, emptyLabel, state: "loading", error: "", runs: [] as string[] };
  }
  if (explicitError.length > 0) {
    return { expression, timezone, count, loading, emptyLabel, state: "error", error: explicitError, runs: [] as string[] };
  }
  if (expression.length === 0) {
    return { expression, timezone, count, loading, emptyLabel, state: "empty", error: "", runs: [] as string[] };
  }
  const validation = validateCron(expression, { timezone });
  if (!validation.ok) {
    return {
      expression,
      timezone,
      count,
      loading,
      emptyLabel,
      state: "error",
      error: validation.error ?? "Invalid cron expression",
      runs: [] as string[],
    };
  }
  const from = o.from === undefined || o.from === null ? undefined : new Date(o.from);
  let dates: Date[] = [];
  try {
    dates = nextRuns(expression, { count, timezone, from });
  } catch (err) {
    return {
      expression,
      timezone,
      count,
      loading,
      emptyLabel,
      state: "error",
      error: err instanceof Error ? err.message : String(err),
      runs: [] as string[],
    };
  }
  if (dates.length === 0) {
    return { expression, timezone, count, loading, emptyLabel, state: "empty", error: "", runs: [] as string[] };
  }
  return {
    expression,
    timezone,
    count,
    loading,
    emptyLabel,
    state: "ready",
    error: "",
    runs: dates.map((d) => d.toISOString()),
  };
}

// One timestamp format everywhere: UTC "YYYY-MM-DD HH:MM:SSZ".
function formatRunDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 19).replace("T", " ")}Z`;
}

const upcomingRunsPrimitive = definePrimitive({
  name: "upcoming-runs",
  options: {
    cron: "string",
    schedule: "string",
    timezone: "string",
    count: "number",
    from: "value",
    emptyLabel: "string",
    loading: "boolean",
    error: "string",
  },
  state: (options: UpcomingRunsOptions) => computeUpcoming(options),
  sync: (options: UpcomingRunsOptions) => computeUpcoming(options),
  api: (context) => ({
    list: () => (context.store.get().runs as string[]).map((iso) => ({ value: iso, label: iso })),
  }),
  slots: (slot) => ({
    root: slot({
      role: "list",
      attrs: (state) => ({
        "data-state": state.state,
        "data-count": String(state.runs.length),
        "aria-label": `Upcoming runs: ${state.expression || "none"}`,
      }),
    }),
  }),
  agent: { actions: [], items: (api) => api.list() },
});

const { Root } = createParts(upcomingRunsPrimitive, { root: "ul" });

export interface UpcomingRunsProps {
  cron?: string;
  /** @deprecated use cron */
  schedule?: string;
  timezone?: string;
  count?: number;
  from?: Date | number | string;
  emptyLabel?: string;
  loading?: boolean;
  error?: string;
}

export function UpcomingRuns({
  cron,
  schedule,
  timezone = "UTC",
  count = 5,
  from,
  emptyLabel = "No upcoming runs",
  loading = false,
  error,
}: UpcomingRunsProps) {
  const view = computeUpcoming({ cron, schedule, timezone, count, from, emptyLabel, loading, error });
  return (
    <Root
      cron={cron ?? ""}
      schedule={schedule ?? ""}
      timezone={timezone}
      count={count}
      from={from ?? null}
      emptyLabel={emptyLabel}
      loading={loading}
      error={error ?? ""}
      className="sched-upcoming-runs flex flex-col gap-1 text-sm text-muted-foreground"
    >
      {view.state === "loading" ? (
        <li role="status" className="text-muted-foreground">Loading upcoming runs…</li>
      ) : view.state === "error" ? (
        <li role="alert" className="text-destructive">{view.error}</li>
      ) : view.state === "empty" ? (
        <li className="text-muted-foreground">{view.emptyLabel}</li>
      ) : (
        view.runs.map((iso) => (
          <li key={iso} className="flex items-center gap-2">
            <time dateTime={iso}>{formatRunDate(iso)}</time>
          </li>
        ))
      )}
    </Root>
  );
}

export default UpcomingRuns;
