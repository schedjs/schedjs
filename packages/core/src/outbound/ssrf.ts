import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { OUTBOUND_EVENT_TYPES } from './events.js';
import { isValidGlob } from './fanout.js';

/**
 * Outbound SSRF guard + validation + pinned HTTP send (canon §23 C6,
 * requirements:267 AC2/AC4).
 *
 * Addresses are canonicalized to a 16-byte form (IPv4 is `::ffff:a.b.c.d`)
 * and checked against the full canon block list, including recursive
 * classification of IPv4 embedded in `::ffff:0:0/96`, `::/96` and
 * `64:ff9b::/96`. Loose IPv4 literal forms (`127.1`, `2130706433`,
 * `0x7f000001`, octal) are normalized before classification.
 *
 * Sending resolves DNS inside the connect path (`lookup` hook of
 * http/https.request) — one lookup per attempt, no cross-request cache — so
 * the socket connects to the verified IP while TLS keeps the original
 * hostname for SNI/certificate validation.
 */

export type OutboundErrorCode =
  | 'invalid-url'
  | 'invalid-timeout'
  | 'invalid-type'
  | 'invalid-glob'
  | 'invalid-header'
  | 'invalid-secret'
  | 'ssrf-blocked'
  | 'connect-refused'
  | 'timeout'
  | 'network-error'
  | 'delivery-not-found'
  | 'subscription-not-found'
  | 'delivery-not-resubmittable'
  | 'subscription-inactive'
  | 'not-dead'
  | 'file-managed'
  | 'file-managed-create'
  | 'rotate-conflict'
  | 'not-found';

export class OutboundError extends Error {
  constructor(
    readonly code: OutboundErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'OutboundError';
  }
}

/** Headers the outbound layer owns (case-insensitive) — a subscription must not set them. */
export const RESERVED_HEADERS = [
  'content-type',
  'content-length',
  'host',
  'transfer-encoding',
  'connection',
  'user-agent',
  'webhook-id',
  'webhook-timestamp',
  'webhook-signature',
  'x-sched-signature-256',
] as const;

const MAX_URL_LENGTH = 2048;
/** RFC 7230 field-name token (Node's http layer would otherwise throw at send time). */
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

// --- IP parsing / canonicalization -----------------------------------------

function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function parseIpv4Decimal(host: string): [number, number, number, number] | null {
  let text = host;
  if (text.endsWith('.')) text = text.slice(0, -1);
  if (text.length === 0) return null;
  const parts = text.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (part.length === 0) return null;
    let value: number;
    if (/^0[xX][0-9a-fA-F]+$/.test(part)) value = Number.parseInt(part.slice(2), 16);
    else if (/^0[0-7]+$/.test(part)) value = Number.parseInt(part, 8);
    else if (/^(0|[1-9][0-9]*)$/.test(part)) value = Number.parseInt(part, 10);
    else return null;
    if (!Number.isFinite(value) || value < 0) return null;
    nums.push(value);
  }
  const [a = 0, b = 0, c = 0, d = 0] = nums;
  let value: number;
  switch (nums.length) {
    case 1:
      if (a > 0xffffffff) return null;
      value = a;
      break;
    case 2:
      if (a > 0xff || b > 0xffffff) return null;
      value = a * 0x1000000 + b;
      break;
    case 3:
      if (a > 0xff || b > 0xff || c > 0xffff) return null;
      value = a * 0x1000000 + b * 0x10000 + c;
      break;
    default:
      if (a > 0xff || b > 0xff || c > 0xff || d > 0xff) return null;
      value = a * 0x1000000 + b * 0x10000 + c * 0x100 + d;
      break;
  }
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function parseIpv4Dotted(text: string): Uint8Array | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  const octets = [m[1], m[2], m[3], m[4]].map((p) => Number.parseInt(p!, 10));
  if (octets.some((o) => o < 0 || o > 255)) return null;
  return Uint8Array.from(octets);
}

