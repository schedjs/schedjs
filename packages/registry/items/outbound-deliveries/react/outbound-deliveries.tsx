/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { Button } from "@ui-sdk/react/button";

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
  deliveries?: OutboundDeliveryRow[] | undefined;
  subscriptions?: OutboundSubscriptionOption[] | undefined;
  filter?: OutboundDeliveryFilter | undefined;
  detail?: OutboundDeliveryDetail | null | undefined;
  hasMore?: boolean | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  canMutate?: boolean | undefined;
  busy?: boolean | undefined;
  onFilterChange?: ((filter: OutboundDeliveryFilter) => void) | undefined;
  onSelect?: ((id: string) => void) | undefined;
  onLoadMore?: (() => void) | undefined;
  onRefresh?: (() => void) | undefined;
  onResubmit?: ((id: string) => void) | undefined;
  onDiscard?: ((id: string) => void) | undefined;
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

const { Root } = createParts(outboundDeliveriesPrimitive, { root: "div" });

export interface OutboundDeliveriesProps {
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
}

export function OutboundDeliveries({
  deliveries = [],
  subscriptions = [],
  filter,
  detail,
  hasMore = false,
  loading = false,
  error,
  canMutate = true,
  busy = false,
  onFilterChange,
  onSelect,
  onLoadMore,
  onRefresh,
  onResubmit,
  onDiscard,
}: OutboundDeliveriesProps) {
  const current = normalizeFilter(filter);
  const locked = busy || !canMutate;
  const buttonClass =
    "inline-flex h-8 items-center rounded-[9px] border border-border bg-background px-3 text-[13px] font-medium text-foreground disabled:opacity-50";
  const emitFilter = (patch: Partial<OutboundDeliveryFilter>) => {
    onFilterChange?.(normalizeFilter({ ...current, ...patch }));
  };
  const subscriptionUrl = (id: string) => subscriptions.find((s) => s.id === id)?.url ?? id;

  return (
    <Root
      deliveries={deliveries}
      subscriptions={subscriptions}
      filter={filter}
      detail={detail}
      hasMore={hasMore}
      loading={loading}
      error={error ?? ""}
      canMutate={canMutate}
      busy={busy}
      onFilterChange={onFilterChange}
      onSelect={onSelect}
      onLoadMore={onLoadMore}
      onRefresh={onRefresh}
      onResubmit={onResubmit}
      onDiscard={onDiscard}
      className="sched-outbound-deliveries flex flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">Outbound deliveries</span>
        <Button type="button" disabled={busy} className={buttonClass} onClick={() => onRefresh?.()}>
          Refresh
        </Button>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Subscription
          <select
            aria-label="Subscription filter"
            className="h-8 max-w-56 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
            value={current.subscriptionId ?? ""}
            disabled={busy}
            onChange={(e) => emitFilter({ subscriptionId: e.target.value })}
          >
            <option value="">all subs</option>
            {subscriptions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.url}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Status
          <select
            aria-label="Delivery status filter"
            className="h-8 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
            value={current.status ?? ""}
            disabled={busy}
            onChange={(e) => emitFilter({ status: e.target.value })}
          >
            {OUTBOUND_DELIVERY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s === "" ? "all" : s}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Event type
          <input
            aria-label="Event type filter"
            className="h-8 w-40 rounded-[9px] border border-border bg-background px-2 text-[13px] text-foreground"
            placeholder="run.failed"
            value={current.eventType ?? ""}
            disabled={busy}
            onChange={(e) => emitFilter({ eventType: e.target.value })}
          />
        </label>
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
        <div className="flex flex-col">
          <div className="flex items-center gap-2 border-b border-border pb-1 text-xs text-muted-foreground">
            <span className="min-w-28">Delivery</span>
            <span className="min-w-40">Subscription</span>
            <span className="min-w-20">Status</span>
            <span className="min-w-16">Attempts</span>
            <span className="min-w-32">Last</span>
            <span className="min-w-12" />
          </div>
          {deliveries.map((d) => (
            <div
              key={d.id}
              data-delivery-id={d.id}
              className="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
            >
              <span className="min-w-28 font-mono text-xs text-foreground">{d.id}</span>
              <span className="min-w-40 break-all text-xs text-muted-foreground">{subscriptionUrl(d.subscriptionId)}</span>
              <span
                className={
                  d.status === "dead"
                    ? "min-w-20 text-xs text-destructive"
                    : d.status === "delivered"
                      ? "min-w-20 text-xs text-foreground"
                      : "min-w-20 text-xs text-muted-foreground"
                }
              >
                {d.status}
              </span>
              <span className="min-w-16 text-sm text-muted-foreground">{d.attempts}</span>
              <span className="min-w-32 text-xs text-muted-foreground">
                {d.lastStatusCode === null || d.lastStatusCode === undefined ? "—" : String(d.lastStatusCode)}
                {d.lastError ? ` · ${d.lastError}` : ""}
              </span>
              <Button type="button" disabled={busy} className={buttonClass} onClick={() => onSelect?.(d.id)}>
                Detail
              </Button>
            </div>
          ))}
          {hasMore ? (
            <div className="pt-2">
              <Button type="button" disabled={busy} className={buttonClass} onClick={() => onLoadMore?.()}>
                Load more
              </Button>
            </div>
          ) : null}
        </div>
      )}

      {detail ? (
        <section
          aria-label="Delivery detail"
          data-detail-id={detail.id}
          data-detail-status={detail.status}
          className="flex flex-col gap-2 rounded-[12px] border border-border bg-background p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs text-foreground">{detail.id}</span>
            {detail.status === "dead" ? (
              <span className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  disabled={locked}
                  className={buttonClass}
                  onClick={() => {
                    if (!locked) onResubmit?.(detail.id);
                  }}
                >
                  Resubmit
                </Button>
                <Button
                  type="button"
                  disabled={locked}
                  className={buttonClass}
                  onClick={() => {
                    if (!locked) onDiscard?.(detail.id);
                  }}
                >
                  Discard
                </Button>
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>status {detail.status}</span>
            <span>attempts {detail.attempts}</span>
            <span>subscription {subscriptionUrl(detail.subscriptionId)}</span>
            {detail.nextAttemptAt ? <span>next attempt {detail.nextAttemptAt}</span> : null}
            <span>
              last{" "}
              {detail.lastStatusCode === null || detail.lastStatusCode === undefined ? "—" : String(detail.lastStatusCode)}
              {detail.lastError ? ` · ${detail.lastError}` : ""}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">Event payload</span>
            {detail.event ? (
              <>
                <p className="text-xs text-muted-foreground">
                  {detail.event.type} · {detail.event.occurredAt} · {detail.event.id}
                </p>
                <pre
                  data-slot="delivery-payload"
                  className="overflow-x-auto whitespace-pre-wrap break-words rounded-[10px] border border-border bg-muted p-2 text-xs text-foreground"
                >
                  {JSON.stringify(detail.event.payload ?? null, null, 2)}
                </pre>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">Event payload was pruned.</p>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">Attempt log</span>
            <div data-slot="attempt-log" className="flex flex-col gap-1">
              {detail.attemptLog && detail.attemptLog.length > 0 ? (
                detail.attemptLog.map((entry) => (
                  <span key={entry.n} className="break-all font-mono text-xs text-muted-foreground">
                    {attemptLine(entry)}
                  </span>
                ))
              ) : (
                <span className="text-xs text-muted-foreground">No attempts yet.</span>
              )}
            </div>
          </div>
        </section>
      ) : null}
    </Root>
  );
}

export default OutboundDeliveries;
