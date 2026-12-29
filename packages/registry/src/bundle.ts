import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGISTRY_BASE_URL, type Binding } from './pins.js';
import { validateItemDir, type RegistryItemManifest } from './manifest.js';

export const ITEM_SCHEMA_URL = 'https://ui.shadcn.com/schema/registry-item.json';
export const CATALOG_SCHEMA_URL = 'https://ui.shadcn.com/schema/registry.json';
export const REGISTRY_NAME = 'sched';
export const REGISTRY_HOMEPAGE = 'https://schedjs.github.io/schedjs/ui';
export const DOCS_ITEM_BASE = 'https://schedjs.github.io/schedjs/docs/ui';

export interface BundleOptions {
  /** Repo root (contains packages/registry and docs). Defaults to this repo. */
  root?: string;
  /** Optional wave version assertion; must equal packages/registry/package.json version. */
  version?: string;
}

export interface BundleResult {
  ok: boolean;
  changed: string[];
  written: string[];
}

export interface BundleCheckOptions extends BundleOptions {
  /** Compare computed output with disk; never writes. */
  check?: boolean;
}

interface BuiltFile {
  path: string;
  target: string;
  type: string;
  content: string;
}

interface BuiltItem {
  manifest: RegistryItemManifest;
  files: Record<Binding, BuiltFile[]>;
}

function defaultRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // src/ or dist/ → package dir → packages → repo root
  return join(here, '..', '..', '..');
}

function normalizeLf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function readPackageVersion(root: string, explicit?: string): string {
  const pkgPath = join(root, 'packages', 'registry', 'package.json');
  if (!existsSync(pkgPath)) {
    throw new Error(`registry-bundle: package.json not found at ${pkgPath}`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown };
  if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
    throw new Error('registry-bundle: packages/registry/package.json has no version');
  }
  if (explicit !== undefined && explicit !== pkg.version) {
    throw new Error(
      `registry-bundle: version override ${explicit} != packages/registry/package.json ${pkg.version} (version gate)`,
    );
  }
  return pkg.version;
}

function buildRecord(item: BuiltItem, binding: Binding, version: string) {
  const m = item.manifest;
  const rec = m.records[binding];
  return {
    $schema: ITEM_SCHEMA_URL,
    name: m.name,
    type: m.type,
    title: m.title,
    description: m.description,
    dependencies: [...rec.dependencies],
    peerDependencies: [...rec.peerDependencies],
    registryDependencies: [...rec.registryDependencies],
    files: item.files[binding].map((f) => ({
      path: f.path,
      target: f.target,
      type: f.type,
      content: f.content,
    })),
    docs: m.docs,
    version,
  };
}

function catalogEntry(record: ReturnType<typeof buildRecord>) {
  return {
    name: record.name,
    type: record.type,
    title: record.title,
    description: record.description,
    version: record.version,
    dependencies: record.dependencies,
    peerDependencies: record.peerDependencies,
    registryDependencies: record.registryDependencies,
    files: record.files.map((f) => ({ path: f.path, target: f.target, type: f.type })),
    docs: record.docs,
  };
}

export function pascalName(name: string): string {
  return name
    .split('-')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('');
}

export interface PropRow {
  name: string;
  type: string;
  optional: boolean;
}

