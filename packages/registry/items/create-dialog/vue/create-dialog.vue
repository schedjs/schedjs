<!--
  Provenance: origin=own-work, license=MIT
  Adapted from keyframery.com (MIT): dialog anatomy (title top-left, corner X, right-aligned answers).
-->
<script lang="ts">
import { defineComponent, h } from "vue";

const ALERT_SURFACE =
  "flex w-full items-start gap-2 rounded-[10px] border border-border bg-muted px-3 py-2 text-left text-[14px] leading-[22px] font-medium text-destructive " +
  "[border-color:color-mix(in_srgb,var(--destructive)_28%,transparent)] [background-color:color-mix(in_srgb,var(--destructive)_6%,transparent)]";

const DIALOG =
  "sched-create-dialog fixed inset-0 m-auto h-fit max-h-[calc(100dvh-32px)] w-[min(520px,calc(100vw-32px))] max-w-none overflow-y-auto overscroll-contain rounded-[18px] border-0 bg-card p-5 text-card-foreground outline-none " +
  "shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_2px_6px_-2px_rgb(0_0_0/0.08),0_24px_56px_-12px_rgb(0_0_0/0.28)] backdrop:bg-black/25 " +
  "dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_24px_56px_-12px_rgb(0_0_0/0.8)] dark:backdrop:bg-black/55";

export const DialogActions = defineComponent({
  name: "DialogActions",
  setup(_, { slots }) {
    return () => h("div", { class: "mt-1 flex items-center justify-end gap-2" }, slots.default?.());
  },
});

export default defineComponent({
  name: "CreateDialog",
  props: {
    id: { type: String, default: "dialog" },
    title: { type: String, default: "" },
    description: { type: String, default: "" },
    note: { type: [String, Object, Function], default: null },
  },
  emits: ["close"],
  setup(props, { emit, slots }) {
    return () => {
      const noteNode =
        typeof props.note === "string"
          ? props.note
            ? h("div", { role: "alert", class: ALERT_SURFACE }, props.note)
            : null
          : props.note;
      return h(
        "dialog",
        {
          id: props.id,
          "data-testid": `${props.id}-dialog`,
          "aria-labelledby": `${props.id}-heading`,
          class: DIALOG,
          onCancel: (e: Event) => {
            e.preventDefault();
            emit("close");
          },
          onClick: (e: MouseEvent) => {
            if (e.target === e.currentTarget) emit("close");
          },
        },
        [
          h("div", { class: "flex flex-col gap-4" }, [
            h("div", { class: "flex flex-col gap-1 pr-10" }, [
              h("h2", { id: `${props.id}-heading`, class: "text-[17px] leading-6 font-semibold tracking-tight text-foreground" }, props.title),
              props.description ? h("p", { class: "text-[13px] leading-5 text-muted-foreground" }, props.description) : null,
            ] as never),
            noteNode,
            slots.default?.(),
          ] as never),
          h(
            "button",
            {
              type: "button",
              "aria-label": "Close",
              class:
                "absolute top-3 right-3 grid size-8 cursor-pointer place-items-center rounded-[9px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-5",
              onClick: () => emit("close"),
            },
            [
              h(
                "svg",
                { viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "aria-hidden": "true" },
                [h("path", { d: "M5 5l10 10M15 5L5 15" })],
              ),
            ],
          ),
        ],
      );
    };
  },
});
</script>
