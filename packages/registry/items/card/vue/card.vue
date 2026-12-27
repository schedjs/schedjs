<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): registry/components/keyframery/card.tsx
-->
<script lang="ts">
import { defineComponent, h, type Component } from "vue";
import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const cardPrimitive = definePrimitive({
  name: "card",
  options: { interactive: "boolean", spotlight: "boolean" },
  state: (o: { interactive?: boolean; spotlight?: boolean }) => ({
    interactive: o.interactive ?? false,
    spotlight: o.spotlight ?? false,
    hovered: false,
    pressed: false,
  }),
  sync: (o: { interactive?: boolean; spotlight?: boolean }) => ({
    interactive: o.interactive ?? false,
    spotlight: o.spotlight ?? false,
  }),
  api: () => ({}),
  slots: (slot) => ({
    root: slot({
      state: (state) => ({ interactive: state.interactive, spotlight: state.spotlight }),
      attrs: (state) => ({
        "data-interactive": state.interactive ? "" : undefined,
        "data-spotlight": state.spotlight ? "" : undefined,
      }),
    }),
    header: slot({}),
    title: slot({}),
    description: slot({}),
    action: slot({}),
    content: slot({}),
    footer: slot({}),
  }),
  agent: { actions: [] },
});

const parts = createParts(cardPrimitive, {
  root: "div",
  header: "div",
  title: "div",
  description: "div",
  action: "div",
  content: "div",
  footer: "div",
});

const SHEET =
  "sched-card relative flex flex-col gap-5 rounded-[16px] bg-card py-5 text-card-foreground " +
  "shadow-[0_0_0_1px_rgb(0_0_0/0.07),0_1px_2px_rgb(0_0_0/0.04),0_4px_12px_-6px_rgb(0_0_0/0.08)] " +
  "dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_1px_2px_rgb(0_0_0/0.4),0_6px_16px_-6px_rgb(0_0_0/0.6)] " +
  "data-interactive:cursor-pointer data-interactive:transition-shadow";

export const Card = defineComponent({
  name: "Card",
  props: {
    interactive: { type: Boolean, default: false },
    spotlight: { type: Boolean, default: false },
  },
  setup(props, { attrs, slots }) {
    return () =>
      h(
        parts.Root as never,
        {
          ...attrs,
          interactive: props.interactive,
          spotlight: props.spotlight,
          class: cx(SHEET, (attrs as { class?: string }).class),
        },
        slots,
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

export const CardHeader = wrap("CardHeader", parts.Header as never, "grid auto-rows-min grid-rows-[auto_auto] items-start gap-1 px-5");
export const CardTitle = wrap("CardTitle", parts.Title as never, "text-[15px] leading-5 font-semibold tracking-tight");
export const CardDescription = wrap("CardDescription", parts.Description as never, "text-[13px] leading-5 text-muted-foreground");
export const CardAction = wrap("CardAction", parts.Action as never, "col-start-2 row-span-2 row-start-1 self-start justify-self-end");
export const CardContent = wrap("CardContent", parts.Content as never, "px-5 text-[13px]");
export const CardFooter = wrap("CardFooter", parts.Footer as never, "flex items-center gap-2 px-5");

export default Card;
</script>
