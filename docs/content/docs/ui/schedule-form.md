---
title: "Schedule form"
description: "Schedule form: cron input with validation and description, upcoming runs preview in a timezone, submit/cancel states."
navigation:
  order: 100
---

Sched registry component `schedule-form` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/schedule-form.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/schedule-form.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/schedule-form.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/schedule-form.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/schedule-form.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/schedule-form.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/schedule-form.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/schedule-form.json
```
::
::
::

**Adds:** `components/ui/schedule-form.tsx` (React), `components/ui/schedule-form.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1`, `cron-parser@5.10.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1`, `cron-parser@5.10.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { ScheduleForm } from "@/components/ui/schedule-form";

<ScheduleForm />
```
```vue [Vue]
<script setup lang="ts">
import ScheduleForm from "@/components/ui/schedule-form.vue";
</script>

<template>
  <ScheduleForm />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="schedule-form" preset="default" />
#code
```vue
<UiScheduleForm default-cron="0 9 * * *" timezone="UTC" />
```
::

### Validation error

::code-preview
<UiDemo name="schedule-form" preset="invalid" />
#code
```vue
<UiScheduleForm default-cron="bad cron" timezone="UTC" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `defaultCron` | `string` | no |
| `timezone` | `string` | no |
| `from` | `string` | no |
| `count` | `number` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |
| `disabled` | `boolean` | no |
| `onSubmit` | `(value: ScheduleFormValue) => void` | no |
| `onCronChange` | `(cron: string) => void` | no |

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
| Light | `docs/public/ui/schedule-form-light-375.png` | `docs/public/ui/schedule-form-light-768.png` | `docs/public/ui/schedule-form-light-1440.png` |
| Dark | `docs/public/ui/schedule-form-dark-375.png` | `docs/public/ui/schedule-form-dark-768.png` | `docs/public/ui/schedule-form-dark-1440.png` |

React frame (1280): `docs/public/ui/schedule-form-react.png`. Frame manifest: `docs/public/ui/manifest.json` (182 files: 26 items × 6 Vue frames + 26 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/schedule-form.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/schedule-form.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/schedule-form/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
