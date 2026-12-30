#!/usr/bin/env node
/**
 * sched-ui serve — standalone admin UI.
 *
 * Serves the React admin app (apps/admin dist) and proxies /api/* to a sched
 * admin api (daemon `--admin-port` or an embedded createAdminApi). Same-origin
 * via the proxy: no CORS setup, the Bearer token never leaves the
 * browser->sched-ui hop.
 *
 *   sched-ui serve --proxy http://127.0.0.1:8080 --port 8081
 */
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ServeOptions {
  /** Listen port. Default: 8081. */
  port?: number;
  /** Listen host. Default: 127.0.0.1. */
  host?: string;
  /** Upstream sched admin api origin (scheme://host:port). Default: http://127.0.0.1:8080. */
  proxy?: string;
  /** Directory with the built admin app (index.html + assets/). */
  adminDir?: string;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  '.woff2': 'font/woff2',
};

function defaultAdminDir(): string {
  const env = process.env.SCHED_UI_ADMIN_DIST;
  if (env && env.trim().length > 0) return env;
  const published = fileURLToPath(new URL('./admin/', import.meta.url));
  if (existsSync(published)) return published;
  return fileURLToPath(new URL('../../../apps/admin/dist/', import.meta.url));
}

function sendText(res: ServerResponse, status: number, body: string, head: boolean): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(head ? undefined : body);
}

