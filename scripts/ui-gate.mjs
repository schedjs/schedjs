#!/usr/bin/env node
// UI wave gate (task:5625). Parametrized over docs/public/ui/r/registry.json, so
// wave 2 items are covered without touching this script.
//
//   node scripts/ui-gate.mjs                 full gate (artifacts, axe, contrast, perf, docs-sync)
//   node scripts/ui-gate.mjs --update        regenerate screenshots + manifest.json
//   node scripts/ui-gate.mjs --only=axios…   comma list: artifacts,docs-sync,browser,install
//   node scripts/ui-gate.mjs --base=<ref>    git base for the docs-sync gate
//
// Browser gates need a local Chrome (chrome-launcher finds it) and axe-core.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REACT_SHOT_WIDTH,
  WAVE_SHOT_THEMES,
  WAVE_SHOT_WIDTHS,
  buildManifest,
  checkDocsSync,
  expectedArtifacts,
  median,
  parseRegistryItems,
  reactShotPath,
  shotPath,
  verifyManifest,
} from './ui-gate-lib.mjs';
import { buildHarness } from './ui-gate/build.mjs';
import { withChrome, newPage } from './ui-gate/cdp.mjs';
import { startStaticServer } from './ui-gate/server.mjs';
import { axeViolations, contrastViolations } from './ui-gate/checks.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const only = option('only')?.split(',').map((s) => s.trim()).filter(Boolean);
const enabled = (name) => !only || only.includes(name);
const update = flag('update');

const manifestPath = join(repoRoot, 'docs/public/ui/manifest.json');
const registryPath = join(repoRoot, 'docs/public/ui/r/registry.json');

const failures = [];
const notes = [];
const fail = (message) => {
  failures.push(message);
  console.error(`FAIL ${message}`);
};
const note = (message) => {
  notes.push(message);
  console.log(message);
};
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

function sha256File(rel) {
  const abs = join(repoRoot, rel);
  if (!existsSync(abs)) return null;
  return sha256(readFileSync(abs));
}

function readItems() {
  if (!existsSync(registryPath)) {
    fail(`missing ${registryPath} — run: yarn ui:bundle`);
    return [];
  }
  return parseRegistryItems(JSON.parse(readFileSync(registryPath, 'utf8')));
}

function artifactsGate(items) {
  if (update) return; // written by the browser step
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
  const errors = verifyManifest(manifest, items, sha256File);
  if (errors.length > 0) errors.slice(0, 10).forEach((e) => fail(`artifacts: ${e}`));
  if (errors.length > 10) fail(`artifacts: … ${errors.length - 10} more`);
  if (errors.length === 0) note(`artifacts: ${manifest.count} files match manifest.json sha256`);
}

