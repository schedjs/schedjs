<!--
  Provenance: origin=own-work, license=MIT
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

export interface TokenRow {
  id: string;
  label?: string;
  taskName?: string;
  createdAt?: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
}

type TokensListOptions = {
  tokens?: TokenRow[];
  loading?: boolean;
  error?: string;
  disabled?: boolean;
  onRevoke?: (id: string) => void;
  onRefresh?: () => void;
};

function normalizeTokens(o: TokensListOptions) {
  const tokens = Array.isArray(o.tokens) ? o.tokens : [];
  return {
    tokens,
    armedId: "",
    active: tokens.filter((t) => !t.revokedAt).length,
    loading: o.loading ?? false,
    errorText: typeof o.error === "string" ? o.error : "",
    disabled: o.disabled ?? false,
  };
}

const tokensListPrimitive = definePrimitive({
  name: "tokens-list",
  options: {
    tokens: "value",
    loading: "boolean",
    error: "string",
    disabled: "boolean",
    onRevoke: "action",
    onRefresh: "action",
  },
  state: (options: TokensListOptions) => normalizeTokens(options),
  sync: (options: TokensListOptions) => normalizeTokens(options),
  api: (context) => ({
    revoke(id: string) {
      const current = context.store.get();
      if (current.disabled) return;
      const target = current.tokens.find((t) => t.id === id);
      if (!target || target.revokedAt) return;
      if (current.armedId === id) {
        context.store.set({ armedId: "" });
        context.options().onRevoke?.(id);
        return;
      }
      context.store.set({ armedId: id });
    },
    refresh() {
      context.options().onRefresh?.();
    },
  }),
  slots: (slot) => ({
    root: slot({
      role: "region",
      attrs: (state) => ({
        "data-state": state.loading ? "loading" : state.errorText ? "error" : state.tokens.length === 0 ? "empty" : "ready",
        "data-count": String(state.tokens.length),
        "aria-label": "Tokens list",
      }),
    }),
  }),
  agent: { actions: ["revoke", "refresh"] },
});

export const { Root: TokensListRoot } = createParts(tokensListPrimitive, { root: "div" });
</script>

<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { Button } from "@ui-sdk/vue/button";

export interface Props {
  tokens?: TokenRow[];
  loading?: boolean;
  error?: string;
  disabled?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  tokens: () => [],
  loading: false,
  disabled: false,
});
const emit = defineEmits<{
  (event: "revoke", id: string): void;
  (event: "refresh"): void;
}>();

const armedId = ref<string | null>(null);
let armTimer: ReturnType<typeof setTimeout> | null = null;
onBeforeUnmount(() => {
  if (armTimer) clearTimeout(armTimer);
});

function armOrRevoke(id: string) {
  if (props.disabled) return;
  if (armedId.value === id) {
    if (armTimer) clearTimeout(armTimer);
    armedId.value = null;
    emit("revoke", id);
    return;
  }
  armedId.value = id;
  if (armTimer) clearTimeout(armTimer);
  armTimer = setTimeout(() => (armedId.value = null), 3000);
}
</script>

<template>
  <TokensListRoot
    :tokens="tokens"
    :loading="loading"
    :error="error ?? ''"
    :disabled="disabled"
    :on-revoke="(id: string) => emit('revoke', id)"
    :on-refresh="() => emit('refresh')"
    class="sched-tokens-list flex max-w-md flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
  >
    <div class="flex items-center justify-between gap-2">
      <span class="text-sm font-medium text-foreground">Trigger tokens</span>
      <Button
        type="button"
        :disabled="disabled"
        class="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
        @click="emit('refresh')"
      >
        Refresh
      </Button>
    </div>

    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading tokens…</p>
    <p v-else-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-else-if="tokens.length === 0" class="text-sm text-muted-foreground">No tokens.</p>
    <ul v-else class="flex flex-col">
      <li
        v-for="t in tokens"
        :key="t.id"
        :data-token-id="t.id"
        class="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
      >
        <div class="flex min-w-36 flex-1 flex-col">
          <span class="font-medium text-foreground">{{ t.label ?? t.id }}</span>
          <span class="text-xs text-muted-foreground">
            {{ t.taskName ? `task ${t.taskName} · ` : "" }}created {{ t.createdAt ?? "—" }} · last used {{ t.lastUsedAt ?? "—" }}
          </span>
        </div>
        <span v-if="t.revokedAt" class="text-xs font-medium text-muted-foreground">revoked</span>
        <Button
          v-else
          type="button"
          :disabled="disabled"
          class="inline-flex h-7 items-center rounded-[8px] border border-border bg-background px-2 text-xs font-medium text-destructive disabled:opacity-50"
          @click="armOrRevoke(t.id)"
        >
          {{ armedId === t.id ? "Confirm revoke" : "Revoke" }}
        </Button>
      </li>
    </ul>
  </TokensListRoot>
</template>
