---
title: "Card"
description: "Card surface with header, title, description, action, content and footer parts."
navigation:
  order: 100
---

Sched registry component `card` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/card.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/card.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/card.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/card.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/card.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/card.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/card.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/card.json
```
::
::
::

**Adds:** `components/ui/card.tsx` (React), `components/ui/card.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { Card } from "@/components/ui/card";

<Card />
```
```vue [Vue]
<script setup lang="ts">
import Card from "@/components/ui/card.vue";
</script>

<template>
  <Card />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="card" preset="default" />
#code
```vue
<UiDemo name="card" preset="default" />
```
::

### Interactive

::code-preview
<UiDemo name="card" preset="interactive" />
#code
```vue
<UiCard interactive><UiCardHeader><UiCardTitle>Card</UiCardTitle></UiCardHeader></UiCard>
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `interactive` | `boolean` | no |
| `spotlight` | `boolean` | no |
| `className` | `string` | no |
| `children` | `ReactNode` | no |

## Accessibility

- Wave gate: axe-core (wcag2a + wcag2aa) — 0 violations; text contrast ≥ AA in light and dark themes.
- States and roles are declared by ARIA attributes on the element (`aria-invalid`, `role="status"`, `aria-expanded`…).
- Focus is visible, controls are keyboard reachable (Tab); scrollable areas are `tabindex="0"`.

## Agent view

<UiAgentView />

The component is built on `@ui-sdk/core`: `createAgent().snapshot()` sees parts and states, `agent.act()` changes a value or state. Actions and states follow the item's prop types.

## Frames

| Theme | 375 | 768 | 1440 |
| --- | --- | --- | --- |
| Light | `docs/public/ui/card-light-375.png` | `docs/public/ui/card-light-768.png` | `docs/public/ui/card-light-1440.png` |
| Dark | `docs/public/ui/card-dark-375.png` | `docs/public/ui/card-dark-768.png` | `docs/public/ui/card-dark-1440.png` |

React frame (1280): `docs/public/ui/card-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.0` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/card.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/card.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/card/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
