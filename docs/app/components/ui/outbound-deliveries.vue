<!--
  Provenance: origin=own-work, license=MIT
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

export interface OutboundDeliveryFilter {
  subscriptionId?: string;
  status?: string;
  eventType?: string;
}

export interface OutboundDeliveryRow {
  id: string;
  eventId?: string;
  subscriptionId: string;
  status: string;
  attempts: number;
  lastStatusCode?: number | null;
  lastError?: string | null;
  nextAttemptAt?: string | null;
  createdAt?: string | null;
}

export interface OutboundDeliveryAttempt {
  n: number;
  at: string;
  statusCode?: number | null;
  durationMs?: number | null;
  error?: string | null;
  responseBody?: string | null;
}

export interface OutboundDeliveryEvent {
  id: string;
  type: string;
  occurredAt: string;
  payload?: unknown;
}

export interface OutboundDeliveryDetail extends OutboundDeliveryRow {
  attemptLog?: OutboundDeliveryAttempt[];
  event?: OutboundDeliveryEvent | null;
}

export interface OutboundSubscriptionOption {
  id: string;
  url: string;
}

type OutboundDeliveriesOptions = {
  deliveries?: OutboundDeliveryRow[];
  subscriptions?: OutboundSubscriptionOption[];
  filter?: OutboundDeliveryFilter;
  detail?: OutboundDeliveryDetail | null;
  hasMore?: boolean;
  loading?: boolean;
  error?: string;
  canMutate?: boolean;
  busy?: boolean;
  onFilterChange?: (filter: OutboundDeliveryFilter) => void;
  onSelect?: (id: string) => void;
  onLoadMore?: () => void;
  onRefresh?: () => void;
  onResubmit?: (id: string) => void;
  onDiscard?: (id: string) => void;
};

export const OUTBOUND_DELIVERY_STATUSES = ["", "pending", "inflight", "delivered", "dead", "cancelled", "discarded"] as const;

function normalizeFilter(source: OutboundDeliveryFilter | null | undefined): OutboundDeliveryFilter {
  const src = source && typeof source === "object" ? source : {};
  const out: OutboundDeliveryFilter = {};
  if (typeof src.subscriptionId === "string" && src.subscriptionId.length > 0) out.subscriptionId = src.subscriptionId;
  if (typeof src.status === "string" && src.status.length > 0) out.status = src.status;
  if (typeof src.eventType === "string" && src.eventType.trim().length > 0) out.eventType = src.eventType.trim();
  return out;
}

function normalizeDeliveries(o: OutboundDeliveriesOptions) {
  const deliveries = Array.isArray(o.deliveries) ? o.deliveries : [];
  const subscriptions = Array.isArray(o.subscriptions) ? o.subscriptions : [];
  return {
    deliveries,
    subscriptions,
    filter: normalizeFilter(o.filter),
    detail: o.detail ?? null,
    hasMore: o.hasMore ?? false,
    loading: o.loading ?? false,
    errorText: typeof o.error === "string" ? o.error : "",
    canMutate: o.canMutate ?? true,
    busy: o.busy ?? false,
  };
}

function attemptLine(entry: OutboundDeliveryAttempt): string {
  const status = entry.statusCode === null || entry.statusCode === undefined ? "—" : String(entry.statusCode);
  const duration = entry.durationMs === null || entry.durationMs === undefined ? "—" : `${entry.durationMs}ms`;
  const err = entry.error ?? "—";
  const body = entry.responseBody ?? "—";
  return `#${entry.n} ${entry.at} status=${status} duration=${duration} error=${err} body=${body}`;
}

