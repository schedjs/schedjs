#!/usr/bin/env node
// Standalone admin UI gate (task:5626): serves the built React admin app via
// `sched-ui serve --proxy` against a mock daemon, checks headers/CLI/token
// hygiene, runs axe on the main screens, writes screenshots + manifest, and
// verifies the embedded-at-a-path scenario (?api/?token/?refresh under /sched/).
//
//   node scripts/admin-gate.mjs                 checks + verify manifest
//   node scripts/admin-gate.mjs --update        also (re)write screenshots + manifest
//
// Requires builds: yarn workspace @schedjs/admin-ui build && yarn workspace @schedjs/ui build
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withChrome, newPage } from './ui-gate/cdp.mjs';
import { axeViolations, contrastViolations } from './ui-gate/checks.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const adminDist = join(repoRoot, 'apps/admin/dist');
const serveEntry = join(repoRoot, 'packages/ui/dist/serve.js');
const shotsDir = join(repoRoot, 'docs/public/ui/admin');
const manifestPath = join(shotsDir, 'manifest.json');
const update = process.argv.includes('--update');

const failures = [];
const fail = (message) => {
  failures.push(message);
  console.error(`FAIL ${message}`);
};
const note = (message) => console.log(message);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const TASKS = ['nightly-backup', 'cache-warmup', 'billing-report', 'metrics-export'];
const STATUSES = ['failed', 'running', 'succeeded', 'queued', 'cancelled'];
const FIXTURE_RUNS = Array.from({ length: 30 }, (_, i) => {
  const n = i + 1;
  const status = n === 1 ? 'failed' : STATUSES[n % STATUSES.length];
  const started = new Date(Date.UTC(2026, 0, 2, 3, 0, 0) - n * 60_000).toISOString();
  return {
    id: `r${n}`,
    taskName: TASKS[n % TASKS.length],
    runner: n % 2 === 0 ? 'http' : 'docker',
    status,
    startedAt: started,
    finishedAt: status === 'running' || status === 'queued' ? null : new Date(Date.parse(started) + 4200).toISOString(),
    attempt: n === 1 ? 2 : 1,
    retryOf: n === 1 ? 'r0' : null,
    progress: status === 'running' ? 40 : null,
  };
});
FIXTURE_RUNS[0].taskName = 'nightly-backup';
FIXTURE_RUNS[1].taskName = 'cache-warmup';

const LOGS = new Map(
  FIXTURE_RUNS.map((run) => [
    run.id,
    Array.from({ length: 30 }, (_, i) => `${run.startedAt} line ${i + 1}: ${run.taskName} worker output`).join('\n') + '\n',
  ]),
);

