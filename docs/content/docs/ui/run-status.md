---
title: "Run status"
description: "Status badge for a sched run: five statuses, attempt/retry, optional progress, size and state variants."
navigation:
  order: 100
---

Sched registry component `run-status` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-status.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-status.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-status.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-status.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-status.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-status.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-status.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-status.json
```
::
::
::

**Adds:** `components/ui/run-status.tsx` (React), `components/ui/run-status.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { RunStatus } from "@/components/ui/run-status";

<RunStatus />
```
```vue [Vue]
<script setup lang="ts">
import RunStatus from "@/components/ui/run-status.vue";
</script>

<template>
  <RunStatus />
</template>
```
::

## Examples

### Queued

::code-preview
<UiDemo name="run-status" preset="queued" />
#code
```vue
<UiRunStatus status="queued" />
```
::

### Running

::code-preview
<UiDemo name="run-status" preset="running" />
#code
```vue
<UiRunStatus status="running" :attempt="2" :progress="60" />
```
::

### Succeeded

::code-preview
<UiDemo name="run-status" preset="succeeded" />
#code
```vue
<UiRunStatus status="succeeded" />
```
::

### Failed

::code-preview
<UiDemo name="run-status" preset="failed" />
#code
```vue
<UiRunStatus status="failed" :attempt="2" />
```
::

### Cancelled

::code-preview
<UiDemo name="run-status" preset="cancelled" />
#code
```vue
<UiRunStatus status="cancelled" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `status` | `RunStatusValue` | no |
| `attempt` | `number` | no |
| `retryOf` | `string` | no |
| `progress` | `number` | no |
| `size` | `"sm" \| "md" \| "lg"` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |
| `disabled` | `boolean` | no |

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
| Light | `docs/public/ui/run-status-light-375.png` | `docs/public/ui/run-status-light-768.png` | `docs/public/ui/run-status-light-1440.png` |
| Dark | `docs/public/ui/run-status-dark-375.png` | `docs/public/ui/run-status-dark-768.png` | `docs/public/ui/run-status-dark-1440.png` |

React frame (1280): `docs/public/ui/run-status-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.0` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-status.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-status.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/run-status/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
