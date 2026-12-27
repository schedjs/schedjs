---
title: "Input"
description: "Text input and input group with clear button, on @ui-sdk/core input."
navigation:
  order: 100
---

Sched registry component `input` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/input.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/input.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/input.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/input.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/input.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/input.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/input.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/input.json
```
::
::
::

**Adds:** `components/ui/input.tsx` (React), `components/ui/input.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { Input } from "@/components/ui/input";

<Input />
```
```vue [Vue]
<script setup lang="ts">
import Input from "@/components/ui/input.vue";
</script>

<template>
  <Input />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="input" preset="default" />
#code
```vue
<UiInput placeholder="Filter by task…" />
```
::

### Clearable group

::code-preview
<UiDemo name="input" preset="group" />
#code
```vue
<UiDemo name="input" preset="group" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `className` | `string` | no |
| `placeholder` | `string` | no |
| `defaultValue` | `string` | no |
| `value` | `string` | no |
| `disabled` | `boolean` | no |
| `readOnly` | `boolean` | no |
| `id` | `string` | no |
| `type` | `string` | no |
| `autoComplete` | `string` | no |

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
| Light | `docs/public/ui/input-light-375.png` | `docs/public/ui/input-light-768.png` | `docs/public/ui/input-light-1440.png` |
| Dark | `docs/public/ui/input-dark-375.png` | `docs/public/ui/input-dark-768.png` | `docs/public/ui/input-dark-1440.png` |

React frame (1280): `docs/public/ui/input-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.0` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/input.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/input.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/input/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
