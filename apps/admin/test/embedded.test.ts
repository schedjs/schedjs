import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const distDir = join(appRoot, 'dist');

// Embedded mode: the built dist/ is hosted statically under an arbitrary path
// (here /sched/). Relative asset URLs + ?api/?token/?refresh must keep working.
// Requires `yarn workspace @schedjs/admin-ui build` (CI builds workspaces first).
describe('admin app embedded at a path', () => {
  it('builds with relative asset URLs and loads under /sched/', async () => {
    const indexPath = join(distDir, 'index.html');
    if (!existsSync(indexPath)) {
      throw new Error('apps/admin/dist missing — run: yarn workspace @schedjs/admin-ui build');
    }
    const html = readFileSync(indexPath, 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
    const assets = refs.filter((r) => r.includes('assets/'));
    expect(assets.length).toBeGreaterThan(0);
    for (const ref of assets) expect(ref.startsWith('./')).toBe(true);
    expect(html).toContain('name="referrer" content="no-referrer"');

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const prefix = '/sched';
      if (!url.pathname.startsWith(prefix)) {
        res.writeHead(404).end('not found');
        return;
      }
      const rel = url.pathname.slice(prefix.length) || '/';
      const file = normalize(join(distDir, rel === '/' ? 'index.html' : rel));
      if (!file.startsWith(distDir) || !existsSync(file)) {
        res.writeHead(404).end('not found');
        return;
      }
      const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
      res.writeHead(200, { 'content-type': type });
      res.end(readFileSync(file));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    try {
      const page = await fetch(`http://127.0.0.1:${port}/sched/?api=/sched/api&refresh=0`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('assets/');
      const asset = assets.find((r) => r.endsWith('.js'))!;
      const res = await fetch(`http://127.0.0.1:${port}/sched/${asset.replace(/^\.\//, '')}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('javascript');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
