<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): registry/components/keyframery/button.tsx
-->
<script lang="ts">
import { defineComponent, h } from "vue";
import { Button as ButtonPart } from "@ui-sdk/vue/button";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

type ButtonVariant = "default" | "primary" | "ghost" | "destructive";
type ButtonSize = "sm" | "md" | "lg" | "icon" | "icon-sm" | "icon-lg";

const VARIANTS: Record<ButtonVariant, string> = {
  default: "border border-border bg-background text-foreground shadow-sm hover:bg-accent hover:text-accent-foreground",
  primary: "border border-primary bg-primary text-primary-foreground shadow-sm hover:bg-primary/90",
  ghost: "bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground",
  destructive: "border border-border bg-background text-destructive shadow-sm hover:bg-destructive/10",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-7 gap-1.5 rounded-[8px] px-2.5 text-xs [&_svg]:size-3.5",
  md: "h-8 gap-1.5 rounded-[9px] px-3 text-[13px] [&_svg]:size-4",
  lg: "h-9 gap-2 rounded-[10px] px-4 text-sm [&_svg]:size-4",
  "icon-sm": "size-7 rounded-[8px] [&_svg]:size-3.5",
  icon: "size-8 rounded-[9px] [&_svg]:size-4",
  "icon-lg": "size-9 rounded-[10px] [&_svg]:size-4",
};

export const Button = defineComponent({
  name: "Button",
  props: {
    variant: { type: String as () => ButtonVariant, default: "default" },
    size: { type: String as () => ButtonSize, default: "md" },
  },
  setup(props, { attrs, slots }) {
    return () =>
      h(
        ButtonPart,
        {
          ...attrs,
          "data-variant": props.variant,
          "data-size": props.size,
          class: cx(
            "sched-button inline-flex shrink-0 cursor-pointer items-center justify-center leading-none font-medium whitespace-nowrap outline-none select-none",
            "transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            "disabled:pointer-events-none disabled:opacity-50 data-pending:cursor-progress",
            "[&_svg]:pointer-events-none [&_svg]:shrink-0",
            VARIANTS[props.variant],
            SIZES[props.size],
            (attrs as { class?: string }).class,
          ),
        },
        slots,
      );
  },
});

export const ButtonIcon = defineComponent({
  name: "ButtonIcon",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        "span",
        {
          ...attrs,
          "data-slot": "button-icon",
          "aria-hidden": "true",
          class: cx("inline-grid shrink-0 place-items-center", (attrs as { class?: string }).class),
        },
        slots.default?.(),
      );
  },
});

export default Button;
</script>
