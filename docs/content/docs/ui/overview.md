---
title: "Overview"
description: "How the sched admin UI is built — a shadcn-compatible registry of React and Vue source items on the @ui-sdk engine and the @schedjs/ui-headless domain layer."
navigation:
  order: 1
---

The sched admin UI is not a component library you import from npm. It is a
**shadcn-compatible registry**: every item is a source file (React `.tsx` or Vue
`.vue`) that the shadcn CLI copies into your project, so you own and can edit
the code. The behaviour and accessibility engine underneath is **`@ui-sdk`**,
and the sched domain logic lives in **`@schedjs/ui-headless`**.

## Layered architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│ @schedjs/ui  +  apps/admin                                          │
│ standalone React admin app (`sched-ui serve`) built from items      │
│ app-only screens: Overview, Webhooks, Tokens, Access, Login         │
├─────────────────────────────────────────────────────────────────────┤
│ @schedjs/ui-registry — 26 items, React + Vue bindings               │
│ 17 components + 9 blocks, shipped as source via the shadcn CLI      │
├─────────────────────────────────────────────────────────────────────┤
│ @schedjs/ui-headless — framework-free domain layer                  │
│ run statuses, cron math / next runs, formatting                     │
├─────────────────────────────────────────────────────────────────────┤
│ @ui-sdk/core + @ui-sdk/react | @ui-sdk/vue — the engine             │
│ primitives, behaviour, a11y, agent bridge, shadcn-style CSS layer   │
└─────────────────────────────────────────────────────────────────────┘
```

- **`@ui-sdk/core` + binding** (`@ui-sdk/react` or `@ui-sdk/vue`) — the UI
  engine: interactive primitives, keyboard and ARIA behaviour, the agent
  bridge and the `@ui-sdk/core/layer.css` token layer. It is pinned to an exact
  version (`0.1.0-beta.25`) and declared as a **peer dependency** of every
  registry record — a project must have exactly one copy (`npm ls
  @ui-sdk/core`).
- **`@schedjs/ui-headless`** — the framework-free domain layer shared by both
  bindings: run status vocabulary, cron validation and next-run math,
  formatting helpers. Registry items depend on it by exact pin instead of
  duplicating that logic.
- **Registry items** — the public surface of the UI: 17 components (primitives
  like `button`, `card`, `select`, `sidebar` and domain pieces like `cron-field`,
  `run-status`, `date-picker`) and 9 blocks (`data-table`, `run-log`,
  `runs-block`, `schedule-form`, `queue-health`, `webhook-deliveries`,
  `outbound-subscriptions`, `outbound-deliveries`, `upcoming-runs`). Each item
  ships a React and a Vue record.
- **Admin app** — `@schedjs/ui` ships a prebuilt React app (source under
  `apps/admin`) composed **only** from registry items (a gate test forbids direct
  `@ui-sdk/*` imports there). Screens that are not reusable items — Overview,
  Webhooks (incoming/outgoing), Tokens, Access (Users/Keys/Audit) and Login —
  live in the app itself.

## Registry shape

The registry source lives in the `@schedjs/ui-registry` workspace package; the
live catalog is at [`/ui`](/ui), and each item has a page in this section.

```
packages/registry/items/<name>/
  manifest.json          type, title, description, version, React + Vue records
  react/<name>.tsx       source installed into components/ui/<name>.tsx
  vue/<name>.vue         source installed into components/ui/<name>.vue
  test/                  behaviour, a11y and keyboard tests
```

A manifest record declares exact-pinned npm `dependencies` (item-specific pins
such as `cron-parser` or TanStack Table, plus `@schedjs/ui-headless`),
`peerDependencies` on the matching `@ui-sdk` binding, sibling
`registryDependencies`, and the install `target`. All manifests share the wave
version of the registry package; every source file carries an MIT provenance
header (items ported from graffa keep its attribution and a `PROVENANCE.md`).

A bundler (`scripts/registry-bundle.mjs`) turns the item sources into static
records under `docs/public/ui/r/`, generates the per-item documentation pages
and the demos shown on the docs site.

## Installing an item

Items are installed as source with the shadcn CLI — React or Vue:

```bash
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/cron-field.json
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json
```

Items write shadcn-style classes (`bg-primary`, `text-muted-foreground`,
`border-border`, …). The consuming app maps those names onto its own theme
variables — the recipe, including the must-come-first `@ui-sdk/core/layer.css`
import, is in [UI registry: token bridge](/docs/ui-tokens).

## Where this is described in the docs

- [Admin UI](/docs/ui) — the four consumption modes: standalone `sched-ui
  serve`, embedded at a path, registry components in your own app, or a custom
  UI on the admin API.
- [`/ui`](/ui) — the live catalog with install commands, tokens and previews
  for every item.
- [UI registry: token bridge](/docs/ui-tokens) — the shadcn ↔ host-theme
  bridge.
- The rest of this section — one page per registry item (from `alert` to
  `webhook-deliveries`), with its install command, pinned dependencies, usage
  and behaviour notes.
