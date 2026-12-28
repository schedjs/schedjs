import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REGISTRY_VERSION, UI_HEADLESS_VERSION, UI_SDK_VERSION } from '../src/pins.js';
import { bundleRegistry, computeBundle, renderItemMarkdown } from '../src/index.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const TSX = `/**
 * Provenance: origin=own-work, license=MIT
 */
export const CronField = () => null;
`;

const VUE = `<!--
  Provenance: origin=own-work, license=MIT
-->
<template><div class="cron-field" /></template>
`;

function manifestFor(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    type: 'registry:component',
    title: `Item ${name}`,
    description: `Description for ${name}`,
    docs: `https://schedjs.github.io/schedjs/docs/ui/${name}`,
    version: REGISTRY_VERSION,
    records: {
      react: {
        dependencies: ['lucide-react@1.94.0', `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`, 'cron-parser@5.10.0'],
        peerDependencies: [`@ui-sdk/core@${UI_SDK_VERSION}`, `@ui-sdk/react@${UI_SDK_VERSION}`],
        registryDependencies: [],
        files: [{ path: `react/${name}.tsx`, target: `components/ui/${name}.tsx` }],
      },
      vue: {
        dependencies: ['@lucide/vue@1.94.0', `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`, 'cron-parser@5.10.0'],
        peerDependencies: [`@ui-sdk/core@${UI_SDK_VERSION}`, `@ui-sdk/vue@${UI_SDK_VERSION}`],
        registryDependencies: [],
        files: [{ path: `vue/${name}.vue`, target: `components/ui/${name}.vue` }],
      },
    },
    ...extra,
  };
}

interface FixtureOptions {
  items?: string[];
  vueContent?: string;
  tsxContent?: string;
  packageVersion?: string;
  mutate?: (name: string, manifest: any) => void;
}

function makeFixture(opts: FixtureOptions = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'sched-registry-bundle-'));
  dirs.push(root);
  const items = opts.items ?? ['cron-field'];
  mkdirSync(join(root, 'packages', 'registry'), { recursive: true });
  writeFileSync(
    join(root, 'packages', 'registry', 'package.json'),
    JSON.stringify({ name: '@schedjs/ui-registry', version: opts.packageVersion ?? REGISTRY_VERSION }, null, 2),
  );
  for (const name of items) {
    const dir = join(root, 'packages', 'registry', 'items', name);
    mkdirSync(join(dir, 'react'), { recursive: true });
    mkdirSync(join(dir, 'vue'), { recursive: true });
    const manifest = manifestFor(name);
    opts.mutate?.(name, manifest);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    writeFileSync(join(dir, 'react', `${name}.tsx`), opts.tsxContent ?? TSX);
    writeFileSync(join(dir, 'vue', `${name}.vue`), opts.vueContent ?? VUE);
  }
  return root;
}

function parseOut(files: Map<string, string>, key: string): any {
  const text = files.get(key);
  expect(text, `missing output ${key}`).toBeTypeOf('string');
  return JSON.parse(text as string);
}

