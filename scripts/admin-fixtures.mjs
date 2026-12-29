#!/usr/bin/env node
// Admin UI on fixtures — serve the built admin bundle with a mock /api so every
// table has demo rows (dev aid; the live daemon DB is usually almost empty).
//   node scripts/admin-fixtures.mjs [--port 8081] [--host 127.0.0.1]
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const port = Number(opt('port', '8081'));
const host = opt('host', '127.0.0.1');
const adminDir = join(repoRoot, 'packages/ui/dist/admin');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

const now = Date.now();
const at = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();

// --- fixtures (shapes mirror apps/admin/src/adapter.ts) ---
const tasks = [
  { name: 'nightly-backup', runner: 'http', origin: null, paused: false, disabled: false, meta: { pinned: true } },
  { name: 'billing-report', runner: 'docker', origin: null, paused: false, disabled: false, meta: null },
  { name: 'cache-warmup', runner: 'http', origin: null, paused: true, disabled: false, meta: null },
  { name: 'log-rotation', runner: 'process', origin: null, paused: false, disabled: true, meta: null },
  { name: 'metrics-export', runner: 'http', origin: 'source:ci-manifest', paused: false, disabled: false, meta: null },
  { name: 'legacy-cleanup', runner: 'http', origin: 'source:ops-manifest', paused: false, disabled: false, meta: { orphaned: true } },
];

const schedules = [
  { id: 's1', taskName: 'nightly-backup', schedule: { kind: 'cron', cron: '0 2 * * *' }, tz: 'UTC', paused: false, disabled: false, effectiveStatus: 'active', nextRunAt: at(-180), lastRunAt: at(60), lastRunStatus: 'succeeded' },
  { id: 's2', taskName: 'billing-report', schedule: { kind: 'cron', cron: '0 9 * * 1' }, tz: 'Europe/Moscow', paused: false, disabled: false, effectiveStatus: 'active', nextRunAt: at(-600), lastRunAt: at(24 * 60), lastRunStatus: 'failed' },
  { id: 's3', taskName: 'cache-warmup', schedule: { kind: 'interval', ms: 900000 }, tz: 'UTC', paused: true, disabled: false, effectiveStatus: 'paused', nextRunAt: null, lastRunAt: at(15), lastRunStatus: 'succeeded' },
  { id: 's4', taskName: 'log-rotation', schedule: { kind: 'cron', cron: '0 3 1 * *' }, tz: 'UTC', paused: false, disabled: true, effectiveStatus: 'disabled', nextRunAt: null, lastRunAt: at(3600), lastRunStatus: 'succeeded' },
  { id: 's5', taskName: 'metrics-export', schedule: { kind: 'interval', ms: 21600000 }, tz: 'UTC', paused: false, disabled: false, effectiveStatus: 'active', nextRunAt: at(-120), lastRunAt: at(240), lastRunStatus: 'running' },
  { id: 's6', taskName: 'nightly-backup', schedule: { kind: 'once', at: at(-1440) }, tz: 'UTC', paused: false, disabled: false, effectiveStatus: 'active', nextRunAt: null, lastRunAt: at(1440), lastRunStatus: 'succeeded' },
];

