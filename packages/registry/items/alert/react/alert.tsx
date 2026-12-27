/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): destructive alert surface.
 */
"use client";
import type { ReactNode } from "react";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** One error surface for the whole admin: bordered red-tinted box with a warning icon. */
export const ALERT_SURFACE =
  "sched-alert flex w-full items-start gap-2 rounded-[10px] border border-border bg-muted px-3 py-2 text-left text-[14px] leading-[22px] font-medium text-destructive " +
  "[border-color:color-mix(in_srgb,var(--destructive)_28%,transparent)] [background-color:color-mix(in_srgb,var(--destructive)_6%,transparent)]";

export interface AlertProps {
  children?: ReactNode;
  className?: string;
  [key: string]: unknown;
}

export function Alert({ children, className, ...rest }: AlertProps) {
  return (
    <div role="alert" {...(rest as any)} className={cx(ALERT_SURFACE, className)}>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="mt-[3px] size-4 shrink-0"
      >
        <path d="M12 3 2 21h20L12 3Z" />
        <path d="M12 9v5" />
        <path d="M12 17.5h.01" />
      </svg>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

export default Alert;
