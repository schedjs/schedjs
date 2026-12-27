<!--
  Provenance: origin=own-work, license=MIT
-->
<script lang="ts">
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";
import { describeCron, nextRuns, validateCron } from "@schedjs/ui-headless";

export interface ScheduleFormValue {
  cron: string;
  timezone: string;
}

type ScheduleFormOptions = {
  cron?: string;
  timezone?: string;
  from?: string;
  count?: number;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
  onSubmit?: (value: ScheduleFormValue) => void;
  onCronChange?: (cron: string) => void;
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

export const { Root: ScheduleFormRoot } = createParts(scheduleFormPrimitive, { root: "div" });
</script>

<script setup lang="ts">
import { computed, ref } from "vue";
import { Button } from "@ui-sdk/vue/button";
import { Input } from "@ui-sdk/vue/input";

export interface Props {
  defaultCron?: string;
  timezone?: string;
  from?: string;
  count?: number;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  defaultCron: "",
  timezone: "UTC",
  count: 3,
  loading: false,
  disabled: false,
});
const emit = defineEmits<{
  (event: "submit", value: ScheduleFormValue): void;
  (event: "cronChange", cron: string): void;
}>();

const cron = ref(props.defaultCron);
const check = computed(() => validateCron(cron.value, { timezone: props.timezone }));
const upcoming = computed(() => (check.value.ok ? upcomingFor(cron.value, props.timezone, props.from, props.count) : []));
const description = computed(() => (check.value.ok ? describeCron(cron.value) : ""));
const validationError = computed(() => (check.value.ok ? "" : (check.value.error ?? "Invalid cron expression")));

function onInput(value: string) {
  cron.value = value;
  emit("cronChange", value);
}

function submit() {
  if (!check.value.ok || props.disabled || props.loading) return;
  emit("submit", { cron: cron.value, timezone: props.timezone });
}
</script>

<template>
  <ScheduleFormRoot
    :cron="cron"
    :timezone="timezone"
    :from="from ?? ''"
    :count="count"
    :loading="loading"
    :error="error ?? ''"
    :disabled="disabled"
    :on-submit="(value: ScheduleFormValue) => emit('submit', value)"
    :on-cron-change="(value: string) => emit('cronChange', value)"
    class="sched-schedule-form flex max-w-md flex-col gap-3 rounded-[14px] border border-border bg-card p-4 text-card-foreground"
  >
    <form class="flex flex-col gap-3" @submit.prevent="submit">
      <label class="flex flex-col gap-1 text-sm">
        <span class="text-xs font-medium text-muted-foreground">Cron expression</span>
        <Input
          aria-label="Cron expression"
          name="cron"
          placeholder="*/15 * * * *"
          class="h-9 w-full rounded-[10px] border border-border bg-background px-3 font-mono text-[13px] text-foreground"
          :model-value="cron"
          :disabled="disabled"
          :aria-invalid="check.ok ? undefined : true"
          @update:model-value="onInput"
        />
      </label>
      <p data-slot="schedule-description" class="text-xs text-muted-foreground">{{ description || "—" }}</p>
      <p data-slot="schedule-timezone" class="text-xs text-muted-foreground">timezone {{ timezone }}</p>
      <p v-if="validationError" data-slot="schedule-error" role="alert" class="text-sm text-destructive">
        {{ validationError }}
      </p>
      <ul v-else aria-label="Upcoming runs" class="flex flex-col gap-1 text-xs text-muted-foreground">
        <li v-for="at in upcoming" :key="at" :data-upcoming-at="at">{{ at }}</li>
      </ul>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading schedule…</p>
      <Button
        type="submit"
        :disabled="disabled || loading || !check.ok"
        class="inline-flex h-8 w-fit items-center rounded-[9px] border border-primary bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-50"
      >
        Save schedule
      </Button>
    </form>
  </ScheduleFormRoot>
</template>
