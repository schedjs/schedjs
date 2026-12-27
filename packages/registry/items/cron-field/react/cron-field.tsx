/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { useMemo, useState } from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { describeCron, nextRuns, validateCron } from "@schedjs/ui-headless";

export interface CronFieldProps {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  timezone?: string;
  count?: number;
  disabled?: boolean;
  error?: string;
  loading?: boolean;
  label?: string;
}

function formatRun(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export function CronField({
  value,
  defaultValue = "*/15 * * * *",
  onChange,
  timezone = "UTC",
  count = 3,
  disabled = false,
  error,
  loading = false,
  label = "Cron expression",
}: CronFieldProps) {
  const [internal, setInternal] = useState(value ?? defaultValue);
  const current = value ?? internal;

  function handleChange(next: string) {
    if (value === undefined) setInternal(next);
    onChange?.(next);
  }

  const empty = current.trim().length === 0;
  const validation = useMemo(
    () => (loading || empty ? null : validateCron(current, { timezone })),
    [current, timezone, loading, empty],
  );
  const fieldError = error ?? (validation && !validation.ok ? validation.error : undefined);
  const description = loading
    ? "Loading schedule…"
    : empty
      ? "Enter a cron expression."
      : validation?.ok
        ? describeCron(current)
        : undefined;
  const runs = useMemo(() => {
    if (loading || error || empty || !validation?.ok) return [];
    try {
      return nextRuns(current, { count, timezone });
    } catch {
      return [];
    }
  }, [current, timezone, count, loading, error, empty, validation?.ok]);

  return (
    <div
      className="sched-cron-field flex flex-col gap-2"
      data-state={loading ? "loading" : fieldError ? "error" : empty ? "empty" : disabled ? "disabled" : "ready"}
    >
      <Field name="cron" className="flex flex-col gap-1.5" invalid={fieldError ? true : false} disabled={disabled}>
        <FieldLabel className="text-sm font-medium leading-none">{label}</FieldLabel>
        <Input
          className="rounded-md border border-input bg-background px-3 py-1.5 font-mono text-sm text-foreground"
          value={current}
          placeholder="*/15 * * * *"
          disabled={disabled}
          onValueChange={(next: string) => handleChange(next)}
        />
        <FieldDescription className="text-sm text-muted-foreground">{description}</FieldDescription>
        {fieldError && <FieldError className="text-sm text-destructive" match>{fieldError}</FieldError>}
      </Field>
      {loading ? (
        <p className="text-sm text-muted-foreground" role="status">
          Loading schedule…
        </p>
      ) : runs.length > 0 ? (
        <ul className="sched-cron-field-runs flex flex-col gap-1 text-sm text-muted-foreground" aria-label="Upcoming runs">
          {runs.map((date) => (
            <li key={date.toISOString()}>{formatRun(date, timezone)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default CronField;
