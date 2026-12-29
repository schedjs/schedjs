---
title: "Create dialog"
description: "Modal create dialog over the list: title and description top-left, corner close button, one column of fields and right-aligned dialog actions."
navigation:
  order: 100
---

Sched registry component `create-dialog` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/create-dialog.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/create-dialog.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/create-dialog.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/create-dialog.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/create-dialog.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/create-dialog.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/create-dialog.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/create-dialog.json
```
::
::
::

**Adds:** `components/ui/create-dialog.tsx` (React), `components/ui/create-dialog.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { CreateDialog } from "@/components/ui/create-dialog";

<CreateDialog />
```
```vue [Vue]
<script setup lang="ts">
import CreateDialog from "@/components/ui/create-dialog.vue";
</script>

<template>
  <CreateDialog />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="create-dialog" preset="default" />
#code
```vue
<UiCreateDialog id="new" title="New schedule" @close="close"><UiDialogActions>…</UiDialogActions></UiCreateDialog>
```
::

## Anatomy

- Title and description top-left; the X button top-right. Esc, backdrop click and the X button call `onClose`.
- Fields in one column; responses (Cancel + primary) bottom-right — `DialogActions`.
- A string `note` renders as the alert surface; a ready node (for example `<Alert>`) renders as is.
- The dialog is modal (`showModal()`); the list stays behind it.

## API

| Prop | Type | Required |
| --- | --- | --- |
| `id` | `string` | yes |
| `title` | `string` | yes |
| `description` | `ReactNode` | no |
| `note` | `ReactNode` | no |
| `onClose` | `() => void` | yes |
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
| Light | `docs/public/ui/create-dialog-light-375.png` | `docs/public/ui/create-dialog-light-768.png` | `docs/public/ui/create-dialog-light-1440.png` |
| Dark | `docs/public/ui/create-dialog-dark-375.png` | `docs/public/ui/create-dialog-dark-768.png` | `docs/public/ui/create-dialog-dark-1440.png` |

React frame (1280): `docs/public/ui/create-dialog-react.png`. Frame manifest: `docs/public/ui/manifest.json` (182 files: 26 items × 6 Vue frames + 26 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/create-dialog.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/create-dialog.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/create-dialog/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