const SCHEDULES = [
  { id: 's1', taskName: 'nightly-backup', schedule: { kind: 'cron', cron: '0 2 * * *' }, tz: 'UTC', lastRunStatus: 'failed', paused: false, disabled: false },
  { id: 's2', taskName: 'billing-report', schedule: { kind: 'cron', cron: '0 9 * * 1' }, tz: 'Europe/Berlin', lastRunStatus: 'succeeded', paused: false, disabled: false },
  { id: 's3', taskName: 'cache-warmup', schedule: { kind: 'interval', ms: 900000 }, tz: 'UTC', lastRunStatus: null, paused: true, disabled: false },
];

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function startMockDaemon() {
  const state = { paused: false, pausedAt: null };
  const seen = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    seen.push({ method: req.method, path: url.pathname, referer: req.headers.referer, authorization: req.headers.authorization });
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, version: '9.9.9' });
    if (url.pathname === '/api/queue' && req.method === 'GET') {
      return json(res, 200, { paused: state.paused, pausedAt: state.pausedAt, startPaused: false });
    }
    if (url.pathname === '/api/queue/pause') {
      state.paused = true;
      state.pausedAt = '2026-01-02T03:10:00.000Z';
      return json(res, 200, { ok: true, paused: true, pausedAt: state.pausedAt });
    }
    if (url.pathname === '/api/queue/resume') {
      state.paused = false;
      state.pausedAt = null;
      return json(res, 200, { ok: true, paused: false, pausedAt: null });
    }
    if (url.pathname === '/api/runs' && req.method === 'GET') {
      let rows = [...FIXTURE_RUNS];
      const status = url.searchParams.get('status');
      const task = url.searchParams.get('task');
      if (status) rows = rows.filter((r) => r.status === status);
      if (task) rows = rows.filter((r) => r.taskName === task);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 50);
      return json(res, 200, { runs: rows.slice(offset, offset + limit) });
    }
    const runMatch = url.pathname.match(/^\/api\/runs\/([^/]+)$/);
    if (runMatch) {
      const id = decodeURIComponent(runMatch[1]);
      const run = FIXTURE_RUNS.find((r) => r.id === id);
      if (!run) return json(res, 404, { error: `run ${id} not found` });
      const log = LOGS.get(id) ?? '';
      const from = url.searchParams.get('logFromOffset');
      if (from !== null) {
        const offset = Number(from) || 0;
        return json(res, 200, { ...run, log: null, logChunk: log.slice(offset), logTotalLength: log.length });
      }
      return json(res, 200, { ...run, log });
    }
    if (url.pathname === '/api/schedules') return json(res, 200, { schedules: SCHEDULES });
    if (url.pathname === '/api/tasks') {
      return json(res, 200, {
        tasks: [
          { name: 'nightly-backup', runner: 'http', origin: 'tasks.json' },
          { name: 'cache-warmup', runner: 'docker', origin: 'tasks.json' },
          { name: 'billing-report', runner: 'http', origin: 'tasks.json' },
          { name: 'metrics-export', runner: 'http', origin: 'tasks.json' },
          { name: 'catalog:nightly-audit', runner: 'http', origin: 'source:catalog', meta: { orphaned: false, pinned: false } },
          { name: 'catalog:weekly-digest', runner: 'http', origin: 'source:catalog', meta: { orphaned: true, pinned: true } },
        ],
      });
    }
    if (url.pathname === '/api/sources' && req.method === 'GET') {
      return json(res, 200, {
        sources: [
          { id: 'catalog', type: 'http', state: 'ok', lastError: null, policyDrift: false, data: { url: 'https://catalog.example/manifest.json', ceiling: { degradedAfter: 3 } } },
          { id: 'packs', type: 'internal', state: 'degraded', lastError: 'timeout after 30s', policyDrift: false, data: {} },
        ],
      });
    }
    const sourceTasksMatch = url.pathname.match(/^\/api\/sources\/([^/]+)\/tasks$/);
    if (sourceTasksMatch) {
      return json(res, 200, {
        tasks: [
          { name: 'catalog:nightly-audit', orphaned: false, drifted: true, pinned: false, owner: 'operator' },
          { name: 'catalog:weekly-digest', orphaned: true, drifted: false, pinned: true, owner: 'manifest' },
        ],
      });
    }
    const sourceTokensMatch = url.pathname.match(/^\/api\/sources\/([^/]+)\/tokens$/);
    if (sourceTokensMatch && req.method === 'GET') {
      return json(res, 200, { tokens: [{ id: 'tok-1', label: 'ci', createdAt: '2026-01-02T00:00:00.000Z', revokedAt: null }] });
    }
    if (url.pathname === '/api/secrets') return json(res, 200, { secrets: [{ name: 'catalog-token' }, { name: 'deploy-key' }] });
    if (url.pathname === '/api/policy') {
      return json(res, 200, { global: { runners: { http: ['https://*.example/*'], docker: ['registry.example/*'] }, secrets: { pattern: '^[a-z0-9-]+$' } }, drift: false });
    }
    return json(res, 404, { error: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', () => r()));
  const { port } = s.address();
  await new Promise((r) => s.close(() => r()));
  return port;
}

async function waitHttp(url, timeoutMs = 15000) {
  const started = Date.now();
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.status < 400) return res;
    } catch {
      /* not up yet */
    }
    if (Date.now() - started > timeoutMs) throw new Error(`not reachable: ${url}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function startCliServe(proxyUrl, port) {
  const child = spawn(process.execPath, [serveEntry, '--proxy', proxyUrl, '--port', String(port), '--host', '127.0.0.1'], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => {
    output += d.toString();
  });
  child.stderr.on('data', (d) => {
    output += d.toString();
  });
  await waitHttp(`http://127.0.0.1:${port}/`);
  return {
    url: `http://127.0.0.1:${port}`,
    output: () => output,
    stop: () =>
      new Promise((r) => {
        child.once('exit', () => r());
        child.kill();
      }),
  };
}