const runs = [
  { id: 'r01', taskName: 'metrics-export', runner: 'http', status: 'running', startedAt: at(2), finishedAt: null, attempt: 1, progress: 40 },
  { id: 'r02', taskName: 'cache-warmup', runner: 'http', status: 'running', startedAt: at(1), finishedAt: null, attempt: 1 },
  { id: 'r03', taskName: 'nightly-backup', runner: 'http', status: 'queued', startedAt: at(0), finishedAt: null, attempt: 1 },
  { id: 'r04', taskName: 'nightly-backup', runner: 'http', status: 'succeeded', startedAt: at(60), finishedAt: at(58), attempt: 1 },
  { id: 'r05', taskName: 'billing-report', runner: 'docker', status: 'failed', startedAt: at(90), finishedAt: at(86), attempt: 2, retryOf: 'r00' },
  { id: 'r06', taskName: 'metrics-export', runner: 'http', status: 'succeeded', startedAt: at(240), finishedAt: at(239), attempt: 1 },
  { id: 'r07', taskName: 'cache-warmup', runner: 'http', status: 'succeeded', startedAt: at(15), finishedAt: at(14), attempt: 1 },
  { id: 'r08', taskName: 'billing-report', runner: 'docker', status: 'cancelled', startedAt: at(300), finishedAt: at(299), attempt: 1 },
  { id: 'r09', taskName: 'log-rotation', runner: 'process', status: 'succeeded', startedAt: at(3600), finishedAt: at(3598), attempt: 1 },
  { id: 'r10', taskName: 'metrics-export', runner: 'http', status: 'failed', startedAt: at(480), finishedAt: at(479), attempt: 1 },
  { id: 'r11', taskName: 'nightly-backup', runner: 'http', status: 'succeeded', startedAt: at(1500), finishedAt: at(1495), attempt: 1 },
  { id: 'r12', taskName: 'billing-report', runner: 'docker', status: 'failed', startedAt: at(1800), finishedAt: at(1790), attempt: 1 },
];

const sources = [
  { id: 'ci-manifest', type: 'http', state: 'ok', lastError: null, policyDrift: false },
  { id: 'ops-manifest', type: 'http', state: 'degraded', lastError: 'ETIMEDOUT after 3 tries', policyDrift: true },
];

const sourceTasks = [
  { name: 'metrics-export', orphaned: false, pinned: false, drifted: false, owner: 'manifest' },
  { name: 'legacy-cleanup', orphaned: true, pinned: false, drifted: true, owner: 'manifest' },
];
const sourceTokens = [{ id: 'st1', label: 'ci-push', createdAt: at(5000), revokedAt: null }];
const secrets = [
  { name: 'github-webhook-secret', keyVersion: 2, updatedAt: at(4000) },
  { name: 'deploy-token', keyVersion: 1, updatedAt: at(9000) },
];

const users = [
  { id: 'u1', login: 'alice', role: 'admin', createdAt: at(9000), disabledAt: null, lastLoginAt: at(5) },
  { id: 'u2', login: 'bob', role: 'operator', createdAt: at(8000), disabledAt: null, lastLoginAt: at(300) },
  { id: 'u3', login: 'carol', role: 'viewer', createdAt: at(7000), disabledAt: null, lastLoginAt: at(1500) },
  { id: 'u4', login: 'dave', role: 'operator', createdAt: at(6000), disabledAt: at(1000), lastLoginAt: at(2000) },
];

const keys = [
  { id: 'k1', label: 'ci-trigger', prefix: 'Xk9mPq2a', scope: 'trigger', taskName: 'nightly-backup', createdAt: at(2000), expiresAt: null, revokedAt: null, lastUsedAt: at(30) },
  { id: 'k2', label: 'grafana-viewer', prefix: 'Tz4vBn7c', scope: 'viewer', taskName: null, createdAt: at(3000), expiresAt: at(-4320), revokedAt: null, lastUsedAt: at(60) },
  { id: 'k3', label: 'deploy-bot', prefix: 'Rj8sWd3e', scope: 'operator', taskName: null, createdAt: at(4000), expiresAt: null, revokedAt: null, lastUsedAt: null },
  { id: 'k4', label: 'old-admin', prefix: 'Lm2qYx6f', scope: 'admin', taskName: null, createdAt: at(5000), expiresAt: null, revokedAt: at(100), lastUsedAt: at(200) },
];

const audit = Array.from({ length: 12 }, (_, i) => ({
  id: `a${i + 1}`,
  at: at(i * 37 + 3),
  actor: i % 3 === 0 ? 'user:alice' : i % 3 === 1 ? 'key:ci-trigger' : null,
  action: ['auth.login.ok', 'user.role.changed', 'key.issued', 'task.paused', 'source.drift.accepted', 'webhook.rotated'][i % 6],
  sourceId: i % 6 === 4 ? 'ops-manifest' : null,
  taskName: i % 6 === 3 ? 'cache-warmup' : null,
  detail: JSON.stringify({ note: `fixture event #${i + 1}`, ip: '127.0.0.1' }),
}));

