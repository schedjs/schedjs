---
title: "UI registry: token bridge"
description: "Recipe for the shadcn ↔ Nuxt UI (or custom theme) token bridge: import @ui-sdk/core/layer.css first and map shadcn names onto theme variables with @theme inline."
navigation:
  order: 100
---

Sched UI registry components write shadcn classes (`bg-primary`, `text-muted-foreground`,
`border-border`, `bg-muted`…). The consuming app gives those names values from its own
theme. Below is the recipe verified on the sched docs (Nuxt 4 + Docus + Nuxt UI + Tailwind 4);
it also fits the standalone admin and any other host.

## 1. Import order

First comes the `@ui-sdk/core` variable layer (36 `--ui-*` variables: background, text, accent,
error, border, radius). Only after it comes your `@theme`/`@theme inline`: otherwise the
variables referenced by the mapping are not defined yet.

```css
@import "@ui-sdk/core/layer.css";

@theme inline {
  --color-background: var(--ui-bg);
  --color-foreground: var(--ui-text);
  --color-card: var(--ui-bg-elevated);
  --color-card-foreground: var(--ui-text);
  --color-popover: var(--ui-bg-elevated);
  --color-popover-foreground: var(--ui-text);
  --color-primary: var(--ui-primary);
  --color-primary-foreground: var(--ui-bg);
  --color-secondary: var(--ui-bg-accented);
  --color-secondary-foreground: var(--ui-text);
  --color-muted: var(--ui-bg-muted);
  --color-muted-foreground: var(--ui-text-muted);
  --color-accent: var(--ui-bg-accented);
  --color-accent-foreground: var(--ui-text);
  --color-destructive: var(--ui-error);
  --color-destructive-foreground: var(--ui-bg);
  --color-border: var(--ui-border);
  --color-input: var(--ui-border);
  --color-ring: var(--ui-primary);
}
```

## 2. What it gives you

- **Light and dark themes switch by themselves:** the right side of the mapping points at
  `--ui-*`, whose values the consumer's theme changes.
- **Tailwind utilities appear without hand-written classes:** after `@theme inline`,
  `bg-primary`, `text-muted-foreground`, `border-border`, `bg-card` and so on are available.
- **Your own theme instead of Nuxt UI:** put your variables on the right — the names on the
  left (shadcn) stay the same, no registry component needs editing.

## 3. Where this lives in the sched docs

- `docs/app/assets/css/main.css` — the working bridge (import `@ui-sdk/core/layer.css` first,
  then `@theme inline`).
- `docs/app/components/SchedUiProbe.vue` — an example component on `@ui-sdk/vue` with shadcn
  classes and the `createAgent()` agent bridge.

## 4. Pins

`@ui-sdk/core` and the binding (`@ui-sdk/react` / `@ui-sdk/vue`) are pinned to the exact
version `0.1.0-beta.25` and declared as `peerDependencies` of registry records — a project
must have exactly one `@ui-sdk/core` copy (`npm ls @ui-sdk/core`).
