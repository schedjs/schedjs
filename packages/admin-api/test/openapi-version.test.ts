import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Docs gate (update-docs-on-change, §OpenAPI spec): the spec is part of the
 * public surface, so its `info.version` must track the package version — a
 * version bump that forgets the spec leaves the contract page stale.
 */
const SPEC = JSON.parse(
  readFileSync(fileURLToPath(new URL('../openapi.json', import.meta.url)), 'utf8'),
) as { info: { version: string } };
const PKG = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as { version: string };

describe('openapi.json — info.version parity', () => {
  it('info.version equals the @schedjs/admin-api package version', () => {
    expect(SPEC.info.version).toBe(PKG.version);
  });
});
