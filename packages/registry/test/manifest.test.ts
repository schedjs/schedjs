import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PINS,
  REGISTRY_VERSION,
  UI_HEADLESS_VERSION,
  UI_SDK_VERSION,
  validateItemDir,
  validateManifest,
  validateProvenance,
  type RegistryItemManifest,
} from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..');

function baseManifest(): RegistryItemManifest {
  return {
    name: 'cron-field',
    type: 'registry:component',
    title: 'Cron field',
    description: 'Cron expression input with validation and human-readable description.',
    docs: 'https://schedjs.github.io/schedjs/docs/ui/cron-field',
    version: REGISTRY_VERSION,
    records: {
      react: {
        dependencies: ['lucide-react@1.94.0', `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`, 'cron-parser@5.10.0'],
        peerDependencies: [`@ui-sdk/core@${UI_SDK_VERSION}`, `@ui-sdk/react@${UI_SDK_VERSION}`],
        registryDependencies: [],
        files: [{ path: 'react/cron-field.tsx', target: 'components/ui/cron-field.tsx' }],
      },
      vue: {
        dependencies: ['@lucide/vue@1.94.0', `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`, 'cron-parser@5.10.0'],
        peerDependencies: [`@ui-sdk/core@${UI_SDK_VERSION}`, `@ui-sdk/vue@${UI_SDK_VERSION}`],
        registryDependencies: [],
        files: [{ path: 'vue/cron-field.vue', target: 'components/ui/cron-field.vue' }],
      },
    },
  };
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

describe('registry pins', () => {
  it('registry and ui-headless packages share one fixed version', () => {
    const registryPkg = JSON.parse(
      readFileSync(join(repoRoot, 'packages', 'registry', 'package.json'), 'utf8'),
    ) as { version: string };
    const headlessPkg = JSON.parse(
      readFileSync(join(repoRoot, 'packages', 'ui-headless', 'package.json'), 'utf8'),
    ) as { version: string };
    expect(registryPkg.version).toBe(REGISTRY_VERSION);
    expect(headlessPkg.version).toBe(UI_HEADLESS_VERSION);
    expect(headlessPkg.version).toBe(registryPkg.version);
  });

  it('exposes the normative pin list from requirements:166 п.8', () => {
    expect(PINS.uiSdk).toBe('0.1.0-beta.25');
    expect(PINS.react.peerDependencies).toEqual([
      `@ui-sdk/core@${UI_SDK_VERSION}`,
      `@ui-sdk/react@${UI_SDK_VERSION}`,
    ]);
    expect(PINS.vue.peerDependencies).toEqual([
      `@ui-sdk/core@${UI_SDK_VERSION}`,
      `@ui-sdk/vue@${UI_SDK_VERSION}`,
    ]);
    expect(PINS.items['cron-field']!.dependencies).toEqual({
      react: ['cron-parser@5.10.0'],
      vue: ['cron-parser@5.10.0'],
    });
    expect(PINS.items['data-table']!.dependencies.react).toEqual(['@tanstack/react-table@9.0.0']);
    expect(PINS.items['data-table']!.dependencies.vue).toEqual(['@tanstack/vue-table@9.0.0']);
    expect(PINS.items['run-log']!.dependencies.react).toEqual(['@tanstack/react-virtual@3.15.3']);
    expect(PINS.items['run-log']!.dependencies.vue).toEqual(['@tanstack/vue-virtual@3.14.3']);
  });
});

describe('validateManifest — valid input', () => {
  it('accepts a well-formed item manifest', () => {
    const res = validateManifest(baseManifest());
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it('accepts optional registryDependencies to another item of the same binding', () => {
    const m = clone(baseManifest());
    m.records.react.registryDependencies = ['@sched/run-status'];
    m.records.vue.registryDependencies = ['@sched-vue/run-status'];
    const res = validateManifest(m);
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it('accepts a registry:block item manifest', () => {
    const m = clone(baseManifest());
    m.type = 'registry:block';
    const res = validateManifest(m);
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
  });
});

describe('validateManifest — required fields', () => {
  const cases: Array<[string, (m: any) => void]> = [
    ['name missing', (m) => delete m.name],
    ['name not kebab-case', (m) => (m.name = 'CronField')],
    ['name with underscore', (m) => (m.name = 'cron_field')],
    ['name empty', (m) => (m.name = '')],
    ['type missing', (m) => delete m.type],
    ['type invalid', (m) => (m.type = 'registry:atom')],
    ['title missing', (m) => delete m.title],
    ['title empty', (m) => (m.title = '')],
    ['description missing', (m) => delete m.description],
    ['description empty', (m) => (m.description = '  ')],
    ['docs missing', (m) => delete m.docs],
    ['docs not a url', (m) => (m.docs = 'not-a-url')],
    ['version missing', (m) => delete m.version],
    ['version not semver', (m) => (m.version = 'v1')],
    ['records missing', (m) => delete m.records],
    ['react record missing', (m) => delete m.records.react],
    ['vue record missing', (m) => delete m.records.vue],
    ['react dependencies missing', (m) => delete m.records.react.dependencies],
    ['react peerDependencies missing', (m) => delete m.records.react.peerDependencies],
    ['react registryDependencies missing', (m) => delete m.records.react.registryDependencies],
    ['react files missing', (m) => delete m.records.react.files],
    ['files[] target missing', (m) => delete m.records.react.files[0].target],
    ['files[] path missing', (m) => delete m.records.react.files[0].path],
    ['react file target not .tsx', (m) => (m.records.react.files[0].target = 'components/ui/cron-field.vue')],
    ['vue file target not .vue', (m) => (m.records.vue.files[0].target = 'components/ui/cron-field.tsx')],
    ['react file target names another item', (m) => (m.records.react.files[0].target = 'components/ui/other.tsx')],
    ['file path traversal', (m) => (m.records.react.files[0].path = '../../../package.json')],
    ['file path wrong folder', (m) => (m.records.react.files[0].path = 'cron-field.tsx')],
    ['unknown item name (not in PINS.items)', (m) => (m.name = 'mystery-widget')],
    ['docs not pointing at the item page', (m) => (m.docs = 'https://schedjs.github.io/schedjs/docs/ui/other')],
    ['file type disagrees with item.type', (m) => (m.records.react.files[0].type = 'registry:block')],
  ];

  for (const [label, mutate] of cases) {
    it(`rejects: ${label}`, () => {
      const m = baseManifest();
      mutate(m);
      const res = validateManifest(m);
      expect(res.ok).toBe(false);
      expect(res.errors.length).toBeGreaterThan(0);
    });
  }
});

describe('validateManifest — pins (requirements:166 п.8)', () => {
  it('rejects a floating version range in dependencies', () => {
    const m = baseManifest();
    m.records.react.dependencies = m.records.react.dependencies.map((d) =>
      d.startsWith('cron-parser@') ? 'cron-parser@^5.10.0' : d,
    );
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/exact pin/i);
  });

  it('rejects @ui-sdk/core in dependencies (peer only)', () => {
    const m = baseManifest();
    m.records.react.dependencies.push(`@ui-sdk/core@${UI_SDK_VERSION}`);
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/peerDependencies/);
  });

  it('rejects wrong @ui-sdk/core pin in peerDependencies', () => {
    const m = baseManifest();
    m.records.react.peerDependencies = ['@ui-sdk/core@0.1.0-beta.24', `@ui-sdk/react@${UI_SDK_VERSION}`];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
  });

  it('requires the binding peer (@ui-sdk/react for react, @ui-sdk/vue for vue)', () => {
    const m = baseManifest();
    m.records.vue.peerDependencies = [`@ui-sdk/core@${UI_SDK_VERSION}`, `@ui-sdk/react@${UI_SDK_VERSION}`];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/@ui-sdk\/vue/);
  });

  it('rejects the sister binding package in peers', () => {
    const m = baseManifest();
    m.records.react.peerDependencies.push(`@ui-sdk/vue@${UI_SDK_VERSION}`);
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
  });

  it('rejects duplicate pins', () => {
    const m = baseManifest();
    m.records.react.dependencies.push('lucide-react@1.94.0');
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/duplicate package/);
  });

  it('rejects an extra dependency outside the normative pin list', () => {
    const m = baseManifest();
    m.records.react.dependencies.push('left-pad@1.3.0');
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/normative pin list/);
  });

  it('rejects an extra peer outside the normative peer list', () => {
    const m = baseManifest();
    m.records.react.peerDependencies.push('left-pad@1.3.0');
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
  });

  it('requires the binding icon pin (lucide-react / @lucide/vue)', () => {
    const m = baseManifest();
    m.records.react.dependencies = [`@schedjs/ui-headless@${UI_HEADLESS_VERSION}`, 'cron-parser@5.10.0'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/lucide-react/);
  });

  it('requires the @schedjs/ui-headless pin in dependencies', () => {
    const m = baseManifest();
    m.records.react.dependencies = ['lucide-react@1.94.0', 'cron-parser@5.10.0'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/@schedjs\/ui-headless/);
  });

  it('requires item-specific normative pins (cron-field → cron-parser)', () => {
    const m = baseManifest();
    m.records.react.dependencies = ['lucide-react@1.94.0', `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`];
    m.records.vue.dependencies = ['@lucide/vue@1.94.0', `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/cron-parser/);
  });
});

describe('validateManifest — registryDependencies and sister-binding ban', () => {
  it('rejects a react record depending on the vue sibling (@sched-vue/<name>)', () => {
    const m = baseManifest();
    m.records.react.registryDependencies = ['@sched-vue/cron-field'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/sister|@sched-vue/i);
  });

  it('rejects a vue record depending on the react sibling (@sched/<name>)', () => {
    const m = baseManifest();
    m.records.vue.registryDependencies = ['@sched/cron-field'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
  });

  it('rejects a react record referencing the vue record URL', () => {
    const m = baseManifest();
    m.records.react.registryDependencies = ['https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
  });

  it('rejects a self-referencing registryDependency', () => {
    const m = baseManifest();
    m.records.react.registryDependencies = ['@sched/cron-field'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/self-reference/);
  });

  it('rejects a self-referencing registryDependency via URL', () => {
    const m = baseManifest();
    m.records.vue.registryDependencies = ['https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/self-reference/);
  });

  it('rejects a dangling registryDependency to an unknown item (react)', () => {
    const m = baseManifest();
    m.records.react.registryDependencies = ['@sched/no-such-item'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/unknown item/i);
  });

  it('rejects a dangling registryDependency to an unknown item (vue)', () => {
    const m = baseManifest();
    m.records.vue.registryDependencies = ['@sched-vue/no-such-item'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/unknown item/i);
  });

  it('rejects an npm pin smuggled into registryDependencies', () => {
    const m = baseManifest();
    m.records.react.registryDependencies = ['cron-parser@5.10.0'];
    const res = validateManifest(m);
    expect(res.ok).toBe(false);
  });
});

describe('validateManifest — version gate', () => {
  it('rejects a manifest whose version differs from the expected package version', () => {
    const m = baseManifest();
    m.version = '0.9.0';
    const res = validateManifest(m, { expectedVersion: REGISTRY_VERSION });
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/version/);
  });

  it('accepts matching versions', () => {
    const res = validateManifest(baseManifest(), { expectedVersion: REGISTRY_VERSION });
    expect(res.ok).toBe(true);
  });

  it('applies the version gate by default (no options)', () => {
    const m = baseManifest();
    m.version = '0.9.0';
    expect(validateManifest(m).ok).toBe(false);
  });
});

describe('provenance header', () => {
  it('accepts own-work MIT header in tsx and vue', () => {
    const tsx = `/**\n * Provenance: origin=own-work, license=MIT\n */\nexport const A = 1;\n`;
    const vue = `<!--\n  Provenance: origin=own-work, license=MIT\n-->\n<template><div /></template>\n`;
    expect(validateProvenance(tsx, 'react').ok).toBe(true);
    expect(validateProvenance(vue, 'vue').ok).toBe(true);
  });

  it('accepts graffa provenance with commit + license', () => {
    const tsx = `/**\n * Provenance: origin=graffa@bfb1834c5, license=MIT, Copyright (c) 2023 shadcn\n */\nexport const A = 1;\n`;
    expect(validateProvenance(tsx, 'react').ok).toBe(true);
  });

  it('rejects a source file without a provenance header', () => {
    expect(validateProvenance('export const A = 1;\n', 'react').ok).toBe(false);
    expect(validateProvenance('<template><div /></template>\n', 'vue').ok).toBe(false);
  });

  it('rejects a header without license', () => {
    const tsx = `/**\n * Provenance: origin=own-work\n */\nexport const A = 1;\n`;
    expect(validateProvenance(tsx, 'react').ok).toBe(false);
  });

  it('rejects a non-MIT license', () => {
    const tsx = `/**\n * Provenance: origin=own-work, license=ISC\n */\nexport const A = 1;\n`;
    expect(validateProvenance(tsx, 'react').ok).toBe(false);
  });
});

describe('validateItemDir', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function writeItem(manifest: unknown, opts: { provenance?: boolean; graffa?: boolean; provenanceFile?: boolean } = {}): string {
    const root = mkdtempSync(join(tmpdir(), 'sched-registry-'));
    dirs.push(root);
    const dir = join(root, 'cron-field');
    mkdirSync(join(dir, 'react'), { recursive: true });
    mkdirSync(join(dir, 'vue'), { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    const origin = opts.graffa ? 'origin=graffa@bfb1834c5, license=MIT, Copyright (c) 2023 shadcn' : 'origin=own-work, license=MIT';
    const header = opts.provenance === false ? '' : `/**\n * Provenance: ${origin}\n */\n`;
    writeFileSync(join(dir, 'react', 'cron-field.tsx'), `${header}export const A = 1;\n`);
    writeFileSync(
      join(dir, 'vue', 'cron-field.vue'),
      `${opts.provenance === false ? '' : `<!--\n  Provenance: ${origin}\n-->\n`}<template><div /></template>\n`,
    );
    if (opts.provenanceFile) writeFileSync(join(dir, 'PROVENANCE.md'), '# Provenance\n\nMIT, shadcn/keyframery commit bfb1834c5.\n');
    return dir;
  }

  it('accepts a valid item directory', () => {
    const dir = writeItem(baseManifest());
    const res = validateItemDir(dir);
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it('fails when a declared source file is missing', () => {
    const dir = writeItem(baseManifest());
    rmSync(join(dir, 'vue', 'cron-field.vue'));
    const res = validateItemDir(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/missing/i);
  });

  it('applies the default version gate', () => {
    const m = clone(baseManifest());
    m.version = '0.9.0';
    const dir = writeItem(m);
    const res = validateItemDir(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/version/);
  });

  it('fails when a source file has no provenance header', () => {
    const dir = writeItem(baseManifest(), { provenance: false });
    const res = validateItemDir(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/provenance/i);
  });

  it('requires PROVENANCE.md next to a graffa port item', () => {
    const dir = writeItem(baseManifest(), { graffa: true });
    const res = validateItemDir(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toMatch(/PROVENANCE\.md/);
  });

  it('accepts a graffa port item that carries PROVENANCE.md', () => {
    const dir = writeItem(baseManifest(), { graffa: true, provenanceFile: true });
    const res = validateItemDir(dir);
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
  });
});
