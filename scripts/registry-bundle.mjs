#!/usr/bin/env node
// Registry bundle CLI (task:5618): deterministic generation of shadcn records,
// Vue demo copies and Docus item pages. Logic lives in packages/registry/src/bundle.ts.
// Requires a built package (yarn workspace @schedjs/ui-registry build; the yarn scripts do it).
//
//   node scripts/registry-bundle.mjs          write artifacts
//   node scripts/registry-bundle.mjs --check  CI gate: fail if generated output drifts
// The CLI runs the built package; refuse to run against a stale dist (src newer than dist).
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, '..', 'packages', 'registry', 'src');
const distEntry = join(here, '..', 'packages', 'registry', 'dist', 'index.js');
if (existsSync(srcDir) && existsSync(distEntry)) {
  const distMtime = statSync(distEntry).mtimeMs;
  const newest = readdirSync(srcDir)
    .map((f) => statSync(join(srcDir, f)).mtimeMs)
    .reduce((a, b) => Math.max(a, b), 0);
  if (newest > distMtime) {
    console.error('registry-bundle: packages/registry/dist is stale (src newer) — run: yarn workspace @schedjs/ui-registry build');
    process.exit(1);
  }
}

let bundleRegistry;
try {
  ({ bundleRegistry } = await import('../packages/registry/dist/index.js'));
} catch (error) {
  console.error(
    'registry-bundle: cannot load packages/registry/dist — run: yarn workspace @schedjs/ui-registry build',
  );
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const check = process.argv.slice(2).includes('--check');

let result;
try {
  result = bundleRegistry({ check });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

if (check) {
  if (!result.ok) {
    console.error('registry-bundle: generated files are out of date (run node scripts/registry-bundle.mjs):');
    for (const rel of result.changed) console.error('  ' + rel);
    process.exit(1);
  }
  console.log('registry-bundle: up to date');
} else if (result.written.length === 0) {
  console.log('registry-bundle: nothing to write');
} else {
  console.log('registry-bundle: wrote ' + result.written.length + ' file(s)');
  for (const rel of result.written) console.log('  ' + rel);
}
