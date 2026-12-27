/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/badge.tsx
 */
"use client";
import type { ReactNode } from "react";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

type BadgeOptions = {
  count?: number;
  max?: number;
  dot?: boolean;
  text?: string;
};

function countText(count: number, max?: number): string {
  return max !== undefined && count > max ? `${max}+` : String(count);
}

function said(o: BadgeOptions): string {
  return o.count === undefined ? (o.text ?? "") : countText(o.count, o.max);
}

const badgePrimitive = definePrimitive({
  name: "badge",
  options: { count: "number", max: "number", dot: "boolean", text: "string" },
  state: (o: BadgeOptions) => ({
    value: said(o),
    count: o.count,
    max: o.max,
    dot: o.dot ?? false,
    countText: o.count === undefined ? "" : countText(o.count, o.max),
  }),
  sync: ((o: BadgeOptions) => ({
    count: o.count,
    max: o.max,
    dot: o.dot ?? false,
    countText: o.count === undefined ? "" : countText(o.count, o.max),
  })) as any,
  api: () => ({}),
  slots: (slot) => ({
    root: slot({
      attrs: (state) => ({
        "data-dot": state.dot ? "" : undefined,
        "data-count": state.count === undefined ? undefined : String(state.count),
        "data-overflow": state.count !== undefined && state.max !== undefined && state.count > state.max ? "" : undefined,
        "aria-label": state.value ? `Badge: ${state.value}` : undefined,
      }),
    }),
    dot: slot({
      present: (state) => state.dot,
      attrs: () => ({ "aria-hidden": "true" }),
    }),
  }),
  agent: { actions: [] },
});

const { Root, Dot } = createParts(badgePrimitive, { root: "span", dot: "span" }) as any;

type BadgeVariant = "default" | "secondary" | "outline" | "destructive" | "success" | "warning" | "info";

const VARIANTS: Record<BadgeVariant, string> = {
  default: "bg-primary text-primary-foreground",
  secondary: "bg-secondary text-secondary-foreground",
  outline: "border border-border bg-background text-foreground",
  destructive: "bg-destructive/10 text-destructive dark:bg-destructive/20",
  success: "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  warning: "bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  info: "bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-200",
};

export interface BadgeProps {
  variant?: BadgeVariant;
  dot?: boolean;
  count?: number;
  max?: number;
  text?: string;
  className?: string;
  children?: ReactNode;
  [key: string]: unknown;
}

export function Badge({ variant = "default", dot = false, count, max, text, className, children, ...rest }: BadgeProps) {
  return (
    <Root
      {...(rest as any)}
      count={count}
      max={max}
      dot={dot}
      text={text ?? ""}
      data-variant={variant}
      className={cx(
        "sched-badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1.5 rounded-full px-2 text-xs leading-none font-medium whitespace-nowrap tabular-nums",
        VARIANTS[variant],
        className,
      )}
    >
      <Dot className="inline-block size-1.5 shrink-0 rounded-full bg-current" />
      {count !== undefined ? countText(count, max) : null}
      {children}
    </Root>
  );
}

export default Badge;
