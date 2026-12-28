---
title: "Upcoming runs"
description: "Upcoming run times for a cron expression in a timezone, with loading, empty and error states."
navigation:
  order: 100
---

Sched registry component `upcoming-runs` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/upcoming-runs.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/upcoming-runs.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/upcoming-runs.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/upcoming-runs.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/upcoming-runs.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/upcoming-runs.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/upcoming-runs.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/upcoming-runs.json
```
::
::
::

**Adds:** `components/ui/upcoming-runs.tsx` (React), `components/ui/upcoming-runs.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1`, `cron-parser@5.10.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1`, `cron-parser@5.10.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { UpcomingRuns } from "@/components/ui/upcoming-runs";

<UpcomingRuns />
```
```vue [Vue]
<script setup lang="ts">
import UpcomingRuns from "@/components/ui/upcoming-runs.vue";
</script>

<template>
  <UpcomingRuns />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="upcoming-runs" preset="default" />
#code
```vue
<UiUpcomingRuns cron="0 9 * * *" timezone="UTC" :count="4" />
```
::

### Empty

::code-preview
<UiDemo name="upcoming-runs" preset="empty" />
#code
```vue
<UiUpcomingRuns cron="" />
```
::

### Error

::code-preview
<UiDemo name="upcoming-runs" preset="error" />
#code
```vue
<UiUpcomingRuns cron="bad cron" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `cron` | `string` | no |
| `schedule` | `string` | no |
| `timezone` | `string` | no |
| `count` | `number` | no |
| `from` | `Date \| number \| string` | no |
| `emptyLabel` | `string` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |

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
| Light | `docs/public/ui/upcoming-runs-light-375.png` | `docs/public/ui/upcoming-runs-light-768.png` | `docs/public/ui/upcoming-runs-light-1440.png` |
| Dark | `docs/public/ui/upcoming-runs-dark-375.png` | `docs/public/ui/upcoming-runs-dark-768.png` | `docs/public/ui/upcoming-runs-dark-1440.png` |

React frame (1280): `docs/public/ui/upcoming-runs-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/upcoming-runs.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/upcoming-runs.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/upcoming-runs/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
