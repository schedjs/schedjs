<!--
  Provenance: origin=own-work, license=MIT
-->
<script setup lang="ts">
import { computed, ref } from "vue";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import { describeCron, nextRuns, validateCron } from "@schedjs/ui-headless";

export interface Props {
  value?: string;
  defaultValue?: string;
  timezone?: string;
  count?: number;
  disabled?: boolean;
  error?: string;
  loading?: boolean;
  label?: string;
}

const props = withDefaults(defineProps<Props>(), {
  defaultValue: "*/15 * * * *",
  timezone: "UTC",
  count: 3,
  disabled: false,
  loading: false,
  label: "Cron expression",
});

const emit = defineEmits<{
  (event: "update:value", value: string): void;
  (event: "change", value: string): void;
}>();

const internal = ref(props.value ?? props.defaultValue);
const current = computed(() => props.value ?? internal.value);
const empty = computed(() => current.value.trim().length === 0);

function handleChange(next: string, _details?: unknown) {
  if (props.value === undefined) internal.value = next;
  emit("update:value", next);
  emit("change", next);
}

const validation = computed(() =>
  props.loading || empty.value ? null : validateCron(current.value, { timezone: props.timezone }),
);
const fieldError = computed(
  () => props.error ?? (validation.value && !validation.value.ok ? validation.value.error : undefined),
);
const description = computed(() =>
  props.loading
    ? "Loading schedule…"
    : empty.value
      ? "Enter a cron expression."
      : validation.value?.ok
        ? describeCron(current.value)
        : "",
);
const runs = computed(() => {
  if (props.loading || props.error || empty.value || !validation.value?.ok) return [];
  try {
    return nextRuns(current.value, { count: props.count, timezone: props.timezone });
  } catch {
    return [];
  }
});

function formatRun(date: Date): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: props.timezone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}
</script>

<template>
  <div
    class="sched-cron-field flex flex-col gap-2"
    :data-state="loading ? 'loading' : fieldError ? 'error' : empty ? 'empty' : disabled ? 'disabled' : 'ready'"
  >
    <Field name="cron" class="flex flex-col gap-1.5" :invalid="fieldError ? true : undefined" :disabled="disabled">
      <FieldLabel class="text-sm font-medium leading-none">{{ label }}</FieldLabel>
      <Input
        class="rounded-md border border-input bg-background px-3 py-1.5 font-mono text-sm text-foreground"
        :value="current"
        placeholder="*/15 * * * *"
        :disabled="disabled"
        @value-change="handleChange"
      />
      <FieldDescription class="text-sm text-muted-foreground">{{ description }}</FieldDescription>
      <FieldError v-if="fieldError" class="text-sm text-destructive" match>{{ fieldError }}</FieldError>
    </Field>
    <p v-if="loading" class="text-sm text-muted-foreground" role="status">Loading schedule…</p>
    <ul v-else-if="runs.length > 0" class="sched-cron-field-runs flex flex-col gap-1 text-sm text-muted-foreground" aria-label="Upcoming runs">
      <li v-for="date in runs" :key="date.toISOString()">{{ formatRun(date) }}</li>
    </ul>
  </div>
</template>
