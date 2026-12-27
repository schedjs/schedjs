/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/card.tsx
 */
"use client";
import type { ComponentProps, ReactNode } from "react";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

type CardOptions = { interactive?: boolean; spotlight?: boolean };

const cardPrimitive = definePrimitive({
  name: "card",
  options: { interactive: "boolean", spotlight: "boolean" },
  state: (o: CardOptions) => ({
    interactive: o.interactive ?? false,
    spotlight: o.spotlight ?? false,
    hovered: false,
    pressed: false,
  }),
  sync: (o: CardOptions) => ({ interactive: o.interactive ?? false, spotlight: o.spotlight ?? false }),
  api: () => ({}),
  slots: (slot) => ({
    root: slot({
      state: (state) => ({ interactive: state.interactive, spotlight: state.spotlight }),
      attrs: (state) => ({
        "data-interactive": state.interactive ? "" : undefined,
        "data-spotlight": state.spotlight ? "" : undefined,
      }),
    }),
    header: slot({}),
    title: slot({}),
    description: slot({}),
    action: slot({}),
    content: slot({}),
    footer: slot({}),
  }),
  agent: { actions: [] },
});

const parts = createParts(cardPrimitive, {
  root: "div",
  header: "div",
  title: "div",
  description: "div",
  action: "div",
  content: "div",
  footer: "div",
});

const SHEET =
  "sched-card relative flex flex-col gap-5 rounded-[16px] bg-card py-5 text-card-foreground " +
  "shadow-[0_0_0_1px_rgb(0_0_0/0.07),0_1px_2px_rgb(0_0_0/0.04),0_4px_12px_-6px_rgb(0_0_0/0.08)] " +
  "dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_1px_2px_rgb(0_0_0/0.4),0_6px_16px_-6px_rgb(0_0_0/0.6)] " +
  "data-interactive:cursor-pointer data-interactive:transition-shadow data-interactive:hover:shadow-[0_0_0_1px_rgb(0_0_0/0.09),0_2px_4px_rgb(0_0_0/0.05),0_16px_32px_-12px_rgb(0_0_0/0.24)]";

export interface CardProps {
  interactive?: boolean;
  spotlight?: boolean;
  className?: string;
  children?: ReactNode;
  [key: string]: unknown;
}

export function Card({ className, ...props }: CardProps) {
  return <parts.Root {...(props as any)} className={cx(SHEET, className)} />;
}

export function CardHeader({ className, ...props }: ComponentProps<typeof parts.Header>) {
  return (
    <parts.Header
      {...props}
      className={cx("grid auto-rows-min grid-rows-[auto_auto] items-start gap-1 px-5", className as string)}
    />
  );
}

export function CardTitle({ className, ...props }: ComponentProps<typeof parts.Title>) {
  return <parts.Title {...props} className={cx("text-[15px] leading-5 font-semibold tracking-tight", className as string)} />;
}

export function CardDescription({ className, ...props }: ComponentProps<typeof parts.Description>) {
  return <parts.Description {...props} className={cx("text-[13px] leading-5 text-muted-foreground", className as string)} />;
}

export function CardAction({ className, ...props }: ComponentProps<typeof parts.Action>) {
  return <parts.Action {...props} className={cx("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className as string)} />;
}

export function CardContent({ className, ...props }: ComponentProps<typeof parts.Content>) {
  return <parts.Content {...props} className={cx("px-5 text-[13px]", className as string)} />;
}

export function CardFooter({ className, ...props }: ComponentProps<typeof parts.Footer>) {
  return <parts.Footer {...props} className={cx("flex items-center gap-2 px-5", className as string)} />;
}

export default Card;