const webhooks = [
  { id: 'w1', taskName: 'nightly-backup', provider: 'github', paused: false, disabled: false, hasSecret: true, dedupKey: 'gh-push-main', priority: 5, createdAt: at(3000), updatedAt: at(2000) },
  { id: 'w2', taskName: 'billing-report', provider: 'stripe', paused: true, disabled: false, hasSecret: true, dedupKey: null, priority: 1, createdAt: at(2500), updatedAt: at(1000) },
  { id: 'w3', taskName: 'log-rotation', provider: 'generic', paused: false, disabled: true, disabledBy: 'auto: 10 rejections', hasSecret: false, dedupKey: null, priority: 0, fileManaged: true, createdAt: at(9000), updatedAt: at(500) },
];

const deliveries = Array.from({ length: 8 }, (_, i) => ({
  id: `d${i + 1}`,
  webhookId: i % 2 === 0 ? 'w1' : 'w2',
  deliveryId: `gh-${9000 + i}`,
  receivedAt: at(i * 19 + 2),
  status: ['dispatched', 'dispatched', 'filtered', 'failed', 'scheduled', 'rejected', 'skipped', 'dispatched'][i],
  reason: i === 3 ? 'task paused' : i === 5 ? 'signature mismatch' : null,
  payloadDigest: 'sha256:3f2a…c9',
  payloadSize: 512 + i * 33,
  runIds: i % 2 === 0 ? [`r0${(i % 9) + 1}`] : [],
}));

const triggerTokens = [
  { id: 't1', taskName: 'nightly-backup', label: 'ci', createdAt: at(2000), expiresAt: null, revokedAt: null, lastUsedAt: at(30) },
  { id: 't2', taskName: 'billing-report', label: 'stripe-bridge', createdAt: at(1500), expiresAt: at(-720), revokedAt: null, lastUsedAt: at(300) },
  { id: 't3', taskName: 'cache-warmup', label: 'old-ci', createdAt: at(5000), expiresAt: null, revokedAt: at(100), lastUsedAt: at(1000) },
];

const outboundEventTypes = [
  'run.started',
  'run.succeeded',
  'run.failed',
  'run.cancelled',
  'run.orphaned',
  'run.retry.scheduled',
  'schedule.missed',
  'schedule.overlap-skipped',
  'sync.failed',
  'queue.paused',
  'queue.resumed',
  'subscription.disabled',
].map((type) => ({ type, contractVersion: 1, description: `Fixture event ${type}` }));

const outboundSubscriptions = [
  {
    id: 'sub_1',
    url: 'https://alerts.example/hook',
    types: ['run.failed', 'run.orphaned'],
    taskNames: ['nightly-*'],
    externalIds: null,
    headers: ['X-Custom'],
    allowPrivate: false,
    timeoutMs: 5000,
    paused: false,
    disabled: false,
    disabledBy: null,
    disabledAt: null,
    preset: null,
    fileManaged: false,
    dedupKey: null,
    hasSecret: true,
    previousSecretExpiresAt: null,
    createdAt: at(3000),
    updatedAt: at(1000),
    lastDeliveredAt: at(120),
  },
  {
    id: 'sub_2',
    url: 'https://ops.example/events',
    types: ['queue.paused', 'queue.resumed'],
    taskNames: null,
    externalIds: null,
    headers: [],
    allowPrivate: false,
    timeoutMs: null,
    paused: true,
    disabled: false,
    disabledBy: null,
    disabledAt: null,
    preset: 'alerts',
    fileManaged: true,
    dedupKey: 'alerts',
    hasSecret: true,
    previousSecretExpiresAt: null,
    createdAt: at(9000),
    updatedAt: at(500),
    lastDeliveredAt: null,
  },
];

