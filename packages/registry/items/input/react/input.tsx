/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/input.tsx
 */
"use client";
import type { ReactNode } from "react";
import {
  Input as InputPart,
  InputClear as InputClearPart,
  InputGroup as InputGroupPart,
} from "@ui-sdk/react/input";

export { createInputController } from "@ui-sdk/react/input";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const FIELD_BOX =
  "h-9 w-full min-w-0 rounded-[10px] bg-background px-3 text-[13px] text-foreground " +
  "outline-0 outline-ring aria-invalid:outline-destructive " +
  "shadow-[0_0_0_1px_var(--input-line,var(--input)),0_1px_2px_rgb(0_0_0/0.05)] " +
  "hover:[--input-line:var(--muted-foreground)] " +
  "placeholder:text-muted-foreground " +
  "focus-visible:outline-[3px] focus-visible:outline-ring/30 focus-visible:[--input-line:var(--ring)] " +
  "aria-invalid:[--input-line:var(--destructive)] aria-invalid:focus-visible:outline-destructive/30 " +
  "disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground";

export interface InputProps {
  className?: string;
  placeholder?: string;
  defaultValue?: string;
  value?: string;
  disabled?: boolean;
  readOnly?: boolean;
  id?: string;
  type?: string;
  autoComplete?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  [key: string]: unknown;
}

export function Input({ className, ...props }: InputProps) {
  return <InputPart {...(props as any)} className={cx("sched-input", FIELD_BOX, className)} />;
}

export function InputGroup({ className, children, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return (
    <InputGroupPart
      {...(props as any)}
      className={cx(
        "sched-input-group relative flex h-9 w-full min-w-0 cursor-text items-center gap-2 rounded-[10px] bg-background px-3 text-muted-foreground select-none",
        "shadow-[0_0_0_1px_var(--input-line,var(--input)),0_1px_2px_rgb(0_0_0/0.05)] hover:[--input-line:var(--muted-foreground)]",
        "has-[input:focus-visible]:outline-[3px] has-[input:focus-visible]:outline-ring/30 has-[input:focus-visible]:[--input-line:var(--ring)]",
        "[&_svg]:size-4 [&_svg]:shrink-0",
        "[&_[data-slot=input]]:h-full [&_[data-slot=input]]:flex-1 [&_[data-slot=input]]:rounded-none [&_[data-slot=input]]:bg-transparent [&_[data-slot=input]]:px-0 [&_[data-slot=input]]:pr-7 [&_[data-slot=input]]:shadow-none [&_[data-slot=input]]:outline-0",
        className,
      )}
    >
      {children}
    </InputGroupPart>
  );
}

export function InputClear({ className, children, ...props }: { className?: string; children?: ReactNode; [key: string]: unknown }) {
  return (
    <InputClearPart
      {...(props as any)}
      className={cx(
        "absolute top-1/2 right-2 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-[7px] text-muted-foreground outline-none",
        "hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        "[&_svg]:size-3.5",
        className,
      )}
    >
      {children ?? (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="m4.5 4.5 7 7m0-7-7 7" />
        </svg>
      )}
    </InputClearPart>
  );
}

export default Input;
