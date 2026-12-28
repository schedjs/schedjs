---
title: "Tooltip"
description: "A short hint that appears on hover or keyboard focus, with arrow and shortcut parts."
navigation:
  order: 100
---

Sched registry component `tooltip` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tooltip.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tooltip.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tooltip.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tooltip.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tooltip.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tooltip.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tooltip.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tooltip.json
```
::
::
::

**Adds:** `components/ui/tooltip.tsx` (React), `components/ui/tooltip.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { Tooltip } from "@/components/ui/tooltip";

<Tooltip />
```
```vue [Vue]
<script setup lang="ts">
import Tooltip from "@/components/ui/tooltip.vue";
</script>

<template>
  <Tooltip />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="tooltip" preset="default" />
#code
```vue
<UiDemo name="tooltip" preset="default" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `className` | `string` | no |
| `sideOffset` | `number` | no |
| `style` | `CSSProperties` | no |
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
| Light | `docs/public/ui/tooltip-light-375.png` | `docs/public/ui/tooltip-light-768.png` | `docs/public/ui/tooltip-light-1440.png` |
| Dark | `docs/public/ui/tooltip-dark-375.png` | `docs/public/ui/tooltip-dark-768.png` | `docs/public/ui/tooltip-dark-1440.png` |

React frame (1280): `docs/public/ui/tooltip-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tooltip.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tooltip.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/tooltip/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