const outboundDeliveriesPrimitive = definePrimitive({
  name: "outbound-deliveries",
  options: {
    deliveries: "value",
    subscriptions: "value",
    filter: "value",
    detail: "value",
    hasMore: "boolean",
    loading: "boolean",
    error: "string",
    canMutate: "boolean",
    busy: "boolean",
    onFilterChange: "action",
    onSelect: "action",
    onLoadMore: "action",
    onRefresh: "action",
    onResubmit: "action",
    onDiscard: "action",
  },
  state: (options: OutboundDeliveriesOptions) => normalizeDeliveries(options),
  sync: (options: OutboundDeliveriesOptions) => normalizeDeliveries(options),
  api: (context) => ({
    refresh() {
      if (context.store.get().busy) return;
      context.options().onRefresh?.();
    },
    setStatus(status: string) {
      const current = context.store.get();
      if (current.busy) return;
      const next = normalizeFilter({ ...current.filter, status: String(status ?? "") });
      context.store.set({ filter: next });
      context.options().onFilterChange?.(next);
    },
    setSubscription(subscriptionId: string) {
      const current = context.store.get();
      if (current.busy) return;
      const next = normalizeFilter({ ...current.filter, subscriptionId: String(subscriptionId ?? "") });
      context.store.set({ filter: next });
      context.options().onFilterChange?.(next);
    },
    setEventType(eventType: string) {
      const current = context.store.get();
      if (current.busy) return;
      const next = normalizeFilter({ ...current.filter, eventType: String(eventType ?? "") });
      context.store.set({ filter: next });
      context.options().onFilterChange?.(next);
    },
    select(id: string) {
      context.options().onSelect?.(id);
    },
    loadMore() {
      const current = context.store.get();
      if (!current.hasMore || current.busy) return;
      context.options().onLoadMore?.();
    },
    resubmit(id: string) {
      const current = context.store.get();
      if (!current.canMutate || current.busy) return;
      const row = current.deliveries.find((d) => d.id === id);
      const dead = row ? row.status === "dead" : current.detail?.id === id && current.detail.status === "dead";
      if (!dead) return;
      context.options().onResubmit?.(id);
    },
    discard(id: string) {
      const current = context.store.get();
      if (!current.canMutate || current.busy) return;
      const row = current.deliveries.find((d) => d.id === id);
      const dead = row ? row.status === "dead" : current.detail?.id === id && current.detail.status === "dead";
      if (!dead) return;
      context.options().onDiscard?.(id);
    },
  }),
  slots: (slot) => ({
    root: slot({
      role: "region",
      attrs: (state) => ({
        "data-state": state.loading ? "loading" : state.errorText ? "error" : state.deliveries.length === 0 ? "empty" : "ready",
        "data-count": String(state.deliveries.length),
        "aria-label": "Outbound deliveries",
      }),
    }),
  }),
  agent: {
    actions: ["refresh", "setStatus", "setSubscription", "setEventType", "select", "loadMore", "resubmit", "discard"],
  },
});

export const { Root: OutboundDeliveriesRoot } = createParts(outboundDeliveriesPrimitive, { root: "div" });
</script>

<script setup lang="ts">
import { computed } from "vue";
import { Button } from "@ui-sdk/vue/button";

export interface Props {
  deliveries?: OutboundDeliveryRow[];
  subscriptions?: OutboundSubscriptionOption[];
  filter?: OutboundDeliveryFilter;
  detail?: OutboundDeliveryDetail | null;
  hasMore?: boolean;
  loading?: boolean;
  error?: string;
  canMutate?: boolean;
  busy?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  deliveries: () => [],
  subscriptions: () => [],
  filter: () => ({}),
  hasMore: false,
  loading: false,
  canMutate: true,
  busy: false,
});
const emit = defineEmits<{
  (event: "filterChange", filter: OutboundDeliveryFilter): void;
  (event: "select", id: string): void;
  (event: "loadMore"): void;
  (event: "refresh"): void;
  (event: "resubmit", id: string): void;
  (event: "discard", id: string): void;
}>();

const current = computed(() => normalizeFilter(props.filter));
const locked = computed(() => props.busy || !props.canMutate);
const buttonClass =
  "inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50";

function emitFilter(patch: Partial<OutboundDeliveryFilter>) {
  emit("filterChange", normalizeFilter({ ...current.value, ...patch }));
}

function subscriptionUrl(id: string): string {
  return props.subscriptions.find((s) => s.id === id)?.url ?? id;
}

const payloadText = computed(() => JSON.stringify(props.detail?.event?.payload ?? null, null, 2));
const attemptLines = computed(() => (props.detail?.attemptLog ?? []).map((entry) => ({ n: entry.n, line: attemptLine(entry) })));
</script>