async function apiChecks(base) {
  const root = await fetch(`${base}/?token=SHOULD_NOT_BE_LOGGED`);
  if (root.headers.get('cache-control') !== 'no-store') fail(`index cache-control=${root.headers.get('cache-control')}`);
  if (root.headers.get('referrer-policy') !== 'no-referrer') fail(`index referrer-policy=${root.headers.get('referrer-policy')}`);
  const html = await root.text();
  const jsRef = [...html.matchAll(/src="([^"]+\.js)"/g)].map((m) => m[1])[0];
  if (!jsRef) fail('index has no script asset');
  else {
    const assetUrl = new URL(jsRef, `${base}/`).toString();
    const js = await fetch(assetUrl, { method: 'HEAD' });
    const js2 = await fetch(assetUrl);
    if (js.status !== 200) fail(`HEAD asset status ${js.status}`);
    if (js.headers.get('cache-control') !== 'no-store') fail(`asset cache-control=${js.headers.get('cache-control')}`);
    if (!(js2.headers.get('content-type') ?? '').includes('javascript')) fail('asset content-type is not javascript');
  }
  const api = await fetch(`${base}/api/health?token=SHOULD_NOT_BE_LOGGED`, { method: 'HEAD' });
  if (api.status !== 200) fail(`proxy HEAD /api/health status ${api.status}`);
  if (api.headers.get('cache-control') !== 'no-cache') fail(`proxy cache-control=${api.headers.get('cache-control')}`);
  note(`serve headers: index no-store + no-referrer, asset no-store, /api/* no-cache`);
}

function innerWidthHeight(page) {
  return page.eval(`({ width: window.innerWidth, height: Math.max(1, Math.ceil(document.documentElement.scrollHeight)) })`);
}

const SCENARIOS = [
  { name: 'runs', theme: 'light', setup: async () => {} },
  { name: 'runs', theme: 'dark', setup: async (page) => page.eval(`document.documentElement.classList.add('dark')`) },
  {
    name: 'run-log',
    theme: 'light',
    setup: async (page) => {
      await page.eval(`document.querySelector('button[aria-label="Expand row r1"]').click()`);
      await waitText(page, 'line 30: nightly-backup');
    },
  },
  {
    name: 'queue-paused',
    theme: 'light',
    setup: async (page) => {
      await page.eval(`document.querySelector('button[aria-label="Pause queue"]').click()`);
      await waitText(page, 'queue: paused');
    },
  },
  {
    // /schedules/:id — rule edit + cron preview (the cron field lives on the detail screen)
    name: 'cron-preview',
    theme: 'light',
    path: '/schedules/s1',
    waitFor: `document.body.innerText.includes('Cron expression')`,
    setup: async () => {},
  },
  {
    // Configure → Sources: list carries state/degraded/lastError/policy-drift + origin badges
    name: 'sources',
    theme: 'light',
    path: '/sources',
    waitFor: `document.body.innerText.includes('catalog') && document.body.innerText.includes('degraded')`,
    setup: async () => {},
  },
];