const outboundEvents = [
  {
    id: 'evt_0123456789abcdef01234567',
    type: 'run.failed',
    contractVersion: 1,
    occurredAt: at(125),
    taskName: 'nightly-backup',
    scheduleId: 's1',
    externalId: null,
    runId: 'r12',
    payload: { version: 1, event: 'run.failed', type: 'run.failed', data: { runId: 'r12', error: 'worker answered 500' } },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: at(125),
  },
  {
    id: 'evt_89abcdef0123456789abcdef',
    type: 'queue.paused',
    contractVersion: 1,
    occurredAt: at(200),
    taskName: null,
    scheduleId: null,
    externalId: null,
    runId: null,
    payload: { version: 1, event: 'queue.paused', type: 'queue.paused', data: {} },
    fanoutDone: true,
    fanoutAttempts: 10,
    createdAt: at(200),
  },
];

const outboundDeliveries = [
  {
    id: 'dlv_00000000-0000-0000-0000-000000000001',
    eventId: 'evt_0123456789abcdef01234567',
    subscriptionId: 'sub_1',
    status: 'dead',
    reason: null,
    attempts: 6,
    nextAttemptAt: at(100),
    lastStatusCode: 500,
    lastError: 'http-500',
    createdAt: at(125),
    resubmittedAt: null,
    finishedAt: at(100),
  },
  {
    id: 'dlv_00000000-0000-0000-0000-000000000002',
    eventId: 'evt_89abcdef0123456789abcdef',
    subscriptionId: 'sub_2',
    status: 'pending',
    reason: null,
    attempts: 1,
    nextAttemptAt: at(-5),
    lastStatusCode: 503,
    lastError: 'http-503',
    createdAt: at(200),
    resubmittedAt: null,
    finishedAt: null,
  },
];

const outboundStats = {
  pending: 1,
  inflight: 0,
  dead: 2,
  oldestPendingAt: at(200),
  oldestDeadAt: at(100),
  subscriptions: outboundSubscriptions.length,
  deadBySubscription: { sub_1: 1, sub_old_deleted: 1 },
};

