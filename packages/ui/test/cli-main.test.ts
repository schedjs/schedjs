import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isCliMain } from '../src/serve.js';

describe('sched-ui bin entry detection', () => {
  it('is true for the module path itself and false for undefined', () => {
    const meta = import.meta.url;
    expect(isCliMain(undefined, meta)).toBe(false);
    expect(isCliMain(fileURLToPath(meta), meta)).toBe(true);
  });

  it('is true when argv[1] is a symlink to the module (POSIX npm .bin)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sched-ui-bin-'));
    try {
      const real = join(dir, 'serve.js');
      const link = join(dir, 'sched-ui');
      writeFileSync(real, '// stub\n');
      try {
        symlinkSync(real, link, 'file');
      } catch {
        return; // Windows without symlink privilege — covered by the realpath unit above
      }
      expect(isCliMain(link, pathToFileURL(real).href)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
