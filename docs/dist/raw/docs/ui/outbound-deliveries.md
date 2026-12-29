# Outbound deliveries

> Outgoing webhook delivery log: subscription/status/event-type filters, rows with attempts and last response, detail with event payload and attempt log as text, resubmit/discard for dead deliveries.

Sched registry component `outbound-deliveries` — React and Vue, built on `@ui-sdk/core`.

## Installation

<tabs sync="binding">
<tabs-item label="React">
<code-group>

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

</code-group>
</tabs-item>
</tabs>

::

<tabs-item label="Vue">
<code-group>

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

</code-group>
</tabs-item>

::

**Adds:** `components/ui/outbound-deliveries.tsx` (React), `components/ui/outbound-deliveries.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`.

## Usage

<code-group>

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

</code-group>

## Examples

### Basic

<code-preview>
<ui-demo name="outbound-deliveries" preset="default">
<template v-slot:code="">

```vue
<UiDemo name="outbound-deliveries" preset="default" />
```

</template>
</ui-demo>
</code-preview>

### Detail

<code-preview>
<ui-demo name="outbound-deliveries" preset="detail">
<template v-slot:code="">

```vue
<UiDemo name="outbound-deliveries" preset="detail" />
```

</template>
</ui-demo>
</code-preview>

### Empty

<code-preview>
<ui-demo name="outbound-deliveries" preset="empty">
<template v-slot:code="">

```vue
<UiDemo name="outbound-deliveries" preset="empty" />
```

</template>
</ui-demo>
</code-preview>

## Filters and detail

- Filters: subscription, delivery status and event type — each change calls `onFilterChange` with only the set keys.
- Detail renders the event payload (JSON text) and the attempt log as plain text (`responseBody` is untrusted receiver output, never HTML).
- `Resubmit` and `Discard` appear only for a `dead` delivery and call `onResubmit(id)` / `onDiscard(id)`; `canMutate={false}` locks them.
- `hasMore` shows `Load more` → `onLoadMore()` for cursor paging.
- The root element is the single `data-state` carrier (`loading` / `error` / `empty` / `ready`); the agent `refresh` action is gated by `busy` like the button.

## API

<table>
<thead>
  <tr>
    <th>
      Prop
    </th>
    
    <th>
      Type
    </th>
    
    <th>
      Required
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        deliveries
      </code>
    </td>
    
    <td>
      <code>
        OutboundDeliveryRow[]
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        subscriptions
      </code>
    </td>
    
    <td>
      <code>
        OutboundSubscriptionOption[]
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        filter
      </code>
    </td>
    
    <td>
      <code>
        OutboundDeliveryFilter
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        detail
      </code>
    </td>
    
    <td>
      <code>
        OutboundDeliveryDetail | null
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        hasMore
      </code>
    </td>
    
    <td>
      <code>
        boolean
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        loading
      </code>
    </td>
    
    <td>
      <code>
        boolean
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        error
      </code>
    </td>
    
    <td>
      <code>
        string
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        canMutate
      </code>
    </td>
    
    <td>
      <code>
        boolean
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        busy
      </code>
    </td>
    
    <td>
      <code>
        boolean
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onFilterChange
      </code>
    </td>
    
    <td>
      <code>
        (filter: OutboundDeliveryFilter) => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onSelect
      </code>
    </td>
    
    <td>
      <code>
        (id: string) => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onLoadMore
      </code>
    </td>
    
    <td>
      <code>
        () => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onRefresh
      </code>
    </td>
    
    <td>
      <code>
        () => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onResubmit
      </code>
    </td>
    
    <td>
      <code>
        (id: string) => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onDiscard
      </code>
    </td>
    
    <td>
      <code>
        (id: string) => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
</tbody>
</table>

## Accessibility

- Wave gate: axe-core (wcag2a + wcag2aa) — 0 violations; text contrast ≥ AA in light and dark themes.
- States and roles are declared by ARIA attributes on the element (`aria-invalid`, `role="status"`, `aria-expanded`…).
- Focus is visible, controls are keyboard reachable (Tab); scrollable areas are `tabindex="0"`.

## Agent view

<ui-agent-view>

The component is built on `@ui-sdk/core`: `createAgent().snapshot()` sees parts and states, `agent.act()` changes a value or state. Actions and states follow the item's prop types.

## Frames

<table>
<thead>
  <tr>
    <th>
      Theme
    </th>
    
    <th>
      375
    </th>
    
    <th>
      768
    </th>
    
    <th>
      1440
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      Light
    </td>
    
    <td>
      <code>
        docs/public/ui/outbound-deliveries-light-375.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/outbound-deliveries-light-768.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/outbound-deliveries-light-1440.png
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      Dark
    </td>
    
    <td>
      <code>
        docs/public/ui/outbound-deliveries-dark-375.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/outbound-deliveries-dark-768.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/outbound-deliveries-dark-1440.png
      </code>
    </td>
  </tr>
</tbody>
</table>

React frame (1280): `docs/public/ui/outbound-deliveries-react.png`. Frame manifest: `docs/public/ui/manifest.json` (182 files: 26 items × 6 Vue frames + 26 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

<accordion>
<accordion-item label="How do I install the component?">

React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/outbound-deliveries.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/outbound-deliveries.json`.

</accordion-item>

<accordion-item label="License and provenance">

The item source lives in the sched repository (`packages/registry/items/outbound-deliveries/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.

</accordion-item>

<accordion-item label="How do I update the component?">

Run `add` again with `--overwrite` — shadcn shows a diff against the current file.

</accordion-item>
</accordion>
</ui-agent-view>
