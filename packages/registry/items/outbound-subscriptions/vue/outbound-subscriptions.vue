<!--
  Provenance: origin=own-work, license=MIT
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

export type OutboundSubscriptionAction = "pause" | "resume" | "disable" | "enable";

export interface OutboundSubscriptionRow {
  id: string;
  url: string;
  types: string[];
  paused?: boolean;
  disabled?: boolean;
  disabledBy?: string | null;
  fileManaged?: boolean;
  hasSecret?: boolean;
  previousSecretExpiresAt?: string | null;
  lastDeliveredAt?: string | null;
}

export interface OutboundSubscriptionStats {
  deadBySubscription?: Record<string, number> | null;
}

type OutboundSubscriptionsOptions = {
  subscriptions?: OutboundSubscriptionRow[];
  stats?: OutboundSubscriptionStats | null;
  loading?: boolean;
  error?: string;
  canMutate?: boolean;
  busy?: boolean;
  onRefresh?: () => void;
  onCreate?: () => void;
  onAction?: (id: string, action: OutboundSubscriptionAction) => void;
  onRotate?: (id: string) => void;
  onDelete?: (id: string) => void;
};

export const OUTBOUND_SUBSCRIPTION_ACTIONS: readonly OutboundSubscriptionAction[] = ["pause", "resume", "disable", "enable"];

function normalizeSubscriptions(o: OutboundSubscriptionsOptions) {
  const subscriptions = Array.isArray(o.subscriptions) ? o.subscriptions : [];
  const source = o.stats && typeof o.stats === "object" ? o.stats.deadBySubscription : null;
  const deadBySubscription: Record<string, number> = {};
  if (source && typeof source === "object") {
    for (const [id, count] of Object.entries(source)) {
      if (typeof count === "number" && Number.isFinite(count)) deadBySubscription[id] = count;
    }
  }
  return {
    subscriptions,
    deadBySubscription,
    loading: o.loading ?? false,
    errorText: typeof o.error === "string" ? o.error : "",
    canMutate: o.canMutate ?? true,
    busy: o.busy ?? false,
  };
}

function subscriptionState(row: OutboundSubscriptionRow): string {
  const parts: string[] = [];
  if (row.disabled) parts.push(row.disabledBy ? `disabled (${row.disabledBy})` : "disabled");
  if (row.paused) parts.push("paused");
  return parts.length > 0 ? parts.join(", ") : "active";
}

const outboundSubscriptionsPrimitive = definePrimitive({
  name: "outbound-subscriptions",
  options: {
    subscriptions: "value",
    stats: "value",
    loading: "boolean",
    error: "string",
    canMutate: "boolean",
    busy: "boolean",
    onRefresh: "action",
    onCreate: "action",
    onAction: "action",
    onRotate: "action",
    onDelete: "action",
  },
  state: (options: OutboundSubscriptionsOptions) => normalizeSubscriptions(options),
  sync: (options: OutboundSubscriptionsOptions) => normalizeSubscriptions(options),
  api: (context) => ({
    refresh() {
      if (context.store.get().busy) return;
      context.options().onRefresh?.();
    },
    create() {
      const current = context.store.get();
      if (!current.canMutate || current.busy) return;
      context.options().onCreate?.();
    },
    setAction(id: string, action: string) {
      const current = context.store.get();
      if (!current.canMutate || current.busy) return;
      const row = current.subscriptions.find((s) => s.id === id);
      if (!row || row.fileManaged) return;
      if (!(OUTBOUND_SUBSCRIPTION_ACTIONS as readonly string[]).includes(action)) return;
      context.options().onAction?.(id, action as OutboundSubscriptionAction);
    },
    rotate(id: string) {
      const current = context.store.get();
      if (!current.canMutate || current.busy) return;
      const row = current.subscriptions.find((s) => s.id === id);
      if (!row || row.fileManaged) return;
      context.options().onRotate?.(id);
    },
    remove(id: string) {
      const current = context.store.get();
      if (!current.canMutate || current.busy) return;
      const row = current.subscriptions.find((s) => s.id === id);
      if (!row || row.fileManaged) return;
      context.options().onDelete?.(id);
    },
  }),
  slots: (slot) => ({
    root: slot({
      role: "region",
      attrs: (state) => ({
        "data-state": state.loading ? "loading" : state.errorText ? "error" : state.subscriptions.length === 0 ? "empty" : "ready",
        "data-count": String(state.subscriptions.length),
        "aria-label": "Outbound subscriptions",
      }),
    }),
  }),
  agent: { actions: ["refresh", "create", "setAction", "rotate", "remove"] },
});

export const { Root: OutboundSubscriptionsRoot } = createParts(outboundSubscriptionsPrimitive, { root: "div" });
</script>

