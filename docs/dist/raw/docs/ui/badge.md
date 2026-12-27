# Badge

> Status badge with status dot, count and semantic tone variants (secondary = neutral/paused, success, warning, destructive, info; outline/default kept for compat).

Sched registry component `badge` — React and Vue, built on `@ui-sdk/core`.

## Installation

<tabs sync="binding">
<tabs-item label="React">
<code-group>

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

</code-group>
</tabs-item>
</tabs>

::

<tabs-item label="Vue">
<code-group>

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

</code-group>
</tabs-item>

::

**Adds:** `components/ui/badge.tsx` (React), `components/ui/badge.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.0` in `dependencies`.

## Usage

<code-group>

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

</code-group>

## Examples

### Statuses

<code-preview>
<ui-demo name="badge" preset="default">
<template v-slot:code="">

```vue
<UiBadge variant="success" dot>succeeded</UiBadge>
```

</template>
</ui-demo>
</code-preview>

### Count

<code-preview>
<ui-demo name="badge" preset="count">
<template v-slot:code="">

```vue
<UiBadge variant="secondary" :count="12" :max="99" />
```

</template>
</ui-demo>
</code-preview>

### Tones

<code-preview>
<ui-demo name="badge" preset="variants">
<template v-slot:code="">

```vue
<UiDemo name="badge" preset="variants" />
```

</template>
</ui-demo>
</code-preview>

## Tones (semantics)

One meaning, one variant: a tone means state, not decoration.

<table>
<thead>
  <tr>
    <th>
      Variant
    </th>
    
    <th>
      Meaning
    </th>
    
    <th>
      Examples
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        success
      </code>
    </td>
    
    <td>
      alive / enabled / success
    </td>
    
    <td>
      active, healthy, succeeded
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        warning
      </code>
    </td>
    
    <td>
      degradation, needs attention
    </td>
    
    <td>
      degraded, policy drift, drifted
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        destructive
      </code>
    </td>
    
    <td>
      broken / disabled by the system
    </td>
    
    <td>
      failed, unreachable, invalid, orphaned, disabled
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        info
      </code>
    </td>
    
    <td>
      in progress
    </td>
    
    <td>
      running, scheduled, retry
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        secondary
      </code>
    </td>
    
    <td>
      neutral / operator-disabled / counter
    </td>
    
    <td>
      paused, revoked, queued, archived, row counts
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        outline
      </code>
      
      , <code>
        default
      </code>
    </td>
    
    <td>
      kept for compatibility; not used in admin tables
    </td>
    
    <td>
      —
    </td>
  </tr>
</tbody>
</table>

Identifier values (runner, provider, type, role, scope, owner, actor, taskName) are plain text, not a badge. The bordered run status pill is a separate item, `run-status`.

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
        variant
      </code>
    </td>
    
    <td>
      <code>
        BadgeVariant
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        dot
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
        count
      </code>
    </td>
    
    <td>
      <code>
        number
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        max
      </code>
    </td>
    
    <td>
      <code>
        number
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        text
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
        className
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
        children
      </code>
    </td>
    
    <td>
      <code>
        ReactNode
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
        docs/public/ui/badge-light-375.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/badge-light-768.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/badge-light-1440.png
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      Dark
    </td>
    
    <td>
      <code>
        docs/public/ui/badge-dark-375.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/badge-dark-768.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/badge-dark-1440.png
      </code>
    </td>
  </tr>
</tbody>
</table>

React frame (1280): `docs/public/ui/badge-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.0` — first publication of the item.

## FAQ

<accordion>
<accordion-item label="How do I install the component?">

React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/badge.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/badge.json`.

</accordion-item>

<accordion-item label="License and provenance">

The item source lives in the sched repository (`packages/registry/items/badge/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.

</accordion-item>

<accordion-item label="How do I update the component?">

Run `add` again with `--overwrite` — shadcn shows a diff against the current file.

</accordion-item>
</accordion>
</ui-agent-view>
