<!--
  Provenance: origin=own-work, license=MIT
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

export interface WebhookDeliveryRow {
  id: string;
  webhookId?: string;
  status: string;
  attempts: number;
  at?: string;
  durationMs?: number;
}

type WebhookDeliveriesOptions = {
  deliveries?: WebhookDeliveryRow[];
  status?: string;
  page?: number;
  hasMore?: boolean;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
  onStatusChange?: (status: string) => void;
  onPageChange?: (page: number) => void;
  onRefresh?: () => void;
};

export const DELIVERY_STATUSES = ["", "pending", "delivered", "failed", "retrying"] as const;

function normalizeDeliveries(o: WebhookDeliveriesOptions) {
  const deliveries = Array.isArray(o.deliveries) ? o.deliveries : [];
  return {
    deliveries,
    status: typeof o.status === "string" ? o.status : "",
    page: typeof o.page === "number" && o.page >= 1 ? Math.floor(o.page) : 1,
    hasMore: o.hasMore ?? false,
    loading: o.loading ?? false,
    errorText: typeof o.error === "string" ? o.error : "",
    disabled: o.disabled ?? false,
  };
}

const webhookDeliveriesPrimitive = definePrimitive({
  name: "webhook-deliveries",
  options: {
    deliveries: "value",
    status: "string",
    page: "number",
    hasMore: "boolean",
    loading: "boolean",
    error: "string",
    disabled: "boolean",
    onStatusChange: "action",
    onPageChange: "action",
    onRefresh: "action",
  },
  state: (options: WebhookDeliveriesOptions) => normalizeDeliveries(options),
  sync: (options: WebhookDeliveriesOptions) => normalizeDeliveries(options),
  api: (context) => ({
    setStatus(status: string) {
      const next = String(status ?? "");
      context.store.set({ status: next, page: 1 });
      context.options().onStatusChange?.(next);
      context.options().onPageChange?.(1);
    },
    nextPage() {
      const current = context.store.get();
      if (current.hasMore && !current.disabled) {
        context.store.set({ page: current.page + 1 });
        context.options().onPageChange?.(current.page + 1);
      }
    },
    prevPage() {
      const current = context.store.get();
      if (current.page > 1 && !current.disabled) {
        context.store.set({ page: current.page - 1 });
        context.options().onPageChange?.(current.page - 1);
      }
    },
    refresh() {
      context.options().onRefresh?.();
    },
  }),
  slots: (slot) => ({
    root: slot({
      role: "region",
      attrs: (state) => ({
        "data-state": state.loading ? "loading" : state.errorText ? "error" : state.deliveries.length === 0 ? "empty" : "ready",
        "data-count": String(state.deliveries.length),
        "aria-label": "Webhook deliveries",
      }),
    }),
  }),
  agent: { actions: ["setStatus", "nextPage", "prevPage", "refresh"] },
});

export const { Root: WebhookDeliveriesRoot } = createParts(webhookDeliveriesPrimitive, { root: "div" });
</script>

<script setup lang="ts">
import { computed } from "vue";
import { Button } from "@ui-sdk/vue/button";

export interface Props {
  deliveries?: WebhookDeliveryRow[];
  status?: string;
  page?: number;
  hasMore?: boolean;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  deliveries: () => [],
  status: "",
  page: 1,
  hasMore: false,
  loading: false,
  disabled: false,
});
const emit = defineEmits<{
  (event: "statusChange", status: string): void;
  (event: "pageChange", page: number): void;
  (event: "refresh"): void;
}>();

const state = computed(() =>
  props.loading ? "loading" : props.error ? "error" : props.deliveries.length === 0 ? "empty" : "ready",
);
</script>

<template>
  <WebhookDeliveriesRoot
    :deliveries="deliveries"
    :status="status"
    :page="page"
    :has-more="hasMore"
    :loading="loading"
    :error="error ?? ''"
    :disabled="disabled"
    :on-status-change="(value: string) => emit('statusChange', value)"
    :on-page-change="(value: number) => emit('pageChange', value)"
    :on-refresh="() => emit('refresh')"
    class="sched-webhook-deliveries flex flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
  >
    <div class="flex flex-wrap items-end gap-2">
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Status
        <select
          aria-label="Delivery status filter"
          class="h-8 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
          :value="status"
          :disabled="disabled"
          @change="(e: Event) => { emit('statusChange', (e.target as HTMLSelectElement).value); emit('pageChange', 1); }"
        >
          <option v-for="s in DELIVERY_STATUSES" :key="s" :value="s">{{ s === "" ? "all" : s }}</option>
        </select>
      </label>
      <Button
        type="button"
        :disabled="disabled"
        class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
        @click="emit('refresh')"
      >
        Refresh
      </Button>
    </div>

    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading deliveries…</p>
    <p v-else-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-else-if="deliveries.length === 0" class="text-sm text-muted-foreground">No deliveries.</p>
    <div v-else class="flex flex-col" :data-state="state">
      <div class="flex items-center gap-2 border-b border-border pb-1 text-xs text-muted-foreground">
        <span class="min-w-28">Delivery</span>
        <span class="min-w-20">Status</span>
        <span class="min-w-16">Attempts</span>
        <span class="min-w-40">At</span>
      </div>
      <div
        v-for="d in deliveries"
        :key="d.id"
        :data-delivery-id="d.id"
        class="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
      >
        <span class="min-w-28 font-mono text-xs text-foreground">{{ d.id }}</span>
        <span class="min-w-20 text-foreground">{{ d.status }}</span>
        <span class="min-w-16 text-muted-foreground">{{ d.attempts }}</span>
        <span class="min-w-40 text-xs text-muted-foreground">{{ d.at ?? "—" }}</span>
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
      <span data-slot="deliveries-page" class="text-muted-foreground">page {{ page }}</span>
      <Button
        type="button"
        :disabled="disabled || !hasMore"
        class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
        @click="emit('pageChange', page + 1)"
      >
        Next
      </Button>
    </div>
  </WebhookDeliveriesRoot>
</template>
