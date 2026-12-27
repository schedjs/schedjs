---
title: "Badge"
description: "Status badge with status dot, count and semantic tone variants (secondary = neutral/paused, success, warning, destructive, info; outline/default kept for compat)."
navigation:
  order: 100
---

Sched registry component `badge` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/badge.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/badge.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/badge.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/badge.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/badge.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/badge.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/badge.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/badge.json
```
::
::
::

**Adds:** `components/ui/badge.tsx` (React), `components/ui/badge.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { Badge } from "@/components/ui/badge";

<Badge />
```
```vue [Vue]
<script setup lang="ts">
import Badge from "@/components/ui/badge.vue";
</script>

<template>
  <Badge />
</template>
```
::

## Examples

### Statuses

::code-preview
<UiDemo name="badge" preset="default" />
#code
```vue
<UiBadge variant="success" dot>succeeded</UiBadge>
```
::

### Count

::code-preview
<UiDemo name="badge" preset="count" />
#code
```vue
<UiBadge variant="secondary" :count="12" :max="99" />
```
::

### Tones

::code-preview
<UiDemo name="badge" preset="variants" />
#code
```vue
<UiDemo name="badge" preset="variants" />
```
::

## Tones (semantics)

One meaning, one variant: a tone means state, not decoration.

| Variant | Meaning | Examples |
| --- | --- | --- |
| `success` | alive / enabled / success | active, healthy, succeeded |
| `warning` | degradation, needs attention | degraded, policy drift, drifted |
| `destructive` | broken / disabled by the system | failed, unreachable, invalid, orphaned, disabled |
| `info` | in progress | running, scheduled, retry |
| `secondary` | neutral / operator-disabled / counter | paused, revoked, queued, archived, row counts |
| `outline`, `default` | kept for compatibility; not used in admin tables | — |

Identifier values (runner, provider, type, role, scope, owner, actor, taskName) are plain text, not a badge. The bordered run status pill is a separate item, `run-status`.

## API

| Prop | Type | Required |
| --- | --- | --- |
| `variant` | `BadgeVariant` | no |
| `dot` | `boolean` | no |
| `count` | `number` | no |
| `max` | `number` | no |
| `text` | `string` | no |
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
| Light | `docs/public/ui/badge-light-375.png` | `docs/public/ui/badge-light-768.png` | `docs/public/ui/badge-light-1440.png` |
| Dark | `docs/public/ui/badge-dark-375.png` | `docs/public/ui/badge-dark-768.png` | `docs/public/ui/badge-dark-1440.png` |

React frame (1280): `docs/public/ui/badge-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.0` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/badge.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/badge.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/badge/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