describe('computeBundle — record shape', () => {
  it('emits the five artifact families for an item', () => {
    const root = makeFixture();
    const files = computeBundle({ root });
    expect([...files.keys()].sort()).toEqual(
      [
        'docs/app/components/ui/cron-field.vue',
        'docs/content/docs/ui/cron-field.md',
        'docs/public/ui/r/cron-field.json',
        'docs/public/ui/r/registry.json',
        'docs/public/ui/r/vue/cron-field.json',
      ].sort(),
    );
  });

  it('react record is a valid shadcn registry item with stable field order', () => {
    const root = makeFixture();
    const files = computeBundle({ root });
    const rec = parseOut(files, 'docs/public/ui/r/cron-field.json');
    expect(Object.keys(rec)).toEqual([
      '$schema',
      'name',
      'type',
      'title',
      'description',
      'dependencies',
      'peerDependencies',
      'registryDependencies',
      'files',
      'docs',
      'version',
    ]);
    expect(rec.$schema).toBe('https://ui.shadcn.com/schema/registry-item.json');
    expect(rec.name).toBe('cron-field');
    expect(rec.type).toBe('registry:component');
    expect(rec.title).toBe('Item cron-field');
    expect(rec.description).toBe('Description for cron-field');
    expect(rec.docs).toBe('https://schedjs.github.io/schedjs/docs/ui/cron-field');
    expect(rec.version).toBe(REGISTRY_VERSION);
    expect(rec.dependencies).toEqual([
      'lucide-react@1.94.0',
      `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`,
      'cron-parser@5.10.0',
    ]);
    expect(rec.peerDependencies).toEqual([
      `@ui-sdk/core@${UI_SDK_VERSION}`,
      `@ui-sdk/react@${UI_SDK_VERSION}`,
    ]);
    expect(rec.registryDependencies).toEqual([]);
    expect(rec.files).toHaveLength(1);
    const file = rec.files[0];
    expect(file.path).toBe('react/cron-field.tsx');
    expect(file.target).toBe('components/ui/cron-field.tsx');
    expect(file.type).toBe('registry:component');
    expect(typeof file.content).toBe('string');
    expect(file.content).toContain('Provenance: origin=own-work, license=MIT');
  });

  it('vue record goes to r/vue/<name>.json with the vue peers', () => {
    const root = makeFixture();
    const rec = parseOut(computeBundle({ root }), 'docs/public/ui/r/vue/cron-field.json');
    expect(rec.peerDependencies).toEqual([
      `@ui-sdk/core@${UI_SDK_VERSION}`,
      `@ui-sdk/vue@${UI_SDK_VERSION}`,
    ]);
    expect(rec.files[0].target).toBe('components/ui/cron-field.vue');
    expect(rec.files[0].type).toBe('registry:component');
  });

  it('sha256(record file content, UTF-8 LF) equals sha256 of the item source (LF-normalised)', () => {
    const root = makeFixture({ vueContent: VUE.replace(/\n/g, '\r\n'), tsxContent: TSX.replace(/\n/g, '\r\n') });
    const files = computeBundle({ root });
    const react = parseOut(files, 'docs/public/ui/r/cron-field.json');
    const vue = parseOut(files, 'docs/public/ui/r/vue/cron-field.json');
    const sha = (s: string) => createHash('sha256').update(s.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
    const srcTsx = readFileSync(join(root, 'packages/registry/items/cron-field/react/cron-field.tsx'), 'utf8');
    const srcVue = readFileSync(join(root, 'packages/registry/items/cron-field/vue/cron-field.vue'), 'utf8');
    expect(sha(react.files[0].content)).toBe(sha(srcTsx));
    expect(sha(vue.files[0].content)).toBe(sha(srcVue));
    // LF-normalised output is stable regardless of the working-tree line endings
    expect(react.files[0].content.includes('\r')).toBe(false);
  });

  it('copies the vue source into docs/app/components/ui/<name>.vue', () => {
    const root = makeFixture();
    const files = computeBundle({ root });
    expect(files.get('docs/app/components/ui/cron-field.vue')).toBe(VUE);
  });

  it('registry.json is a shadcn catalog with sorted items and the wave version', () => {
    const root = makeFixture({ items: ['cron-field', 'run-status'], mutate: (name, m) => {
      if (name === 'run-status') {
        m.type = 'registry:component';
        m.records.react.dependencies = ['lucide-react@1.94.0', `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`];
        m.records.vue.dependencies = ['@lucide/vue@1.94.0', `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`];
      }
    } });
    const catalog = parseOut(computeBundle({ root }), 'docs/public/ui/r/registry.json');
    expect(catalog.$schema).toBe('https://ui.shadcn.com/schema/registry.json');
    expect(catalog.name).toBe('sched');
    expect(catalog.homepage).toBe('https://schedjs.github.io/schedjs/ui');
    expect(catalog.version).toBe(REGISTRY_VERSION);
    expect(catalog.items.map((i: any) => i.name)).toEqual(['cron-field', 'run-status']);
    const item = catalog.items[0];
    expect(item).toMatchObject({
      name: 'cron-field',
      type: 'registry:component',
      title: 'Item cron-field',
      description: 'Description for cron-field',
      version: REGISTRY_VERSION,
      docs: 'https://schedjs.github.io/schedjs/docs/ui/cron-field',
    });
    expect(item.dependencies).toEqual([
      'lucide-react@1.94.0',
      `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`,
      'cron-parser@5.10.0',
    ]);
    expect(item.peerDependencies).toEqual([
      `@ui-sdk/core@${UI_SDK_VERSION}`,
      `@ui-sdk/react@${UI_SDK_VERSION}`,
    ]);
    expect(item.registryDependencies).toEqual([]);
    expect(Array.isArray(item.files)).toBe(true);
    expect(item.files[0]).toMatchObject({
      path: 'react/cron-field.tsx',
      target: 'components/ui/cron-field.tsx',
      type: 'registry:component',
    });
    expect(item.files[0].content).toBeUndefined();
  });
});

describe('computeBundle — markdown page and gates', () => {
  it('emits a docs page whose frontmatter description equals the manifest description', () => {
    const root = makeFixture();
    const md = computeBundle({ root }).get('docs/content/docs/ui/cron-field.md') as string;
    expect(md.startsWith('---\n')).toBe(true);
    const fm = md.slice(4, md.indexOf('\n---\n', 4));
    expect(fm).toContain('title: "Item cron-field"');
    expect(fm).toContain('description: "Description for cron-field"');
    expect(md).toContain('https://schedjs.github.io/schedjs/ui/r/cron-field.json');
    expect(md).toContain('https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json');
    expect(md).toContain('agent');
    expect(md).toContain('1280');
    expect(md).toContain('375');
  });

  it('follows the shadcn/keyframery docs-page canon (sections, MDC blocks, install tabs)', () => {
    const md = computeBundle({ root: makeFixture() }).get('docs/content/docs/ui/cron-field.md') as string;
    const headings = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual(['Installation', 'Usage', 'Examples', 'API', 'Accessibility', 'Agent view', 'Frames', 'Changelog', 'FAQ']);
    // installation: binding tabs + package-manager code groups + Adds/pins blocks
    expect(md).toContain('::tabs{sync="binding"}');
    expect(md).toContain('::tabs-item{label="React"}');
    expect(md).toContain('::tabs-item{label="Vue"}');
    expect(md).toContain('::code-group');
    expect(md).toContain('npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/cron-field.json');
    expect(md).toContain('pnpm dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/cron-field.json');
    expect(md).toContain('yarn dlx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json');
    expect(md).toContain('bunx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json');
    expect(md).toContain('**Adds:**');
    expect(md).toContain('`components/ui/cron-field.tsx`');
    expect(md).toContain('`components/ui/cron-field.vue`');
    expect(md).toContain('**Pins:**');
    // usage snippets for both bindings
    expect(md).toContain('```tsx [React]');
    expect(md).toContain('```vue [Vue]');
    expect(md).toContain('import { CronField } from "@/components/ui/cron-field";');
    expect(md).toContain('import CronField from "@/components/ui/cron-field.vue";');
    // live preview with code slot + agent view
    expect(md).toContain('::code-preview');
    expect(md).toContain('<UiDemo name="cron-field"');
    expect(md).toContain('<UiAgentView');
    expect(md).toContain('axe-core');
    // frames table + FAQ
    expect(md).toContain('docs/public/ui/cron-field-light-375.png');
    expect(md).toContain('docs/public/ui/cron-field-dark-1440.png');
    expect(md).toContain('docs/public/ui/cron-field-react.png');
    expect(md).toContain('docs/public/ui/manifest.json');
    expect(md).not.toContain('-mobile.png');
    expect(md).toContain('::accordion');
  });

  it('lists per-item example presets (run-status shows all five statuses)', () => {
    const root = makeFixture({
      items: ['run-status'],
      mutate: (_name, manifest) => {
        for (const binding of ['react', 'vue']) {
          manifest.records[binding].dependencies = manifest.records[binding].dependencies.filter(
            (dep: string) => !dep.startsWith('cron-parser@'),
          );
        }
      },
    });
    const md = computeBundle({ root }).get('docs/content/docs/ui/run-status.md') as string;
    for (const status of ['queued', 'running', 'succeeded', 'failed', 'cancelled']) {
      expect(md).toContain(`<UiDemo name="run-status" preset="${status}"`);
    }
  });

  it('renders a props table extracted from the item type declarations', () => {
    const withProps = `/**
 * Provenance: origin=own-work, license=MIT
 */
export interface CronFieldProps {
  value?: string;
  onChange: (value: string) => void;
  timezone: string;
}
`;
    const root = makeFixture({ tsxContent: withProps });
    const md = computeBundle({ root }).get('docs/content/docs/ui/cron-field.md') as string;
    expect(md).toContain('## API');
    expect(md).toContain('| \`value\` | \`string\` | no |');
    expect(md).toContain('| \`onChange\` | \`(value: string) => void\` | yes |');
    expect(md).toContain('| \`timezone\` | \`string\` | yes |');
  });

  it('renderItemMarkdown throws when description is missing (description gate)', () => {
    const root = makeFixture();
    const files = computeBundle({ root });
    const rec = parseOut(files, 'docs/public/ui/r/cron-field.json');
    delete rec.description;
    expect(() => renderItemMarkdown({ ...rec, description: '' })).toThrow(/description/);
    expect(() => renderItemMarkdown({ ...rec, description: '   ' })).toThrow(/description/);
  });

  it('bundle fails when a manifest has no description (gate is the only owner)', () => {
    const root = makeFixture({ mutate: (_n, m) => (m.description = '') });
    expect(() => computeBundle({ root })).toThrow(/description/);
  });

  it('bundle fails when description spans multiple lines (frontmatter gate)', () => {
    const root = makeFixture({ mutate: (_n, m) => (m.description = 'line one' + String.fromCharCode(10) + 'line two') });
    expect(() => computeBundle({ root })).toThrow(/description/);
  });

  it('bundle fails when the version override disagrees with package.json', () => {
    const root = makeFixture();
    expect(() => computeBundle({ root, version: '9.9.9' })).toThrow(/version/);
  });

  it('bundle fails when manifest version differs from the registry package version', () => {
    const root = makeFixture({ packageVersion: '9.9.9' });
    expect(() => computeBundle({ root })).toThrow(/version/);
  });

  it('two independent runs produce byte-identical output (deterministic)', () => {
    const a = computeBundle({ root: makeFixture() });
    const b = computeBundle({ root: makeFixture() });
    expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
    for (const [k, v] of a) expect(b.get(k)).toBe(v);
  });

  it('json outputs have LF line endings and end with a newline', () => {
    const files = computeBundle({ root: makeFixture() });
    for (const k of ['docs/public/ui/r/cron-field.json', 'docs/public/ui/r/registry.json']) {
      const text = files.get(k) as string;
      expect(text.includes('\r')).toBe(false);
      expect(text.endsWith('\n')).toBe(true);
    }
  });
});

describe('bundleRegistry — write and check mode', () => {
  it('writeBundle writes files; a repeated run is a no-op; check reports ok', () => {
    const root = makeFixture();
    const first = bundleRegistry({ root });
    expect(first.ok).toBe(true);
    expect(first.changed.length).toBeGreaterThan(0);
    const second = bundleRegistry({ root });
    expect(second.ok).toBe(true);
    expect(second.changed).toEqual([]);
    const check = bundleRegistry({ root, check: true });
    expect(check.ok).toBe(true);
    expect(check.changed).toEqual([]);
  });

  it('check mode tolerates a CRLF working tree copy (LF-normalised compare)', () => {
    const root = makeFixture();
    bundleRegistry({ root });
    const target = join(root, 'docs/public/ui/r/cron-field.json');
    const lf = readFileSync(target, 'utf8');
    writeFileSync(target, lf.split('\n').join('\r\n'));
    const check = bundleRegistry({ root, check: true });
    expect(check.ok).toBe(true);
    expect(check.changed).toEqual([]);
  });

  it('check mode detects drift without writing', () => {
    const root = makeFixture();
    bundleRegistry({ root });
    const target = join(root, 'docs/content/docs/ui/cron-field.md');
    const original = readFileSync(target, 'utf8');
    writeFileSync(target, original + '\nmanual edit\n');
    const check = bundleRegistry({ root, check: true });
    expect(check.ok).toBe(false);
    expect(check.changed).toEqual(['docs/content/docs/ui/cron-field.md']);
    expect(readFileSync(target, 'utf8')).toBe(original + '\nmanual edit\n');
  });
});
