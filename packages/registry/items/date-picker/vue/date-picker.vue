<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): registry/components/keyframery/date-picker.tsx
-->
<script lang="ts">
import { defineComponent, h, type PropType } from "vue";
import {
  CalendarDay as CalendarDayPart,
  CalendarGrid as CalendarGridPart,
  CalendarHeading as CalendarHeadingPart,
  CalendarMonthSelect as CalendarMonthSelectPart,
  CalendarNext as CalendarNextPart,
  CalendarPrevious as CalendarPreviousPart,
  CalendarWeekday as CalendarWeekdayPart,
  CalendarWeekdays as CalendarWeekdaysPart,
  CalendarWeeks as CalendarWeeksPart,
  CalendarYearSelect as CalendarYearSelectPart,
  DatePicker as DatePickerPart,
  DatePickerClear as DatePickerClearPart,
  DatePickerContent as DatePickerContentPart,
  DatePickerHint as DatePickerHintPart,
  DatePickerInput as DatePickerInputPart,
  DatePickerPreset as DatePickerPresetPart,
  DatePickerTrigger as DatePickerTriggerPart,
} from "@ui-sdk/vue/date-picker";

export { createDatePickerController } from "@ui-sdk/vue/date-picker";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const FIELD_BOX =
  "rounded-[10px] bg-background text-[13px] " +
  "[--field-line:var(--input)] shadow-[0_0_0_1px_var(--field-line),0_1px_2px_rgb(0_0_0/0.05)] " +
  "hover:[--field-line:var(--muted-foreground)]";

const FIELD =
  FIELD_BOX +
  " flex h-9 w-full min-w-0 cursor-text items-center gap-1 pr-1 pl-3 text-muted-foreground " +
  "has-[input:focus-visible]:outline-[3px] has-[input:focus-visible]:outline-ring/30 has-[input:focus-visible]:[--field-line:var(--ring)] " +
  "group-data-open:[--field-line:var(--ring)] group-data-invalid:[--field-line:var(--destructive)] " +
  "group-data-disabled:cursor-not-allowed group-data-disabled:bg-muted group-data-readonly:bg-muted/50";

const INPUT =
  "h-full w-full min-w-0 flex-1 bg-transparent text-[13px] text-foreground tabular-nums outline-none placeholder:text-muted-foreground/70 " +
  "data-disabled:cursor-not-allowed data-disabled:text-muted-foreground";

const TRIGGER =
  "grid size-7 shrink-0 cursor-pointer place-items-center rounded-[7px] text-muted-foreground outline-none [&_svg]:size-4 " +
  "hover:bg-foreground/[0.06] hover:text-foreground data-open:bg-accent data-open:text-foreground " +
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background " +
  "data-disabled:pointer-events-none data-disabled:opacity-50";

const CLEAR =
  "grid size-6 shrink-0 cursor-pointer place-items-center rounded-[7px] text-muted-foreground outline-none [&_svg]:size-3.5 " +
  "hover:bg-foreground/[0.06] hover:text-foreground " +
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background " +
  "data-empty:pointer-events-none data-empty:opacity-0 data-disabled:pointer-events-none data-disabled:opacity-0";

const CONTENT =
  "z-50 flex w-max flex-col gap-2 rounded-[14px] bg-popover p-3 text-popover-foreground outline-none " +
  "shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_2px_6px_-2px_rgb(0_0_0/0.08),0_12px_32px_-8px_rgb(0_0_0/0.18)] " +
  "dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_12px_32px_-8px_rgb(0_0_0/0.7)]";

const STEP =
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[9px] bg-background text-muted-foreground outline-none select-none [&_svg]:size-4 " +
  "shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_1px_1px_rgb(0_0_0/0.05),0_3px_6px_-2px_rgb(0_0_0/0.1)] " +
  "dark:bg-accent dark:shadow-[0_0_0_1px_rgb(255_255_255/0.07),inset_0_1px_0_rgb(255_255_255/0.08),0_2px_6px_-1px_rgb(0_0_0/0.6)] " +
  "hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover " +
  "data-disabled:pointer-events-none data-disabled:opacity-40";

const SELECT_FIELD =
  "h-7 cursor-pointer appearance-none rounded-[8px] bg-background px-2 text-[13px] font-medium text-foreground outline-none " +
  "shadow-[0_0_0_1px_rgb(0_0_0/0.09),0_1px_2px_rgb(0_0_0/0.05)] hover:shadow-[0_0_0_1px_rgb(0_0_0/0.16),0_1px_2px_rgb(0_0_0/0.05)] " +
  "dark:shadow-[0_0_0_1px_rgb(255_255_255/0.1)] dark:hover:shadow-[0_0_0_1px_rgb(255_255_255/0.16)] " +
  "focus-visible:shadow-[0_0_0_1px_var(--ring)] focus-visible:ring-[3px] focus-visible:ring-ring/25 " +
  "data-disabled:pointer-events-none data-disabled:opacity-40";

