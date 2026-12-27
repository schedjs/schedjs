---
title: "Runs block"
description: "Runs block: data rows with status/task/runner/time filters, server paging, bulk cancel/retry (max 100), two-step delete and auto-refresh."
navigation:
  order: 100
---

Sched registry component `runs-block` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/runs-block.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/runs-block.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/runs-block.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/runs-block.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/runs-block.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/runs-block.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/runs-block.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/runs-block.json
```
::
::
::

**Adds:** `components/ui/runs-block.tsx` (React), `components/ui/runs-block.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.0`, `@tanstack/react-table@9.0.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.0`, `@tanstack/vue-table@9.0.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { RunsBlock } from "@/components/ui/runs-block";

<RunsBlock />
```
```vue [Vue]
<script setup lang="ts">
import RunsBlock from "@/components/ui/runs-block.vue";
</script>

<template>
  <RunsBlock />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="runs-block" preset="default" />
#code
```vue
<UiDemo name="runs-block" preset="default" />
```
::

### Empty

::code-preview
<UiDemo name="runs-block" preset="empty" />
#code
```vue
<UiDemo name="runs-block" preset="empty" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `rows` | `RunsBlockRow[]` | no |
| `totalRows` | `number` | no |
| `page` | `number` | no |
| `pageSize` | `number` | no |
| `hasMore` | `boolean` | no |
| `filters` | `RunsBlockFilters` | no |
| `refreshMs` | `number` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |
| `disabled` | `boolean` | no |
| `onFilterChange` | `(filters: RunsBlockFilters) => void` | no |
| `onPageChange` | `(page: number) => void` | no |
| `onBulkCancel` | `(ids: string[]) => void` | no |
| `onBulkRetry` | `(ids: string[]) => void` | no |
| `onDelete` | `(id: string) => void` | no |
| `onRefresh` | `() => void` | no |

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
| Light | `docs/public/ui/runs-block-light-375.png` | `docs/public/ui/runs-block-light-768.png` | `docs/public/ui/runs-block-light-1440.png` |
| Dark | `docs/public/ui/runs-block-dark-375.png` | `docs/public/ui/runs-block-dark-768.png` | `docs/public/ui/runs-block-dark-1440.png` |

React frame (1280): `docs/public/ui/runs-block-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.0` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/runs-block.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/runs-block.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/runs-block/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
