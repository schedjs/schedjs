// Builds the gate harness pages (React + Vue entries, Tailwind tokens) into a
// temp directory with Vite. Used by scripts/ui-gate.mjs; also reusable by
// wave 2 (new items are picked up from packages/registry/items automatically).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

export async function buildHarness(outDir = mkdtempSync(join(tmpdir(), 'sched-ui-gate-'))) {
  await build({
    root: here,
    base: './',
    logLevel: 'error',
    configFile: false,
    plugins: [vue(), tailwindcss()],
    esbuild: { jsx: 'automatic' },
    resolve: {
      alias: { '@gate-items': resolve(repoRoot, 'packages/registry/items') },
    },
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: {
          react: join(here, 'harness-react.html'),
          vue: join(here, 'harness-vue.html'),
        },
      },
    },
  });
  return { outDir, reactPage: 'harness-react.html', vuePage: 'harness-vue.html' };
}