function mappedV4Bytes(v4: [number, number, number, number]): Uint8Array {
  const out = new Uint8Array(16);
  out[10] = 0xff;
  out[11] = 0xff;
  out[12] = v4[0];
  out[13] = v4[1];
  out[14] = v4[2];
  out[15] = v4[3];
  return out;
}

function parseIpv6Bytes(host: string): Uint8Array | null {
  const text0 = stripBrackets(host).toLowerCase();
  if (!text0.includes(':')) return null;
  if (text0.includes('%')) return null; // zone ids are out of scope
  let text = text0;
  if (text.includes('.')) {
    const idx = text.lastIndexOf(':');
    if (idx < 0) return null;
    const v4 = parseIpv4Dotted(text.slice(idx + 1));
    if (!v4) return null;
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16);
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16);
    text = `${text.slice(0, idx + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...(Array.from({ length: missing }, () => '0') as string[]), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    const g = groups[i]!;
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const value = Number.parseInt(g, 16);
    bytes[i * 2] = (value >>> 8) & 0xff;
    bytes[i * 2 + 1] = value & 0xff;
  }
  return bytes;
}

/**
 * Parse an IP literal (dotted/loose IPv4, IPv6, mapped IPv6) into the canon
 * 16-byte form. Returns null when the host is not an IP literal.
 */
export function parseIpLiteral(host: string): Uint8Array | null {
  const text = stripBrackets(host.trim());
  if (text.length === 0) return null;
  if (text.includes(':')) {
    const v6 = parseIpv6Bytes(text);
    return v6 ?? parseIpv4Dotted(stripBrackets(text));
  }
  const v4 = parseIpv4Decimal(text);
  if (v4) return mappedV4Bytes(v4);
  return parseIpv4Dotted(text);
}

function isMappedV4Bytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < 10; i++) if (bytes[i] !== 0) return false;
  return bytes[10] === 0xff && bytes[11] === 0xff;
}

function formatV4(b: ArrayLike<number>, offset: number): string {
  return `${b[offset]}.${b[offset + 1]}.${b[offset + 2]}.${b[offset + 3]}`;
}

/** Textual form of canon 16-byte bytes (mapped IPv4 → dotted IPv4). */
export function formatIp(bytes: Uint8Array): string {
  if (isMappedV4Bytes(bytes)) return formatV4(bytes, 12);
  const groups: string[] = [];
  for (let i = 0; i < 8; i++) groups.push(((bytes[i * 2]! << 8) | bytes[i * 2 + 1]!).toString(16));
  return groups.join(':');
}

function inV4Range(v4: number, base: string, prefix: number): boolean {
  const baseBytes = base.split('.').map((p) => Number.parseInt(p, 10));
  const baseValue =
    ((baseBytes[0]! << 24) | (baseBytes[1]! << 16) | (baseBytes[2]! << 8) | baseBytes[3]!) >>> 0;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((v4 & mask) >>> 0) === ((baseValue & mask) >>> 0);
}

function isPrivateV4Bytes(b: ArrayLike<number>, offset: number): boolean {
  const v4 = (((b[offset]! << 24) | (b[offset + 1]! << 16) | (b[offset + 2]! << 8) | b[offset + 3]!) >>> 0);
  return (
    inV4Range(v4, '0.0.0.0', 8) ||
    inV4Range(v4, '10.0.0.0', 8) ||
    inV4Range(v4, '100.64.0.0', 10) ||
    inV4Range(v4, '127.0.0.0', 8) ||
    inV4Range(v4, '169.254.0.0', 16) ||
    inV4Range(v4, '172.16.0.0', 12) ||
    inV4Range(v4, '192.0.0.0', 24) ||
    inV4Range(v4, '192.0.2.0', 24) ||
    inV4Range(v4, '192.88.99.0', 24) ||
    inV4Range(v4, '192.168.0.0', 16) ||
    inV4Range(v4, '198.18.0.0', 15) ||
    inV4Range(v4, '198.51.100.0', 24) ||
    inV4Range(v4, '203.0.113.0', 24) ||
    inV4Range(v4, '224.0.0.0', 4) ||
    inV4Range(v4, '240.0.0.0', 4) ||
    inV4Range(v4, '255.255.255.255', 32)
  );
}

function isPrivateBytes(bytes: Uint8Array): boolean {
  // ::ffff:0:0/96 → classify the embedded IPv4
  if (isMappedV4Bytes(bytes)) return isPrivateV4Bytes(bytes, 12);
  // ::/96 (including :: and ::1) → classify the embedded IPv4; the rest of
  // ::/96 stays blocked (an embedded 0/8 is private anyway).
  let first12Zero = true;
  for (let i = 0; i < 12; i++) {
    if (bytes[i] !== 0) {
      first12Zero = false;
      break;
    }
  }
  if (first12Zero) return isPrivateV4Bytes(bytes, 12);
  // 64:ff9b::/96 (NAT64) → classify the embedded IPv4
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes[4] === 0 &&
    bytes[5] === 0 &&
    bytes[6] === 0 &&
    bytes[7] === 0 &&
    bytes[8] === 0 &&
    bytes[9] === 0 &&
    bytes[10] === 0 &&
    bytes[11] === 0
  ) {
    return isPrivateV4Bytes(bytes, 12);
  }
  // 2002::/16 (6to4) and 2001::/32 (Teredo) are blocked outright
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return true;
  // 2001:db8::/32 documentation
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
  // 100::/64 discard
  if (bytes[0] === 0x01 && bytes[1] === 0x00) {
    let zero = true;
    for (let i = 2; i < 8; i++) if (bytes[i] !== 0) zero = false;
    if (zero) return true;
  }
  // fc00::/7 unique local
  if ((bytes[0]! & 0xfe) === 0xfc) return true;
  // fe80::/10 link-local, fec0::/10 site-local
  if (bytes[0] === 0xfe && (bytes[1]! & 0x80) !== 0) return true;
  // ff00::/8 multicast
  if (bytes[0] === 0xff) return true;
  return false;
}

/** Classify an IP literal or canon 16-byte bytes against the C6 block list. */
export function isPrivateIp(hostOrBytes: string | Uint8Array): boolean {
  let bytes: Uint8Array | null;
  if (typeof hostOrBytes === 'string') bytes = parseIpLiteral(hostOrBytes);
  else bytes = hostOrBytes.length === 16 ? hostOrBytes : parseIpLiteral(formatIp(hostOrBytes));
  if (!bytes) return false;
  return isPrivateBytes(bytes);
}

export function isLocalhostName(host: string): boolean {
  const text = stripBrackets(host).toLowerCase().replace(/\.$/, '');
  return text === 'localhost' || text.endsWith('.localhost');
}

// --- URL + subscription validation -----------------------------------------

function parseUrlShape(raw: string): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) {
    throw new OutboundError('invalid-url', 'url must be 1..2048 chars');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundError('invalid-url', 'malformed url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OutboundError('invalid-url', 'scheme must be http or https');
  }
  if (url.username !== '' || url.password !== '') {
    throw new OutboundError('invalid-url', 'userinfo is not allowed');
  }
  if (url.hostname === '') throw new OutboundError('invalid-url', 'missing host');
  return url;
}

/**
 * Create/PATCH-time URL validation (canon C6): http/https, no userinfo,
 * ≤2048 chars, and — unless `allowPrivate` — no localhost name and no
 * private IP literal (loose forms included). DNS is checked at send time.
 */
export function validateOutboundUrl(raw: string, options: { allowPrivate?: boolean } = {}): URL {
  const url = parseUrlShape(raw);
  const allowPrivate = options.allowPrivate ?? false;
  const host = stripBrackets(url.hostname);
  if (isLocalhostName(host)) {
    if (!allowPrivate) throw new OutboundError('invalid-url', 'localhost is not allowed');
    return url;
  }
  const literal = parseIpLiteral(host);
  if (literal && isPrivateIp(literal) && !allowPrivate) {
    throw new OutboundError('invalid-url', 'private IP literal is not allowed');
  }
  return url;
}

/** `whsec_` secrets must base64-decode to exactly 32 bytes (canon C6/C7). */
export function validateOutboundSecret(secret: string): void {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new OutboundError('invalid-secret', 'secret is empty');
  }
  if (!secret.startsWith('whsec_')) return;
  const tail = secret.slice('whsec_'.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(tail)) throw new OutboundError('invalid-secret', 'secret is not base64');
  const decoded = Buffer.from(tail, 'base64');
  if (decoded.length !== 32) throw new OutboundError('invalid-secret', 'whsec_ key must be 32 bytes');
}

export interface OutboundSubscriptionInput {
  url: string;
  secret: string;
  timeoutMs?: number | null;
  types: string[];
  taskNames?: string[] | null;
  externalIds?: string[] | null;
  headers?: Record<string, string> | null;
  allowPrivate?: boolean;
}

/**
 * Full subscription validation (canon C6): url, timeoutMs 1000..60000, types
 * non-empty from the registry, globs, reserved/case-duplicate headers, secret.
 * Throws {@link OutboundError} with the canon 422 code.
 */
export function validateOutboundSubscription(input: OutboundSubscriptionInput): void {
  const allowPrivate = input.allowPrivate ?? false;
  validateOutboundUrl(input.url, { allowPrivate });

  if (input.timeoutMs !== null && input.timeoutMs !== undefined) {
    if (
      typeof input.timeoutMs !== 'number' ||
      !Number.isInteger(input.timeoutMs) ||
      input.timeoutMs < 1000 ||
      input.timeoutMs > 60000
    ) {
      throw new OutboundError('invalid-timeout', 'timeoutMs must be an integer in 1000..60000');
    }
  }

  if (!Array.isArray(input.types) || input.types.length === 0) {
    throw new OutboundError('invalid-type', 'types must be a non-empty array');
  }
  const known = new Set<string>(OUTBOUND_EVENT_TYPES);
  for (const type of input.types) {
    if (typeof type !== 'string' || !known.has(type)) {
      throw new OutboundError('invalid-type', `unknown event type: ${String(type)}`);
    }
  }

  for (const list of [input.taskNames, input.externalIds]) {
    if (list === null || list === undefined) continue;
    if (!Array.isArray(list)) throw new OutboundError('invalid-glob', 'filter must be an array');
    for (const pattern of list) {
      if (typeof pattern !== 'string' || !isValidGlob(pattern)) {
        throw new OutboundError('invalid-glob', `invalid glob: ${String(pattern)}`);
      }
    }
  }

  if (input.headers !== null && input.headers !== undefined) {
    if (typeof input.headers !== 'object' || Array.isArray(input.headers)) {
      throw new OutboundError('invalid-header', 'headers must be an object');
    }
    const reserved = new Set<string>(RESERVED_HEADERS);
    const seen = new Set<string>();
    for (const [name, value] of Object.entries(input.headers)) {
      const lower = name.toLowerCase();
      if (reserved.has(lower)) throw new OutboundError('invalid-header', `reserved header: ${name}`);
      if (seen.has(lower)) throw new OutboundError('invalid-header', `duplicate header: ${name}`);
      seen.add(lower);
      if (!HEADER_NAME_RE.test(name)) throw new OutboundError('invalid-header', `invalid header name: ${name}`);
      if (typeof value !== 'string') throw new OutboundError('invalid-header', `header value must be a string: ${name}`);
      if (/[\r\n\x00]/.test(value)) {
        throw new OutboundError('invalid-header', `header value contains control characters: ${name}`);
      }
    }
  }

  validateOutboundSecret(input.secret);
}

// --- DNS pinning ------------------------------------------------------------

export interface DnsAddress {
  address: string;
  family: number;
}

/** Injectable resolver (defaults to dns.promises.lookup with all:true). */
export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: boolean },
) => Promise<DnsAddress[]>;

const defaultDnsLookup: DnsLookupFn = async (hostname, options) => {
  const rows = await dns.promises.lookup(hostname, { all: true, verbatim: options.verbatim });
  return rows.map((row) => ({ address: row.address, family: row.family }));
};

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

/**
 * Resolve one hostname and pin the connect address: a literal is classified
 * directly, a name resolves once (all addresses must be public unless
 * `allowPrivate`) — no cross-request cache. Failures throw ssrf-blocked /
 * network-error.
 */
export async function resolvePinnedAddress(
  hostname: string,
  options: { allowPrivate?: boolean; lookup?: DnsLookupFn } = {},
): Promise<PinnedAddress> {
  const allowPrivate = options.allowPrivate ?? false;
  const host = stripBrackets(hostname);
  const literal = parseIpLiteral(host);
  if (literal) {
    if (!allowPrivate && isPrivateIp(literal)) {
      throw new OutboundError('ssrf-blocked', `private address blocked: ${host}`);
    }
    const address = formatIp(literal);
    return { address, family: address.includes(':') ? 6 : 4 };
  }
  const lookup = options.lookup ?? defaultDnsLookup;
  let rows: DnsAddress[];
  try {
    rows = await lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new OutboundError('network-error', err instanceof Error ? err.message : String(err));
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new OutboundError('network-error', `no addresses for ${host}`);
  }
  const parsed: PinnedAddress[] = [];
  for (const row of rows) {
    const bytes = parseIpLiteral(row.address);
    if (!bytes) throw new OutboundError('network-error', `invalid resolved address: ${row.address}`);
    if (!allowPrivate && isPrivateIp(bytes)) {
      throw new OutboundError('ssrf-blocked', `resolved address blocked: ${row.address}`);
    }
    const address = formatIp(bytes);
    parsed.push({ address, family: address.includes(':') ? 6 : 4 });
  }
  return parsed[0]!;
}

/**
 * Node `lookup` hook for http/https.request: resolves inside the connect path
 * (per request) and returns only the verified IP; TLS still sees the hostname.
 */
export function createPinnedLookup(
  options: { allowPrivate?: boolean; lookup?: DnsLookupFn } = {},
): (hostname: string, opts: unknown, callback: (err: Error | null, address?: string, family?: number) => void) => void {
  return (hostname, opts, callback) => {
    const cb = typeof opts === 'function' ? (opts as typeof callback) : callback;
    const wantsAll = typeof opts === 'object' && opts !== null && (opts as { all?: boolean }).all === true;
    resolvePinnedAddress(hostname, options)
      .then((pinned) => {
        if (wantsAll) {
          // Node's autoSelectFamily / verbatim lookup asks for an array
          (cb as unknown as (err: Error | null, addresses: DnsAddress[]) => void)(null, [
            { address: pinned.address, family: pinned.family },
          ]);
        } else {
          cb(null, pinned.address, pinned.family);
        }
      })
      .catch((err: unknown) => cb(err instanceof Error ? err : new OutboundError('network-error', String(err))));
  };
}

// --- pinned HTTP send -------------------------------------------------------

export interface OutboundPostOptions {
  url: string;
  body: string;
  headers?: Record<string, string>;
  allowPrivate?: boolean;
  /** Whole-request timeout, default 15000 (the caller passes resolvedTimeoutMs). */
  timeoutMs?: number;
  lookup?: DnsLookupFn;
  /** Response read cap, default 8KB (canon C5). */
  maxResponseBytes?: number;
  /** Test seam for TLS trust. */
  ca?: string | Buffer | Array<string | Buffer>;
}

export interface OutboundPostResult {
  statusCode: number;
  headers: IncomingHttpHeaders;
  body: string;
  durationMs: number;
}

function mapSendError(err: unknown): OutboundError {
  if (err instanceof OutboundError) return err;
  const code = (err as { code?: string } | null)?.code;
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return new OutboundError('connect-refused', err instanceof Error ? err.message : String(err));
  }
  if (code === 'ETIMEDOUT') return new OutboundError('timeout', err instanceof Error ? err.message : String(err));
  return new OutboundError('network-error', err instanceof Error ? err.message : String(err));
}

/**
 * POST with a pinned connect path (canon C5/C6): validated URL, one DNS
 * lookup per request via the socket's lookup hook, socket on the verified IP,
 * TLS SNI/certificate on the hostname, no redirect following, whole-request
 * timeout and a bounded response body read (≤8KB by default).
 */
export async function postOutbound(options: OutboundPostOptions): Promise<OutboundPostResult> {
  const allowPrivate = options.allowPrivate ?? false;
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxResponseBytes = options.maxResponseBytes ?? 8192;
  const url = parseUrlShape(options.url);
  const isHttps = url.protocol === 'https:';
  const host = stripBrackets(url.hostname);
  const literal = parseIpLiteral(host);
  if (literal && !allowPrivate && isPrivateIp(literal)) {
    throw new OutboundError('ssrf-blocked', `private address blocked: ${host}`);
  }
  if (!literal && isLocalhostName(host) && !allowPrivate) {
    throw new OutboundError('ssrf-blocked', `localhost blocked: ${host}`);
  }

  const connectHost = literal ? formatIp(literal) : host;
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
    host: url.host,
    'content-length': String(Buffer.byteLength(options.body)),
  };
  const requestOptions: http.RequestOptions = {
    method: 'POST',
    hostname: connectHost,
    port: url.port ? Number.parseInt(url.port, 10) : isHttps ? 443 : 80,
    path: `${url.pathname}${url.search}`,
    headers,
    agent: false,
  };
  if (!literal) {
    requestOptions.lookup = createPinnedLookup({
      allowPrivate,
      ...(options.lookup ? { lookup: options.lookup } : {}),
    }) as unknown as http.RequestOptions['lookup'];
  }
  if (isHttps) {
    if (!literal) (requestOptions as https.RequestOptions).servername = host;
    if (options.ca !== undefined) (requestOptions as https.RequestOptions).ca = options.ca;
  }

  const transport = isHttps ? https : http;
  return await new Promise<OutboundPostResult>((resolve, reject) => {
    const startedAt = Date.now();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: (value: never) => void, value: unknown): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      fn(value as never);
    };
    const succeed = (result: OutboundPostResult): void => finish(resolve as (value: never) => void, result);
    const fail = (err: OutboundError): void => finish(reject as (value: never) => void, err);

    const req = transport.request(requestOptions, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const complete = (): void => {
        succeed({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          durationMs: Date.now() - startedAt,
        });
      };
      res.on('data', (chunk: Buffer) => {
        if (settled) return;
        if (size >= maxResponseBytes) return;
        const take = chunk.subarray(0, Math.min(chunk.length, maxResponseBytes - size));
        chunks.push(take);
        size += take.length;
        if (size >= maxResponseBytes) {
          // body cap reached: stop reading, keep what we have (canon C5 ≤8KB)
          res.destroy();
          complete();
        }
      });
      res.on('end', () => complete());
      res.on('error', () => {
        // a destroy after the cap / a peer reset: if we already collected a
        // status the caller decides; otherwise report the network failure
        if (!settled) fail(new OutboundError('network-error', 'response stream error'));
      });
    });

    req.on('error', (err: unknown) => {
      fail(mapSendError(err));
    });

    timer = setTimeout(() => {
      // settle explicitly first so the timeout code never depends on how the
      // socket surfaces the destroy error
      fail(new OutboundError('timeout', `request timed out after ${timeoutMs}ms`));
      req.destroy();
    }, timeoutMs);
    (timer as { unref?: () => void }).unref?.();

    req.end(options.body);
  });
}
