# Data table

> Server-mode data table on TanStack Table v9 headless with ui-sdk DOM: pagination, sorting, filtering, row selection, row expand and column visibility.

Sched registry component `data-table` — React and Vue, built on `@ui-sdk/core`.

## Installation

<tabs sync="binding">
<tabs-item label="React">
<code-group>

```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json
```

```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json
```

```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json
```

```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json
```

</code-group>
</tabs-item>
</tabs>

::

<tabs-item label="Vue">
<code-group>

```bash [npm]
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json
```

```bash [pnpm]
pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json
```

```bash [yarn]
yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json
```

```bash [bun]
bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json
```

</code-group>
</tabs-item>

::

**Adds:** `components/ui/data-table.tsx` (React), `components/ui/data-table.vue` (Vue).

**Pins:** React — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/react@0.1.0-beta.25` in `peerDependencies`, `lucide-react@1.94.0`, `@schedjs/ui-headless@1.0.1`, `@tanstack/react-table@9.0.0` in `dependencies`. Vue — `@ui-sdk/core@0.1.0-beta.25`, `@ui-sdk/vue@0.1.0-beta.25` in `peerDependencies`, `@lucide/vue@1.94.0`, `@schedjs/ui-headless@1.0.1`, `@tanstack/vue-table@9.0.0` in `dependencies`.

## Usage

<code-group>

```tsx [React]
import { DataTable } from "@/components/ui/data-table";

<DataTable />
```

```vue [Vue]
<script setup lang="ts">
import DataTable from "@/components/ui/data-table.vue";
</script>

<template>
  <DataTable />
</template>
```

</code-group>

## Examples

### Server mode

<code-preview>
<ui-demo name="data-table" preset="default">
<template v-slot:code="">

```vue
<UiDemo name="data-table" preset="default" />
```

</template>
</ui-demo>
</code-preview>

### Empty

<code-preview>
<ui-demo name="data-table" preset="empty">
<template v-slot:code="">

```vue
<UiDemo name="data-table" preset="empty" />
```

</template>
</ui-demo>
</code-preview>

### Error

<code-preview>
<ui-demo name="data-table" preset="error">
<template v-slot:code="">

```vue
<UiDemo name="data-table" preset="error" />
```

</template>
</ui-demo>
</code-preview>

## Layout and pager

- One table, one pager: "Previous | Page X of Y (N rows) | Next" on the left and the "Rows per page" combobox on the right (defaults 10 / 25 / 50 / 100, prop `pageSizeOptions`). Changing the page size returns to page 1.
- The first data column sits 16px from the table's left edge; with a select/expand lead cell the chevron takes its own cell and the gap to the first field is 8px.
- No empty filler column: the lead cell appears only when the screen passes `onSelectionChange` or `renderExpanded`.
- The table does not unmount on refresh: `loading` shows a status while the last data stays on screen.
- One toolbar per screen: when the screen draws its own (search, filters, actions), pass `showToolbar={false}` to hide the built-in filter and column chooser row.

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
        columns
      </code>
    </td>
    
    <td>
      <code>
        DataTableColumn<TRow>[]
      </code>
    </td>
    
    <td>
      yes
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        rows
      </code>
    </td>
    
    <td>
      <code>
        TRow[]
      </code>
    </td>
    
    <td>
      yes
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        totalRows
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
        page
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
        pageSize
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
        sorting
      </code>
    </td>
    
    <td>
      <code>
        DataTableSort[]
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
        filterColumn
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
        getRowId
      </code>
    </td>
    
    <td>
      <code>
        (row: TRow, index: number) => string
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        renderExpanded
      </code>
    </td>
    
    <td>
      <code>
        (row: TRow) => ReactNode
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        emptyLabel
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
        pageSizeOptions
      </code>
    </td>
    
    <td>
      <code>
        number[]
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        showToolbar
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
        onPageChange
      </code>
    </td>
    
    <td>
      <code>
        (page: number) => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onPageSizeChange
      </code>
    </td>
    
    <td>
      <code>
        (pageSize: number) => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onSortChange
      </code>
    </td>
    
    <td>
      <code>
        (sorting: DataTableSort[]) => void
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
        (filter: string) => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onSelectionChange
      </code>
    </td>
    
    <td>
      <code>
        (ids: string[]) => void
      </code>
    </td>
    
    <td>
      no
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onExpandedChange
      </code>
    </td>
    
    <td>
      <code>
        (ids: string[]) => void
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
        docs/public/ui/data-table-light-375.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/data-table-light-768.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/data-table-light-1440.png
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      Dark
    </td>
    
    <td>
      <code>
        docs/public/ui/data-table-dark-375.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/data-table-dark-768.png
      </code>
    </td>
    
    <td>
      <code>
        docs/public/ui/data-table-dark-1440.png
      </code>
    </td>
  </tr>
</tbody>
</table>

React frame (1280): `docs/public/ui/data-table-react.png`. Frame manifest: `docs/public/ui/manifest.json` (182 files: 26 items × 6 Vue frames + 26 React frames).

## Changelog

- `1.0.1` — first publication of the item.

## FAQ

<accordion>
<accordion-item label="How do I install the component?">

React: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/data-table.json`. Vue: `npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/data-table.json`.

</accordion-item>

<accordion-item label="License and provenance">

The item source lives in the sched repository (`packages/registry/items/data-table/`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry `PROVENANCE.md`.

</accordion-item>

<accordion-item label="How do I update the component?">

Run `add` again with `--overwrite` — shadcn shows a diff against the current file.

</accordion-item>
</accordion>
</ui-agent-view>
