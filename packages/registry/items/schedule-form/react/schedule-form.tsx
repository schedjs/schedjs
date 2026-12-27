/**
 * Provenance: origin=own-work, license=MIT
 */
"use client";
import { useState } from "react";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { describeCron, nextRuns, validateCron } from "@schedjs/ui-headless";

export interface ScheduleFormValue {
  cron: string;
  timezone: string;
}

type ScheduleFormOptions = {
  cron?: string | undefined;
  timezone?: string | undefined;
  from?: string | undefined;
  count?: number | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  disabled?: boolean | undefined;
  onSubmit?: ((value: ScheduleFormValue) => void) | undefined;
  onCronChange?: ((cron: string) => void) | undefined;
};

export function upcomingFor(cron: string, timezone: string, from?: string, count = 3): string[] {
  const check = validateCron(cron, { timezone });
  if (!check.ok) return [];
  try {
    const dates = nextRuns(cron, {
      timezone,
      count,
      from: from ? new Date(from) : new Date(),
    });
    return dates.map((d) => d.toISOString());
  } catch {
    return [];
  }
}

function normalizeForm(o: ScheduleFormOptions) {
  const cron = typeof o.cron === "string" ? o.cron : "";
  const timezone = typeof o.timezone === "string" && o.timezone.trim() ? o.timezone.trim() : "UTC";
  const check = validateCron(cron, { timezone });
  const upcoming = check.ok ? upcomingFor(cron, timezone, o.from, o.count ?? 3) : [];
  return {
    cron,
    timezone,
    valid: check.ok,
    validationError: check.ok ? "" : (check.error ?? "Invalid cron expression"),
    description: check.ok ? describeCron(cron) : "",
    upcoming,
    loading: o.loading ?? false,
    errorText: typeof o.error === "string" ? o.error : "",
    disabled: o.disabled ?? false,
  };
}

const scheduleFormPrimitive = definePrimitive({
  name: "schedule-form",
  options: {
    cron: "string",
    timezone: "string",
    from: "string",
    count: "number",
    loading: "boolean",
    error: "string",
    disabled: "boolean",
    onSubmit: "action",
    onCronChange: "action",
  },
  state: (options: ScheduleFormOptions) => normalizeForm(options),
  sync: (options: ScheduleFormOptions) => normalizeForm(options),
  api: (context) => ({
    setCron(cron: string) {
      const next = String(cron ?? "");
      context.store.set({ cron: next });
      context.options().onCronChange?.(next);
    },
    submit() {
      const current = context.store.get();
      const check = validateCron(current.cron, { timezone: current.timezone });
      if (!check.ok || current.loading || current.disabled) return;
      context.options().onSubmit?.({ cron: current.cron, timezone: current.timezone });
    },
  }),
  slots: (slot) => ({
    root: slot({
      role: "form",
      attrs: (state) => ({
        "data-state": state.loading ? "loading" : state.errorText ? "error" : state.disabled ? "disabled" : state.valid ? "ready" : "invalid",
        "data-valid": String(state.valid),
        "aria-label": "Schedule form",
      }),
    }),
  }),
  agent: { actions: ["setCron", "submit"] },
});

const { Root } = createParts(scheduleFormPrimitive, { root: "div" });

export interface ScheduleFormProps {
  defaultCron?: string;
  timezone?: string;
  from?: string;
  count?: number;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
  onSubmit?: (value: ScheduleFormValue) => void;
  onCronChange?: (cron: string) => void;
}

export function ScheduleForm({
  defaultCron = "",
  timezone = "UTC",
  from,
  count = 3,
  loading = false,
  error,
  disabled = false,
  onSubmit,
  onCronChange,
}: ScheduleFormProps) {
  const [cron, setCron] = useState(defaultCron);
  const check = validateCron(cron, { timezone });
  const upcoming = check.ok ? upcomingFor(cron, timezone, from, count) : [];
  const description = check.ok ? describeCron(cron) : "";
  const validationError = check.ok ? "" : (check.error ?? "Invalid cron expression");

  return (
    <Root
      cron={cron}
      timezone={timezone}
      from={from ?? ""}
      count={count}
      loading={loading}
      error={error ?? ""}
      disabled={disabled}
      onSubmit={onSubmit}
      onCronChange={onCronChange}
      className="sched-schedule-form flex max-w-md flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!check.ok || disabled || loading) return;
          onSubmit?.({ cron, timezone });
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-muted-foreground">Cron expression</span>
          <Input
            aria-label="Cron expression"
            name="cron"
            placeholder="*/15 * * * *"
            className="h-9 w-full rounded-[10px] border border-border bg-background px-3 font-mono text-[13px] text-foreground"
            value={cron}
            disabled={disabled}
            aria-invalid={check.ok ? undefined : true}
            onValueChange={(value: string) => {
              setCron(value);
              onCronChange?.(value);
            }}
          />
        </label>
        <p data-slot="schedule-description" className="text-xs text-muted-foreground">
          {description || "—"}
        </p>
        <p data-slot="schedule-timezone" className="text-xs text-muted-foreground">
          timezone {timezone}
        </p>
        {validationError ? (
          <p data-slot="schedule-error" role="alert" className="text-sm text-destructive">
            {validationError}
          </p>
        ) : (
          <ul aria-label="Upcoming runs" className="flex flex-col gap-1 text-xs text-muted-foreground">
            {upcoming.map((at) => (
              <li key={at} data-upcoming-at={at}>
                {at}
              </li>
            ))}
          </ul>
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading schedule…
          </p>
        ) : null}
        <Button
          type="submit"
          disabled={disabled || loading || !check.ok}
          className="inline-flex h-8 w-fit items-center rounded-[9px] border border-primary bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-50"
        >
          Save schedule
        </Button>
      </form>
    </Root>
  );
}

export default ScheduleForm;
