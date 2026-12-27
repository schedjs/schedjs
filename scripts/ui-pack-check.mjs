#!/usr/bin/env node
// Pack-check for @schedjs/ui (1.0.0+) before publishing (task:5627): packs the
// tarball and verifies bin/files/exports + that dist/serve.js and the bundled
// admin app are inside, with no lit dependency and no workspace: ranges.
//
//   node scripts/ui-pack-check.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Pure checks over a packed manifest + tarball entry list (package/ prefix stripped). */
export function checkUiPack(manifest, files) {
  const problems = [];
  if (manifest?.name !== '@schedjs/ui') problems.push(`name: expected @schedjs/ui, got ${manifest?.name}`);
  // wave 1.0.0+ — the pack must carry the current @schedjs/ui semver, never the old 0.x line
  const version = /^(\d+)\.(\d+)\.(\d+)/.exec(String(manifest?.version ?? ''));
  if (!version || Number(version[1]) < 1) problems.push(`version: expected @schedjs/ui >= 1.0.0, got ${manifest?.version}`);
  if (manifest?.bin?.['sched-ui'] !== 'dist/serve.js') {
    problems.push(`bin: expected sched-ui -> dist/serve.js, got ${JSON.stringify(manifest?.bin)}`);
  }
  if (!Array.isArray(manifest?.files) || !manifest.files.includes('dist')) {
    problems.push(`files: expected to include "dist", got ${JSON.stringify(manifest?.files)}`);
  }
  if (!manifest?.exports || !Object.prototype.hasOwnProperty.call(manifest.exports, './package.json')) {
    problems.push('exports: expected ./package.json export');
  }
  const depGroups = ['dependencies', 'peerDependencies', 'optionalDependencies'];
  for (const field of depGroups) {
    for (const [dep, range] of Object.entries(manifest?.[field] ?? {})) {
      if (typeof range === 'string' && range.includes('workspace:')) problems.push(`${field}.${dep}: workspace: range`);
    }
  }
  for (const field of depGroups) {
    if (Object.prototype.hasOwnProperty.call(manifest?.[field] ?? {}, 'lit')) {
      problems.push(`${field}.lit: Lit was removed in 1.0.0`);
    }
  }
  const has = (name) => Array.isArray(files) && files.includes(name);
  if (!has('dist/serve.js')) problems.push('tarball: missing dist/serve.js');
  if (!has('dist/admin/index.html')) problems.push('tarball: missing dist/admin/index.html');
  if (!files?.some((f) => /^dist\/admin\/assets\/.+\.js$/.test(f))) problems.push('tarball: missing dist/admin/assets/*.js');
  if (!files?.some((f) => /^dist\/admin\/assets\/.+\.css$/.test(f))) problems.push('tarball: missing dist/admin/assets/*.css');
  return { ok: problems.length === 0, problems };
}

function readTarEntryText(gzBuffer, entryName) {
  const buf = gunzipSync(gzBuffer);
  const NUL = String.fromCharCode(0);
  const strip = (s) => {
    const i = s.indexOf(NUL);
    return i < 0 ? s : s.slice(0, i);
  };
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = strip(header.subarray(0, 100).toString('utf8')).replace(/^\.\//, '');
    const size = Number.parseInt(strip(header.subarray(124, 136).toString('utf8')).trim(), 8) || 0;
    if (name === entryName) return buf.subarray(off + 512, off + 512 + size).toString('utf8');
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return undefined;
}

function listTarEntries(gzBuffer) {
  const buf = gunzipSync(gzBuffer);
  const NUL = String.fromCharCode(0);
  const strip = (s) => {
    const i = s.indexOf(NUL);
    return i < 0 ? s : s.slice(0, i);
  };
  const names = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = strip(header.subarray(0, 100).toString('utf8'));
    const size = Number.parseInt(strip(header.subarray(124, 136).toString('utf8')).trim(), 8) || 0;
    names.push(name.replace(/^\.\//, ''));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

function main() {
  const uiDir = join(repoRoot, 'packages/ui');
  const manifest = JSON.parse(readFileSync(join(uiDir, 'package.json'), 'utf8'));
  const work = mkdtempSync(join(tmpdir(), 'sched-ui-pack-'));
  const tgz = join(work, 'sched-ui.tgz');
  try {
    const yarn = process.platform === 'win32' ? 'yarn.cmd' : 'yarn';
    execFileSync(yarn, ['pack', '--out', tgz], {
      cwd: uiDir,
      encoding: 'utf8',
      ...(process.platform === 'win32' ? { shell: true } : {}),
    });
    const gz = readFileSync(tgz);
    const entries = listTarEntries(gz).map((n) => n.replace(/^package\//, ''));
    const packedRaw = readTarEntryText(gz, 'package/package.json');
    const packedManifest = packedRaw ? JSON.parse(packedRaw) : manifest;
    const verdict = checkUiPack(packedManifest, entries);
    if (!verdict.ok) {
      console.error('ui-pack-check FAILED:');
      for (const p of verdict.problems) console.error(`  ${p}`);
      return 1;
    }
    console.log(`ui-pack-check OK: @schedjs/ui@${manifest.version} — ${entries.length} files (bin sched-ui, dist/admin bundled, no lit)`);
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const invokedAsMain =
  process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === pathToFileURL(fileURLToPath(import.meta.url)).href;
if (invokedAsMain) process.exitCode = main();
