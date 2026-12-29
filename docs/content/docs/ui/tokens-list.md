---
title: "Tokens list"
description: "Trigger tokens list: label/task/created/last used, two-step revoke with confirmation, empty/loading/error states."
navigation:
  order: 100
---

Sched registry component `tokens-list` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tokens-list.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tokens-list.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tokens-list.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tokens-list.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tokens-list.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tokens-list.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tokens-list.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tokens-list.json
```
::
::
::

**Adds:** `components/ui/tokens-list.tsx` (React), `components/ui/tokens-list.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { TokensList } from "@/components/ui/tokens-list";

<TokensList />
```
```vue [Vue]
<script setup lang="ts">
import TokensList from "@/components/ui/tokens-list.vue";
</script>

<template>
  <TokensList />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="tokens-list" preset="default" />
#code
```vue
<UiDemo name="tokens-list" preset="default" />
```
::

### Empty

::code-preview
<UiDemo name="tokens-list" preset="empty" />
#code
```vue
<UiDemo name="tokens-list" preset="empty" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `tokens` | `TokenRow[]` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |
| `disabled` | `boolean` | no |
| `onRevoke` | `(id: string) => void` | no |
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
| Light | `docs/public/ui/tokens-list-light-375.png` | `docs/public/ui/tokens-list-light-768.png` | `docs/public/ui/tokens-list-light-1440.png` |
| Dark | `docs/public/ui/tokens-list-dark-375.png` | `docs/public/ui/tokens-list-dark-768.png` | `docs/public/ui/tokens-list-dark-1440.png` |

React frame (1280): `docs/public/ui/tokens-list-react.png`. Frame manifest: `docs/public/ui/manifest.json` (182 files: 26 items × 6 Vue frames + 26 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/tokens-list.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/tokens-list.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/tokens-list/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
