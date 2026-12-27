// Build the React admin app (apps/admin, composed from registry items) into
// packages/ui/dist/admin so @schedjs/ui ships the prebuilt static bundle next
// to dist/serve.js. Relative asset URLs (base './') keep dist/ hostable at any
// mount path.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const adminRoot = fileURLToPath(new URL('../../../apps/admin/', import.meta.url));
const outDir = fileURLToPath(new URL('../dist/admin/', import.meta.url));

await build({
  root: adminRoot,
  configFile: join(adminRoot, 'vite.config.ts'),
  logLevel: 'error',
  build: { outDir, emptyOutDir: true },
});

const indexPath = join(outDir, 'index.html');
if (!existsSync(indexPath)) {
  throw new Error(`admin bundle missing: ${indexPath}`);
}
const html = readFileSync(indexPath, 'utf8');
if (!/\.\/assets\/[^"]+\.js/.test(html)) {
  throw new Error('admin bundle stale/incomplete: dist/admin/index.html has no relative ./assets/*.js entry');
}
if (/(?:src|href)="\/assets\//.test(html)) {
  throw new Error('admin bundle embeds absolute /assets/ URLs — relative base "./" required for embedded mode');
}
if (!html.includes('name="referrer" content="no-referrer"')) {
  throw new Error('admin bundle index.html lost the no-referrer meta tag');
}