/** Extracts prop rows from TS interfaces (*Props) and Vue defineProps<{...}>() blocks. */
export function extractProps(source: string): PropRow[] {
  const blocks: string[] = [];
  const iface = /interface\s+\w*Props[^{]*\{([\s\S]*?)\n\}/g;
  let m: RegExpExecArray | null;
  while ((m = iface.exec(source)) !== null) blocks.push(m[1] ?? '');
  const define = /defineProps\s*<\s*\{([\s\S]*?)\}\s*>/g;
  while ((m = define.exec(source)) !== null) blocks.push(m[1] ?? '');
  const rows: PropRow[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    for (const raw of block.split('\n')) {
      const line = raw.trim();
      if (line.length === 0 || /^(\/\/|\/\*|\*)/.test(line)) continue;
      const mm = /^([A-Za-z_$][\w$]*)(\?)?\s*:\s*(.+?);?$/.exec(line);
      if (!mm) continue;
      const name = mm[1] as string;
      if (seen.has(name)) continue;
      seen.add(name);
      rows.push({ name, optional: mm[2] === '?', type: (mm[3] as string).replace(/;$/, '').trim() });
    }
  }
  return rows;
}

export interface MarkdownItem {
  name: string;
  totalItems?: number;
  title: string;
  description: string;
  docs: string;
  version: string;
  type: string;
  dependencies: string[];
  peerDependencies: string[];
  vueDependencies?: string[];
  vuePeerDependencies?: string[];
  props?: PropRow[];
}

/** Per-item examples rendered on the docs page (Vue demo preset + code snippet). */
interface ItemExample {
  title: string;
  preset: string;
  code: string;
}

/** Optional prose section rendered between the examples and the API table. */
const NOTES: Record<string, string> = {
  'data-table': `## Layout and pager

- One table, one pager: "Previous | Page X of Y (N rows) | Next" on the left and the "Rows per page" combobox on the right (defaults 10 / 25 / 50 / 100, prop \`pageSizeOptions\`). Changing the page size returns to page 1.
- The first data column sits 16px from the table's left edge; with a select/expand lead cell the chevron takes its own cell and the gap to the first field is 8px.
- No empty filler column: the lead cell appears only when the screen passes \`onSelectionChange\` or \`renderExpanded\`.
- The table does not unmount on refresh: \`loading\` shows a status while the last data stays on screen.
- One toolbar per screen: when the screen draws its own (search, filters, actions), pass \`showToolbar={false}\` to hide the built-in filter and column chooser row.

`,
  alert: `## Error surface

One error look across the whole admin: border, reddish background, triangle icon, 14px/22px medium. Registry items (DataTable, RunLog, …) draw their errors with the same \`[role="alert"].text-destructive\` rule from app.css.`,

  'create-dialog': `## Anatomy

- Title and description top-left; the X button top-right. Esc, backdrop click and the X button call \`onClose\`.
- Fields in one column; responses (Cancel + primary) bottom-right — \`DialogActions\`.
- A string \`note\` renders as the alert surface; a ready node (for example \`<Alert>\`) renders as is.
- The dialog is modal (\`showModal()\`); the list stays behind it.`,

  'outbound-subscriptions': `## Rows and actions

- Each row shows URL, event types, state (\`active\` / \`paused\` / \`disabled (<reason>)\`), the dead counter from \`stats.deadBySubscription\`, secret status and \`lastDeliveredAt\`.
- Lifecycle buttons call \`onAction(id, 'pause' | 'resume' | 'disable' | 'enable')\`; \`Rotate secret\` calls \`onRotate(id)\`; \`Delete\` arms a two-step confirm before \`onDelete(id)\`.
- \`fileManaged\` rows carry no mutation buttons (declared in \`tasks.json\`); \`canMutate={false}\` locks every mutation and \`busy\` disables them while a request is in flight. The agent \`refresh\` action is gated by \`busy\` the same way as the button.
- The root element is the single \`data-state\` carrier (\`loading\` / \`error\` / \`empty\` / \`ready\`).
- The item is presentational: it never calls the API and never renders a secret value.`,

  'outbound-deliveries': `## Filters and detail

- Filters: subscription, delivery status and event type — each change calls \`onFilterChange\` with only the set keys.
- Detail renders the event payload (JSON text) and the attempt log as plain text (\`responseBody\` is untrusted receiver output, never HTML).
- \`Resubmit\` and \`Discard\` appear only for a \`dead\` delivery and call \`onResubmit(id)\` / \`onDiscard(id)\`; \`canMutate={false}\` locks them.
- \`hasMore\` shows \`Load more\` → \`onLoadMore()\` for cursor paging.
- The root element is the single \`data-state\` carrier (\`loading\` / \`error\` / \`empty\` / \`ready\`); the agent \`refresh\` action is gated by \`busy\` like the button.`,

  badge: `## Tones (semantics)

One meaning, one variant: a tone means state, not decoration.

| Variant | Meaning | Examples |
| --- | --- | --- |
| \`success\` | alive / enabled / success | active, healthy, succeeded |
| \`warning\` | degradation, needs attention | degraded, policy drift, drifted |
| \`destructive\` | broken / disabled by the system | failed, unreachable, invalid, orphaned, disabled |
| \`info\` | in progress | running, scheduled, retry |
| \`secondary\` | neutral / operator-disabled / counter | paused, revoked, queued, archived, row counts |
| \`outline\`, \`default\` | kept for compatibility; not used in admin tables | — |

Identifier values (runner, provider, type, role, scope, owner, actor, taskName) are plain text, not a badge. The bordered run status pill is a separate item, \`run-status\`.`,
};

const EXAMPLES: Record<string, ItemExample[]> = {
  'cron-field': [
    { title: 'Basic', preset: 'default', code: '<UiCronField default-value="0 9 * * *" timezone="UTC" />' },
    { title: 'Validation error', preset: 'invalid', code: '<UiCronField default-value="bad cron" />' },
    { title: 'Empty value', preset: 'empty', code: '<UiCronField default-value="" />' },
  ],
  'queue-health': [
    { title: 'Basic', preset: 'default', code: '<UiQueueHealth :queue="{ active: 2, queued: 7, paused: false, concurrency: 4, progress: 55 }" />' },
    { title: 'Paused', preset: 'paused', code: '<UiQueueHealth :queue="{ active: 0, queued: 4, paused: true }" />' },
    { title: 'Empty', preset: 'empty', code: '<UiQueueHealth :queue="{ active: 0, queued: 0, paused: false }" />' },
  ],
  'runs-block': [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="runs-block" preset="default" />' },
    { title: 'Empty', preset: 'empty', code: '<UiDemo name="runs-block" preset="empty" />' },
  ],
  'schedule-form': [
    { title: 'Basic', preset: 'default', code: '<UiScheduleForm default-cron="0 9 * * *" timezone="UTC" />' },
    { title: 'Validation error', preset: 'invalid', code: '<UiScheduleForm default-cron="bad cron" timezone="UTC" />' },
  ],
  'webhook-deliveries': [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="webhook-deliveries" preset="default" />' },
    { title: 'Empty', preset: 'empty', code: '<UiDemo name="webhook-deliveries" preset="empty" />' },
  ],
  'outbound-subscriptions': [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="outbound-subscriptions" preset="default" />' },
    { title: 'Empty', preset: 'empty', code: '<UiDemo name="outbound-subscriptions" preset="empty" />' },
    { title: 'Error', preset: 'error', code: '<UiDemo name="outbound-subscriptions" preset="error" />' },
  ],
  'outbound-deliveries': [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="outbound-deliveries" preset="default" />' },
    { title: 'Detail', preset: 'detail', code: '<UiDemo name="outbound-deliveries" preset="detail" />' },
    { title: 'Empty', preset: 'empty', code: '<UiDemo name="outbound-deliveries" preset="empty" />' },
  ],
  'tokens-list': [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="tokens-list" preset="default" />' },
    { title: 'Empty', preset: 'empty', code: '<UiDemo name="tokens-list" preset="empty" />' },
  ],
  'run-status': [
    { title: 'Queued', preset: 'queued', code: '<UiRunStatus status="queued" />' },
    { title: 'Running', preset: 'running', code: '<UiRunStatus status="running" :attempt="2" :progress="60" />' },
    { title: 'Succeeded', preset: 'succeeded', code: '<UiRunStatus status="succeeded" />' },
    { title: 'Failed', preset: 'failed', code: '<UiRunStatus status="failed" :attempt="2" />' },
    { title: 'Cancelled', preset: 'cancelled', code: '<UiRunStatus status="cancelled" />' },
  ],
  'upcoming-runs': [
    { title: 'Basic', preset: 'default', code: '<UiUpcomingRuns cron="0 9 * * *" timezone="UTC" :count="4" />' },
    { title: 'Empty', preset: 'empty', code: '<UiUpcomingRuns cron="" />' },
    { title: 'Error', preset: 'error', code: '<UiUpcomingRuns cron="bad cron" />' },
  ],
  'data-table': [
    { title: 'Server mode', preset: 'default', code: '<UiDemo name="data-table" preset="default" />' },
    { title: 'Empty', preset: 'empty', code: '<UiDemo name="data-table" preset="empty" />' },
    { title: 'Error', preset: 'error', code: '<UiDemo name="data-table" preset="error" />' },
  ],
  'run-log': [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="run-log" preset="default" />' },
    { title: 'Empty', preset: 'empty', code: '<UiDemo name="run-log" preset="empty" />' },
    { title: 'Error', preset: 'error', code: '<UiDemo name="run-log" preset="error" />' },
  ],
  badge: [
    { title: 'Statuses', preset: 'default', code: '<UiBadge variant="success" dot>succeeded</UiBadge>' },
    { title: 'Count', preset: 'count', code: '<UiBadge variant="secondary" :count="12" :max="99" />' },
    { title: 'Tones', preset: 'variants', code: '<UiDemo name="badge" preset="variants" />' },
  ],
  button: [
    { title: 'Variants', preset: 'variants', code: '<UiDemo name="button" preset="variants" />' },
    { title: 'Sizes', preset: 'sizes', code: '<UiDemo name="button" preset="sizes" />' },
  ],
  card: [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="card" preset="default" />' },
    { title: 'Interactive', preset: 'interactive', code: '<UiCard interactive><UiCardHeader><UiCardTitle>Card</UiCardTitle></UiCardHeader></UiCard>' },
  ],
  field: [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="field" preset="default" />' },
    { title: 'Error', preset: 'error', code: '<UiDemo name="field" preset="error" />' },
  ],
  input: [
    { title: 'Basic', preset: 'default', code: '<UiInput placeholder="Filter by task…" />' },
    { title: 'Clearable group', preset: 'group', code: '<UiDemo name="input" preset="group" />' },
  ],
  'segmented-control': [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="segmented-control" preset="default" />' },
    { title: 'Vertical', preset: 'vertical', code: '<UiSegmentedControl orientation="vertical" default-value="runs">…</UiSegmentedControl>' },
  ],
  select: [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="select" preset="default" />' },
  ],
  separator: [
    { title: 'Basic', preset: 'default', code: '<UiSeparator />' },
    { title: 'With label', preset: 'label', code: '<UiDemo name="separator" preset="label" />' },
  ],
  sidebar: [
    { title: 'Shell', preset: 'default', code: '<UiDemo name="sidebar" preset="default" />' },
  ],
  tooltip: [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="tooltip" preset="default" />' },
  ],
  'date-picker': [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="date-picker" preset="default" />' },
  ],
  'time-input': [
    { title: 'Basic', preset: 'default', code: '<UiDemo name="time-input" preset="default" />' },
  ],
  alert: [
    { title: 'Basic', preset: 'default', code: '<UiAlert>queue: request failed</UiAlert>' },
  ],
  'create-dialog': [
    { title: 'Basic', preset: 'default', code: '<UiCreateDialog id="new" title="New schedule" @close="close"><UiDialogActions>…</UiDialogActions></UiCreateDialog>' },
  ],
};

/**
 * Generates the Docus page for one registry item in the shadcn/keyframery canon:
 * install (binding + package-manager tabs, Adds/pins), usage, examples with live
 * preview + code, API table, accessibility, live agent view, frames table,
 * changelog and FAQ. Description is the mandatory frontmatter field.
 */
export function renderItemMarkdown(record: MarkdownItem, order = 100): string {
  const description = (record.description ?? '').trim();
  if (description.length === 0) {
    throw new Error(
      `registry-bundle: description gate failed for "${record.name}" — frontmatter description is required (Docus 500 without it)`,
    );
  }
  if ((record.title ?? '').trim().length === 0) {
    throw new Error(`registry-bundle: title gate failed for "${record.name}"`);
  }
  const name = record.name;
  const pascal = pascalName(name);
  const componentTag = `Ui${pascal}`;
  const reactUrl = `${REGISTRY_BASE_URL}/${name}.json`;
  const vueUrl = `${REGISTRY_BASE_URL}/vue/${name}.json`;
  const props = record.props ?? [];
  const propsSection =
    props.length > 0
      ? [
          '| Prop | Type | Required |',
          '| --- | --- | --- |',
          ...props.map((p) => `| \`${p.name}\` | \`${p.type.replace(/\|/g, '\\|')}\` | ${p.optional ? 'no' : 'yes'} |`),
        ].join('\n')
      : 'Props are described in the item types (see the record source).';

  const deps = record.dependencies;
  const peers = record.peerDependencies;
  const vueDeps = record.vueDependencies ?? deps;
  const vuePeers = record.vuePeerDependencies ?? peers;
  const pinList = (list: string[]) => (list.length > 0 ? list.map((d) => `\`${d}\``).join(', ') : '—');

  const installCommand = (pm: string, url: string) =>
    pm === 'npm'
      ? `npx shadcn@latest add ${url}`
      : pm === 'pnpm'
        ? `pnpm dlx shadcn@latest add ${url}`
        : pm === 'yarn'
          ? `yarn dlx shadcn@latest add ${url}`
          : `bunx shadcn@latest add ${url}`;
  const pmGroup = (url: string) =>
    ['npm', 'pnpm', 'yarn', 'bun']
      .map((pm) => `\`\`\`bash [${pm}]\n${installCommand(pm, url)}\n\`\`\``)
      .join('\n');

  const examples = EXAMPLES[name] ?? [{ title: 'Basic', preset: 'default', code: `<${componentTag} />` }];
  const examplesSection = examples
    .map(
      (example) =>
        `### ${example.title}\n\n::code-preview\n<UiDemo name="${name}" preset="${example.preset}" />\n#code\n\`\`\`vue\n${example.code}\n\`\`\`\n::`,
    )
    .join('\n\n');

  const frames = [
    '| Theme | 375 | 768 | 1440 |',
    '| --- | --- | --- | --- |',
    `| Light | \`docs/public/ui/${name}-light-375.png\` | \`docs/public/ui/${name}-light-768.png\` | \`docs/public/ui/${name}-light-1440.png\` |`,
    `| Dark | \`docs/public/ui/${name}-dark-375.png\` | \`docs/public/ui/${name}-dark-768.png\` | \`docs/public/ui/${name}-dark-1440.png\` |`,
    '',
    `React frame (1280): \`docs/public/ui/${name}-react.png\`. Frame manifest: \`docs/public/ui/manifest.json\` (${(record.totalItems ?? 1) * 7} files: ${record.totalItems ?? 1} items × 6 Vue frames + ${record.totalItems ?? 1} React frames).`,
  ].join('\n');

  return `---
title: ${JSON.stringify(record.title)}
description: ${JSON.stringify(description)}
navigation:
  order: ${order}
---

Sched registry component \`${name}\` — React and Vue, built on \`@ui-sdk/core\`.

## Installation

::tabs{sync="binding"}
::tabs-item{label="React"}
::code-group
${pmGroup(reactUrl)}
::
::
::tabs-item{label="Vue"}
::code-group
${pmGroup(vueUrl)}
::
::
::

**Adds:** \`components/ui/${name}.tsx\` (React), \`components/ui/${name}.vue\` (Vue).

**Pins:** React — ${pinList(peers)} in \`peerDependencies\`, ${pinList(deps)} in \`dependencies\`. Vue — ${pinList(vuePeers)} in \`peerDependencies\`, ${pinList(vueDeps)} in \`dependencies\`.

## Usage

::code-group
\`\`\`tsx [React]
import { ${pascal} } from "@/components/ui/${name}";

<${pascal} />
\`\`\`
\`\`\`vue [Vue]
<script setup lang="ts">
import ${pascal} from "@/components/ui/${name}.vue";
</script>

<template>
  <${pascal} />
</template>
\`\`\`
::

## Examples

${examplesSection}
${NOTES[name] ? `
${NOTES[name]}
` : ''}
## API

${propsSection}

## Accessibility

- Wave gate: axe-core (wcag2a + wcag2aa) — 0 violations; text contrast ≥ AA in light and dark themes.
- States and roles are declared by ARIA attributes on the element (\`aria-invalid\`, \`role="status"\`, \`aria-expanded\`…).
- Focus is visible, controls are keyboard reachable (Tab); scrollable areas are \`tabindex="0"\`.

## Agent view

<UiAgentView />

The component is built on \`@ui-sdk/core\`: \`createAgent().snapshot()\` sees parts and states, \`agent.act()\` changes a value or state. Actions and states follow the item's prop types.

## Frames

${frames}

## Changelog

- \`${record.version}\` — first publication of the item.

## FAQ

::accordion
::accordion-item{label="How do I install the component?"}
React: \`npx shadcn@latest add ${reactUrl}\`. Vue: \`npx shadcn@latest add ${vueUrl}\`.
::
::accordion-item{label="License and provenance"}
The item source lives in the sched repository (\`packages/registry/items/${name}/\`), MIT license; a provenance header sits at the top of every file, and ports from graffa carry \`PROVENANCE.md\`.
::
::accordion-item{label="How do I update the component?"}
Run \`add\` again with \`--overwrite\` — shadcn shows a diff against the current file.
::
::
`;
}

function buildCatalog(items: BuiltItem[], version: string) {
  const records = items.map((item) => ({
    react: buildRecord(item, 'react', version),
    vue: buildRecord(item, 'vue', version),
  }));
  return {
    $schema: CATALOG_SCHEMA_URL,
    name: REGISTRY_NAME,
    homepage: REGISTRY_HOMEPAGE,
    version,
    // Catalog entries mirror the React record (canonical shape); the Vue record
    // is always at r/vue/<name>.json and is reachable from the item docs page.
    items: records.map((r) => catalogEntry(r.react)),
  };
}

/**
 * Computes every generated artifact without touching disk.
 * Output map keys are repo-relative POSIX paths; values are LF-normalised file texts.
 */
export function computeBundle(options: BundleOptions = {}): Map<string, string> {
  const root = options.root ?? defaultRoot();
  const version = readPackageVersion(root, options.version);
  const itemsRoot = join(root, 'packages', 'registry', 'items');
  const errors: string[] = [];
  const items: BuiltItem[] = [];

  const names = existsSync(itemsRoot)
    ? readdirSync(itemsRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .filter((name) => existsSync(join(itemsRoot, name, 'manifest.json')))
        .sort()
    : [];

  for (const name of names) {
    const dir = join(itemsRoot, name);
    const res = validateItemDir(dir, { expectedVersion: version });
    if (!res.ok || !res.item) {
      for (const e of res.errors) errors.push(`${name}: ${e}`);
      continue;
    }
    const m = res.item;
    if (m.description.trim().length === 0) {
      errors.push(`${name}: description missing (description gate)`);
      continue;
    }
    const files = {} as Record<Binding, BuiltFile[]>;
    for (const binding of ['react', 'vue'] as const) {
      files[binding] = m.records[binding].files.map((file) => ({
        path: file.path,
        target: file.target,
        type: file.type ?? m.type,
        content: normalizeLf(readFileSync(join(dir, file.path), 'utf8')),
      }));
    }
    items.push({ manifest: m, files });
  }
  if (errors.length > 0) {
    throw new Error(`registry-bundle: invalid registry items:\n${errors.join('\n')}`);
  }

  const files = new Map<string, string>();
  const catalog = buildCatalog(items, version);
  files.set('docs/public/ui/r/registry.json', json(catalog));

  for (const item of items) {
    const m = item.manifest;
    const react = buildRecord(item, 'react', version);
    const vue = buildRecord(item, 'vue', version);
    files.set(`docs/public/ui/r/${m.name}.json`, json(react));
    files.set(`docs/public/ui/r/vue/${m.name}.json`, json(vue));
    for (const file of item.files.vue) {
      const dst = `docs/app/components/ui/${file.path.split('/').pop() as string}`;
      // basename flattening: two items must never collide on the same demo file
      if (files.has(dst)) throw new Error(`registry-bundle: duplicate demo output ${dst} (item ${m.name})`);
      files.set(dst, file.content);
    }
    files.set(
      `docs/content/docs/ui/${m.name}.md`,
      renderItemMarkdown(
        {
          name: react.name,
          title: react.title,
          description: react.description,
          docs: react.docs,
          version: react.version,
          type: react.type,
          dependencies: react.dependencies,
          peerDependencies: react.peerDependencies,
          vueDependencies: vue.dependencies,
          vuePeerDependencies: vue.peerDependencies,
          props: extractProps(item.files.react[0]?.content ?? ''),
          totalItems: items.length,
        },
        100,
      ),
    );
  }
  return files;
}

/**
 * Writes (default) or checks (`check: true`) the generated registry artifacts.
 * Deterministic: a repeated run over unchanged sources changes nothing.
 */
export function bundleRegistry(options: BundleCheckOptions = {}): BundleResult {
  const root = options.root ?? defaultRoot();
  const files = computeBundle(options);
  const changed: string[] = [];
  const written: string[] = [];
  for (const [rel, content] of files) {
    const abs = join(root, rel);
    const current = existsSync(abs) ? normalizeLf(readFileSync(abs, 'utf8')) : null;
    if (current !== content) {
      changed.push(rel);
      if (!options.check) {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, 'utf8');
        written.push(rel);
      }
    }
  }
  changed.sort();
  return { ok: !options.check || changed.length === 0, changed, written };
}