const GRID =
  "border-separate border-spacing-x-0 border-spacing-y-0.5 data-disabled:opacity-50 " +
  "before:rounded-[9px] before:bg-primary after:rounded-[9px] after:bg-primary";

const WEEKDAY = "h-7 w-8 p-0 text-center text-[11px] font-medium text-muted-foreground";

const DAY =
  "relative size-8 cursor-pointer rounded-[9px] p-0 text-center align-middle text-[13px] leading-none font-medium text-foreground tabular-nums outline-none select-none " +
  "not-data-selected:not-data-range-start:not-data-range-end:hover:bg-foreground/[0.06] " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring " +
  "data-selected:not-data-range-middle:text-primary-foreground data-range-start:text-primary-foreground data-range-end:text-primary-foreground " +
  "data-today:font-semibold data-today:after:absolute data-today:after:bottom-[3px] data-today:after:left-1/2 data-today:after:size-1 data-today:after:-translate-x-1/2 data-today:after:rounded-full data-today:after:bg-foreground " +
  "data-range-middle:rounded-none data-range-middle:bg-accent data-range-middle:text-accent-foreground " +
  "data-outside:text-muted-foreground/55 " +
  "data-disabled:cursor-default data-disabled:text-muted-foreground/45 data-disabled:hover:bg-transparent " +
  "data-unavailable:line-through";

function ChevronLeft() {
  return h("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" }, [
    h("path", { d: "M9.5 3.5 5 8l4.5 4.5" }),
  ]);
}

function ChevronRight() {
  return h("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" }, [
    h("path", { d: "M6.5 3.5 11 8l-4.5 4.5" }),
  ]);
}

function CalendarIcon() {
  return h("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" }, [
    h("rect", { x: "2.5", y: "3.5", width: "11", height: "10", rx: "2" }),
    h("path", { d: "M2.5 6.75h11M5.5 2v2.5M10.5 2v2.5" }),
  ]);
}

function XIcon() {
  return h("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" }, [
    h("path", { d: "m4.5 4.5 7 7m0-7-7 7" }),
  ]);
}

export const DatePickerField = defineComponent({
  name: "DatePickerField",
  setup(_, { attrs, slots }) {
    return () =>
      h("div", { ...attrs, "data-slot": "date-picker-field", class: cx(FIELD, (attrs as { class?: string }).class) }, slots);
  },
});

export const DatePickerInput = defineComponent({
  name: "DatePickerInput",
  setup(_, { attrs }) {
    return () => h(DatePickerInputPart as never, { ...attrs, class: cx(INPUT, (attrs as { class?: string }).class) });
  },
});

export const DatePickerTrigger = defineComponent({
  name: "DatePickerTrigger",
  setup(_, { attrs, slots }) {
    return () =>
      h(DatePickerTriggerPart as never, { ...attrs, class: cx(TRIGGER, (attrs as { class?: string }).class) }, slots.default ? slots : { default: () => CalendarIcon() });
  },
});

export const DatePickerClear = defineComponent({
  name: "DatePickerClear",
  setup(_, { attrs, slots }) {
    return () =>
      h(DatePickerClearPart as never, { ...attrs, class: cx(CLEAR, (attrs as { class?: string }).class) }, slots.default ? slots : { default: () => XIcon() });
  },
});

export const DatePickerHint = defineComponent({
  name: "DatePickerHint",
  setup(_, { attrs, slots }) {
    return () => h(DatePickerHintPart as never, { ...attrs, class: cx("px-0.5 text-[12px] text-muted-foreground tabular-nums", (attrs as { class?: string }).class) }, slots);
  },
});

export const DatePickerPrevious = defineComponent({
  name: "CalendarPrevious",
  setup(_, { attrs, slots }) {
    return () =>
      h(CalendarPreviousPart as never, { ...attrs, class: cx(STEP, (attrs as { class?: string }).class) }, slots.default ? slots : { default: () => ChevronLeft() });
  },
});

export const DatePickerNext = defineComponent({
  name: "CalendarNext",
  setup(_, { attrs, slots }) {
    return () =>
      h(CalendarNextPart as never, { ...attrs, class: cx(STEP, (attrs as { class?: string }).class) }, slots.default ? slots : { default: () => ChevronRight() });
  },
});

export const CalendarHeading = defineComponent({
  name: "CalendarHeading",
  setup(_, { attrs }) {
    return () => h(CalendarHeadingPart as never, { ...attrs, class: cx("order-first mr-auto pl-1.5 text-[15px] font-semibold tracking-tight tabular-nums", (attrs as { class?: string }).class) });
  },
});

