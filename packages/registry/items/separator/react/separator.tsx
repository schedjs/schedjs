/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/separator.tsx
 */
"use client";
import type { CSSProperties, ReactNode } from "react";
import { Separator as SeparatorPart } from "@ui-sdk/react/separator";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export interface SeparatorProps {
  orientation?: "horizontal" | "vertical";
  decorative?: boolean;
  className?: string;
  style?: CSSProperties;
}

export interface SeparatorLabelProps {
  className?: string;
  children?: ReactNode;
}

export function Separator({ orientation = "horizontal", decorative = false, className, style }: SeparatorProps) {
  return (
    <SeparatorPart
      orientation={orientation}
      decorative={decorative}
      style={style}
      className={cx(
        "sched-separator shrink-0 bg-[var(--separator-line,var(--border))]",
        orientation === "vertical" ? "w-px self-stretch" : "h-px w-full",
        className,
      )}
    />
  );
}

export function SeparatorLabel({ className, children }: SeparatorLabelProps) {
  return (
    <span
      data-slot="separator-label"
      className={cx("shrink-0 px-3 text-xs leading-none text-muted-foreground", className)}
    >
      {children}
    </span>
  );
}

export default Separator;
