/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/select.tsx
 */
"use client";
import type { ReactNode } from "react";
import {
  Select as SelectPart,
  SelectArrow as SelectArrowPart,
  SelectClear as SelectClearPart,
  SelectContent as SelectContentPart,
  SelectEmpty as SelectEmptyPart,
  SelectGroup as SelectGroupPart,
  SelectGroupLabel as SelectGroupLabelPart,
  SelectItem as SelectItemPart,
  SelectItemIcon as SelectItemIconPart,
  SelectItemIndicator as SelectItemIndicatorPart,
  SelectItemText as SelectItemTextPart,
  SelectLabel as SelectLabelPart,
  SelectList as SelectListPart,
  SelectSeparator as SelectSeparatorPart,
  SelectTrigger as SelectTriggerPart,
  SelectValue as SelectValuePart,
  SelectValueIcon as SelectValueIconPart,
} from "@ui-sdk/react/select";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const FIELD =
  "flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-[10px] bg-background px-3 text-start text-[13px] text-foreground outline-none select-none " +
  "shadow-[0_0_0_1px_var(--select-line,var(--input)),0_1px_2px_rgb(0_0_0/0.05)] hover:[--select-line:var(--muted-foreground)] " +
  "data-open:[--select-line:var(--ring)] focus-visible:outline-[3px] focus-visible:outline-ring/30 focus-visible:[--select-line:var(--ring)] " +
  "aria-invalid:[--select-line:var(--destructive)] data-disabled:cursor-not-allowed data-disabled:opacity-50 " +
  "[&>svg:last-child]:ms-auto [&>svg:last-child]:size-4 [&>svg:last-child]:shrink-0 [&>svg:last-child]:text-muted-foreground";

const ROW =
  "group/item relative flex min-h-8 cursor-default items-center gap-2 rounded-[8px] px-2 py-1.5 text-[13px] leading-4 outline-none select-none " +
  "data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50";

function Chevron() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 6.5 3-3 3 3M5 9.5l3 3 3-3" />
    </svg>
  );
}

export interface SelectProps {
  className?: string;
  children?: ReactNode;
  [key: string]: unknown;
}

export function Select({ children, ...props }: SelectProps) {
  return <SelectPart {...(props as any)}>{children}</SelectPart>;
}

export function SelectTrigger({ className, children, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return (
    <SelectTriggerPart {...(props as any)} className={cx(FIELD, "sched-select-trigger", className)}>
      {children}
      <Chevron />
    </SelectTriggerPart>
  );
}

export function SelectValue({ className, ...props }: { className?: string; [key: string]: unknown }) {
  return (
    <SelectValuePart {...(props as any)} className={cx("min-w-0 flex-1 truncate data-placeholder:text-muted-foreground", className)} />
  );
}

export function SelectValueIcon({ className, ...props }: { className?: string; [key: string]: unknown }) {
  return <SelectValueIconPart {...(props as any)} className={cx("inline-flex size-4 shrink-0 items-center justify-center", className)} />;
}

export function SelectContent({ className, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return (
    <SelectContentPart
      {...(props as any)}
      className={cx(
        "sched-select-content z-50 m-0 flex min-w-[var(--anchor-width,8rem)] flex-col rounded-[14px] bg-popover p-1.5 text-popover-foreground outline-none",
        "shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_2px_6px_-2px_rgb(0_0_0/0.08),0_12px_32px_-8px_rgb(0_0_0/0.18)]",
        "dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_12px_32px_-8px_rgb(0_0_0/0.7)]",
        className,
      )}
    />
  );
}

export function SelectList({ className, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return <SelectListPart {...(props as any)} className={cx("flex flex-col gap-px overflow-y-auto", className)} />;
}

export function SelectGroup({ className, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return <SelectGroupPart {...(props as any)} className={cx("flex flex-col gap-px", className)} />;
}

export function SelectLabel({ className, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return <SelectLabelPart {...(props as any)} className={cx("block px-2 py-1.5 text-xs font-medium text-muted-foreground", className)} />;
}

export function SelectGroupLabel({ className, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return (
    <SelectGroupLabelPart
      {...(props as any)}
      className={cx("px-2 py-1.5 text-xs font-medium text-muted-foreground", className)}
    />
  );
}

export function SelectItem({ className, ...props }: { className?: string; children?: ReactNode; value?: string; [key: string]: unknown }) {
  return <SelectItemPart {...(props as any)} className={cx(ROW, className)} />;
}

export function SelectItemText({ className, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return <SelectItemTextPart {...(props as any)} className={cx("flex-1 truncate", className)} />;
}

export function SelectItemIndicator({ className, children, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return (
    <SelectItemIndicatorPart {...(props as any)} className={cx("inline-flex size-3.5 shrink-0 items-center justify-center", className)}>
      {children ?? (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-3.5">
          <path d="m3.5 8.5 3 3 6-7" />
        </svg>
      )}
    </SelectItemIndicatorPart>
  );
}

export function SelectItemIcon({ className, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return <SelectItemIconPart {...(props as any)} className={cx("inline-flex size-4 shrink-0 items-center justify-center", className)} />;
}

export function SelectSeparator({ className, ...props }: { className?: string; [key: string]: unknown }) {
  return <SelectSeparatorPart {...(props as any)} className={cx("my-1 h-px bg-border", className)} />;
}

export function SelectEmpty({ className, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return <SelectEmptyPart {...(props as any)} className={cx("px-2 py-1.5 text-[13px] text-muted-foreground", className)} />;
}

export function SelectClear({ className, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return <SelectClearPart {...(props as any)} className={cx("grid size-6 shrink-0 place-items-center rounded-[7px] text-muted-foreground hover:text-foreground", className)} />;
}

export const SelectArrow = SelectArrowPart;

export default Select;