export const CalendarMonthSelect = defineComponent({
  name: "CalendarMonthSelect",
  setup(_, { attrs }) {
    return () => h(CalendarMonthSelectPart as never, { ...attrs, class: cx(SELECT_FIELD, (attrs as { class?: string }).class) });
  },
});

export const CalendarYearSelect = defineComponent({
  name: "CalendarYearSelect",
  setup(_, { attrs }) {
    return () => h(CalendarYearSelectPart as never, { ...attrs, class: cx(SELECT_FIELD, "tabular-nums", (attrs as { class?: string }).class) });
  },
});

export const CalendarWeekday = defineComponent({
  name: "CalendarWeekday",
  props: { index: { type: Number as PropType<number>, default: undefined } },
  setup(props, { attrs }) {
    return () => h(CalendarWeekdayPart as never, { ...attrs, index: props.index, class: cx(WEEKDAY, (attrs as { class?: string }).class) });
  },
});

export const CalendarWeekdays = defineComponent({
  name: "CalendarWeekdays",
  setup(_, { attrs, slots }) {
    return () =>
      h(CalendarWeekdaysPart as never, attrs, slots.default ? slots : { default: () => (index: number) => h(CalendarWeekday, { index }) });
  },
});

export const CalendarDay = defineComponent({
  name: "CalendarDay",
  props: { value: { type: Object as PropType<Date>, default: undefined } },
  setup(props, { attrs }) {
    return () => h(CalendarDayPart as never, { ...attrs, value: props.value, class: cx(DAY, (attrs as { class?: string }).class) });
  },
});

export const CalendarWeeks = defineComponent({
  name: "CalendarWeeks",
  setup(_, { attrs, slots }) {
    return () =>
      h(CalendarWeeksPart as never, attrs, slots.default ? slots : { default: () => (cell: { date: Date }) => h(CalendarDay, { value: cell.date }) });
  },
});

export const CalendarGrid = defineComponent({
  name: "CalendarGrid",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        CalendarGridPart as never,
        { ...attrs, class: cx(GRID, (attrs as { class?: string }).class) },
        slots.default
          ? slots
          : {
              default: () => [
                h(CalendarWeekdays),
                h(CalendarWeeks),
              ],
            },
      );
  },
});

export const CalendarHeader = defineComponent({
  name: "CalendarHeader",
  setup(_, { attrs, slots }) {
    return () => h("div", { ...attrs, "data-slot": "calendar-header", class: cx("flex h-7 items-center gap-1.5", (attrs as { class?: string }).class) }, slots);
  },
});

export const DatePickerPreset = defineComponent({
  name: "DatePickerPreset",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        DatePickerPresetPart as never,
        {
          ...attrs,
          class: cx(
            "inline-flex h-7 cursor-pointer items-center rounded-[8px] px-2.5 text-[12px] leading-none font-medium whitespace-nowrap text-muted-foreground outline-none select-none " +
              "hover:bg-foreground/[0.05] hover:text-foreground data-selected:bg-background data-selected:text-foreground " +
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover data-disabled:pointer-events-none data-disabled:opacity-40",
            (attrs as { class?: string }).class,
          ),
        },
        slots,
      );
  },
});

export const DatePickerContent = defineComponent({
  name: "DatePickerContent",
  props: {
    sideOffset: { type: Number, default: 6 },
    collisionPadding: { type: Number, default: 12 },
  },
  setup(props, { attrs, slots }) {
    return () =>
      h(
        DatePickerContentPart as never,
        { ...attrs, sideOffset: props.sideOffset, collisionPadding: props.collisionPadding, class: cx(CONTENT, (attrs as { class?: string }).class) },
        slots.default
          ? slots
          : {
              default: () => [
                h(CalendarHeader, null, {
                  default: () => [h(DatePickerPrevious), h(CalendarHeading), h(DatePickerNext)],
                }),
                h(CalendarGrid),
              ],
            },
      );
  },
});

export const DatePicker = defineComponent({
  name: "DatePicker",
  props: { months: { type: Number, default: 1 } },
  setup(props, { attrs, slots }) {
    return () =>
      h(
        DatePickerPart as never,
        { ...attrs, months: props.months, class: cx("group/picker flex w-full flex-col gap-1.5", (attrs as { class?: string }).class) },
        slots.default
          ? slots
          : {
              default: () => [
                h(DatePickerField, null, {
                  default: () => [h(DatePickerInput), h(DatePickerTrigger)],
                }),
                h(DatePickerContent),
              ],
            },
      );
  },
});

export default DatePicker;
</script>
