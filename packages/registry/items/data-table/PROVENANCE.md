# Provenance — data-table

Ported and adapted from the graffa registry data-table block:

- repository: graffa (local: C:/Users/vitya/projects/graffa)
- commit: bfb1834c583788ea74bcbdf4550a3cdb47cb1006 (tag archive/ui-sdk-126-controls-2026-12-15)
- path: apps/v4/registry/bases/ui-sdk/blocks/data-table/
- license: MIT, Copyright (c) 2023 shadcn

Changes for sched:
- TanStack Table v9 headless engine in server mode (manual pagination/sorting/filtering; callbacks onPageChange/onSortChange/onFilterChange).
- Row selection keyed by row id, row expansion (renderExpanded), column visibility, loading/empty/error states.
- ui-sdk DOM controls (Input, Button, Checkbox) + view-only table markup with data-slot attributes.
- Agent bridge primitive summary (rows/sort/filter/selected/expanded + actions) in both bindings.
- Single-file items per binding (react/data-table.tsx, vue/data-table.vue) per requirements:166 item layout.