function docsSyncGate() {
  const base = option('base') ?? process.env.UI_GATE_BASE;
  let changed = [];
  try {
    if (base) {
      changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { cwd: repoRoot, encoding: 'utf8' })
        .split(/\r?\n/)
        .filter(Boolean);
    }
  } catch {
    changed = [];
  }
  try {
    const worktree = execFileSync('git', ['diff', '--name-only', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' })
      .split(/\r?\n/)
      .filter(Boolean);
    changed = [...new Set([...changed, ...worktree])];
  } catch {
    /* not a git repo */
  }
  const result = checkDocsSync(changed);
  if (!result.ok) fail(`docs-sync: ${result.reason}`);
  else note(`docs-sync: ${result.reason}`);
}

async function browserGate(items) {
  const harness = await buildHarness();
  const outDir = harness.outDir;
  console.log(`browser: harness built at ${outDir}`);
  const written = [];
  const perfResults = {};
  const server = await startStaticServer({ root: outDir });
  const pageUrl = (pageName, queryString) => `${server.url}/${pageName}?${queryString}`;
  try {
    await withChrome(async (cdp) => {
      // --- axe + contrast (both bindings, both themes, 768 wide) ---
      for (const binding of ['react', 'vue']) {
        for (const item of items) {
          for (const theme of WAVE_SHOT_THEMES) {
            const page = await newPage(cdp);
            await page.setViewport(768, 900);
            await page.goto(pageUrl(harness[`${binding}Page`], `item=${encodeURIComponent(item)}&theme=${theme}`));
            const axe = await axeViolations(page);
            if (axe.length > 0) {
              for (const violation of axe) {
                fail(
                  `axe ${binding}/${item}/${theme}: ${violation.id} (${violation.count}x, ${violation.impact}) ${violation.help} — ${JSON.stringify(violation.nodes[0]?.target)}`,
                );
              }
            }
            const contrast = await contrastViolations(page);
            if (contrast.violations.length > 0) {
              for (const violation of contrast.violations.slice(0, 8)) {
                fail(
                  `contrast ${binding}/${item}/${theme}: ${violation.target} "${violation.text}" ${violation.ratio} < ${violation.required} (${violation.color} on ${violation.backgrounds.join(' over ')})`,
                );
              }
            }
            note(`browser ${binding}/${item}/${theme}: axe ${axe.length} violations, contrast ${contrast.checked} text samples, ${contrast.violations.length} violations`);
            await page.close();
          }
        }
      }

      // --- screenshots (write only with --update) ---
      if (update) {
        const entries = [];
        for (const artifact of expectedArtifacts(items)) {
          const page = await newPage(cdp);
          await page.setViewport(artifact.width, 900);
          const pageName = artifact.binding === 'react' ? harness.reactPage : harness.vuePage;
          await page.goto(pageUrl(pageName, `item=${encodeURIComponent(artifact.item)}&theme=${artifact.theme}`));
          const png = await page.screenshot();
          const abs = join(repoRoot, artifact.file);
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, png);
          entries.push({ ...artifact, sha256: sha256(png) });
          written.push(artifact.file);
          await page.close();
        }
        const manifest = buildManifest(entries);
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
        note(`screenshots: wrote ${written.length} PNG + docs/public/ui/manifest.json`);
      } else {
        note('screenshots: skipped (use --update to regenerate; artifact hashes checked by the artifacts gate)');
      }

      // --- perf: run-log 10k lines, median of 5 samples in headless Chrome ---
      for (const binding of ['react', 'vue']) {
        const page = await newPage(cdp);
        await page.setViewport(1440, 900);
        const pageName = binding === 'react' ? harness.reactPage : harness.vuePage;
        await page.goto(pageUrl(pageName, 'item=run-log&theme=light&mode=perf'));
        const samples = await page.eval('window.__gatePerf');
        const mid = median(samples);
        perfResults[binding] = mid;
        if (!(mid <= 200)) fail(`perf run-log 10k ${binding}: median ${mid?.toFixed?.(1)}ms > 200ms (${JSON.stringify(samples)})`);
        else note(`perf run-log 10k ${binding}: median ${mid.toFixed(1)}ms ≤ 200ms (samples ${samples.map((n) => n.toFixed(1)).join(', ')})`);
        await page.close();
      }
    });
  } finally {
    await server.close();
    try {
      rmSync(outDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  return { perfResults, written };
}

async function installGate() {
  const { runInstallSmoke } = await import('./ui-gate/install-smoke.mjs');
  const result = await runInstallSmoke({ repoRoot, items: readItems(), note });
  for (const error of result.errors) fail(`install-smoke: ${error}`);
  if (result.errors.length === 0) note('install-smoke: ok');
}

const items = readItems();
if (items.length === 0) fail('no registry items');

if (enabled('artifacts')) artifactsGate(items);
if (enabled('docs-sync')) docsSyncGate();
if (enabled('browser')) await browserGate(items);
if (enabled('install')) await installGate();

if (failures.length > 0) {
  console.error(`\nui-gate: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nui-gate: ok');
