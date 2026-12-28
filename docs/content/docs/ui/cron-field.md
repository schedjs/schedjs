---
title: "Cron field"
description: "Cron expression field with validation, human-readable description and upcoming runs."
navigation:
  order: 100
---

Sched registry component `cron-field` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/cron-field.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/cron-field.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/cron-field.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/cron-field.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json
```
::
::
::

**Adds:** `components/ui/cron-field.tsx` (React), `components/ui/cron-field.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1`, `cron-parser@5.10.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1`, `cron-parser@5.10.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { CronField } from "@/components/ui/cron-field";

<CronField />
```
```vue [Vue]
<script setup lang="ts">
import CronField from "@/components/ui/cron-field.vue";
</script>

<template>
  <CronField />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="cron-field" preset="default" />
#code
```vue
<UiCronField default-value="0 9 * * *" timezone="UTC" />
```
::

### Validation error

::code-preview
<UiDemo name="cron-field" preset="invalid" />
#code
```vue
<UiCronField default-value="bad cron" />
```
::

### Empty value

::code-preview
<UiDemo name="cron-field" preset="empty" />
#code
```vue
<UiCronField default-value="" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `value` | `string` | no |
| `defaultValue` | `string` | no |
| `onChange` | `(value: string) => void` | no |
| `timezone` | `string` | no |
| `count` | `number` | no |
| `disabled` | `boolean` | no |
| `error` | `string` | no |
| `loading` | `boolean` | no |
| `label` | `string` | no |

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
| Light | `docs/public/ui/cron-field-light-375.png` | `docs/public/ui/cron-field-light-768.png` | `docs/public/ui/cron-field-light-1440.png` |
| Dark | `docs/public/ui/cron-field-dark-375.png` | `docs/public/ui/cron-field-dark-768.png` | `docs/public/ui/cron-field-dark-1440.png` |

React frame (1280): `docs/public/ui/cron-field-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/cron-field.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/cron-field/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
