<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): registry/components/keyframery/tooltip.tsx
-->
<script lang="ts">
import { defineComponent, h, type PropType } from "vue";
import {
  Tooltip as TooltipPart,
  TooltipArrow as TooltipArrowPart,
  TooltipContent as TooltipContentPart,
  TooltipShortcut as TooltipShortcutPart,
  TooltipTrigger as TooltipTriggerPart,
} from "@ui-sdk/vue/tooltip";

export { createTooltipController } from "@ui-sdk/vue/tooltip";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export const Tooltip = defineComponent({
  name: "Tooltip",
  setup(_, { attrs, slots }) {
    return () => h(TooltipPart, attrs, slots);
  },
});

export const TooltipTrigger = defineComponent({
  name: "TooltipTrigger",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        TooltipTriggerPart,
        {
          ...attrs,
          class: cx(
            "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            (attrs as { class?: string }).class,
          ),
        },
        slots,
      );
  },
});

export const TooltipContent = defineComponent({
  name: "TooltipContent",
  props: {
    sideOffset: { type: Number, default: 6 },
    className: { type: String as PropType<string>, default: undefined },
  },
  setup(props, { attrs, slots }) {
    return () =>
      h(
        TooltipContentPart,
        {
          ...attrs,
          sideOffset: props.sideOffset,
          class: cx(
            "sched-tooltip m-0 flex max-w-64 items-center gap-2 rounded-lg border-0 bg-foreground px-2 py-1.5 text-xs leading-4 font-medium text-background outline-none",
            "shadow-[0_1px_2px_rgb(0_0_0/0.12),0_6px_16px_-4px_rgb(0_0_0/0.24)]",
            props.className,
            (attrs as { class?: string }).class,
          ),
        },
        slots,
      );
  },
});

export const TooltipArrow = defineComponent({
  name: "TooltipArrow",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        TooltipArrowPart,
        { ...attrs, class: cx("pointer-events-none fill-foreground text-foreground", (attrs as { class?: string }).class) },
        slots,
      );
  },
});

export const TooltipShortcut = defineComponent({
  name: "TooltipShortcut",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        TooltipShortcutPart,
        {
          ...attrs,
          class: cx("rounded bg-background/15 px-1 py-0.5 text-[11px] leading-none font-medium", (attrs as { class?: string }).class),
        },
        slots,
      );
  },
});

export default Tooltip;
</script>
