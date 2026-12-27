<!--
  Provenance: origin=own-work, license=MIT
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";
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

export const { Root: UpcomingRunsRoot } = createParts(upcomingRunsPrimitive, { root: "ul" });
</script>

<script setup lang="ts">
import { computed } from "vue";

export interface Props {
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

const props = withDefaults(defineProps<Props>(), {
  timezone: "UTC",
  count: 5,
  emptyLabel: "No upcoming runs",
  loading: false,
});

const view = computed(() =>
  computeUpcoming({
    cron: props.cron,
    schedule: props.schedule,
    timezone: props.timezone,
    count: props.count,
    from: props.from,
    emptyLabel: props.emptyLabel,
    loading: props.loading,
    error: props.error,
  }),
);
</script>

<template>
  <UpcomingRunsRoot
    :cron="cron ?? ''"
    :schedule="schedule ?? ''"
    :timezone="timezone"
    :count="count"
    :from="from ?? null"
    :empty-label="emptyLabel"
    :loading="loading"
    :error="error ?? ''"
    class="sched-upcoming-runs flex flex-col gap-1 text-sm text-muted-foreground"
  >
    <li v-if="view.state === 'loading'" role="status" class="text-muted-foreground">Loading upcoming runs…</li>
    <li v-else-if="view.state === 'error'" role="alert" class="text-destructive">{{ view.error }}</li>
    <li v-else-if="view.state === 'empty'" class="text-muted-foreground">{{ view.emptyLabel }}</li>
    <template v-else>
      <li v-for="iso in view.runs" :key="iso" class="flex items-center gap-2">
        <time :datetime="iso">{{ formatRunDate(iso) }}</time>
      </li>
    </template>
  </UpcomingRunsRoot>
</template>
