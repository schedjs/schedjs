---
title: "Data table"
description: "Server-mode data table on TanStack Table v9 headless with ui-sdk DOM: pagination, sorting, filtering, row selection, row expand and column visibility."
navigation:
  order: 100
---

Sched registry component `data-table` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json
```
::
::
::

**Adds:** `components/ui/data-table.tsx` (React), `components/ui/data-table.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1`, `@tanstack/react-table@9.0.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1`, `@tanstack/vue-table@9.0.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { DataTable } from "@/components/ui/data-table";

<DataTable />
```
```vue [Vue]
<script setup lang="ts">
import DataTable from "@/components/ui/data-table.vue";
</script>

<template>
  <DataTable />
</template>
```
::

## Examples

### Server mode

::code-preview
<UiDemo name="data-table" preset="default" />
#code
```vue
<UiDemo name="data-table" preset="default" />
```
::

### Empty

::code-preview
<UiDemo name="data-table" preset="empty" />
#code
```vue
<UiDemo name="data-table" preset="empty" />
```
::

### Error

::code-preview
<UiDemo name="data-table" preset="error" />
#code
```vue
<UiDemo name="data-table" preset="error" />
```
::

## Layout and pager

- One table, one pager: "Previous | Page X of Y (N rows) | Next" on the left and the "Rows per page" combobox on the right (defaults 10 / 25 / 50 / 100, prop `pageSizeOptions`). Changing the page size returns to page 1.
- The first data column sits 16px from the table's left edge; with a select/expand lead cell the chevron takes its own cell and the gap to the first field is 8px.
- No empty filler column: the lead cell appears only when the screen passes `onSelectionChange` or `renderExpanded`.
- The table does not unmount on refresh: `loading` shows a status while the last data stays on screen.
- One toolbar per screen: when the screen draws its own (search, filters, actions), pass `showToolbar={false}` to hide the built-in filter and column chooser row.



## API

| Prop | Type | Required |
| --- | --- | --- |
| `columns` | `DataTableColumn<TRow>[]` | yes |
| `rows` | `TRow[]` | yes |
| `totalRows` | `number` | no |
| `page` | `number` | no |
| `pageSize` | `number` | no |
| `sorting` | `DataTableSort[]` | no |
| `filter` | `string` | no |
| `filterColumn` | `string` | no |
| `getRowId` | `(row: TRow, index: number) => string` | no |
| `renderExpanded` | `(row: TRow) => ReactNode` | no |
| `emptyLabel` | `string` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |
| `pageSizeOptions` | `number[]` | no |
| `showToolbar` | `boolean` | no |
| `onPageChange` | `(page: number) => void` | no |
| `onPageSizeChange` | `(pageSize: number) => void` | no |
| `onSortChange` | `(sorting: DataTableSort[]) => void` | no |
| `onFilterChange` | `(filter: string) => void` | no |
| `onSelectionChange` | `(ids: string[]) => void` | no |
| `onExpandedChange` | `(ids: string[]) => void` | no |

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
| Light | `docs/public/ui/data-table-light-375.png` | `docs/public/ui/data-table-light-768.png` | `docs/public/ui/data-table-light-1440.png` |
| Dark | `docs/public/ui/data-table-dark-375.png` | `docs/public/ui/data-table-dark-768.png` | `docs/public/ui/data-table-dark-1440.png` |

React frame (1280): `docs/public/ui/data-table-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/data-table/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
