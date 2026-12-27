<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): registry/components/keyframery/input.tsx
-->
<script lang="ts">
import { defineComponent, h } from "vue";
import {
  Input as InputPart,
  InputClear as InputClearPart,
  InputGroup as InputGroupPart,
} from "@ui-sdk/vue/input";

export { createInputController } from "@ui-sdk/vue/input";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const FIELD_BOX =
  "h-9 w-full min-w-0 rounded-[10px] bg-background px-3 text-[13px] text-foreground " +
  "outline-0 outline-ring aria-invalid:outline-destructive " +
  "shadow-[0_0_0_1px_var(--input-line,var(--input)),0_1px_2px_rgb(0_0_0/0.05)] " +
  "hover:[--input-line:var(--muted-foreground)] " +
  "placeholder:text-muted-foreground " +
  "focus-visible:outline-[3px] focus-visible:outline-ring/30 focus-visible:[--input-line:var(--ring)] " +
  "aria-invalid:[--input-line:var(--destructive)] aria-invalid:focus-visible:outline-destructive/30 " +
  "disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground";

export const Input = defineComponent({
  name: "Input",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        InputPart,
        {
          ...attrs,
          class: cx("sched-input", FIELD_BOX, (attrs as { class?: string }).class),
        },
        slots,
      );
  },
});

export const InputGroup = defineComponent({
  name: "InputGroup",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        InputGroupPart,
        {
          ...attrs,
          class: cx(
            "sched-input-group relative flex h-9 w-full min-w-0 cursor-text items-center gap-2 rounded-[10px] bg-background px-3 text-muted-foreground select-none",
            "shadow-[0_0_0_1px_var(--input-line,var(--input)),0_1px_2px_rgb(0_0_0/0.05)] hover:[--input-line:var(--muted-foreground)]",
            "has-[input:focus-visible]:outline-[3px] has-[input:focus-visible]:outline-ring/30 has-[input:focus-visible]:[--input-line:var(--ring)]",
            "[&_svg]:size-4 [&_svg]:shrink-0",
            "[&_[data-slot=input]]:pr-7",
            (attrs as { class?: string }).class,
          ),
        },
        slots,
      );
  },
});

export const InputClear = defineComponent({
  name: "InputClear",
  setup(_, { attrs, slots }) {
    return () =>
      h(
        InputClearPart,
        {
          ...attrs,
          class: cx(
            "absolute top-1/2 right-2 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-[7px] text-muted-foreground outline-none",
            "hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
            "[&_svg]:size-3.5",
            (attrs as { class?: string }).class,
          ),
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
              "aria-hidden": "true",
            },
            [h("path", { d: "m4.5 4.5 7 7m0-7-7 7" })],
          ),
        ],
      );
  },
});

export default Input;
</script>