function buildHandler(
  opts: Required<Omit<ServeOptions, 'port' | 'host' | 'adminDir'>> & { adminDir: string },
) {
  const adminRoot = resolve(opts.adminDir);
  let proxyValid = true;
  try {
    const parsedProxy = new URL(opts.proxy);
    proxyValid = parsedProxy.protocol === 'http:' || parsedProxy.protocol === 'https:';
  } catch {
    proxyValid = false;
  }
  return (req: IncomingMessage, res: ServerResponse): void => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (path === '/api' || path.startsWith('/api/')) {
      if (!proxyValid) {
        sendText(res, 502, 'sched-ui: invalid proxy origin', req.method === 'HEAD');
        return;
      }
      // proxy to the upstream admin api (path + query verbatim)
      let upstream: URL;
      try {
        upstream = new URL(path + url.search, opts.proxy);
      } catch {
        sendText(res, 502, 'sched-ui: invalid proxy origin', req.method === 'HEAD');
        return;
      }
      // Keep the browser-visible Host: the admin api derives its CSRF
      // expected origin from Host, and cookie mutations arrive with
      // Origin=http://<ui-host> (same-origin through this proxy). Rewriting
      // Host to the upstream port made every cookie POST 403 csrf.
      const headers: Record<string, string | string[] | undefined> = { ...req.headers };
      // Never forward the Referer — it may carry the UI origin/query.
      delete headers.referer;
      const preq = request(
        upstream,
        {
          method: req.method ?? 'GET',
          headers,
        },
        (pres) => {
          // `/api/*` is live control-plane data — force revalidation so the browser
          // never shows a cached snapshot of a running task.
          const responseHeaders: Record<string, string | string[] | undefined> = { ...pres.headers };
          for (const hop of ['connection', 'keep-alive', 'transfer-encoding', 'upgrade']) delete responseHeaders[hop];
          res.writeHead(pres.statusCode ?? 502, {
            ...responseHeaders,
            'cache-control': 'no-cache',
            'referrer-policy': 'no-referrer',
          });
          pres.pipe(res);
        },
      );
      preq.on('error', () => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        sendText(res, 502, 'sched-ui: proxy error', req.method === 'HEAD');
      });
      req.pipe(preq);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, 'method not allowed', false);
      return;
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      sendText(res, 400, 'bad request', req.method === 'HEAD');
      return;
    }
    const relPath = decoded === '/' ? '/index.html' : decoded;
    const filePath = normalize(resolve(adminRoot, '.' + relPath));
    const rel = relative(adminRoot, filePath);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      sendText(res, 404, 'not found', req.method === 'HEAD');
      return;
    }
    if (existsSync(filePath) && statSync(filePath).isFile()) {
      // requirements:168 п.4 — the whole app bundle is no-store (a rebuilt UI
      // must never be served stale, even when an asset filename is reused).
      res.writeHead(200, {
        'content-type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      createReadStream(filePath).pipe(res);
      return;
    }
    if (relPath === '/index.html') {
      sendText(res, 503, 'admin UI not built — run: yarn workspace @schedjs/admin-ui build', req.method === 'HEAD');
      return;
    }
    // SPA fallback (decision:125): known History API route prefixes
    // (/runs, /access/users, …) get index.html with 200 so deep links and
    // refresh work; anything else (missing assets, unknown paths) answers 404.
    const isSpaRoute = /^\/(overview|runs|schedules|tasks|sources|webhooks|outbound|tokens|access)(\/|$)/.test(relPath);
    if (isSpaRoute) {
      const indexPath = normalize(resolve(adminRoot, './index.html'));
      if (existsSync(indexPath) && statSync(indexPath).isFile()) {
        res.writeHead(200, {
          'content-type': MIME['.html']!,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        createReadStream(indexPath).pipe(res);
        return;
      }
      sendText(res, 503, 'admin UI not built — run: yarn workspace @schedjs/admin-ui build', req.method === 'HEAD');
      return;
    }
    sendText(res, 404, 'not found', req.method === 'HEAD');
  };
}

export function createServe(opts: ServeOptions = {}) {
  const proxy = opts.proxy ?? process.env.SCHED_UI_PROXY ?? 'http://127.0.0.1:8080';
  const adminDir = opts.adminDir ?? defaultAdminDir();
  const handler = buildHandler({ proxy, adminDir });
  const server = createServer(handler);
  return {
    server,
    listen: () =>
      new Promise<number>((resolveListen, reject) => {
        server.once('error', reject);
        server.listen(opts.port ?? 8081, opts.host ?? '127.0.0.1', () => {
          const addr = server.address();
          resolveListen(typeof addr === 'object' && addr ? addr.port : opts.port ?? 8081);
        });
      }),
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

function main(argv: string[]): void {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a !== undefined && a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 2) {
        args.set(a.slice(2, eq), a.slice(eq + 1));
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args.set(key, next);
        i++;
      } else {
        args.set(key, 'true');
      }
    }
  }
  if (args.has('help')) {
    console.log(`sched-ui serve — standalone admin UI for sched

Usage:
  sched-ui serve [--port 8081] [--host 127.0.0.1] [--proxy http://127.0.0.1:8080]

  --proxy   upstream sched admin api origin (daemon --admin-port, or an
            embedded createAdminApi). Default: http://127.0.0.1:8080 (env SCHED_UI_PROXY)
  --port    listen port. Default: 8081
  --host    listen host. Default: 127.0.0.1
`);
    return;
  }
  const proxy = args.get('proxy') ?? process.env.SCHED_UI_PROXY ?? 'http://127.0.0.1:8080';
  const rawPort = Number(args.get('port') ?? 8081);
  const port = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 8081;
  const host = args.get('host') ?? '127.0.0.1';
  const serve = createServe({ port, host, proxy });
  void serve.listen().then((actual) => {
    console.log(`sched-ui admin on http://${host}:${actual} (api → ${proxy})`);
  });
}

/**
 * True when this module is the executed entry point. Compares REAL paths:
 * npm's POSIX `.bin` symlink keeps the link path in `process.argv[1]` while
 * `import.meta.url` is the real path — a naive URL comparison skipped main()
 * and `sched-ui --help` exited 0 with no output (same fix as schedd).
 */
export function isCliMain(argv1: string | undefined, metaUrl: string): boolean {
  if (argv1 === undefined) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

const invokedAsMain = isCliMain(process.argv[1], import.meta.url);
if (invokedAsMain) main(process.argv.slice(2));
