import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as access from '../src/access/index.js';

/**
 * task:5850 / decision:124 — access is an explicit module boundary inside
 * admin-api: src/access/ (barrel = the only entry) and no imports of admin-api
 * routes/plugins, so a future extraction to its own package stays mechanical.
 */
describe('access module boundary (decision:124, task:5850)', () => {
  it('barrel exposes the shared access contract', () => {
    expect(typeof access.createAuthService).toBe('function');
    expect(typeof access.auditDetail).toBe('function');
    expect(typeof access.hashPassword).toBe('function');
    expect(typeof access.sha256Hex).toBe('function');
    expect(typeof access.mintApiKey).toBe('function');
    expect(typeof access.parseApiKeySpec).toBe('function');
    expect(typeof access.createTrustedProxyVerifier).toBe('function');
    expect(typeof access.ApiKeySpecError).toBe('function');
    expect(typeof access.MIN_PASSWORD_LENGTH).toBe('number');
    expect(typeof access.ROLE_KEY_DEFAULT_TTL_MS).toBe('number');
  });

  const specifiers = (src: string): string[] => {
    // strip block and line comments so prose/mentions do not count as imports
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    return [...code.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
  };

  it('src/access/*.ts imports only node:*, @schedjs/core, its own files and ../errors.js', () => {
    const dir = fileURLToPath(new URL('../src/access/', import.meta.url));
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(5); // 4 domain files + barrel
    const allowed = (spec: string): boolean =>
      spec.startsWith('node:') ||
      spec === '@schedjs/core' ||
      (spec.startsWith('@schedjs/core/') && !spec.includes('..')) ||
      /^\.\/[a-z0-9-]+\.js$/.test(spec) ||
      spec === '../errors.js';
    const violations: string[] = [];
    for (const f of files) {
      for (const spec of specifiers(readFileSync(join(dir, f), 'utf8'))) {
        if (!allowed(spec)) violations.push(`${f}: ${spec}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('the rest of admin-api imports access only through the barrel', () => {
    const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
    const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts'));
    const violations: string[] = [];
    for (const f of files) {
      for (const spec of specifiers(readFileSync(join(srcDir, f), 'utf8'))) {
        if (spec.startsWith('./access/') && spec !== './access/index.js') violations.push(`${f}: ${spec}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
