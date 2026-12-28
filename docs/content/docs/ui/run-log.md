---
title: "Run log"
description: "Virtualized run log viewer: 10k lines windowed, follow toggle, load more, loading/empty/error states."
navigation:
  order: 100
---

Sched registry component `run-log` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-log.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-log.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-log.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-log.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-log.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-log.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-log.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-log.json
```
::
::
::

**Adds:** `components/ui/run-log.tsx` (React), `components/ui/run-log.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1`, `@tanstack/react-virtual@3.15.3` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1`, `@tanstack/vue-virtual@3.14.3` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { RunLog } from "@/components/ui/run-log";

<RunLog />
```
```vue [Vue]
<script setup lang="ts">
import RunLog from "@/components/ui/run-log.vue";
</script>

<template>
  <RunLog />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="run-log" preset="default" />
#code
```vue
<UiDemo name="run-log" preset="default" />
```
::

### Empty

::code-preview
<UiDemo name="run-log" preset="empty" />
#code
```vue
<UiDemo name="run-log" preset="empty" />
```
::

### Error

::code-preview
<UiDemo name="run-log" preset="error" />
#code
```vue
<UiDemo name="run-log" preset="error" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `entries` | `Array<string \| { text: string }>` | no |
| `follow` | `boolean` | no |
| `virtual` | `boolean` | no |
| `height` | `number` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |
| `emptyLabel` | `string` | no |
| `onLoadMore` | `() => void` | no |
| `onFollowChange` | `(follow: boolean) => void` | no |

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
| Light | `docs/public/ui/run-log-light-375.png` | `docs/public/ui/run-log-light-768.png` | `docs/public/ui/run-log-light-1440.png` |
| Dark | `docs/public/ui/run-log-dark-375.png` | `docs/public/ui/run-log-dark-768.png` | `docs/public/ui/run-log-dark-1440.png` |

React frame (1280): `docs/public/ui/run-log-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-log.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-log.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/run-log/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
