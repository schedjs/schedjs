import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServe } from '../src/serve.js';

function makeAdminDist(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sched-admin-dist-'));
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(
    join(dir, 'index.html'),
    '<!doctype html><html><head><meta name="referrer" content="no-referrer"></head><body><div id="root"></div><script type="module" src="./assets/app.js"></script></body></html>',
  );
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log("admin");');
  writeFileSync(join(dir, 'assets', 'app.css'), 'body{}');
  return dir;
}

describe('sched-ui serve', () => {
  const servers: Array<{ close(): Promise<void> }> = [];
  const dirs: string[] = [];
  afterEach(async () => {
    for (const s of servers.splice(0)) await s.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  async function startDaemonStub(onRequest?: (req: { url: string | undefined; headers: Record<string, unknown> }) => void) {
    const stub = createServer((req, res) => {
      onRequest?.({ url: req.url, headers: req.headers });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', () => r()));
    const port = (stub.address() as AddressInfo).port;
    servers.push({ close: () => new Promise<void>((r) => stub.close(() => r())) });
    return `http://127.0.0.1:${port}`;
  }

  async function startServe(proxy: string, extra: Parameters<typeof createServe>[0] = {}) {
    const adminDir = extra.adminDir ?? makeAdminDist();
    if (!extra.adminDir) dirs.push(adminDir);
    const s = createServe({ port: 0, proxy, adminDir, ...extra });
    servers.push(s);
    const port = await s.listen();
    return `http://127.0.0.1:${port}`;
  }

  it('serves the standalone admin index at / with Cache-Control: no-store and no-referrer', async () => {
    const base = await startServe(await startDaemonStub());
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await res.text()).toContain('./assets/app.js');
  });

  it('serves admin assets with Cache-Control: no-store', async () => {
    const base = await startServe(await startDaemonStub());
    const js = await fetch(`${base}/assets/app.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect(js.headers.get('cache-control')).toBe('no-store');
    expect(await js.text()).toContain('admin');
    const css = await fetch(`${base}/assets/app.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
  });

  it('proxies /api/* to the upstream daemon (path + auth pass through, referer stripped, no-cache)', async () => {
    const seen: Array<{ url: string | undefined; headers: Record<string, unknown> }> = [];
    const base = await startServe(
      await startDaemonStub((r) => seen.push(r)),
      {},
    );
    const res = await fetch(`${base}/api/health?x=1`, {
      headers: { authorization: 'Bearer dev-key', referer: `${base}/?token=secret-token` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; path: string };
    expect(body.ok).toBe(true);
    expect(body.path).toBe('/api/health?x=1');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(seen[0]!.headers.authorization).toBe('Bearer dev-key');
    expect(seen[0]!.headers.referer).toBeUndefined();
    // CSRF: the upstream must see the browser-visible Host, not its own port
    expect(seen[0]!.headers.host).toBe(new URL(base).host);
  });

  it('never logs the query string (token in ?token= stays out of logs)', async () => {
    const logged: string[] = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    console.log = (...a: unknown[]) => logged.push(a.map(String).join(' '));
    console.warn = (...a: unknown[]) => logged.push(a.map(String).join(' '));
    console.error = (...a: unknown[]) => logged.push(a.map(String).join(' '));
    try {
      const base = await startServe(await startDaemonStub());
      await (await fetch(`${base}/?token=super-secret-token`)).text();
      await (await fetch(`${base}/api/health?token=super-secret-token`)).text();
    } finally {
      Object.assign(console, orig);
    }
    expect(logged.join('\n')).not.toContain('super-secret-token');
  });

  it('rejects path traversal outside admin dist', async () => {
    const base = await startServe(await startDaemonStub());
    const res = await fetch(`${base}/..%2f..%2fpackage.json`);
    expect([403, 404]).toContain(res.status);
  });

  it('SCHED_UI_ADMIN_DIST overrides the default admin dist directory', async () => {
    const dir = makeAdminDist();
    dirs.push(dir);
    const prev = process.env.SCHED_UI_ADMIN_DIST;
    process.env.SCHED_UI_ADMIN_DIST = dir;
    try {
      const s = createServe({ port: 0, proxy: await startDaemonStub() });
      servers.push(s);
      const base = `http://127.0.0.1:${await s.listen()}`;
      const res = await fetch(`${base}/`);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('./assets/app.js');
    } finally {
      if (prev === undefined) delete process.env.SCHED_UI_ADMIN_DIST;
      else process.env.SCHED_UI_ADMIN_DIST = prev;
    }
  });

  it('SPA fallback: History API deep links get index.html 200, missing assets still 404', async () => {
    const base = await startServe(await startDaemonStub());
    for (const path of [
      '/runs',
      '/schedules',
      '/outbound/subscriptions',
      '/outbound/deliveries/dlv_1',
      '/outbound/events',
      '/access/users',
      '/access/keys',
      '/access/users/john.doe',
    ]) {
      const res = await fetch(base + path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.text()).toContain('./assets/app.js');
    }
    const asset = await fetch(base + '/assets/missing.js');
    expect(asset.status).toBe(404);
    const unknown = await fetch(base + '/nope');
    expect(unknown.status).toBe(404);
    const head = await fetch(base + '/access/audit', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('HEAD requests get headers without a body (curl -I semantics)', async () => {
    const base = await startServe(await startDaemonStub());
    const index = await fetch(`${base}/`, { method: 'HEAD' });
    expect(index.status).toBe(200);
    expect(index.headers.get('cache-control')).toBe('no-store');
    expect(await index.text()).toBe('');
    const api = await fetch(`${base}/api/health`, { method: 'HEAD' });
    expect(api.status).toBe(200);
    expect(api.headers.get('cache-control')).toBe('no-cache');
  });

  it('405 for non-GET static methods, 502 for an invalid proxy origin, 503 when admin dist is missing', async () => {
    const base = await startServe(await startDaemonStub());
    const post = await fetch(`${base}/index.html`, { method: 'POST' });
    expect(post.status).toBe(405);

    const badProxy = createServe({ port: 0, proxy: 'not-a-url', adminDir: makeAdminDist() });
    servers.push(badProxy);
    const badBase = `http://127.0.0.1:${await badProxy.listen()}`;
    const res = await fetch(`${badBase}/api/health`);
    expect(res.status).toBe(502);

    const empty = mkdtempSync(join(tmpdir(), 'sched-admin-empty-'));
    dirs.push(empty);
    const missing = createServe({ port: 0, proxy: 'http://127.0.0.1:1', adminDir: empty });
    servers.push(missing);
    const missingBase = `http://127.0.0.1:${await missing.listen()}`;
    expect((await fetch(`${missingBase}/`)).status).toBe(503);
  });
});
