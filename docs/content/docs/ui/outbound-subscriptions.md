---
title: "Outbound subscriptions"
description: "Outgoing webhook subscriptions: URL, event types, state badges, dead counter, secret status, lifecycle actions (pause/resume/disable/enable/rotate/delete) and file-managed rows without mutations."
navigation:
  order: 100
---

Sched registry component `outbound-subscriptions` — React and Vue, built on `@ui-sdk/core`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-subscriptions.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-subscriptions.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-subscriptions.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-subscriptions.json
```
::
::
::tabs-item{label="Vue"}
::code-group
```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-subscriptions.json
```
```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-subscriptions.json
```
```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-subscriptions.json
```
```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-subscriptions.json
```
::
::
::

**Adds:** `components/ui/outbound-subscriptions.tsx` (React), `components/ui/outbound-subscriptions.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`.

## Usage

::code-group
```tsx [React]
import { OutboundSubscriptions } from "@/components/ui/outbound-subscriptions";

<OutboundSubscriptions />
```
```vue [Vue]
<script setup lang="ts">
import OutboundSubscriptions from "@/components/ui/outbound-subscriptions.vue";
</script>

<template>
  <OutboundSubscriptions />
</template>
```
::

## Examples

### Basic

::code-preview
<UiDemo name="outbound-subscriptions" preset="default" />
#code
```vue
<UiDemo name="outbound-subscriptions" preset="default" />
```
::

### Empty

::code-preview
<UiDemo name="outbound-subscriptions" preset="empty" />
#code
```vue
<UiDemo name="outbound-subscriptions" preset="empty" />
```
::

### Error

::code-preview
<UiDemo name="outbound-subscriptions" preset="error" />
#code
```vue
<UiDemo name="outbound-subscriptions" preset="error" />
```
::

## Rows and actions

- Each row shows URL, event types, state (`active` / `paused` / `disabled (<reason>)`), the dead counter from `stats.deadBySubscription`, secret status and `lastDeliveredAt`.
- Lifecycle buttons call `onAction(id, 'pause' | 'resume' | 'disable' | 'enable')`; `Rotate secret` calls `onRotate(id)`; `Delete` arms a two-step confirm before `onDelete(id)`.
- `fileManaged` rows carry no mutation buttons (declared in `tasks.json`); `canMutate={false}` locks every mutation and `busy` disables them while a request is in flight. The agent `refresh` action is gated by `busy` the same way as the button.
- The root element is the single `data-state` carrier (`loading` / `error` / `empty` / `ready`).
- The item is presentational: it never calls the API and never renders a secret value.

## API

| Prop | Type | Required |
| --- | --- | --- |
| `subscriptions` | `OutboundSubscriptionRow[]` | no |
| `stats` | `OutboundSubscriptionStats \| null` | no |
| `loading` | `boolean` | no |
| `error` | `string` | no |
| `canMutate` | `boolean` | no |
| `busy` | `boolean` | no |
| `onRefresh` | `() => void` | no |
| `onCreate` | `() => void` | no |
| `onAction` | `(id: string, action: OutboundSubscriptionAction) => void` | no |
| `onRotate` | `(id: string) => void` | no |
| `onDelete` | `(id: string) => void` | no |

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
| Light | `docs/public/ui/outbound-subscriptions-light-375.png` | `docs/public/ui/outbound-subscriptions-light-768.png` | `docs/public/ui/outbound-subscriptions-light-1440.png` |
| Dark | `docs/public/ui/outbound-subscriptions-dark-375.png` | `docs/public/ui/outbound-subscriptions-dark-768.png` | `docs/public/ui/outbound-subscriptions-dark-1440.png` |

React frame (1280): `docs/public/ui/outbound-subscriptions-react.png`. Frame manifest: `docs/public/ui/manifest.json` (182 files: 26 items × 6 Vue frames + 26 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-subscriptions.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-subscriptions.json`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (`packages/registry/items/outbound-subscriptions/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.
::
::accordion-item{label="How do I update the component?"}
Run `add` again with `--overwrite` — shadcn shows a diff against the current file.
::
::
