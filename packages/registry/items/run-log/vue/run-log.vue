<!--
  Provenance: origin=own-work, license=MIT
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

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

export const { Root: RunLogRoot } = createParts(runLogPrimitive, { root: "div" });
</script>

<script setup lang="ts">
import { computed, getCurrentInstance, ref, watch } from "vue";
import { Button } from "@ui-sdk/vue/button";
import { ChevronDownIcon } from "@lucide/vue";
import { useVirtualizer } from "@tanstack/vue-virtual";

export interface Props {
  entries?: Array<string | { text: string }>;
  follow?: boolean;
  virtual?: boolean;
  height?: number;
  loading?: boolean;
  error?: string;
  emptyLabel?: string;
}
const props = withDefaults(defineProps<Props>(), {
  entries: () => [],
  follow: false,
  virtual: true,
  height: 240,
  loading: false,
  emptyLabel: "No log entries.",
});
const emit = defineEmits<{
  (event: "loadMore"): void;
  (event: "followChange", follow: boolean): void;
}>();

// React parity: the "Load more" button renders only when the consumer passed
// an onLoadMore handler (React checks `onLoadMore ? ... : null`).
const instance = getCurrentInstance();
const hasLoadMore = computed(() => typeof instance?.vnode.props?.onLoadMore === "function");

const lines = computed(() => props.entries.map((e) => (typeof e === "string" ? e : e.text)));
const scrollRef = ref<HTMLElement | null>(null);
const virtualizer = useVirtualizer(
  computed(() => {
    const scrollElement = scrollRef.value;
    return {
    count: lines.value.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => 20,
    overscan: 5,
    initialRect: { width: 600, height: props.height },
    observeElementRect: (_instance: unknown, cb: (rect: { width: number; height: number }) => void) => {
      cb({ width: 600, height: props.height });
      return () => {};
    },
    };
  }),
);
const items = computed(() =>
  props.virtual
    ? virtualizer.value.getVirtualItems().map((v) => ({ index: v.index, start: v.start }))
    : lines.value.map((_, index) => ({ index, start: index * 20 })),
);
watch(
  () => [props.follow, lines.value.length] as const,
  ([follow]) => {
    if (follow && scrollRef.value) {
      scrollRef.value.scrollTop = Math.max(0, lines.value.length * 20 - props.height);
    }
  },
);
</script>

<template>
  <RunLogRoot
    :entries="lines"
    :follow="follow"
    :loading="loading"
    :error="error ?? ''"
    :empty-label="emptyLabel"
    :on-load-more="() => emit('loadMore')"
    :on-follow-change="(next: boolean) => emit('followChange', next)"
    class="sched-run-log flex flex-col gap-2"
  >
    <div class="flex items-center gap-2 text-sm">
      <Button
        type="button"
        class="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-foreground"
        :aria-pressed="follow"
        @click="emit('followChange', !follow)"
      >
        <ChevronDownIcon aria-hidden="true" class="inline size-3" />
        {{ follow ? "Following" : "Follow" }}
      </Button>
      <Button
        v-if="hasLoadMore"
        type="button"
        class="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-foreground"
        @click="emit('loadMore')"
      >
        Load more
      </Button>
      <span class="text-muted-foreground">{{ lines.length }} lines</span>
    </div>
    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading log…</p>
    <p v-else-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-else-if="lines.length === 0" class="text-sm text-muted-foreground">{{ emptyLabel }}</p>
    <div
      v-else
      ref="scrollRef"
      data-slot="run-log-scroll"
      role="log"
      tabindex="0"
      aria-label="Run log lines"
      class="overflow-auto rounded-md border border-border bg-muted font-mono text-sm"
      :style="{ height: height + 'px' }"
    >
      <div data-slot="run-log-canvas" :style="{ height: lines.length * 20 + 'px', position: 'relative' }">
        <div
          v-for="item in items"
          :key="item.index"
          :data-line-index="item.index"
          class="whitespace-pre px-3 text-foreground"
          :style="{ position: 'absolute', top: 0, left: 0, right: 0, height: '20px', transform: 'translateY(' + item.start + 'px)' }"
        >
          {{ lines[item.index] }}
        </div>
      </div>
    </div>
  </RunLogRoot>
</template>
