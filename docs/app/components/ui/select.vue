<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): registry/components/keyframery/select.tsx
-->
<script lang="ts">
import { defineComponent, h, type Component } from "vue";
import {
  Select as SelectPart,
  SelectArrow as SelectArrowPart,
  SelectClear as SelectClearPart,
  SelectContent as SelectContentPart,
  SelectEmpty as SelectEmptyPart,
  SelectGroup as SelectGroupPart,
  SelectGroupLabel as SelectGroupLabelPart,
  SelectItem as SelectItemPart,
  SelectItemIcon as SelectItemIconPart,
  SelectItemIndicator as SelectItemIndicatorPart,
  SelectItemText as SelectItemTextPart,
  SelectLabel as SelectLabelPart,
  SelectList as SelectListPart,
  SelectSeparator as SelectSeparatorPart,
  SelectTrigger as SelectTriggerPart,
  SelectValue as SelectValuePart,
  SelectValueIcon as SelectValueIconPart,
} from "@ui-sdk/vue/select";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const FIELD =
  "flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-[10px] bg-background px-3 text-start text-[13px] text-foreground outline-none select-none " +
  "shadow-[0_0_0_1px_var(--select-line,var(--input)),0_1px_2px_rgb(0_0_0/0.05)] hover:[--select-line:var(--muted-foreground)] " +
  "data-open:[--select-line:var(--ring)] focus-visible:outline-[3px] focus-visible:outline-ring/30 focus-visible:[--select-line:var(--ring)] " +
  "aria-invalid:[--select-line:var(--destructive)] data-disabled:cursor-not-allowed data-disabled:opacity-50 " +
  "[&>svg:last-child]:ms-auto [&>svg:last-child]:size-4 [&>svg:last-child]:shrink-0 [&>svg:last-child]:text-muted-foreground";

const ROW =
  "group/item relative flex min-h-8 cursor-default items-center gap-2 rounded-[8px] px-2 py-1.5 text-[13px] leading-4 outline-none select-none " +
  "data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50";

export const Select = defineComponent({
  name: "Select",
  setup(_, { attrs, slots }) {
    return () => h(SelectPart as never, attrs, slots);
  },
});

export const SelectTrigger = defineComponent({
  name: "SelectTrigger",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        SelectTriggerPart as never,
        {
          ...attrs,
          class: cx(FIELD, "sched-select-trigger", (attrs as { class?: string }).class),
        },
        {
          default: () => [
            slots.default?.(),
            h(
              "svg",
              {
                viewBox: "0 0 16 16",
                fill: "none",
                stroke: "currentColor",
                "stroke-width": "1.5",
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
                "aria-hidden": "true",
              },
              [h("path", { d: "m5 6.5 3-3 3 3M5 9.5l3 3 3-3" })],
            ),
          ],
        },
      );
  },
});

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

export const SelectValue = wrap(
  "SelectValue",
  SelectValuePart as never,
  "min-w-0 flex-1 truncate data-placeholder:text-muted-foreground",
);
export const SelectValueIcon = wrap(
  "SelectValueIcon",
  SelectValueIconPart as never,
  "inline-flex size-4 shrink-0 items-center justify-center",
);
export const SelectContent = wrap(
  "SelectContent",
  SelectContentPart as never,
  "sched-select-content z-50 m-0 flex min-w-[var(--anchor-width,8rem)] flex-col rounded-[14px] bg-popover p-1.5 text-popover-foreground outline-none " +
    "shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_2px_6px_-2px_rgb(0_0_0/0.08),0_12px_32px_-8px_rgb(0_0_0/0.18)] " +
    "dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_12px_32px_-8px_rgb(0_0_0/0.7)]",
);
export const SelectList = wrap("SelectList", SelectListPart as never, "flex flex-col gap-px overflow-y-auto");
export const SelectGroup = wrap("SelectGroup", SelectGroupPart as never, "flex flex-col gap-px");
export const SelectLabel = wrap("SelectLabel", SelectLabelPart as never, "block px-2 py-1.5 text-xs font-medium text-muted-foreground");
export const SelectGroupLabel = wrap(
  "SelectGroupLabel",
  SelectGroupLabelPart as never,
  "px-2 py-1.5 text-xs font-medium text-muted-foreground",
);
export const SelectItem = wrap("SelectItem", SelectItemPart as never, ROW);
export const SelectItemText = wrap("SelectItemText", SelectItemTextPart as never, "flex-1 truncate");
export const SelectItemIndicator = defineComponent({
  name: "SelectItemIndicator",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        SelectItemIndicatorPart as never,
        {
          ...attrs,
          class: cx("inline-flex size-3.5 shrink-0 items-center justify-center", (attrs as { class?: string }).class),
        },
        slots.default?.() ?? [
          h(
            "svg",
            {
              viewBox: "0 0 16 16",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.5",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
              "aria-hidden": "true",
              class: "size-3.5",
            },
            [h("path", { d: "m3.5 8.5 3 3 6-7" })],
          ),
        ],
      );
  },
});
export const SelectItemIcon = wrap("SelectItemIcon", SelectItemIconPart as never, "inline-flex size-4 shrink-0 items-center justify-center");
export const SelectSeparator = wrap("SelectSeparator", SelectSeparatorPart as never, "my-1 h-px bg-border");
export const SelectEmpty = wrap("SelectEmpty", SelectEmptyPart as never, "px-2 py-1.5 text-[13px] text-muted-foreground");
export const SelectClear = wrap("SelectClear", SelectClearPart as never, "grid size-6 shrink-0 place-items-center rounded-[7px] text-muted-foreground hover:text-foreground");
export const SelectArrow = SelectArrowPart;

export default Select;
</script>
