<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): destructive alert surface.
-->
<script lang="ts">
import { defineComponent, h } from "vue";

/** One error surface for the whole admin: bordered red-tinted box with a warning icon. */
export const ALERT_SURFACE =
  "sched-alert flex w-full items-start gap-2 rounded-[10px] border border-border bg-muted px-3 py-2 text-left text-[14px] leading-[22px] font-medium text-destructive " +
  "[border-color:color-mix(in_srgb,var(--destructive)_28%,transparent)] [background-color:color-mix(in_srgb,var(--destructive)_6%,transparent)]";

export default defineComponent({
  name: "Alert",
  props: { class: { type: String, default: "" } },
  setup(props, { attrs, slots }) {
    return () =>
      h(
        "div",
        { role: "alert", ...attrs, class: [ALERT_SURFACE, props.class].filter(Boolean).join(" ") },
        [
          h(
            "svg",
            {
              "aria-hidden": "true",
              viewBox: "0 0 24 24",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "2.2",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
              class: "mt-[3px] size-4 shrink-0",
            },
            [
              h("path", { d: "M12 3 2 21h20L12 3Z" }),
              h("path", { d: "M12 9v5" }),
              h("path", { d: "M12 17.5h.01" }),
            ],
          ),
          h("span", { class: "min-w-0 break-words" }, slots.default?.()),
        ],
      );
  },
});
</script>
