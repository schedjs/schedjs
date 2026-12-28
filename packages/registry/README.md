# @schedjs/ui-registry

Private workspace package with the source side of the sched admin UI shadcn registry.
Items live here; `scripts/registry-bundle.mjs` publishes them as static records under
`docs/public/ui/r/`, copies the Vue sources into the docs site and generates item pages.

The package version is the single version of the whole wave: every manifest `version`
must equal it (message of the version gate in the validator).

## Layout

```
items/<name>/
  manifest.json          always
  react/<name>.tsx       registry record for React
  vue/<name>.vue         registry record for Vue
  test/                  behaviour tests (agent bridge, a11y, keyboard)
  PROVENANCE.md          only for graffa ports (commit + MIT attribution)
```

## Manifest

`manifest.json` describes one item and both binding records:

```json
{
  "name": "cron-field",
  "type": "registry:component",
  "title": "Cron field",
  "description": "Cron expression input with validation and human-readable description.",
  "docs": "https://schedjs.github.io/schedjs/docs/ui/cron-field",
  "version": "1.0.1",
  "records": {
    "react": {
      "dependencies": ["lucide-react@1.94.0", "@schedjs/ui-headless@1.0.1", "cron-parser@5.10.0"],
      "peerDependencies": ["@ui-sdk/core@0.1.0-beta.25", "@ui-sdk/react@0.1.0-beta.25"],
      "registryDependencies": [],
      "files": [{ "path": "react/cron-field.tsx", "target": "components/ui/cron-field.tsx" }]
    },
    "vue": {
      "dependencies": ["@lucide/vue@1.94.0", "@schedjs/ui-headless@1.0.1", "cron-parser@5.10.0"],
      "peerDependencies": ["@ui-sdk/core@0.1.0-beta.25", "@ui-sdk/vue@0.1.0-beta.25"],
      "registryDependencies": [],
      "files": [{ "path": "vue/cron-field.vue", "target": "components/ui/cron-field.vue" }]
    }
  }
}
```

Rules enforced by `validateManifest` / `validateItemDir` (see `src/manifest.ts`):

- `name` — kebab-case; `type` — `registry:component` | `registry:block`; `title`,
  `description`, `docs` (http(s) URL) are required non-empty strings; `version` — semver
  equal to `@schedjs/ui-registry`'s version.
- Every record carries `dependencies`, `peerDependencies`, `registryDependencies`, `files`.
- All npm entries are **exact pins** (`name@x.y.z`), no ranges. The normative pin list is
  `requirements:166 §8` and lives in `src/pins.ts` (`PINS`); item-specific pins
  (`cron-parser`, TanStack table/virtual) are required for their items.
- `@ui-sdk/core` and the binding adapter (`@ui-sdk/react` / `@ui-sdk/vue`) are **peer only**
  — never in `dependencies`; the sister binding's adapter is forbidden.
- `registryDependencies` points only at sibling items of the same binding: `@sched/<item>`
  for React, `@sched-vue/<item>` for Vue, or the matching record URL. The sister binding
  is rejected (`@sched-vue/<name>` in a React record and mirror-wise).
- `files[].path` and `files[].target` are required; `target` must be
  `components/ui/<name>.tsx` (React) / `components/ui/<name>.vue` (Vue). `files[].type`
  is optional and defaults to `item.type`.
- Every `.tsx`/`.vue` must start with a provenance header carrying `origin` and the `MIT`
  license:
  - own work: `Provenance: origin=own-work, license=MIT`
  - graffa port: `Provenance: origin=graffa@<commit-sha>, license=MIT, Copyright (c) 2023 shadcn`
    plus a `PROVENANCE.md` next to the manifest.

## How to add an item

1. Create `items/<name>/` with `manifest.json`, `react/<name>.tsx`, `vue/<name>.vue`.
2. Put the provenance header at the top of both sources.
3. Add the item's normative pins to `PINS.items` in `src/pins.ts` if the item needs
   package-specific dependencies (the full list is `requirements:166 §8`).
4. Implement `@schedjs/ui-headless` domain logic (cron math, statuses, formatting) in
   `packages/ui-headless` and depend on it with the fixed pin — do not duplicate it in items.
5. Run:
   ```
   yarn workspace @schedjs/ui-registry test
   yarn workspace @schedjs/ui-registry build
   yarn run typecheck
   ```
6. Run the bundler (`node scripts/registry-bundle.mjs`) to emit `docs/public/ui/r/*`,
   the Vue demo copy and the item docs page.

## License

MIT. Files ported from graffa carry graffa's MIT attribution
(`Copyright (c) 2023 shadcn`) and a `PROVENANCE.md` in the item folder.
