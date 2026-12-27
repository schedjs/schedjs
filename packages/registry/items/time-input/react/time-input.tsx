/**
 * Provenance: origin=own-work, license=MIT
 * Styled time field over the @ui-sdk time-input segmented primitive.
 */
"use client";

import * as React from "react"

import {
  TimeInput as TimeInputPrimitive,
  TimeInputSegment as TimeInputSegmentPrimitive,
} from "@ui-sdk/react/time-input"

export { createTimeInputController } from "@ui-sdk/react/time-input"

/* UI SDK accepts a class name or a function of state; keep both working. */
function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

function withClass<S>(base: string, className: string | ((state: S) => string | undefined) | undefined) {
  return typeof className === "function" ? (state: S) => cx(base, className(state)) : cx(base, className)
}

/* The field look, as in Input and date-picker: one hairline variable that hover, focus and invalid change. */
const fieldBox =
  "rounded-[10px] bg-[var(--time-input-face,var(--background))] text-[13px] " +
  "[--field-line:rgb(0_0_0/0.09)] dark:[--field-line:rgb(255_255_255/0.1)] " +
  "shadow-[0_0_0_1px_var(--field-line),0_1px_2px_rgb(0_0_0/0.05)] dark:shadow-[0_0_0_1px_var(--field-line)] " +
  "hover:[--field-line:rgb(0_0_0/0.16)] dark:hover:[--field-line:rgb(255_255_255/0.18)]"

const fieldLook = cx(
  fieldBox,
  "flex h-[var(--time-input-height,2.25rem)] w-full min-w-0 cursor-text items-center gap-0 px-3 text-muted-foreground",
  "has-[input:focus-visible]:ring-[3px] has-[input:focus-visible]:ring-ring/25 has-[input:focus-visible]:[--field-line:var(--ring)] dark:has-[input:focus-visible]:[--field-line:var(--ring)]",
  "data-invalid:ring-[3px] data-invalid:ring-destructive/25 data-invalid:[--field-line:var(--destructive)]",
  "data-disabled:cursor-not-allowed data-disabled:bg-muted data-disabled:[--field-line:rgb(0_0_0/0.06)] dark:data-disabled:[--field-line:rgb(255_255_255/0.06)]",
  "data-readonly:bg-muted/50",
)

/* A segment you type in: hour, minute, second or AM/PM. The unit is named by the primitive. */
const segment =
  "h-full w-[1.4em] min-w-0 shrink-0 bg-transparent p-0 text-center text-[13px] leading-none font-medium " +
  "data-[type=dayPeriod]:w-[3.4em] " +
  "text-[color:var(--time-input-ink,var(--foreground))] tabular-nums outline-none " +
  "placeholder:text-muted-foreground/50 data-disabled:cursor-not-allowed data-disabled:text-muted-foreground"

/* The colon between segments. */
const literal = "px-0.5 text-[13px] leading-none text-muted-foreground select-none"

export interface TimeInputProps {
  /** A time like "14:30", or "14:30:15" with seconds, or null. */
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string | null) => void;
  granularity?: "hour" | "minute" | "second";
  hourCycle?: 12 | 24;
  min?: string;
  max?: string;
  locale?: string;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
  form?: string;
  className?: string;
  id?: string;
  children?: React.ReactNode | ((state: { segments: readonly { key: string; editable: boolean }[] }) => React.ReactNode);
}

function TimeInput({ className, children, ...props }: TimeInputProps) {
  return (
    <TimeInputPrimitive
      className={withClass(fieldLook, className)}
      {...props}
    >
      {children ??
        ((state) => (
          <>
            {state.segments.map((item) => (
              <TimeInputSegmentPrimitive
                key={item.key}
                segment={item as never}
                className={item.editable ? segment : literal}
              />
            ))}
          </>
        ))}
    </TimeInputPrimitive>
  )
}

export { TimeInput }
export default TimeInput
