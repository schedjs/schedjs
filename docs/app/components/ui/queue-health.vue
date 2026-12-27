<!--
  Provenance: origin=own-work, license=MIT
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";
import { clampProgress } from "@schedjs/ui-headless";

export interface QueueSnapshot {
  active?: number;
  queued?: number;
  paused?: boolean;
  concurrency?: number;
  progress?: number | null;
}

type QueueHealthOptions = {
  active?: number;
  queued?: number;
  paused?: boolean;
  concurrency?: number;
  progress?: number;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
  onPause?: () => void;
  onResume?: () => void;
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

export const { Root: QueueHealthRoot, Progress: QueueHealthProgress } = createParts(queueHealthPrimitive, {
  root: "div",
  progress: "div",
});
</script>

<script setup lang="ts">
import { computed } from "vue";
import { Button } from "@ui-sdk/vue/button";

export interface Props {
  queue?: QueueSnapshot | null;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  disabled: false,
});
const emit = defineEmits<{
  (event: "pause"): void;
  (event: "resume"): void;
}>();

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

const active = computed(() => count(props.queue?.active));
const queued = computed(() => count(props.queue?.queued));
const concurrency = computed(() => count(props.queue?.concurrency));
const paused = computed(() => props.queue?.paused ?? false);
const progress = computed(() => (typeof props.queue?.progress === "number" ? props.queue?.progress : undefined));
const pct = computed(() => clampProgress(progress.value) ?? 0);
const empty = computed(() => !props.loading && !props.error && !paused.value && active.value === 0 && queued.value === 0);
</script>

<template>
  <QueueHealthRoot
    :active="active"
    :queued="queued"
    :paused="paused"
    :concurrency="concurrency"
    :progress="progress ?? -1"
    :loading="loading"
    :error="error ?? ''"
    :disabled="disabled"
    :on-pause="() => emit('pause')"
    :on-resume="() => emit('resume')"
    class="sched-queue-health flex max-w-md flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
  >
    <div class="flex items-center justify-between gap-2">
      <span class="text-sm font-medium text-foreground">Queue</span>
      <span data-slot="queue-health-state" class="text-xs font-medium text-muted-foreground">
        {{ loading ? "Loading…" : paused ? "paused" : "active" }}
      </span>
    </div>
    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading queue…</p>
    <p v-else-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <template v-else>
      <dl class="flex flex-wrap gap-4 text-sm">
        <div class="flex flex-col">
          <dt class="text-xs text-muted-foreground">Active</dt>
          <dd data-slot="queue-active" class="font-medium text-foreground">{{ active }}</dd>
        </div>
        <div class="flex flex-col">
          <dt class="text-xs text-muted-foreground">Queued</dt>
          <dd data-slot="queue-queued" class="font-medium text-foreground">{{ queued }}</dd>
        </div>
        <div class="flex flex-col">
          <dt class="text-xs text-muted-foreground">Concurrency</dt>
          <dd data-slot="queue-concurrency" class="font-medium text-foreground">{{ concurrency }}</dd>
        </div>
      </dl>
      <QueueHealthProgress class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <span
          data-slot="queue-health-progress-fill"
          aria-hidden="true"
          class="block h-full rounded-full bg-primary transition-[width]"
          :style="{ width: pct + '%' }"
        />
      </QueueHealthProgress>
      <p v-if="empty" class="text-sm text-muted-foreground">Queue is empty.</p>
      <div class="flex items-center gap-2">
        <Button
          type="button"
          :disabled="disabled || paused"
          class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
          @click="emit('pause')"
        >
          Pause
        </Button>
        <Button
          type="button"
          :disabled="disabled || !paused"
          class="inline-flex h-8 items-center rounded-[9px] border border-primary bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-50"
          @click="emit('resume')"
        >
          Resume
        </Button>
      </div>
    </template>
  </QueueHealthRoot>
</template>
