/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { useState } from "react";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { Button } from "@ui-sdk/react/button";

export type OutboundSubscriptionAction = "pause" | "resume" | "disable" | "enable";

export interface OutboundSubscriptionRow {
  id: string;
  url: string;
  types: string[];
  paused?: boolean | undefined;
  disabled?: boolean | undefined;
  disabledBy?: string | null | undefined;
  fileManaged?: boolean | undefined;
  hasSecret?: boolean | undefined;
  previousSecretExpiresAt?: string | null | undefined;
  lastDeliveredAt?: string | null | undefined;
}

export interface OutboundSubscriptionStats {
  deadBySubscription?: Record<string, number> | null | undefined;
}

type OutboundSubscriptionsOptions = {
  subscriptions?: OutboundSubscriptionRow[] | undefined;
  stats?: OutboundSubscriptionStats | null | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  canMutate?: boolean | undefined;
  busy?: boolean | undefined;
  onRefresh?: (() => void) | undefined;
  onCreate?: (() => void) | undefined;
  onAction?: ((id: string, action: OutboundSubscriptionAction) => void) | undefined;
  onRotate?: ((id: string) => void) | undefined;
  onDelete?: ((id: string) => void) | undefined;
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

const { Root } = createParts(outboundSubscriptionsPrimitive, { root: "div" });

export interface OutboundSubscriptionsProps {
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
}

export function OutboundSubscriptions({
  subscriptions = [],
  stats,
  loading = false,
  error,
  canMutate = true,
  busy = false,
  onRefresh,
  onCreate,
  onAction,
  onRotate,
  onDelete,
}: OutboundSubscriptionsProps) {
  const [armedId, setArmedId] = useState<string | null>(null);
  const deadBySubscription = stats?.deadBySubscription ?? {};
  const locked = busy || !canMutate;
  const buttonClass =
    "inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50";

  return (
    <Root
      subscriptions={subscriptions}
      stats={stats}
      loading={loading}
      error={error ?? ""}
      canMutate={canMutate}
      busy={busy}
      onRefresh={onRefresh}
      onCreate={onCreate}
      onAction={onAction}
      onRotate={onRotate}
      onDelete={onDelete}
      className="sched-outbound-subscriptions flex flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">Outbound subscriptions</span>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={busy} className={buttonClass} onClick={() => onRefresh?.()}>
            Refresh
          </Button>
          <Button type="button" disabled={locked} className={buttonClass} onClick={() => onCreate?.()}>
            New subscription
          </Button>
        </div>
      </div>

      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading subscriptions…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : subscriptions.length === 0 ? (
        <p className="text-sm text-muted-foreground">No outbound subscriptions.</p>
      ) : (
        <div className="flex flex-col">
          <div className="flex items-center gap-2 border-b border-border pb-1 text-xs text-muted-foreground">
            <span className="min-w-48">URL</span>
            <span className="min-w-32">Types</span>
            <span className="min-w-24">State</span>
            <span className="min-w-12">Dead</span>
            <span className="min-w-24">Secret</span>
          </div>
          {subscriptions.map((s) => {
            const rowState = subscriptionState(s);
            const armed = !locked && armedId === s.id;
            return (
              <div
                key={s.id}
                data-subscription-id={s.id}
                data-subscription-state={rowState}
                className="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
              >
                <span className="min-w-48 break-all font-mono text-xs text-foreground">{s.url}</span>
                <span className="min-w-32 text-xs text-muted-foreground">{s.types.join(", ")}</span>
                <span
                  className={
                    rowState === "active"
                      ? "min-w-24 text-xs text-foreground"
                      : rowState === "paused"
                        ? "min-w-24 text-xs text-muted-foreground"
                        : "min-w-24 text-xs text-destructive"
                  }
                >
                  {rowState}
                </span>
                <span className="min-w-12 text-sm text-muted-foreground" data-dead-id={s.id}>
                  {deadBySubscription[s.id] ?? 0}
                </span>
                <span className="min-w-24 text-xs text-muted-foreground">
                  {s.hasSecret ? "secret set" : "—"}
                  {s.previousSecretExpiresAt ? ` · previous secret until ${s.previousSecretExpiresAt}` : ""}
                </span>
                <span className="text-xs text-muted-foreground">
                  {s.lastDeliveredAt ? `last ${s.lastDeliveredAt}` : ""}
                </span>
                {s.fileManaged ? (
                  <span className="text-xs text-muted-foreground">file-managed</span>
                ) : (
                  <span className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      disabled={locked}
                      className={buttonClass}
                      onClick={() => onAction?.(s.id, s.paused ? "resume" : "pause")}
                    >
                      {s.paused ? "Resume" : "Pause"}
                    </Button>
                    <Button
                      type="button"
                      disabled={locked}
                      className={buttonClass}
                      onClick={() => onAction?.(s.id, s.disabled ? "enable" : "disable")}
                    >
                      {s.disabled ? "Enable" : "Disable"}
                    </Button>
                    <Button type="button" disabled={locked} className={buttonClass} onClick={() => onRotate?.(s.id)}>
                      Rotate secret
                    </Button>
                    <Button
                      type="button"
                      disabled={locked}
                      className={buttonClass}
                      onClick={() => {
                        if (locked) return;
                        if (armed) {
                          setArmedId(null);
                          onDelete?.(s.id);
                        } else {
                          setArmedId(s.id);
                        }
                      }}
                    >
                      {armed ? "Confirm delete" : "Delete"}
                    </Button>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Root>
  );
}

export default OutboundSubscriptions;
