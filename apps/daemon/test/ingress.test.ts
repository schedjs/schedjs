import { afterEach, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { createIngressServer, TokenBucketLimiter, type HookRequest } from '../src/ingress.js';
import { createDaemon } from '../src/daemon.js';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { MemoryStorage } from '../../../packages/core/test/helpers/memory-storage.js';
import { makeWebhook } from '../../../packages/core/src/storage-contract.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/tasks.json', import.meta.url));

describe('ingress listener (task:5561)', () => {
  const servers: Array<{ close(): Promise<void> }> = [];
  const daemons: Array<{ stop(): void }> = [];
  afterEach(async () => {
    for (const s of servers.splice(0)) await s.close();
    for (const d of daemons.splice(0)) d.stop();
  });

  async function start(opts: Partial<Parameters<typeof createIngressServer>[0]> & { handler?: (r: HookRequest) => unknown } = {}) {
    const calls: HookRequest[] = [];
    const ingress = createIngressServer({
      port: 0,
      onHook: (r) => {
        calls.push(r);
        if (opts.handler) return opts.handler(r) as never;
        return { status: 202, body: { accepted: true } };
      },
      ...(opts.limits ? { limits: opts.limits } : {}),
      ...(opts.now ? { now: opts.now } : {}),
    });
    await ingress.listen();
    servers.push(ingress);
    const port = ingress.getPort()!;
    return { ingress, base: `http://127.0.0.1:${port}`, calls };
  }

  it('serves GET /health and 404s every other route (including /api/*)', async () => {
    const { base, calls } = await start();
    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    expect((await fetch(`${base}/api/health`)).status).toBe(404);
    expect((await fetch(`${base}/api/tasks`, { method: 'POST' })).status).toBe(404);
    expect((await fetch(`${base}/hooks/x`)).status).toBe(404); // GET /hooks/:id is not served
    expect((await fetch(`${base}/nope`, { method: 'POST', body: '{}' })).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('routes POST /hooks/:id to the handler with raw body and raw headers', async () => {
    const { base, calls } = await start();
    const res = await fetch(`${base}/hooks/wh_abc?x=1`, {
      method: 'POST',
      headers: { 'X-Test': 'yes', 'content-type': 'application/json' },
      body: '{"hello":1}',
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.hookId).toBe('wh_abc');
    expect(calls[0]!.rawBody.toString('utf8')).toBe('{"hello":1}');
    expect(calls[0]!.rawHeaders).toContain('X-Test');
  });

  it('rejects bodies over 1 MB by Content-Length before buffering (413, no handler call)', async () => {
    const { base, calls } = await start();
    const big = 'x'.repeat(1024 * 1024 + 1);
    const res = await fetch(`${base}/hooks/wh_abc`, { method: 'POST', body: big });
    expect(res.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it('rejects a streamed (chunked, no Content-Length) body over the cap (413, no handler call)', async () => {
    const { base, calls } = await start({ limits: { maxBodyBytes: 1024 } });
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('a'.repeat(900)));
        controller.enqueue(new TextEncoder().encode('b'.repeat(900)));
        controller.close();
      },
    });
    const res = await fetch(`${base}/hooks/wh_abc`, {
      method: 'POST',
      body: stream,
      // @ts-expect-error duplex is required by undici for streamed request bodies
      duplex: 'half',
    });
    expect(res.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it('rate limits per IP with 429 + Retry-After before the hook handler (unknown id included)', async () => {
    let now = 1_000_000;
    const { base, calls } = await start({
      limits: { bucketCapacity: 1, bucketRefillPerSecond: 0.001, maxBuckets: 100 },
      now: () => now,
    });
    const first = await fetch(`${base}/hooks/unknown-uuid`, { method: 'POST', body: '{}' });
    expect(first.status).toBe(202);
    expect(calls).toHaveLength(1);

    const second = await fetch(`${base}/hooks/unknown-uuid`, { method: 'POST', body: '{}' });
    expect(second.status).toBe(429);
    const retryAfter = second.headers.get('retry-after');
    expect(retryAfter).toBeTruthy();
    expect(Number(retryAfter)).toBeGreaterThan(0);
    expect(calls).toHaveLength(1); // handler (and storage lookup) never ran

    // after enough refill time the bucket allows again
    now += 1000 * 1000;
    expect((await fetch(`${base}/hooks/unknown-uuid`, { method: 'POST', body: '{}' })).status).toBe(202);
  });

  it('token buckets have bounded memory (LRU eviction under random keys)', () => {
    const limiter = new TokenBucketLimiter({ capacity: 5, refillPerSecond: 1, maxBuckets: 16 });
    for (let i = 0; i < 5000; i++) {
      limiter.take(`10.0.${i % 256}.${i % 251}-${i}`);
    }
    expect(limiter.size()).toBeLessThanOrEqual(16);
  });

  it('close() is graceful and stops accepting connections', async () => {
    const { ingress, base } = await start();
    expect((await fetch(`${base}/health`)).status).toBe(200);
    await ingress.close();
    await expect(fetch(`${base}/health`)).rejects.toThrow();
  });
});

describe('daemon ingress wiring (task:5561)', () => {
  it('no --ingress option → no ingress server; configured → serves /health', async () => {
    const plain = createDaemon({ tasksPath: FIXTURE, dbPath: ':memory:', runners: { test: { async run() { return { status: 'succeeded' as const }; } } } });
    await plain.start();
    expect(plain.getIngressServer()).toBeUndefined();
    plain.stop();

    const daemon = createDaemon({
      tasksPath: FIXTURE,
      dbPath: ':memory:',
      runners: { test: { async run() { return { status: 'succeeded' as const }; } } },
      ingress: { port: 0, onHook: () => ({ status: 202, body: { accepted: true } }) },
    });
    await daemon.start();
    try {
      const port = (daemon.getIngressServer()!.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;
      expect((await fetch(`${base}/health`)).status).toBe(200);
      const res = await fetch(`${base}/hooks/wh_abc`, { method: 'POST', body: '{}' });
      expect(res.status).toBe(202);
    } finally {
      daemon.stop();
    }
  });

  it('default daemon ingress handler runs the K3 ingestion pipeline (202 accepted)', async () => {
    const storage = new MemoryStorage();
    const secret = 'daemon-ing-secret';
    const webhook = makeWebhook({
      id: 'wh_daemon',
      taskName: 'every-minute',
      provider: 'generic',
      secret,
      fileManaged: false,
      dedupKey: null,
    });
    await storage.createWebhook(webhook);
    const daemon = createDaemon({
      tasksPath: FIXTURE,
      storage,
      runners: { test: { async run() { return { status: 'succeeded' as const }; } } },
      ingress: { port: 0 },
      now: () => new Date('2026-12-17T12:00:00Z'),
    });
    await daemon.start();
    try {
      const port = (daemon.getIngressServer()!.address() as AddressInfo).port;
      const raw = '{"hello":"world"}';
      const res = await fetch(`http://127.0.0.1:${port}/hooks/wh_daemon`, {
        method: 'POST',
        headers: {
          'X-Sched-Signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`,
          'X-Sched-Delivery-Id': 'dd-1',
        },
        body: raw,
      });
      expect(res.status).toBe(202);
      const delivery = await storage.getDeliveryByKey('wh_daemon', 'dd-1');
      expect(delivery?.status).toBe('scheduled');
      expect(await storage.getSchedule('wh:wh_daemon:dd-1')).not.toBeNull();
    } finally {
      daemon.stop();
    }
  });
});
