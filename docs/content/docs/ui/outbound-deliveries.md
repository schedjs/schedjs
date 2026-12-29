---
title: "Outbound deliveries"
description: "Outgoing webhook delivery log: subscription/status/event-type filters, rows with attempts and last response, detail with event payload and attempt log as text, resubmit/discard for dead deliveries."
navigation:
  order: 100
---

Sched registry component `outbound-deliveries` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-deliveries.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-deliveries.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-deliveries.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-deliveries.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-deliveries.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-deliveries.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-deliveries.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-deliveries.json
```
::
::
::

**Adds:** `components/ui/outbound-deliveries.tsx` (React), `components/ui/outbound-deliveries.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { OutboundDeliveries } from "@/components/ui/outbound-deliveries";

<OutboundDeliveries />
```
```vue [Vue]
<script setup lang="ts">
import OutboundDeliveries from "@/components/ui/outbound-deliveries.vue";
</script>

<template>
  <OutboundDeliveries />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="outbound-deliveries" preset="default" />
#code
```vue
<UiDemo name="outbound-deliveries" preset="default" />
```
::

### Detail

::code-preview
<UiDemo name="outbound-deliveries" preset="detail" />
#code
```vue
<UiDemo name="outbound-deliveries" preset="detail" />
```
::

### Empty

::code-preview
<UiDemo name="outbound-deliveries" preset="empty" />
#code
```vue
<UiDemo name="outbound-deliveries" preset="empty" />
```
::

## Filters and detail

- Filters: subscription, delivery status and event type — each change calls `onFilterChange` with only the set keys.
- Detail renders the event payload (JSON text) and the attempt log as plain text (`responseBody` is untrusted receiver output, never HTML).
- `Resubmit` and `Discard` appear only for a `dead` delivery and call `onResubmit(id)` / `onDiscard(id)`; `canMutate={false}` locks them.
- `hasMore` shows `Load more` → `onLoadMore()` for cursor paging.
- The root element is the single `data-state` carrier (`loading` / `error` / `empty` / `ready`); the agent `refresh` action is gated by `busy` like the button.

## API

| Prop | Type | Required |
| --- | --- | --- |
| `deliveries` | `OutboundDeliveryRow[]` | no |
| `subscriptions` | `OutboundSubscriptionOption[]` | no |
| `filter` | `OutboundDeliveryFilter` | no |
| `detail` | `OutboundDeliveryDetail \| null` | no |
| `hasMore` | `boolean` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |
| `canMutate` | `boolean` | no |
| `busy` | `boolean` | no |
| `onFilterChange` | `(filter: OutboundDeliveryFilter) => void` | no |
| `onSelect` | `(id: string) => void` | no |
| `onLoadMore` | `() => void` | no |
| `onRefresh` | `() => void` | no |
| `onResubmit` | `(id: string) => void` | no |
| `onDiscard` | `(id: string) => void` | no |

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
| Light | `docs/public/ui/outbound-deliveries-light-375.png` | `docs/public/ui/outbound-deliveries-light-768.png` | `docs/public/ui/outbound-deliveries-light-1440.png` |
| Dark | `docs/public/ui/outbound-deliveries-dark-375.png` | `docs/public/ui/outbound-deliveries-dark-768.png` | `docs/public/ui/outbound-deliveries-dark-1440.png` |

React frame (1280): `docs/public/ui/outbound-deliveries-react.png`. Frame manifest: `docs/public/ui/manifest.json` (182 files: 26 items × 6 Vue frames + 26 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-deliveries.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-deliveries.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/outbound-deliveries/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