const json = (res, body, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

function api(req, res, url) {
  const p = url.pathname.replace(/^\/api/, '');
  const method = req.method ?? 'GET';
  if (p === '/health') return json(res, { ok: true, version: '0.16.0-fixtures' });
  if (p === '/me') return json(res, { subject: { kind: 'user', role: 'admin', login: 'alice', userId: 'u1' } });
  if (p === '/queue') return json(res, { paused: false, pausedAt: null });
  if (p === '/queue/pause' || p === '/queue/resume') return json(res, { paused: p.endsWith('pause'), pausedAt: p.endsWith('pause') ? new Date().toISOString() : null });
  if (p === '/runs') {
    const status = url.searchParams.get('status');
    return json(res, { runs: status ? runs.filter((r) => r.status === status) : runs });
  }
  const runMatch = /^\/runs\/(.+)$/.exec(p);
  if (runMatch) {
    const run = runs.find((r) => r.id === decodeURIComponent(runMatch[1]));
    if (!run) return json(res, { error: 'not found' }, 404);
    return json(res, {
      ...run,
      log: `[fixture] ${run.taskName} run ${run.id}\nstep 1: start\nstep 2: work\nstep 3: ${run.status}`,
      logTotalLength: 80,
      error: run.status === 'failed' ? 'worker answered 500 (fixture)' : null,
      result: run.status === 'succeeded' ? { ok: true } : null,
    });
  }
  if (p === '/tasks') return json(res, { tasks });
  if (p === '/schedules') return json(res, { schedules });
  if (p === '/sources') return json(res, { sources });
  const srcTasks = /^\/sources\/([^/]+)\/tasks$/.exec(p);
  if (srcTasks) return json(res, { tasks: sourceTasks });
  const srcTokens = /^\/sources\/([^/]+)\/tokens$/.exec(p);
  if (srcTokens) {
    if (method === 'POST') return json(res, { id: 'st-new', token: 'src_fixture_token', label: 'default' }, 201);
    return json(res, { tokens: sourceTokens });
  }
  if (p === '/secrets') return json(res, { secrets });
  if (p === '/policy') return json(res, { global: { retentionDays: 30 }, drift: false });
  if (p === '/users') return json(res, { users });
  if (p === '/keys') {
    const scope = url.searchParams.get('scope');
    return json(res, { keys: scope ? keys.filter((k) => k.scope === scope) : keys });
  }
  if (p === '/audit') return json(res, { events: audit });
  if (p === '/webhooks') return json(res, { webhooks });
  if (p === '/deliveries') {
    const webhookId = url.searchParams.get('webhookId');
    const status = url.searchParams.get('status');
    const list = deliveries.filter((d) => (!webhookId || d.webhookId === webhookId) && (!status || d.status === status));
    return json(res, { deliveries: list });
  }
  if (p === '/tokens') {
    if (method === 'POST') return json(res, { token: triggerTokens[0], plaintext: 'fixture-one-time-token' }, 201);
    return json(res, { tokens: triggerTokens });
  }
  if (p === '/outbound/event-types') return json(res, { types: outboundEventTypes });
  if (p === '/outbound/stats') return json(res, outboundStats);
  if (p === '/outbound/subscriptions' && method === 'GET') return json(res, { subscriptions: outboundSubscriptions });
  if (p === '/outbound/subscriptions' && method === 'POST') {
    return json(res, { subscription: outboundSubscriptions[0], secret: 'whsec_fixture_one_time' }, 201);
  }
  if (p === '/outbound/events') {
    const type = url.searchParams.get('type');
    const taskName = url.searchParams.get('taskName');
    const rows = outboundEvents.filter((e) => (!type || e.type === type) && (!taskName || e.taskName === taskName));
    return json(res, { events: rows, nextCursor: null });
  }
  if (p === '/outbound/deliveries') {
    const subscriptionId = url.searchParams.get('subscriptionId');
    const status = url.searchParams.get('status');
    const eventType = url.searchParams.get('eventType');
    const matchingEvents = new Set(outboundEvents.filter((e) => !eventType || e.type === eventType).map((e) => e.id));
    const rows = outboundDeliveries.filter(
      (d) =>
        (!subscriptionId || d.subscriptionId === subscriptionId) &&
        (!status || d.status === status) &&
        matchingEvents.has(d.eventId),
    );
    return json(res, { deliveries: rows, nextCursor: null });
  }
  const outboundDelivery = /^\/outbound\/deliveries\/([^/]+)$/.exec(p);
  if (outboundDelivery) {
    const id = decodeURIComponent(outboundDelivery[1]);
    const delivery = outboundDeliveries.find((d) => d.id === id);
    if (!delivery) return json(res, { error: 'delivery-not-found' }, 404);
    const event = outboundEvents.find((e) => e.id === delivery.eventId);
    return json(res, {
      delivery: {
        ...delivery,
        attemptLog: [
          { n: 1, at: delivery.createdAt, statusCode: 500, durationMs: 42, error: 'http-500', responseBody: null },
          { n: delivery.attempts, at: delivery.finishedAt ?? delivery.createdAt, statusCode: delivery.lastStatusCode, durationMs: 41, error: delivery.lastError, responseBody: 'upstream error' },
        ],
        event: event ? { id: event.id, type: event.type, occurredAt: event.occurredAt, payload: event.payload } : null,
      },
    });
  }
  // mutations the fixture UI may fire: acknowledge without changing state
  if (method !== 'GET') return json(res, { ok: true });
  return json(res, { error: 'not found' }, 404);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    api(req, res, url);
    return;
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  let file = normalize(join(adminDir, rel));
  if (!file.startsWith(adminDir) || !existsSync(file) || !statSync(file).isFile()) {
    file = join(adminDir, 'index.html'); // SPA deep links
  }
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  const stream = createReadStream(file);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  stream.pipe(res);
});

server.listen(port, host, () => {
  console.log(`sched admin UI on fixtures: http://${host}:${port}`);
});
