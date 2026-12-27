import { describe, expect, it } from 'vitest';
import { checkUiPack } from './ui-pack-check.mjs';

const GOOD_MANIFEST = {
  name: '@schedjs/ui',
  version: '1.0.0',
  bin: { 'sched-ui': 'dist/serve.js' },
  files: ['dist'],
  exports: { './package.json': './package.json' },
};

const GOOD_FILES = [
  'package.json',
  'dist/serve.js',
  'dist/index.html',
  'dist/admin/index.html',
  'dist/admin/assets/index-abc123.js',
  'dist/admin/assets/index-abc123.css',
];

describe('checkUiPack', () => {
  it('accepts @schedjs/ui 1.0.0 with bin, dist files and no lit dependency', () => {
    expect(checkUiPack(GOOD_MANIFEST, GOOD_FILES)).toEqual({ ok: true, problems: [] });
  });

  it('rejects wrong version, missing bin, missing admin bundle, lit dependency and workspace protocol', () => {
    const bad = {
      ...GOOD_MANIFEST,
      version: '0.5.3',
      bin: {},
      files: [],
      dependencies: { lit: '^3.3.3', '@schedjs/core': 'workspace:*' },
    };
    const problems = checkUiPack(bad, ['package.json']).problems;
    expect(problems.some((p) => /version/.test(p))).toBe(true);
    expect(problems.some((p) => /bin/.test(p))).toBe(true);
    expect(problems.some((p) => /lit/.test(p))).toBe(true);
    expect(problems.some((p) => /workspace:/.test(p))).toBe(true);
    expect(problems.some((p) => /dist\/admin/.test(p))).toBe(true);
  });
});
