# Segmented control

> A row of options where exactly one is on, with a sliding indicator.

Sched registry component `segmented-control` — React and Vue, built on `@ui-sdk/core`.

## Installation

<tabs sync="binding">
<tabs-item label="React">
<code-group>

```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/segmented-control.json
```

```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/segmented-control.json
```

```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/segmented-control.json
```

```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/segmented-control.json
```

</code-group>
</tabs-item>
</tabs>

::

<tabs-item label="Vue">
<code-group>

```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/segmented-control.json
```

```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/segmented-control.json
```

```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/segmented-control.json
```

```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/segmented-control.json
```

</code-group>
</tabs-item>

::

**Adds:** `components/ui/segmented-control.tsx` (React), `components/ui/segmented-control.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1` in `dependencies`.

## Usage

<code-group>

```tsx [React]
import { SegmentedControl } from "@/components/ui/segmented-control";

<SegmentedControl />
```

```vue [Vue]
<script setup lang="ts">
import SegmentedControl from "@/components/ui/segmented-control.vue";
</script>

<template>
  <SegmentedControl />
</template>
```

</code-group>

## Examples

### Basic

<code-preview>
<ui-demo name="segmented-control" preset="default">
<template v-slot:code="">

```vue
<UiDemo name="segmented-control" preset="default" />
```

</template>
</ui-demo>
</code-preview>

### Vertical

<code-preview>
<ui-demo name="segmented-control" preset="vertical">
<template v-slot:code="">

```vue
<UiSegmentedControl orientation="vertical" default-value="runs">…</UiSegmentedControl>
```

</template>
</ui-demo>
</code-preview>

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
        value
      </code>
    </td>
    
    <td>
      <code>
        string | null
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        defaultValue
      </code>
    </td>
    
    <td>
      <code>
        string | null
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onValueChange
      </code>
    </td>
    
    <td>
      <code>
        (value: string | null, details?: unknown) => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        orientation
      </code>
    </td>
    
    <td>
      <code>
        "horizontal" | "vertical"
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        disabled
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
        readOnly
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
        name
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
        docs/public/ui/segmented-control-light-375.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/segmented-control-light-768.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/segmented-control-light-1440.png
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      Dark
    </td>
    
    <td>
      <code>
        docs/public/ui/segmented-control-dark-375.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/segmented-control-dark-768.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/segmented-control-dark-1440.png
      </code>
    </td>
  </tr>
</tbody>
</table>

React frame (1280): `docs/public/ui/segmented-control-react.png`. Frame manifest: `docs/public/ui/manifest.json` (168 files: 24 items × 6 Vue frames + 24 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

<accordion>
<accordion-item label="How do I install the component?">

React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/segmented-control.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/segmented-control.json`.

</accordion-item>

<accordion-item label="License and provenance">

The item source lives in the sched repository (`packages/registry/items/segmented-control/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.

</accordion-item>

<accordion-item label="How do I update the component?">

Run `add` again with `--overwrite` — shadcn shows a diff against the current file.

</accordion-item>
</accordion>
</ui-agent-view>
