/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { useEffect, useRef, useState } from "react";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { Button } from "@ui-sdk/react/button";

export interface TokenRow {
  id: string;
  label?: string;
  taskName?: string;
  createdAt?: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
}

type TokensListOptions = {
  tokens?: TokenRow[] | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  disabled?: boolean | undefined;
  onRevoke?: ((id: string) => void) | undefined;
  onRefresh?: (() => void) | undefined;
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

const { Root } = createParts(tokensListPrimitive, { root: "div" });

export interface TokensListProps {
  tokens?: TokenRow[];
  loading?: boolean;
  error?: string;
  disabled?: boolean;
  onRevoke?: (id: string) => void;
  onRefresh?: () => void;
}

export function TokensList({
  tokens = [],
  loading = false,
  error,
  disabled = false,
  onRevoke,
  onRefresh,
}: TokensListProps) {
  const [armedId, setArmedId] = useState<string | null>(null);
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (armTimer.current) clearTimeout(armTimer.current);
    },
    [],
  );

  function armOrRevoke(id: string) {
    if (disabled) return;
    if (armedId === id) {
      if (armTimer.current) clearTimeout(armTimer.current);
      setArmedId(null);
      onRevoke?.(id);
      return;
    }
    setArmedId(id);
    if (armTimer.current) clearTimeout(armTimer.current);
    armTimer.current = setTimeout(() => setArmedId(null), 3000);
  }

  return (
    <Root
      tokens={tokens}
      loading={loading}
      error={error ?? ""}
      disabled={disabled}
      onRevoke={onRevoke}
      onRefresh={onRefresh}
      className="sched-tokens-list flex max-w-md flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">Trigger tokens</span>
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
          Loading tokens…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : tokens.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tokens.</p>
      ) : (
        <ul className="flex flex-col">
          {tokens.map((t) => (
            <li
              key={t.id}
              data-token-id={t.id}
              className="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm last:border-b-0"
            >
              <div className="flex min-w-36 flex-1 flex-col">
                <span className="font-medium text-foreground">{t.label ?? t.id}</span>
                <span className="text-xs text-muted-foreground">
                  {t.taskName ? `task ${t.taskName} · ` : ""}created {t.createdAt ?? "—"} · last used {t.lastUsedAt ?? "—"}
                </span>
              </div>
              {t.revokedAt ? (
                <span className="text-xs font-medium text-muted-foreground">revoked</span>
              ) : (
                <Button
                  type="button"
                  disabled={disabled}
                  className="inline-flex h-7 items-center rounded-[8px] border border-border bg-background px-2 text-xs font-medium text-destructive disabled:opacity-50"
                  onClick={() => armOrRevoke(t.id)}
                >
                  {armedId === t.id ? "Confirm revoke" : "Revoke"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Root>
  );
}

export default TokensList;
