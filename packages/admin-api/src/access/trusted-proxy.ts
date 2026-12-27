/**
 * Trusted-proxy identity (requirements:212, task:5831).
 *
 * The embedding host authenticates its own users and vouches for them with a
 * signed header. Verification is fail-closed: source CIDR allowlist AND
 * HMAC-SHA256 over the canonical payload AND ±60 s timestamp skew AND a
 * one-shot nonce (in-memory TTL cache). Anything off → null → anon → 401.
 *
 * Wire format (two headers):
 *   <header>:           <len(login)>:<login>|<role>|<ts-ms>|<nonce-hex-16>
 *   <header>-signature: hex(HMAC-SHA256(secret, <header value>))   (64 hex chars)
 * The canonical value is UTF-8, exactly 4 '|'-separated fields.
 *
 * Nonce cache is per-process: trusted-proxy mode is single-instance. A
 * multi-instance deployment needs a shared nonce store (out of scope) — a
 * second instance would see the nonce as fresh (replay within ±60 s).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { UserRole } from '@schedjs/core';

// same contract as auth-service: plain login or email address
const LOGIN_RE = /^(?:[a-z0-9._-]{3,64}|[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/;
const NONCE_RE = /^[0-9a-f]{16}$/;
const SIG_RE = /^[0-9a-f]{64}$/;
const ROLES: readonly UserRole[] = ['admin', 'operator', 'viewer'];

export const DEFAULT_TRUSTED_PROXY_MAX_SKEW_MS = 60_000;
export const DEFAULT_NONCE_TTL_MS = 120_000;
export const DEFAULT_MAX_NONCE_CACHE = 10_000;

interface ParsedCidr {
  family: 4 | 6;
  base: bigint;
  mask: bigint;
}

function parseIPv4(ip: string): bigint | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  let value = 0n;
  for (let i = 1; i <= 4; i++) {
    const n = Number(m[i]);
    if (n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function parseIPv6(ip: string): bigint | null {
  let s = ip.toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] === '' ? [] : parts[0]!.split(':');
  const tail = parts.length === 2 && parts[1] !== '' ? parts[1]!.split(':') : [];
  if (parts.length === 1 && head.length !== 8) return null;
  if (parts.length === 2 && head.length + tail.length > 7) return null;
  const groups =
    parts.length === 2
      ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail]
      : head;
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
}

/** Normalize a socket address: strip `::ffff:` IPv4-mapped prefix. */
export function normalizeIp(raw: string): string {
  const s = raw.trim();
  return s.toLowerCase().startsWith('::ffff:') ? s.slice(7) : s;
}

function parseAddress(ip: string): { family: 4 | 6; value: bigint } | null {
  const v4 = parseIPv4(ip);
  if (v4 !== null) return { family: 4, value: v4 };
  const v6 = parseIPv6(ip);
  if (v6 !== null) return { family: 6, value: v6 };
  return null;
}

function parseCidr(raw: string): ParsedCidr {
  const spec = raw.trim();
  const slash = spec.indexOf('/');
  const addrPart = slash >= 0 ? spec.slice(0, slash) : spec;
  const bitsPart = slash >= 0 ? spec.slice(slash + 1) : null;
  const addr = parseAddress(addrPart);
  if (!addr) throw new Error(`invalid CIDR '${raw}'`);
  const maxBits = addr.family === 4 ? 32 : 128;
  const bits = bitsPart === null ? maxBits : Number(bitsPart);
  if (!Number.isInteger(bits) || bits < 0 || bits > maxBits) throw new Error(`invalid CIDR '${raw}'`);
  const hostBits = BigInt(maxBits - bits);
  const mask = ((1n << BigInt(bits)) - 1n) << hostBits;
  return { family: addr.family, base: addr.value & mask, mask };
}

function remoteAddressOf(req: IncomingMessage): string | null {
  const addr = (req.socket as { remoteAddress?: string } | undefined)?.remoteAddress;
  return typeof addr === 'string' && addr.length > 0 ? normalizeIp(addr) : null;
}

