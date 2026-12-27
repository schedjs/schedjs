/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/segmented-control.tsx
 */
"use client";
import type { ReactNode } from "react";
import {
  SegmentedControl as SegmentedControlPart,
  SegmentedControlIndicator as SegmentedControlIndicatorPart,
  SegmentedControlItem as SegmentedControlItemPart,
} from "@ui-sdk/react/segmented-control";

export { createSegmentedControlController } from "@ui-sdk/react/segmented-control";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const ITEM_BOX =
  "relative z-10 inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[9px] px-3 text-[13px] leading-none font-medium whitespace-nowrap select-none outline-none " +
  "text-muted-foreground data-checked:text-foreground hover:text-foreground " +
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background " +
  "data-disabled:pointer-events-none data-disabled:opacity-40 [&_svg]:size-3.5 [&_svg]:shrink-0";

const INDICATOR_CLASS =
  "pointer-events-none absolute z-0 rounded-[9px] bg-background shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_1px_1px_rgb(0_0_0/0.05),0_3px_6px_-2px_rgb(0_0_0/0.1)] " +
  "dark:bg-accent dark:shadow-[0_0_0_1px_rgb(255_255_255/0.07),inset_0_1px_0_rgb(255_255_255/0.08),0_2px_6px_-1px_rgb(0_0_0/0.6)] " +
  "[transition:left_260ms_ease,top_260ms_ease,width_260ms_ease,height_260ms_ease] " +
  "left-[var(--segmented-control-indicator-left,0px)] top-[var(--segmented-control-indicator-top,0px)] w-[var(--segmented-control-indicator-width,0px)] h-[var(--segmented-control-indicator-height,0px)]";

export interface SegmentedControlProps {
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string | null, details?: unknown) => void;
  orientation?: "horizontal" | "vertical";
  disabled?: boolean;
  readOnly?: boolean;
  name?: string;
  className?: string;
  children?: ReactNode;
  [key: string]: unknown;
}

export function SegmentedControl({ className, children, orientation = "horizontal", ...props }: SegmentedControlProps) {
  return (
    <SegmentedControlPart
      orientation={orientation}
      {...(props as any)}
      className={cx(
        "sched-segmented-control relative isolate inline-flex w-fit items-stretch gap-0.5 rounded-xl bg-muted p-1 outline-none",
        "shadow-[inset_0_1px_2px_rgb(0_0_0/0.07),inset_0_0_0_1px_rgb(0_0_0/0.035)]",
        "dark:shadow-[inset_0_1px_2px_rgb(0_0_0/0.5),inset_0_0_0_1px_rgb(255_255_255/0.04)]",
        "data-disabled:opacity-60",
        orientation === "vertical" && "flex-col",
        className,
      )}
    >
      {children}
      <SegmentedControlIndicatorPart aria-hidden="true" className={INDICATOR_CLASS} />
    </SegmentedControlPart>
  );
}

export interface SegmentedControlItemProps {
  value: string;
  disabled?: boolean;
  className?: string;
  children?: ReactNode;
  [key: string]: unknown;
}

export function SegmentedControlItem({ className, children, ...props }: SegmentedControlItemProps) {
  return (
    <SegmentedControlItemPart {...(props as any)} className={cx(ITEM_BOX, className)}>
      {children}
    </SegmentedControlItemPart>
  );
}

export const SegmentedControlIndicator = SegmentedControlIndicatorPart;

export default SegmentedControl;