<template>
  <OutboundDeliveriesRoot
    :deliveries="deliveries"
    :subscriptions="subscriptions"
    :filter="filter"
    :detail="detail ?? null"
    :has-more="hasMore"
    :loading="loading"
    :error="error ?? ''"
    :can-mutate="canMutate"
    :busy="busy"
    :on-filter-change="(next: OutboundDeliveryFilter) => emit('filterChange', next)"
    :on-select="(id: string) => emit('select', id)"
    :on-load-more="() => emit('loadMore')"
    :on-refresh="() => emit('refresh')"
    :on-resubmit="(id: string) => emit('resubmit', id)"
    :on-discard="(id: string) => emit('discard', id)"
    class="sched-outbound-deliveries flex flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-sm font-medium text-foreground">Outbound deliveries</span>
      <Button type="button" :disabled="busy" :class="buttonClass" @click="emit('refresh')">Refresh</Button>
    </div>

    <div class="flex flex-wrap items-end gap-2">
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Subscription
        <select
          aria-label="Subscription filter"
          class="h-8 max-w-56 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
          :value="current.subscriptionId ?? ''"
          :disabled="busy"
          @change="(e: Event) => emitFilter({ subscriptionId: (e.target as HTMLSelectElement).value })"
        >
          <option value="">all subs</option>
          <option v-for="s in subscriptions" :key="s.id" :value="s.id">{{ s.url }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Status
        <select
          aria-label="Delivery status filter"
          class="h-8 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
          :value="current.status ?? ''"
          :disabled="busy"
          @change="(e: Event) => emitFilter({ status: (e.target as HTMLSelectElement).value })"
        >
          <option v-for="s in OUTBOUND_DELIVERY_STATUSES" :key="s" :value="s">{{ s === '' ? 'all' : s }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Event type
        <input
          aria-label="Event type filter"
          class="h-8 w-40 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
          placeholder="run.failed"
          :value="current.eventType ?? ''"
          :disabled="busy"
          @input="(e: Event) => emitFilter({ eventType: (e.target as HTMLInputElement).value })"
        />
      </label>
    </div>

    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading deliveries…</p>
    <p v-else-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-else-if="deliveries.length === 0" class="text-sm text-muted-foreground">No deliveries.</p>
    <div v-else class="flex flex-col">
      <div class="flex items-center gap-2 border-b border-border pb-1 text-xs text-muted-foreground">
        <span class="min-w-28">Delivery</span>
        <span class="min-w-40">Subscription</span>
        <span class="min-w-20">Status</span>
        <span class="min-w-16">Attempts</span>
        <span class="min-w-32">Last</span>
        <span class="min-w-12" />
      </div>
      <div
        v-for="d in deliveries"
        :key="d.id"
        :data-delivery-id="d.id"
        class="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
      >
        <span class="min-w-28 font-mono text-xs text-foreground">{{ d.id }}</span>
        <span class="min-w-40 break-all text-xs text-muted-foreground">{{ subscriptionUrl(d.subscriptionId) }}</span>
        <span
          :class="
            d.status === 'dead'
              ? 'min-w-20 text-xs text-destructive'
              : d.status === 'delivered'
                ? 'min-w-20 text-xs text-foreground'
                : 'min-w-20 text-xs text-muted-foreground'
          "
        >
          {{ d.status }}
        </span>
        <span class="min-w-16 text-sm text-muted-foreground">{{ d.attempts }}</span>
        <span class="min-w-32 text-xs text-muted-foreground">
          {{ d.lastStatusCode === null || d.lastStatusCode === undefined ? "—" : String(d.lastStatusCode) }}{{ d.lastError ? ` · ${d.lastError}` : "" }}
        </span>
        <Button type="button" :disabled="busy" :class="buttonClass" @click="emit('select', d.id)">Detail</Button>
      </div>
      <div v-if="hasMore" class="pt-2">
        <Button type="button" :disabled="busy" :class="buttonClass" @click="emit('loadMore')">Load more</Button>
      </div>
    </div>

    <section
      v-if="detail"
      aria-label="Delivery detail"
      :data-detail-id="detail.id"
      :data-detail-status="detail.status"
      class="flex flex-col gap-2 rounded-[12px] border border-border bg-background p-3"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-mono text-xs text-foreground">{{ detail.id }}</span>
        <span v-if="detail.status === 'dead'" class="flex flex-wrap items-center gap-2">
          <Button type="button" :disabled="locked" :class="buttonClass" @click="!locked && emit('resubmit', detail.id)">
            Resubmit
          </Button>
          <Button type="button" :disabled="locked" :class="buttonClass" @click="!locked && emit('discard', detail.id)">
            Discard
          </Button>
        </span>
      </div>
      <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>status {{ detail.status }}</span>
        <span>attempts {{ detail.attempts }}</span>
        <span>subscription {{ subscriptionUrl(detail.subscriptionId) }}</span>
        <span v-if="detail.nextAttemptAt">next attempt {{ detail.nextAttemptAt }}</span>
        <span>
          last
          {{ detail.lastStatusCode === null || detail.lastStatusCode === undefined ? "—" : String(detail.lastStatusCode) }}{{ detail.lastError ? ` · ${detail.lastError}` : "" }}
        </span>
      </div>
      <div class="flex flex-col gap-1">
        <span class="text-xs font-medium text-muted-foreground">Event payload</span>
        <template v-if="detail.event">
          <p class="text-xs text-muted-foreground">
            {{ detail.event.type }} · {{ detail.event.occurredAt }} · {{ detail.event.id }}
          </p>
          <pre
            data-slot="delivery-payload"
            class="overflow-x-auto whitespace-pre-wrap break-words rounded-[10px] border border-border bg-muted p-2 text-xs text-foreground"
          >{{ payloadText }}</pre>
        </template>
        <p v-else class="text-xs text-muted-foreground">Event payload was pruned.</p>
      </div>
      <div class="flex flex-col gap-1">
        <span class="text-xs font-medium text-muted-foreground">Attempt log</span>
        <div data-slot="attempt-log" class="flex flex-col gap-1">
          <template v-if="attemptLines.length > 0">
            <span v-for="entry in attemptLines" :key="entry.n" class="break-all font-mono text-xs text-muted-foreground">
              {{ entry.line }}
            </span>
          </template>
          <span v-else class="text-xs text-muted-foreground">No attempts yet.</span>
        </div>
      </div>
    </section>
  </OutboundDeliveriesRoot>
</template>