async function waitText(page, needle, timeoutMs = 8000) {
  const started = Date.now();
  for (;;) {
    const ok = await page.eval(`document.body.innerText.includes(${JSON.stringify(needle)})`);
    if (ok) return;
    if (Date.now() - started > timeoutMs) {
      const body = await page.eval(`document.body.innerText`);
      throw new Error(`text not found: ${needle}
--- body ---
${String(body).slice(0, 1200)}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function browserGate(base) {
  const written = [];
  const entries = [];
  await withChrome(async (cdp) => {
    for (const scenario of SCENARIOS) {
      const page = await newPage(cdp);
      await page.setViewport(1440, 900);
      await page.goto(`${base}${scenario.path ?? '/'}?api=/api&refresh=0`, {
        waitFor:
          scenario.waitFor ??
          `document.querySelector('[data-slot="table"] tbody tr') && document.body.innerText.includes('nightly-backup')`,
      });
      await scenario.setup(page);
      await new Promise((r) => setTimeout(r, 150));
      const axe = await axeViolations(page, '#root');
      for (const v of axe) {
        fail(`axe ${scenario.name}/${scenario.theme}: ${v.id} (${v.count}x, ${v.impact}) ${v.help} — ${JSON.stringify(v.nodes[0]?.target)} ${v.nodes[0]?.html ?? ''}`);
      }
      const contrast = await contrastViolations(page, '#root');
      for (const violation of contrast.violations.slice(0, 8)) {
        fail(
          `contrast ${scenario.name}/${scenario.theme}: ${violation.target} "${violation.text}" ${violation.ratio} < ${violation.required} (${violation.color} on ${violation.backgrounds.join(' over ')})`,
        );
      }
      note(`browser ${scenario.name}/${scenario.theme}: axe ${axe.length} violations, contrast ${contrast.checked} samples / ${contrast.violations.length} violations`);
      if (update) {
        const png = await page.screenshot({ fullPage: true });
        const rel = `docs/public/ui/admin/${scenario.name}-${scenario.theme}.png`;
        const abs = join(repoRoot, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, png);
        written.push(rel);
        const dims = await innerWidthHeight(page);
        entries.push({ file: rel, screen: scenario.name, theme: scenario.theme, width: dims.width, height: Math.min(dims.height, 20000), sha256: sha256(png) });
      }
      await page.close();
    }
  });
  if (update) {
    mkdirSync(shotsDir, { recursive: true });
    const manifest = { count: entries.length, files: entries };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    note(`screenshots: wrote ${written.length} PNG + docs/public/ui/admin/manifest.json`);
  } else {
    verifyArtifacts();
  }
}

function verifyArtifacts() {
  if (!existsSync(manifestPath)) {
    fail('missing docs/public/ui/admin/manifest.json — run with --update');
    return;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!manifest.count || manifest.count !== manifest.files.length) fail('admin manifest count mismatch');
  for (const file of manifest.files) {
    const abs = join(repoRoot, file.file);
    if (!existsSync(abs)) {
      fail(`missing screenshot ${file.file}`);
      continue;
    }
    if (sha256(readFileSync(abs)) !== file.sha256) fail(`screenshot sha256 mismatch: ${file.file}`);
  }
  note(`artifacts: ${manifest.count} screenshots match manifest.json sha256`);
}

async function embeddedCheck(mock) {
  const port = await freePort();
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/sched/api/')) {
      const upstream = new URL(url.pathname.slice('/sched'.length) + url.search, mock.url);
      const headers = { ...req.headers, host: upstream.host };
      delete headers.referer;
      fetch(upstream, { method: req.method, headers: headers })
        .then(async (up) => {
          res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json' });
          res.end(await up.text());
        })
        .catch(() => {
          if (!res.headersSent) res.writeHead(502).end('proxy error');
          else res.destroy();
        });
      return;
    }
    if (!url.pathname.startsWith('/sched')) {
      res.writeHead(404).end('not found');
      return;
    }
    const rel = url.pathname.slice('/sched'.length) || '/';
    const file = normalize(join(adminDist, rel === '/' ? 'index.html' : rel));
    if (!file.startsWith(adminDist) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${port}`;
  const beforeSeen = mock.seen.length;
  try {
    await withChrome(async (cdp) => {
      const page = await newPage(cdp);
      await page.setViewport(1440, 900);
      await page.goto(`${base}/sched/?api=/sched/api&token=embed-secret&refresh=0`, {
        waitFor: `document.querySelector('[data-slot="table"] tbody tr') && document.body.innerText.includes('nightly-backup')`,
      });
      const href = await page.eval(`location.href`);
      if (String(href).includes('embed-secret')) fail('token stayed in location.href (not scrubbed from history)');
      const seen = mock.seen.slice(beforeSeen);
      const runsReq = seen.find((s) => s.path === '/api/runs');
      if (!runsReq) fail('embedded: app did not call /sched/api/runs');
      if (runsReq && runsReq.authorization !== 'Bearer embed-secret') fail('embedded: ?token= was not sent as Bearer');
      for (const s of seen) {
        if (String(s.referer ?? '').includes('embed-secret')) fail(`referer leaked token on ${s.path}`);
      }
      const countBefore = mock.seen.length;
      await new Promise((r) => setTimeout(r, 300));
      if (mock.seen.length !== countBefore) fail('embedded: ?refresh=0 did not disable polling');
      note('embedded /sched/: ?api + ?token (scrubbed, Bearer) + ?refresh=0 ok, no referer leak');
      await page.close();
    });
  } finally {
    await new Promise((r) => server.close(() => r()));
  }
}

async function main() {
  if (!existsSync(join(adminDist, 'index.html'))) {
    fail('apps/admin/dist missing — run: yarn workspace @schedjs/admin-ui build');
    return;
  }
  if (!existsSync(serveEntry)) {
    fail('packages/ui/dist/serve.js missing — run: yarn workspace @schedjs/ui build');
    return;
  }
  const mock = await startMockDaemon();
  const port = await freePort();
  const cli = await startCliServe(mock.url, port);
  try {
    await apiChecks(cli.url);
    await browserGate(cli.url);
    await embeddedCheck(mock);
    const out = cli.output();
    if (out.includes('SHOULD_NOT_BE_LOGGED')) fail('sched-ui serve logs the query string (token leak)');
    if (out.includes('embed-secret')) fail('sched-ui serve logged embedded token');
  } finally {
    await Promise.allSettled([cli.stop(), mock.close()]);
  }
}

try {
  await main();
} catch (err) {
  fail(`crashed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
}
if (failures.length > 0) {
  console.error(`\nadmin-gate: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nadmin-gate: ok');
