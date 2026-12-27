<!--
  Provenance: origin=own-work, license=MIT
  Styled time field over the @ui-sdk time-input segmented primitive.
-->
<script lang="ts">
import { defineComponent, h } from "vue";
import {
  TimeInput as TimeInputPart,
  TimeInputSegment as TimeInputSegmentPart,
} from "@ui-sdk/vue/time-input";

export { createTimeInputController } from "@ui-sdk/vue/time-input";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const FIELD_BOX =
  "rounded-[10px] bg-[var(--time-input-face,var(--background))] text-[13px] " +
  "[--field-line:rgb(0_0_0/0.09)] dark:[--field-line:rgb(255_255_255/0.1)] " +
  "shadow-[0_0_0_1px_var(--field-line),0_1px_2px_rgb(0_0_0/0.05)] dark:shadow-[0_0_0_1px_var(--field-line)] " +
  "hover:[--field-line:rgb(0_0_0/0.16)] dark:hover:[--field-line:rgb(255_255_255/0.18)]";

const FIELD =
  FIELD_BOX +
  " flex h-[var(--time-input-height,2.25rem)] w-full min-w-0 cursor-text items-center gap-0 px-3 text-muted-foreground " +
  "has-[input:focus-visible]:ring-[3px] has-[input:focus-visible]:ring-ring/25 has-[input:focus-visible]:[--field-line:var(--ring)] dark:has-[input:focus-visible]:[--field-line:var(--ring)] " +
  "data-invalid:ring-[3px] data-invalid:ring-destructive/25 data-invalid:[--field-line:var(--destructive)] " +
  "data-disabled:cursor-not-allowed data-disabled:bg-muted data-disabled:[--field-line:rgb(0_0_0/0.06)] dark:data-disabled:[--field-line:rgb(255_255_255/0.06)] " +
  "data-readonly:bg-muted/50";

const SEGMENT =
  "h-full w-[1.4em] min-w-0 shrink-0 bg-transparent p-0 text-center text-[13px] leading-none font-medium " +
  "data-[type=dayPeriod]:w-[3.4em] " +
  "text-[color:var(--time-input-ink,var(--foreground))] tabular-nums outline-none " +
  "placeholder:text-muted-foreground/50 data-disabled:cursor-not-allowed data-disabled:text-muted-foreground";

const LITERAL = "px-0.5 text-[13px] leading-none text-muted-foreground select-none";

export const TimeInput = defineComponent({
  name: "TimeInput",
  inheritAttrs: false,
  setup(_, { attrs, slots }) {
    return () =>
      h(
        TimeInputPart as never,
        { ...attrs, class: cx(FIELD, (attrs as { class?: string }).class) },
        slots.default
          ? slots
          : {
              default: ({ state }: { state: { segments: Array<{ key: string; editable: boolean }> } }) =>
                state.segments.map((segment) =>
                  h(TimeInputSegmentPart as never, {
                    key: segment.key,
                    segment,
                    class: segment.editable ? SEGMENT : LITERAL,
                  }),
                ),
            },
      );
  },
});

export default TimeInput;
</script>
