/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/tooltip.tsx
 */
"use client";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import {
  Tooltip as TooltipPart,
  TooltipArrow as TooltipArrowPart,
  TooltipContent as TooltipContentPart,
  TooltipShortcut as TooltipShortcutPart,
  TooltipTrigger as TooltipTriggerPart,
} from "@ui-sdk/react/tooltip";

export { createTooltipController } from "@ui-sdk/react/tooltip";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function Tooltip(props: ComponentProps<typeof TooltipPart>) {
  return <TooltipPart {...props} />;
}

export function TooltipTrigger({ className, ...props }: ComponentProps<typeof TooltipTriggerPart>) {
  return (
    <TooltipTriggerPart
      className={cx(
        "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className as string,
      )}
      {...props}
    />
  );
}

export interface TooltipContentProps {
  className?: string;
  sideOffset?: number;
  style?: CSSProperties;
  children?: ReactNode;
  [key: string]: unknown;
}

export function TooltipContent({ className, sideOffset = 6, ...props }: TooltipContentProps) {
  return (
    <TooltipContentPart
      sideOffset={sideOffset}
      className={cx(
        "sched-tooltip m-0 flex max-w-64 items-center gap-2 rounded-lg border-0 bg-foreground px-2 py-1.5 text-xs leading-4 font-medium text-background outline-none",
        "shadow-[0_1px_2px_rgb(0_0_0/0.12),0_6px_16px_-4px_rgb(0_0_0/0.24)]",
        className,
      )}
      {...props}
    />
  );
}

export function TooltipArrow({ className, ...props }: ComponentProps<typeof TooltipArrowPart>) {
  return (
    <TooltipArrowPart
      className={cx("pointer-events-none fill-foreground text-foreground", className as string)}
      {...props}
    />
  );
}

export function TooltipShortcut({ className, ...props }: ComponentProps<typeof TooltipShortcutPart>) {
  return (
    <TooltipShortcutPart
      className={cx("rounded bg-background/15 px-1 py-0.5 text-[11px] leading-none font-medium", className as string)}
      {...props}
    />
  );
}

export default Tooltip;
