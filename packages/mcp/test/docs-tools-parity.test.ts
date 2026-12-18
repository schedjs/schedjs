import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MUTATIONS, TOOL_DEFS } from '../src/tools.js';

/**
 * Docs gate (update-docs-on-change): every MCP tool is public surface, so the
 * Tools table in docs/content/docs/12.mcp.md must list every registered tool
 * and mark every mutation in the `--readonly` sentence. The package README
 * must state the real tool count. A new tool without a docs row fails here.
 */
const DOCS = readFileSync(
  fileURLToPath(new URL('../../../docs/content/docs/12.mcp.md', import.meta.url)),
  'utf8',
);
const README = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');

describe('MCP docs cover every tool', () => {
  it('every registered tool has a row in 12.mcp.md', () => {
    const missing = TOOL_DEFS.map((t) => t.name).filter((name) => !DOCS.includes(`\`${name}\``));
    expect(missing).toEqual([]);
  });

  it('every mutation is named in the --readonly sentence of 12.mcp.md', () => {
    const line = DOCS.split('\n').find((l) => l.startsWith('Mutations (`')) ?? '';
    const missing = [...MUTATIONS].filter((name) => !line.includes(`\`${name}\``));
    expect(missing).toEqual([]);
  });

  it('packages/mcp README states the current tool count', () => {
    expect(README).toContain(`${TOOL_DEFS.length} MCP tools`);
  });
});
