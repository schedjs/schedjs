import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) out.push(...sourceFiles(abs));
    else if (/\.(ts|tsx|js|jsx|css)$/.test(entry)) out.push(abs);
  }
  return out;
}

describe('gate: no second component set', () => {
  it('apps/*/src never imports @ui-sdk/* or @keyframery/* (only packages/registry/** and node_modules/@ui-sdk/** may)', () => {
    const appsDir = join(repoRoot, 'apps');
    const offenders: string[] = [];
    for (const app of readdirSync(appsDir)) {
      const srcDir = join(appsDir, app, 'src');
      let files: string[] = [];
      try {
        if (!statSync(srcDir).isDirectory()) continue;
        files = sourceFiles(srcDir);
      } catch {
        continue;
      }
      for (const file of files) {
        const text = readFileSync(file, 'utf8');
        const specs = [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '');
        if (
          /@ui-sdk|@keyframery/.test(text) ||
          specs.some((s) => s.startsWith('@ui-sdk') || s.startsWith('@keyframery'))
        ) {
          offenders.push(relative(repoRoot, file));
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('admin content uses one type scale: no text-xs inside views (16px body/meta/mono; 14px only in chips)', () => {
    const files = sourceFiles(join(repoRoot, 'apps/admin/src/views'));
    files.push(join(repoRoot, 'apps/admin/src/AdminApp.tsx'));
    const offenders = files.filter((f) => /text-xs/.test(readFileSync(f, 'utf8'))).map((f) => relative(repoRoot, f));
    expect(offenders).toEqual([]);
  });

  it('app composes registry items only (no local replacement components)', () => {
    const srcDir = join(repoRoot, 'apps/admin/src');
    const text = sourceFiles(srcDir)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    const tags: Record<string, string> = {
      'data-table': 'DataTable',
      'run-log': 'RunLog',
      'run-status': 'RunStatus',
      'upcoming-runs': 'UpcomingRuns',
      'cron-field': 'CronField',
      badge: 'Badge',
      button: 'Button',
      card: 'Card',
      field: 'Field',
      input: 'Input',
      'segmented-control': 'SegmentedControl',
      select: 'Select',
      separator: 'Separator',
      sidebar: 'Sidebar',
    };
    for (const [item, tag] of Object.entries(tags)) {
      expect(text, `missing registry item import ${item}`).toContain(`registry/items/${item}/react/${item}`);
      expect(text, `registry item ${item} is not rendered`).toContain(`<${tag}`);
    }
  });
});
