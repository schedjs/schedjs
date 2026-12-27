import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8');

describe('docs 11.ui.md — four consumption modes, no Lit', () => {
  const page = read('docs/content/docs/11.ui.md');

  it('has no Lit / <sched-*> custom-element mentions', () => {
    expect(page).not.toMatch(/\bLit\b/i);
    expect(page).not.toMatch(/<sched-/);
    expect(page).not.toMatch(/sched-runs|sched-tasks|sched-schedules|sched-queue|sched-webhooks|sched-tokens|sched-task-run|sched-status/);
    expect(page).not.toMatch(/defineSchedElements/);
  });

  it('documents the 4 modes: standalone, embedded at path, registry components, custom UI', () => {
    expect(page).toContain('sched-ui serve --proxy');
    expect(page).toMatch(/## 1\. Standalone/);
    expect(page).toMatch(/## 2\. Embedded at a path/);
    expect(page).toMatch(/## 3\./);
    expect(page).toContain('/ui');
    expect(page).toMatch(/## 4\. Custom UI/);
    expect(page).toContain('createAdminApi');
    expect(page).toMatch(/\?api=/);
    expect(page).toMatch(/\?token=/);
    expect(page).toMatch(/\?refresh=/);
  });
});

describe('docs 04.webhooks.md — no removed custom-element tags', () => {
  it('does not reference <sched-webhooks> / <sched-tokens>', () => {
    const page = read('docs/content/docs/04.webhooks.md');
    expect(page).not.toMatch(/<sched-webhooks>|<sched-tokens>/);
  });
});

describe('packages/ui README — no Lit / custom-element leftovers', () => {
  it('does not mention Lit or <sched-*> tags', () => {
    const page = read('packages/ui/README.md');
    expect(page).not.toMatch(/Lit/i);
    expect(page).not.toMatch(/<sched-/);
  });
});
