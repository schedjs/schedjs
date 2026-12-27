/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { Button } from "@ui-sdk/react/button";

export interface WebhookDeliveryRow {
  id: string;
  webhookId?: string;
  status: string;
  attempts: number;
  at?: string;
  durationMs?: number;
}

type WebhookDeliveriesOptions = {
  deliveries?: WebhookDeliveryRow[] | undefined;
  status?: string | undefined;
  page?: number | undefined;
  hasMore?: boolean | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  disabled?: boolean | undefined;
  onStatusChange?: ((status: string) => void) | undefined;
  onPageChange?: ((page: number) => void) | undefined;
  onRefresh?: (() => void) | undefined;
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

const { Root } = createParts(webhookDeliveriesPrimitive, { root: "div" });

export interface WebhookDeliveriesProps {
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
}

export function WebhookDeliveries({
  deliveries = [],
  status = "",
  page = 1,
  hasMore = false,
  loading = false,
  error,
  disabled = false,
  onStatusChange,
  onPageChange,
  onRefresh,
}: WebhookDeliveriesProps) {
  const state = loading ? "loading" : error ? "error" : deliveries.length === 0 ? "empty" : "ready";
  return (
    <Root
      deliveries={deliveries}
      status={status}
      page={page}
      hasMore={hasMore}
      loading={loading}
      error={error ?? ""}
      disabled={disabled}
      onStatusChange={onStatusChange}
      onPageChange={onPageChange}
      onRefresh={onRefresh}
      className="sched-webhook-deliveries flex flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Status
          <select
            aria-label="Delivery status filter"
            className="h-8 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
            value={status}
            disabled={disabled}
            onChange={(e) => {
              onStatusChange?.(e.target.value);
              onPageChange?.(1);
            }}
          >
            {DELIVERY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s === "" ? "all" : s}
              </option>
            ))}
          </select>
        </label>
        <Button
          type="button"
          disabled={disabled}
          className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
          onClick={() => onRefresh?.()}
        >
          Refresh
        </Button>
      </div>

      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading deliveries…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : deliveries.length === 0 ? (
        <p className="text-sm text-muted-foreground">No deliveries.</p>
      ) : (
        <div className="flex flex-col" data-state={state}>
          <div className="flex items-center gap-2 border-b border-border pb-1 text-xs text-muted-foreground">
            <span className="min-w-28">Delivery</span>
            <span className="min-w-20">Status</span>
            <span className="min-w-16">Attempts</span>
            <span className="min-w-40">At</span>
          </div>
          {deliveries.map((d) => (
            <div
              key={d.id}
              data-delivery-id={d.id}
              className="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
            >
              <span className="min-w-28 font-mono text-xs text-foreground">{d.id}</span>
              <span className="min-w-20 text-foreground">{d.status}</span>
              <span className="min-w-16 text-muted-foreground">{d.attempts}</span>
              <span className="min-w-40 text-xs text-muted-foreground">{d.at ?? "—"}</span>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2 text-sm">
        <Button
          type="button"
          disabled={disabled || page <= 1}
          className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
          onClick={() => onPageChange?.(page - 1)}
        >
          Prev
        </Button>
        <span data-slot="deliveries-page" className="text-muted-foreground">
          page {page}
        </span>
        <Button
          type="button"
          disabled={disabled || !hasMore}
          className="inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50"
          onClick={() => onPageChange?.(page + 1)}
        >
          Next
        </Button>
      </div>
    </Root>
  );
}

export default WebhookDeliveries;
