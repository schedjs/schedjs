/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/field.tsx
 */
"use client";
import type { ComponentProps, ReactNode } from "react";
import {
  Field as FieldPart,
  FieldControl as FieldControlPart,
  FieldDescription as FieldDescriptionPart,
  FieldError as FieldErrorPart,
  FieldGroup as FieldGroupPart,
  FieldLabel as FieldLabelPart,
  FieldLegend as FieldLegendPart,
  FieldSet as FieldSetPart,
} from "@ui-sdk/react/field";

export { useFieldControl } from "@ui-sdk/react/field";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const FIELD_BOX =
  "h-9 w-full min-w-0 rounded-[10px] bg-background px-3 text-[13px] text-foreground " +
  "outline-0 outline-ring aria-invalid:outline-destructive " +
  "shadow-[0_0_0_1px_var(--input-line,var(--input)),0_1px_2px_rgb(0_0_0/0.05)] " +
  "hover:[--input-line:var(--muted-foreground)] placeholder:text-muted-foreground " +
  "focus-visible:outline-[3px] focus-visible:outline-ring/30 focus-visible:[--input-line:var(--ring)] " +
  "aria-invalid:[--input-line:var(--destructive)] aria-invalid:focus-visible:outline-destructive/30 " +
  "disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground";

export interface FieldProps {
  name?: string;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
  children?: ReactNode;
  [key: string]: unknown;
}

export function Field({ className, ...props }: FieldProps) {
  return (
    <FieldPart
      {...(props as any)}
      className={cx("sched-field flex min-w-0 flex-col gap-1.5", className)}
    />
  );
}

export function FieldLabel({ className, ...props }: ComponentProps<typeof FieldLabelPart>) {
  return (
    <FieldLabelPart
      {...props}
      className={cx("w-fit text-[13px] leading-4 font-medium text-foreground data-disabled:opacity-50", className as string)}
    />
  );
}

export function FieldControl({ className, ...props }: ComponentProps<typeof FieldControlPart>) {
  return <FieldControlPart {...props} className={cx("sched-field-control", FIELD_BOX, className as string)} />;
}

export function FieldDescription({ className, ...props }: ComponentProps<typeof FieldDescriptionPart>) {
  return (
    <FieldDescriptionPart
      {...props}
      className={cx("text-xs leading-4 text-muted-foreground data-disabled:opacity-50", className as string)}
    />
  );
}

export function FieldError({ className, ...props }: ComponentProps<typeof FieldErrorPart>) {
  return <FieldErrorPart {...props} className={cx("text-xs leading-4 font-medium text-destructive", className as string)} />;
}

export function FieldSet({ className, ...props }: ComponentProps<typeof FieldSetPart>) {
  return <FieldSetPart {...props} className={cx("m-0 flex min-w-0 flex-col gap-4 border-0 p-0", className as string)} />;
}

export function FieldLegend({ className, ...props }: ComponentProps<typeof FieldLegendPart>) {
  return (
    <FieldLegendPart
      {...props}
      className={cx("float-left w-full p-0 text-[15px] leading-5 font-semibold tracking-tight text-foreground", className as string)}
    />
  );
}

export function FieldGroup({ className, ...props }: ComponentProps<typeof FieldGroupPart>) {
  return <FieldGroupPart {...props} className={cx("flex min-w-0 flex-col gap-4", className as string)} />;
}

export default Field;
