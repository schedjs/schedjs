<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): registry/components/keyframery/separator.tsx
-->
<script lang="ts">
import { defineComponent, h } from "vue";
import { Separator as SeparatorPart } from "@ui-sdk/vue/separator";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export const Separator = defineComponent({
  name: "Separator",
  props: {
    orientation: { type: String as () => "horizontal" | "vertical", default: "horizontal" },
    decorative: { type: Boolean, default: false },
  },
  setup(props, { attrs }) {
    return () =>
      h(SeparatorPart, {
        orientation: props.orientation,
        decorative: props.decorative,
        ...attrs,
        class: cx(
          "sched-separator shrink-0 bg-[var(--separator-line,var(--border))]",
          props.orientation === "vertical" ? "w-px self-stretch" : "h-px w-full",
          (attrs as { class?: string }).class,
        ),
      });
  },
});

export const SeparatorLabel = defineComponent({
  name: "SeparatorLabel",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        "span",
        {
          ...attrs,
          "data-slot": "separator-label",
          class: cx("shrink-0 px-3 text-xs leading-none text-muted-foreground", (attrs as { class?: string }).class),
        },
        slots.default?.(),
      );
  },
});

export default Separator;
</script>