export interface TrustedProxyVerifierOptions {
  /** Header carrying the canonical payload (signature header is `<header>-signature`). */
  header: string;
  secret: string;
  /** Source IP allowlist (IPv4/IPv6 CIDR or bare IP); required, must be non-empty. */
  cidrs: string[];
  now: () => Date;
  /** Allowed clock skew for the ts field, ± ms. Default 60_000. */
  maxSkewMs?: number;
  /** Nonce TTL in ms. Default 120_000. */
  nonceTtlMs?: number;
  /** Max remembered nonces; overflow fails closed (no eviction). Default 10_000. */
  maxNonceCache?: number;
}

export interface TrustedProxyVerifier {
  verify(req: IncomingMessage): { login: string; role: UserRole } | null;
  /** True when the request socket address is inside the configured CIDRs. */
  isTrustedSource(req: IncomingMessage): boolean;
}

export function createTrustedProxyVerifier(opts: TrustedProxyVerifierOptions): TrustedProxyVerifier {
  const header = typeof opts.header === 'string' ? opts.header.trim().toLowerCase() : '';
  if (header.length === 0) {
    throw new Error('trustedProxy.header must be a non-empty header name');
  }
  if (typeof opts.secret !== 'string' || opts.secret.length === 0) {
    throw new Error('trustedProxy.secret must be a non-empty string');
  }
  if (!Array.isArray(opts.cidrs) || opts.cidrs.length === 0) {
    throw new Error('trustedProxy.cidrs must be a non-empty allowlist');
  }
  const cidrs = opts.cidrs.map(parseCidr);
  const maxSkewMs = opts.maxSkewMs ?? DEFAULT_TRUSTED_PROXY_MAX_SKEW_MS;
  const nonceTtlMs = opts.nonceTtlMs ?? DEFAULT_NONCE_TTL_MS;
  const maxNonceCache = opts.maxNonceCache ?? DEFAULT_MAX_NONCE_CACHE;
  const signatureHeader = `${header}-signature`;
  /** nonce → expiry (ms) */
  const nonces = new Map<string, number>();

  const isTrustedSource = (req: IncomingMessage): boolean => {
    const remote = remoteAddressOf(req);
    if (remote === null) return false;
    const addr = parseAddress(remote);
    if (!addr) return false;
    return cidrs.some((c) => c.family === addr.family && (addr.value & c.mask) === c.base);
  };

  return {
    isTrustedSource,
    verify(req) {
      if (!isTrustedSource(req)) return null;
      const raw = req.headers[header];
      // Node joins duplicate headers with ', ' — anything but one string fails.
      if (typeof raw !== 'string') return null;
      const parts = raw.split('|');
      if (parts.length !== 4) return null;
      const [who, role, tsRaw, nonce] = parts as [string, string, string, string];
      const whoMatch = /^(\d{1,3}):([a-z0-9._-]{3,64})$/.exec(who);
      if (!whoMatch) return null;
      const login = whoMatch[2]!;
      if (Number(whoMatch[1]) !== login.length) return null;
      if (!ROLES.includes(role as UserRole)) return null;
      if (!/^\d{1,16}$/.test(tsRaw)) return null;
      const ts = Number(tsRaw);
      if (!Number.isSafeInteger(ts)) return null;
      if (!NONCE_RE.test(nonce)) return null;

      const sigRaw = req.headers[signatureHeader];
      if (typeof sigRaw !== 'string' || !SIG_RE.test(sigRaw)) return null;
      const expected = createHmac('sha256', opts.secret).update(raw, 'utf8').digest();
      const got = Buffer.from(sigRaw, 'hex');
      if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;

      const nowMs = opts.now().getTime();
      if (Math.abs(nowMs - ts) > maxSkewMs) return null;
      if (login.length > 254 || !LOGIN_RE.test(login)) return null;

      // one-shot nonce: entries are appended in insertion order with expiry =
      // now + ttl, so expired rows sit at the front — prune from the front and
      // stop at the first live one (O(expired), not O(cap) per request)
      for (const [key, expiresAt] of nonces) {
        if (expiresAt > nowMs) break;
        nonces.delete(key);
      }
      if (nonces.has(nonce)) return null;
      if (nonces.size >= maxNonceCache) return null;
      nonces.set(nonce, nowMs + nonceTtlMs);

      return { login, role: role as UserRole };
    },
  };
}
