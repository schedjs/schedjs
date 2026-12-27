import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildManifest,
  checkDocsSync,
  compositeOver,
  compositeStack,
  contrastRatio,
  evaluateContrast,
  expectedArtifacts,
  median,
  parseColor,
  parseRegistryItems,
  reactShotPath,
  requiredContrast,
  shotPath,
  verifyManifest,
} from './ui-gate-lib.mjs';

describe('artifact paths (wave 1 canonical)', () => {
  it('builds 35 deterministic artifacts: 5 items x (6 Vue frames + 1 React frame)', () => {
    const items = ['run-log', 'cron-field', 'data-table', 'run-status', 'upcoming-runs'];
    const artifacts = expectedArtifacts(items);
    expect(artifacts).toHaveLength(35);
    expect(shotPath('cron-field', 'dark', 375)).toBe('docs/public/ui/cron-field-dark-375.png');
    expect(reactShotPath('cron-field')).toBe('docs/public/ui/cron-field-react.png');
    const files = artifacts.map((a) => a.file);
    expect(new Set(files).size).toBe(35);
    expect(files).toContain('docs/public/ui/data-table-light-1440.png');
    expect(files).toContain('docs/public/ui/run-log-react.png');
    // sorted by item
    expect(artifacts[0].item).toBe('cron-field');
  });

  it('parses registry items sorted and ignores malformed entries', () => {
    expect(parseRegistryItems({ items: [{ name: 'b' }, { name: 'a' }, { nope: 1 }, { name: '' }] })).toEqual(['a', 'b']);
    expect(parseRegistryItems(null)).toEqual([]);
  });
});

describe('contrast math', () => {
  it('parses rgb / rgba / slash-alpha / transparent', () => {
    expect(parseColor('rgb(255, 255, 255)')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('rgba(0, 0, 0, 0.5)')).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(parseColor('rgb(10 20 30 / 50%)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseColor('not-a-color')).toBe(null);
  });

  it('composites translucent layers source-over, bottom to top', () => {
    const half = { r: 0, g: 0, b: 0, a: 0.5 };
    const white = { r: 255, g: 255, b: 255, a: 1 };
    const over = compositeOver(half, white);
    expect(Math.round(over.r)).toBe(128);
    expect(over.a).toBe(1);
    expect(compositeStack([white, half]).r).toBeCloseTo(127.5, 1);
  });

  it('computes WCAG ratios for known pairs', () => {
    const white = parseColor('rgb(255,255,255)');
    expect(contrastRatio({ r: 0, g: 0, b: 0, a: 1 }, white)).toBeCloseTo(21, 1);
    // grey #767676 on white is ~4.54 (AA boundary classic)
    expect(contrastRatio({ r: 0x76, g: 0x76, b: 0x76, a: 1 }, white)).toBeGreaterThan(4.5);
    // translucent black text over white composites first
    expect(contrastRatio({ r: 0, g: 0, b: 0, a: 0.5 }, white)).toBeGreaterThan(3);
    expect(contrastRatio({ r: 0, g: 0, b: 0, a: 0.5 }, white)).toBeLessThan(6);
  });

  it('requires 4.5 for normal text and 3.0 for large/bold-large text', () => {
    expect(requiredContrast({ fontSize: 14 })).toBe(4.5);
    expect(requiredContrast({ fontSize: 18.66, bold: true })).toBe(3);
    expect(requiredContrast({ fontSize: 18.66, bold: false })).toBe(4.5);
    expect(requiredContrast({ fontSize: 24 })).toBe(3);
  });

  it('evaluates a text sample over a translucent background stack', () => {
    const pass = evaluateContrast({
      color: { r: 0, g: 0, b: 0, a: 1 },
      backgroundLayers: [{ r: 255, g: 255, b: 255, a: 1 }],
      fontSize: 14,
    });
    expect(pass).toMatchObject({ required: 4.5, pass: true });
    expect(pass.ratio).toBeCloseTo(21, 1);
    const fail = evaluateContrast({
      color: { r: 0xbb, g: 0xbb, b: 0xbb, a: 1 },
      backgroundLayers: [{ r: 255, g: 255, b: 255, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 }],
      fontSize: 14,
    });
    expect(fail.pass).toBe(false);
  });
});

describe('manifest build/verify (35 files)', () => {
  const items = ['a', 'b', 'c', 'd', 'e'];
  const hash = (text) => createHash('sha256').update(text).digest('hex');

  it('builds a sorted manifest with count', () => {
    const entries = expectedArtifacts(items).map((entry) => ({ ...entry, sha256: hash(entry.file) }));
    const manifest = buildManifest(entries);
    expect(manifest.count).toBe(35);
    expect(manifest.files).toHaveLength(35);
    const sorted = manifest.files.map((f) => f.file);
    expect(sorted).toEqual([...sorted].sort());
    expect(manifest.files[0]).toMatchObject({ item: expect.any(String), sha256: expect.any(String) });
  });

  it('verifyManifest passes when every artifact exists with the recorded sha256', () => {
    const entries = expectedArtifacts(items).map((entry) => ({ ...entry, sha256: hash(entry.file) }));
    const manifest = buildManifest(entries);
    const errors = verifyManifest(manifest, items, (file) => {
      const entry = entries.find((e) => e.file === file);
      return entry ? hash(entry.file) : null;
    });
    expect(errors).toEqual([]);
  });

  it('verifyManifest reports missing files, tampered hashes, wrong count and missing manifest', () => {
    const entries = expectedArtifacts(items).map((entry) => ({ ...entry, sha256: hash(entry.file) }));
    const manifest = buildManifest(entries);
    const first = manifest.files[0].file;
    const errors = verifyManifest(manifest, items, (file) => {
      if (file === first) return null;
      if (file === manifest.files[1].file) return 'deadbeef';
      return hash(file);
    });
    expect(errors).toContain(`artifact missing: ${first}`);
    expect(errors).toContain(`sha256 mismatch: ${manifest.files[1].file}`);
    const empty = verifyManifest({ count: 0, files: [] }, items, () => hash('x'));
    expect(empty.some((e) => e.includes('count 0 != 35'))).toBe(true);
    expect(verifyManifest(null, items, () => null)).toEqual(['manifest.json: missing or malformed (files[] expected)']);
  });
});

describe('docs-sync gate', () => {
  it('passes when registry is untouched or docs changed alongside', () => {
    expect(checkDocsSync(['README.md', 'packages/core/src/x.ts'])).toMatchObject({ ok: true });
    expect(checkDocsSync(['packages/registry/items/cron-field/vue/cron-field.vue', 'docs/content/docs/ui/cron-field.md'])).toMatchObject({ ok: true });
  });

  it('fails when packages/registry/** changed with no docs/** diff', () => {
    const result = checkDocsSync(['packages/registry/src/bundle.ts', 'README.md']);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('packages/registry/src/bundle.ts');
    expect(checkDocsSync(['scripts/registry-bundle.mjs']).ok).toBe(false);
  });
});

describe('median', () => {
  it('returns the median of odd/even sample lists and ignores junk', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([10, NaN, undefined, 20])).toBe(15);
    expect(Number.isNaN(median([]))).toBe(true);
  });
});
