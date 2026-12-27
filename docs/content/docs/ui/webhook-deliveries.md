---
title: "Webhook deliveries"
description: "Webhook delivery log: rows with status/attempts/time, status filter, server paging and loading/empty/error states."
navigation:
  order: 100
---

Sched registry component `webhook-deliveries` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/webhook-deliveries.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/webhook-deliveries.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/webhook-deliveries.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/webhook-deliveries.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/webhook-deliveries.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/webhook-deliveries.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/webhook-deliveries.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/webhook-deliveries.json
```
::
::
::

**Adds:** `components/ui/webhook-deliveries.tsx` (React), `components/ui/webhook-deliveries.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { WebhookDeliveries } from "@/components/ui/webhook-deliveries";

<WebhookDeliveries />
```
```vue [Vue]
<script setup lang="ts">
import WebhookDeliveries from "@/components/ui/webhook-deliveries.vue";
</script>

<template>
  <WebhookDeliveries />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="webhook-deliveries" preset="default" />
#code
```vue
<UiDemo name="webhook-deliveries" preset="default" />
```
::

### Empty

::code-preview
<UiDemo name="webhook-deliveries" preset="empty" />
#code
```vue
<UiDemo name="webhook-deliveries" preset="empty" />
```
::

## API

| Prop | Type | Required |
| --- | --- | --- |
| `deliveries` | `WebhookDeliveryRow[]` | no |
| `status` | `string` | no |
| `page` | `number` | no |
| `hasMore` | `boolean` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |
| `disabled` | `boolean` | no |
| `onStatusChange` | `(status: string) => void` | no |
| `onPageChange` | `(page: number) => void` | no |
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
| Light | `docs/public/ui/webhook-deliveries-light-375.png` | `docs/public/ui/webhook-deliveries-light-768.png` | `docs/public/ui/webhook-deliveries-light-1440.png` |
| Dark | `docs/public/ui/webhook-deliveries-dark-375.png` | `docs/public/ui/webhook-deliveries-dark-768.png` | `docs/public/ui/webhook-deliveries-dark-1440.png` |

React frame (1280): `docs/public/ui/webhook-deliveries-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.0` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/webhook-deliveries.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/webhook-deliveries.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/webhook-deliveries/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
