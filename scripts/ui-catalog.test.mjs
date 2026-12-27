import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildUiCatalog } from '../docs/app/utils/ui-catalog.ts';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('buildUiCatalog', () => {
  it('builds install commands and item page links for every catalog item', () => {
    const fixture = {
      name: 'sched',
      items: [
        { name: 'cron-field', type: 'registry:component', title: 'Cron field', description: 'Cron input', version: '1.0.0' },
        { name: 'run-status', type: 'registry:component', title: 'Run status', description: 'Status badge', version: '1.0.0' },
      ],
    };
    const items = buildUiCatalog(fixture);
    expect(items.map((i) => i.name)).toEqual(['cron-field', 'run-status']);
    expect(items[0]).toMatchObject({
      title: 'Cron field',
      description: 'Cron input',
      version: '1.0.0',
      reactRecordUrl: 'https://schedjs.github.io/schedjs/ui/r/cron-field.json',
      vueRecordUrl: 'https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json',
      installReact: 'npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/cron-field.json',
      installVue: 'npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/cron-field.json',
      docsPath: '/docs/ui/cron-field',
    });
  });

  it('covers every item in the generated registry.json without manual sync', () => {
    const catalogPath = join(repoRoot, 'docs', 'public', 'ui', 'r', 'registry.json');
    expect(existsSync(catalogPath)).toBe(true);
    const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
    const items = buildUiCatalog(catalog);
    expect(items.map((i) => i.name)).toEqual((catalog.items ?? []).map((i) => i.name));
  });

  it('catalog page renders /ui from registry.json via buildUiCatalog', () => {
    const page = readFileSync(join(repoRoot, 'docs', 'app', 'pages', 'ui.vue'), 'utf8');
    expect(page).toContain('buildUiCatalog');
    expect(page).toContain('public/ui/r/registry.json');
    expect(page).toContain('installReact');
    expect(page).toContain('installVue');
    expect(page).toContain('docsPath');
  });

  it('documents the shadcn <-> Nuxt UI token bridge recipe (layer.css first + @theme inline)', () => {
    const recipe = readFileSync(join(repoRoot, 'docs', 'content', 'docs', 'ui-tokens.md'), 'utf8');
    expect(recipe).toMatch(/description:\s*"/);
    expect(recipe).toContain('@import "@ui-sdk/core/layer.css"');
    expect(recipe).toContain('@theme inline');
    expect(recipe).toContain('--color-primary');
    expect(recipe).toContain('--color-muted-foreground');
    const css = readFileSync(join(repoRoot, 'docs', 'app', 'assets', 'css', 'main.css'), 'utf8');
    const layerImport = css.indexOf('@import "@ui-sdk/core/layer.css"');
    const themeInline = css.indexOf('@theme inline');
    expect(layerImport).toBeGreaterThanOrEqual(0);
    expect(themeInline).toBeGreaterThan(layerImport);
  });
});