<script setup lang="ts">
import { computed, ref } from "vue";
import { Button } from "@ui-sdk/vue/button";

export interface Props {
  subscriptions?: OutboundSubscriptionRow[];
  stats?: OutboundSubscriptionStats | null;
  loading?: boolean;
  error?: string;
  canMutate?: boolean;
  busy?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  subscriptions: () => [],
  loading: false,
  canMutate: true,
  busy: false,
});
const emit = defineEmits<{
  (event: "refresh"): void;
  (event: "create"): void;
  (event: "action", id: string, action: OutboundSubscriptionAction): void;
  (event: "rotate", id: string): void;
  (event: "delete", id: string): void;
}>();

const armedId = ref<string | null>(null);
const dead = computed(() => props.stats?.deadBySubscription ?? {});
const locked = computed(() => props.busy || !props.canMutate);
const buttonClass =
  "inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50";

function armOrDelete(id: string) {
  if (locked.value) return;
  if (armedId.value === id) {
    armedId.value = null;
    emit("delete", id);
    return;
  }
  armedId.value = id;
}
</script>

<template>
  <OutboundSubscriptionsRoot
    :subscriptions="subscriptions"
    :stats="stats"
    :loading="loading"
    :error="error ?? ''"
    :can-mutate="canMutate"
    :busy="busy"
    :on-refresh="() => emit('refresh')"
    :on-create="() => emit('create')"
    :on-action="(id: string, action: OutboundSubscriptionAction) => emit('action', id, action)"
    :on-rotate="(id: string) => emit('rotate', id)"
    :on-delete="(id: string) => emit('delete', id)"
    class="sched-outbound-subscriptions flex flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-sm font-medium text-foreground">Outbound subscriptions</span>
      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" :disabled="busy" :class="buttonClass" @click="emit('refresh')">Refresh</Button>
        <Button type="button" :disabled="locked" :class="buttonClass" @click="emit('create')">New subscription</Button>
      </div>
    </div>

    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading subscriptions…</p>
    <p v-else-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-else-if="subscriptions.length === 0" class="text-sm text-muted-foreground">No outbound subscriptions.</p>
    <div v-else class="flex flex-col">
      <div class="flex items-center gap-2 border-b border-border pb-1 text-xs text-muted-foreground">
        <span class="min-w-48">URL</span>
        <span class="min-w-32">Types</span>
        <span class="min-w-24">State</span>
        <span class="min-w-12">Dead</span>
        <span class="min-w-24">Secret</span>
      </div>
      <div
        v-for="s in subscriptions"
        :key="s.id"
        :data-subscription-id="s.id"
        :data-subscription-state="subscriptionState(s)"
        class="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
      >
        <span class="min-w-48 break-all font-mono text-xs text-foreground">{{ s.url }}</span>
        <span class="min-w-32 text-xs text-muted-foreground">{{ s.types.join(', ') }}</span>
        <span
          :class="
            subscriptionState(s) === 'active'
              ? 'min-w-24 text-xs text-foreground'
              : subscriptionState(s) === 'paused'
                ? 'min-w-24 text-xs text-muted-foreground'
                : 'min-w-24 text-xs text-destructive'
          "
        >
          {{ subscriptionState(s) }}
        </span>
        <span class="min-w-12 text-sm text-muted-foreground" :data-dead-id="s.id">{{ dead[s.id] ?? 0 }}</span>
        <span class="min-w-24 text-xs text-muted-foreground">
          {{ s.hasSecret ? "secret set" : "—" }}{{ s.previousSecretExpiresAt ? ` · previous secret until ${s.previousSecretExpiresAt}` : "" }}
        </span>
        <span class="text-xs text-muted-foreground">{{ s.lastDeliveredAt ? `last ${s.lastDeliveredAt}` : "" }}</span>
        <span v-if="s.fileManaged" class="text-xs text-muted-foreground">file-managed</span>
        <span v-else class="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            :disabled="locked"
            :class="buttonClass"
            @click="emit('action', s.id, s.paused ? 'resume' : 'pause')"
          >
            {{ s.paused ? "Resume" : "Pause" }}
          </Button>
          <Button
            type="button"
            :disabled="locked"
            :class="buttonClass"
            @click="emit('action', s.id, s.disabled ? 'enable' : 'disable')"
          >
            {{ s.disabled ? "Enable" : "Disable" }}
          </Button>
          <Button type="button" :disabled="locked" :class="buttonClass" @click="emit('rotate', s.id)">
            Rotate secret
          </Button>
          <Button type="button" :disabled="locked" :class="buttonClass" @click="armOrDelete(s.id)">
            {{ armedId === s.id && !locked ? "Confirm delete" : "Delete" }}
          </Button>
        </span>
      </div>
    </div>
  </OutboundSubscriptionsRoot>
</template>
