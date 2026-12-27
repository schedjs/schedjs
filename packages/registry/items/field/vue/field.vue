<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): registry/components/keyframery/field.tsx
-->
<script lang="ts">
import { defineComponent, h, type Component } from "vue";
import {
  Field as FieldPart,
  FieldControl as FieldControlPart,
  FieldDescription as FieldDescriptionPart,
  FieldError as FieldErrorPart,
  FieldGroup as FieldGroupPart,
  FieldLabel as FieldLabelPart,
  FieldLegend as FieldLegendPart,
  FieldSet as FieldSetPart,
} from "@ui-sdk/vue/field";

export { useFieldControl } from "@ui-sdk/vue/field";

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

function wrap(name: string, part: Component, base: string) {
  return defineComponent({
    name,
    setup(_, { attrs, slots }) {
      return () =>
        h(
          part as never,
          {
            ...attrs,
            class: cx(base, (attrs as { class?: string }).class),
          },
          slots,
        );
    },
  });
}

export const Field = wrap("Field", FieldPart as never, "sched-field flex min-w-0 flex-col gap-1.5");
export const FieldLabel = wrap(
  "FieldLabel",
  FieldLabelPart as never,
  "w-fit text-[13px] leading-4 font-medium text-foreground data-disabled:opacity-50",
);
export const FieldControl = wrap("FieldControl", FieldControlPart as never, `sched-field-control ${FIELD_BOX}`);
export const FieldDescription = wrap(
  "FieldDescription",
  FieldDescriptionPart as never,
  "text-xs leading-4 text-muted-foreground data-disabled:opacity-50",
);
export const FieldError = wrap("FieldError", FieldErrorPart as never, "text-xs leading-4 font-medium text-destructive");
export const FieldSet = wrap("FieldSet", FieldSetPart as never, "m-0 flex min-w-0 flex-col gap-4 border-0 p-0");
export const FieldLegend = wrap(
  "FieldLegend",
  FieldLegendPart as never,
  "float-left w-full p-0 text-[15px] leading-5 font-semibold tracking-tight text-foreground",
);
export const FieldGroup = wrap("FieldGroup", FieldGroupPart as never, "flex min-w-0 flex-col gap-4");

export default Field;
</script>
