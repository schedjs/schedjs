/**
 * Incoming-webhook ingress listener (K2/K3, task:5561).
 *
 * A separate HTTP server from the admin API: it serves ONLY `POST /hooks/:id`
 * and `GET /health`. Body limit is enforced before buffering (Content-Length
 * fast path + streaming cap ≤ maxBodyBytes), and a bounded token-bucket rate
 * limiter runs BEFORE the webhook lookup (unknown ids cost a bucket slot, not
 * a storage read).
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface IngressLimits {
  /** Max request body in bytes. Default 1 MB (K3). */
  maxBodyBytes?: number;
  /** Token-bucket capacity per IP. Default 60. */
  bucketCapacity?: number;
  /** Tokens refilled per second per IP. Default 10. */
  bucketRefillPerSecond?: number;
  /** Hard cap on buckets kept in memory (LRU eviction). Default 1000. */
  maxBuckets?: number;
}

export interface HookRequest {
  hookId: string;
  rawBody: Buffer;
  rawHeaders: string[];
  remoteAddress: string;
}

export interface HookResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type HookHandler = (req: HookRequest) => Promise<HookResponse> | HookResponse;

export interface IngressServerOptions {
  port: number;
  host?: string;
  limits?: IngressLimits;
  onHook: HookHandler;
  /** Injectable ms clock for the rate limiter (tests). */
  now?: () => number;
}

export interface IngressServer {
  server: Server;
  listen(): Promise<void>;
  /** Graceful shutdown: stop accepting, let in-flight requests finish, close idle sockets. */
  close(): Promise<void>;
  /** Bound port once listening (useful with port 0). */
  getPort(): number | null;
}

/** Bounded per-IP token bucket with LRU eviction — memory never grows with distinct keys. */
export class TokenBucketLimiter {
  private readonly buckets = new Map<string, { tokens: number; updatedAt: number }>();
  private readonly capacity: number;
  private readonly refillPerSecond: number;
  private readonly maxBuckets: number;
  private readonly now: () => number;

  constructor(opts: { capacity: number; refillPerSecond: number; maxBuckets: number; now?: () => number }) {
    this.capacity = Math.max(1, opts.capacity);
    this.refillPerSecond = Math.max(0.001, opts.refillPerSecond);
    this.maxBuckets = Math.max(1, opts.maxBuckets);
    this.now = opts.now ?? Date.now;
  }

  /** Take one token for `key`. Returns retryAfterSeconds when denied. */
  take(key: string): { allowed: boolean; retryAfterSeconds: number } {
    const nowMs = this.now();
    let bucket = this.buckets.get(key);
    if (bucket) this.buckets.delete(key); // refresh LRU position
    if (!bucket) bucket = { tokens: this.capacity, updatedAt: nowMs };
    const elapsedSec = Math.max(0, nowMs - bucket.updatedAt) / 1000;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsedSec * this.refillPerSecond);
    bucket.updatedAt = nowMs;
    let allowed = false;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      allowed = true;
    }
    this.buckets.set(key, bucket);
    if (this.buckets.size > this.maxBuckets) {
      const oldest = this.buckets.keys().next().value;
      if (oldest !== undefined && oldest !== key) this.buckets.delete(oldest);
    }
    const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil((1 - bucket.tokens) / this.refillPerSecond));
    return { allowed, retryAfterSeconds };
  }

  /** Current number of buckets (memory ceiling probe). */
  size(): number {
    return this.buckets.size;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(payload)),
    ...headers,
  });
  res.end(payload);
}

export function createIngressServer(options: IngressServerOptions): IngressServer {
  const maxBodyBytes = options.limits?.maxBodyBytes ?? 1024 * 1024;
  const limiter = new TokenBucketLimiter({
    capacity: options.limits?.bucketCapacity ?? 60,
    refillPerSecond: options.limits?.bucketRefillPerSecond ?? 10,
    maxBuckets: options.limits?.maxBuckets ?? 1000,
    ...(options.now ? { now: options.now } : {}),
  });
  const host = options.host ?? '127.0.0.1';
  let closing = false;

  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'internal error' });
    });
  });

  // Answer 413 and drain briefly so the client can finish sending and read the
  // response (a hard close makes undici report ECONNRESET and lose the 413).
  // The socket stays usable after the drain; a client that keeps streaming
  // forever loses its socket after the grace.
  function rejectTooLarge(req: IncomingMessage, res: ServerResponse): void {
    sendJson(res, 413, { error: 'payload too large' });
    const timer = setTimeout(() => req.socket?.destroy(), 5_000);
    timer.unref?.();
    const clear = () => clearTimeout(timer);
    req.once('end', clear);
    req.once('close', clear);
    req.resume();
  }

  async function readBody(req: IncomingMessage, res: ServerResponse): Promise<Buffer | null> {
    // Content-Length fast path: refuse before reading a single byte.
    const cl = req.headers['content-length'];
    if (cl !== undefined) {
      const n = Number(cl);
      if (Number.isFinite(n) && n > maxBodyBytes) {
        rejectTooLarge(req, res);
        return null;
      }
    }
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        // check BEFORE buffering: a chunk must not be pushed past the cap
        if (total + buf.length > maxBodyBytes) {
          rejectTooLarge(req, res);
          return null;
        }
        total += buf.length;
        chunks.push(buf);
      }
    } catch {
      if (!res.headersSent) sendJson(res, 400, { error: 'bad request' });
      return null;
    }
    return Buffer.concat(chunks, total);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    const match = method === 'POST' ? /^\/hooks\/([^/]+)$/.exec(pathname) : null;
    if (!match) {
      sendJson(res, 404, { error: 'not found' }, { connection: 'close' });
      req.resume(); // drain any body so keep-alive sockets stay in sync
      return;
    }
    let hookId: string;
    try {
      hookId = decodeURIComponent(match[1]!);
    } catch {
      sendJson(res, 400, { error: 'bad hook id' });
      return;
    }
    if (hookId.length === 0) {
      sendJson(res, 400, { error: 'bad hook id' });
      return;
    }

    // Rate limit BEFORE reading the body / looking up the webhook (K3 step 2):
    // unknown ids cost a bucket slot, never a storage read and never a row.
    const remoteAddress = req.socket.remoteAddress ?? 'unknown';
    const rate = limiter.take(remoteAddress);
    if (!rate.allowed) {
      sendJson(res, 429, { error: 'rate limited' }, { 'retry-after': String(rate.retryAfterSeconds) });
      req.resume();
      return;
    }

    const rawBody = await readBody(req, res);
    if (rawBody === null) return;

    const rawHeaders = req.rawHeaders;
    const response = await options.onHook({ hookId, rawBody, rawHeaders, remoteAddress });
    sendJson(res, response.status, response.body ?? {}, response.headers ?? {});
  }

  return {
    server,
    listen() {
      return new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          if (closing) {
            server.close();
            reject(new Error('ingress server closed during listen'));
            return;
          }
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(options.port, host);
      });
    },
    close() {
      closing = true;
      return new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
        // graceful: let in-flight requests finish, drop keep-alive idlers so close() resolves promptly
        server.closeIdleConnections();
      });
    },
    getPort() {
      const addr = server.address();
      return addr !== null && typeof addr === 'object' ? addr.port : null;
    },
  };
}
