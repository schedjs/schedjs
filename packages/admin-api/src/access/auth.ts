import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { IncomingMessage } from 'node:http';
import type {
  ApiKeyRecord,
  ApiKeyScope,
  SessionLookup,
  SessionRecord,
  Storage,
  UserRole,
} from '@schedjs/core';

/** sha256 hex — what storage keeps for a trigger token (plaintext never stored). */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** New opaque trigger-token plaintext (URL-safe, 256 bits). */
export function newTokenPlaintext(): string {
  return randomBytes(32).toString('base64url');
}

function constantTimeEqualString(a: string, b: string): boolean {
  // Compare fixed-length digests: no length oracle on the admin key.
  const da = createHash('sha256').update(a).digest();
  const db = createHash('sha256').update(b).digest();
  return timingSafeEqual(da, db);
}

function bearerOf(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const m = /^bearer\s+(.+)$/i.exec(header); // RFC 7235: scheme is case-insensitive
  if (!m) return null;
  const value = m[1]!;
  return value.length > 0 ? value : null;
}

// --- passwords: scrypt (requirements:210, task:5828) -------------------------

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
  keylen: number;
}

/** scrypt defaults per requirements:210: N=2^15, r=8, p=1, keylen 64, salt 16 bytes. */
export const DEFAULT_SCRYPT_PARAMS: ScryptParams = { N: 32768, r: 8, p: 1, keylen: 64 };
const SCRYPT_MAXMEM = 128 * 1024 * 1024;
const SCRYPT_SALT_BYTES = 16;

const scryptAsync = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

const paramsString = (p: ScryptParams): string => `N=${p.N},r=${p.r},p=${p.p}`;

const sameParams = (a: ScryptParams, b: ScryptParams): boolean =>
  a.N === b.N && a.r === b.r && a.p === b.p && a.keylen === b.keylen;

/**
 * Hash a password into the storage string `params$salt$hash` (hex salt/hash).
 * The params half is `N=32768,r=8,p=1` — self-describing so verify can use the
 * stored cost and flag `needsRehash` when the defaults change.
 */
export async function hashPassword(password: string, params: ScryptParams = DEFAULT_SCRYPT_PARAMS): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = await scryptAsync(password, salt, params.keylen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: SCRYPT_MAXMEM,
  });
  return `${paramsString(params)}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export interface ParsedScryptHash {
  params: ScryptParams;
  salt: Buffer;
  hash: Buffer;
}

/** Parse `params$salt$hash`; null on any malformed/unsupported input. */
export function parseScryptHash(stored: string): ParsedScryptHash | null {
  if (typeof stored !== 'string') return null;
  const parts = stored.split('$');
  if (parts.length !== 3) return null;
  const m = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(parts[0]!);
  if (!m) return null;
  const N = Number(m[1]);
  const r = Number(m[2]);
  const p = Number(m[3]);
  if (!Number.isInteger(N) || N < 2 || (N & (N - 1)) !== 0 || N > 1 << 20) return null;
  if (!Number.isInteger(r) || r < 1 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) return null;
  const salt = Buffer.from(parts[1]!, 'hex');
  const hash = Buffer.from(parts[2]!, 'hex');
  if (salt.length !== SCRYPT_SALT_BYTES || hash.length < 16 || hash.length > 128) return null;
  return { params: { N, r, p, keylen: hash.length }, salt, hash };
}

export interface PasswordVerifyResult {
  ok: boolean;
  /** True when the stored params differ from the current defaults (rehash on login). */
  needsRehash: boolean;
}

/** Verify a password against a stored scrypt string; never throws on bad input. */
export async function verifyPassword(
  password: string,
  stored: string,
  current: ScryptParams = DEFAULT_SCRYPT_PARAMS,
): Promise<PasswordVerifyResult> {
  const parsed = parseScryptHash(stored);
  if (!parsed) return { ok: false, needsRehash: false };
  const derived = await scryptAsync(password, parsed.salt, parsed.params.keylen, {
    N: parsed.params.N,
    r: parsed.params.r,
    p: parsed.params.p,
    maxmem: SCRYPT_MAXMEM,
  });
  const ok = derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
  return { ok, needsRehash: ok && !sameParams(parsed.params, current) };
}

/**
 * Fixed scrypt string verified for an unknown login so its timing matches a
 * known login (±20%, requirements:210 AC2). Precomputed for the default params.
 */
const DUMMY_PASSWORD = 'sched-dummy-password-0000000000';
const DEFAULT_DUMMY_HASH =
  'N=32768,r=8,p=1$9bb18359244abeb351a3ab657349d0a4$dc801d7f2288cbe66782e3be247fc1962bcaf103904a224fae467df0326fed1a2072fb745c1218c12e4745e0ebff4cabe9f7435286a6454c74e1399fa5a2003c';
const dummyCache = new Map<string, Promise<string>>();

/** A dummy hash with the same cost as `params` (cached per params string). */
export function dummyHashFor(params: ScryptParams = DEFAULT_SCRYPT_PARAMS): Promise<string> {
  if (sameParams(params, DEFAULT_SCRYPT_PARAMS)) return Promise.resolve(DEFAULT_DUMMY_HASH);
  const key = `${paramsString(params)}|${params.keylen}`;
  let pending = dummyCache.get(key);
  if (!pending) {
    pending = hashPassword(DUMMY_PASSWORD, params);
    dummyCache.set(key, pending);
  }
  return pending;
}

// --- sessions (requirements:210, task:5828) ----------------------------------

export const SESSION_COOKIE = 'sched_session';
/** Idle TTL: 24h (now - lastSeenAt > idleMs → dead). */
export const SESSION_IDLE_MS = 86_400_000;
/** Absolute TTL: 7 days (expiresAt stored on the session). */
export const SESSION_ABSOLUTE_MS = 604_800_000;
/** lastSeenAt touch throttle: at most once per minute per session. */
export const SESSION_TOUCH_INTERVAL_MS = 60_000;

/** New opaque session token (256 bits, URL-safe) — storage keeps its sha256. */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export interface CreateSessionInput {
  userId: string;
  now: Date;
  ip: string | null;
  userAgent: string | null;
  idleMs?: number;
  absoluteMs?: number;
}

/** Create a server-side session row; returns the row plus the plaintext token. */
export async function createSession(
  storage: Storage,
  input: CreateSessionInput,
): Promise<{ session: SessionRecord; token: string }> {
  const token = newSessionToken();
  const absoluteMs = input.absoluteMs ?? SESSION_ABSOLUTE_MS;
  const session: SessionRecord = {
    id: randomUUID(),
    userId: input.userId,
    tokenHash: sha256Hex(token),
    createdAt: input.now,
    lastSeenAt: input.now,
    expiresAt: new Date(input.now.getTime() + absoluteMs),
    revokedAt: null,
    ip: input.ip,
    userAgent: input.userAgent === null ? null : input.userAgent.slice(0, 256),
  };
  await storage.createSession(session);
  return { session, token };
}

/** Extract the session cookie value from a request (null when absent/empty). */
export function sessionTokenFromCookie(req: IncomingMessage): string | null {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    const raw = part.slice(eq + 1).trim();
    if (raw.length === 0) return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export interface ResolveSessionOptions {
  now: Date;
  idleMs?: number;
}

/**
 * Validate a cookie token against storage: revoked / past absolute expiry /
 * idle > 24h / disabled owner all → null (fail-closed). Role/login/disabled
 * state come from the storage join on every call (requirements:209).
 */
export async function resolveSession(
  storage: Storage,
  token: string,
  opts: ResolveSessionOptions,
): Promise<SessionLookup | null> {
  const lookup = await storage.getSessionByHash(sha256Hex(token));
  if (!lookup) return null;
  const { session, subjectDisabledAt } = lookup;
  const nowMs = opts.now.getTime();
  if (session.revokedAt !== null) return null;
  // future-dated rows (clock jump / corrupted data) → fail-closed
  if (session.lastSeenAt.getTime() > nowMs) return null;
  if (session.expiresAt.getTime() <= nowMs) return null;
  const idleMs = opts.idleMs ?? SESSION_IDLE_MS;
  if (nowMs - session.lastSeenAt.getTime() > idleMs) return null;
  if (subjectDisabledAt) return null;
  return lookup;
}

// --- auth subject + priority resolution (requirements:209) -------------------

export type AuthMode = 'users' | 'keys' | 'both' | 'trusted-proxy' | 'none';

export type AuthSubject =
  | { kind: 'system'; role: 'admin'; actor: 'system' }
  | { kind: 'key'; role: Exclude<ApiKeyScope, 'trigger'>; actor: string; key: ApiKeyRecord }
  | { kind: 'trigger'; role: 'trigger'; actor: string; key: ApiKeyRecord; taskName: string }
  | { kind: 'user'; role: UserRole; actor: string; userId: string; login: string; sessionId: string }
  | { kind: 'proxy'; role: UserRole; actor: string; login: string }
  | { kind: 'anon' };

export interface AuthResolution {
  subject: AuthSubject;
  /** True when a session cookie was also present (audit detail.bothPresent). */
  bothPresent: boolean;
}

/** Per-process auth throttles (touch ≤1/min, used_after_revoke ≤1/min per key). */
export interface AuthThrottle {
  keyTouch: Map<string, number>;
  sessionTouch: Map<string, number>;
  usedAfterRevoke: Map<string, number>;
}

export function createAuthThrottle(): AuthThrottle {
  return { keyTouch: new Map(), sessionTouch: new Map(), usedAfterRevoke: new Map() };
}

const defaultThrottle = createAuthThrottle();

/** Bound the per-process throttle maps so long-lived hosts cannot leak memory. */
const THROTTLE_MAP_CAP = 10_000;
function throttlePrune(map: Map<string, number>, nowMs: number): void {
  if (map.size < THROTTLE_MAP_CAP) return;
  for (const [key, at] of map) {
    if (nowMs - at >= SESSION_TOUCH_INTERVAL_MS) map.delete(key);
  }
}

/** True when `id` was not touched within the last 60s (does NOT record yet). */
function throttleAllows(map: Map<string, number>, id: string, nowMs: number): boolean {
  throttlePrune(map, nowMs);
  const last = map.get(id);
  return last === undefined || nowMs - last >= SESSION_TOUCH_INTERVAL_MS;
}

/** Record a successful touch so the throttle reports it (only after the write landed). */
function throttleMark(map: Map<string, number>, id: string, nowMs: number): void {
  map.set(id, nowMs);
}

const ROLE_SET: readonly UserRole[] = ['admin', 'operator', 'viewer'];

function ipOf(req: IncomingMessage): string | null {
  return (req.socket as { remoteAddress?: string } | undefined)?.remoteAddress ?? null;
}

export interface ResolveAuthOptions {
  storage: Storage;
  mode: AuthMode;
  now: () => Date;
  /** SCHED_ADMIN_KEY (plaintext from env); constant-time compare. */
  adminKey?: string;
  session?: { idleMs?: number };
  /** Trusted-proxy verification hook (wired by the config layer, task:5831). */
  trustedProxy?: (req: IncomingMessage) => { login: string; role: UserRole } | null;
  throttle?: AuthThrottle;
  /** Audit sink for key.used_after_revoke (throttled ≤1/min per key). */
  onAudit?: (entry: { action: string; actor: string | null; detail: Record<string, unknown> }) => void | Promise<void>;
}

/**
 * Resolve the request subject by the priority table (requirements:209):
 *   Bearer SCHED_ADMIN_KEY / ApiKey (role or trigger) → cookie session →
 *   trusted-proxy → anon.
 * A present-but-invalid Bearer ALWAYS fails closed (401) — the cookie never
 * rescues it. Key lookup is sha256(bearer); revoked/expired/disabled-owner keys
 * are anon, and a revoked-key hit is audited ≤1/min per key.
 */
export async function resolveAuth(req: IncomingMessage, opts: ResolveAuthOptions): Promise<AuthResolution> {
  const now = opts.now();
  const nowMs = now.getTime();
  const throttle = opts.throttle ?? defaultThrottle;
  const cookieToken = sessionTokenFromCookie(req);
  const bothPresent = cookieToken !== null;
  const bearer = bearerOf(req);
  const anon: AuthResolution = { subject: { kind: 'anon' }, bothPresent };

  if (opts.mode === 'none') {
    return { subject: { kind: 'system', role: 'admin', actor: 'system' }, bothPresent };
  }

  if (bearer !== null) {
    // 1. SCHED_ADMIN_KEY — always admin in keys/both; ignored in users/trusted-proxy.
    if (opts.adminKey && (opts.mode === 'keys' || opts.mode === 'both') && constantTimeEqualString(bearer, opts.adminKey)) {
      return { subject: { kind: 'system', role: 'admin', actor: 'system' }, bothPresent };
    }
    // 2. ApiKey (role or trigger) — only when key auth is enabled for this mode.
    if (opts.mode === 'keys' || opts.mode === 'both') {
      const lookup = await opts.storage.getApiKeyByHash(sha256Hex(bearer));
      if (!lookup) return anon;
      const { key } = lookup;
      const expired = key.expiresAt !== null && key.expiresAt.getTime() <= nowMs;
      if (key.revokedAt !== null || expired || lookup.subjectDisabledAt) {
        if (
          key.revokedAt !== null &&
          opts.onAudit &&
          throttleAllows(throttle.usedAfterRevoke, key.id, nowMs)
        ) {
          await opts.onAudit({
            action: 'key.used_after_revoke',
            actor: key.id,
            detail: {
              kind: 'key',
              actorId: key.id,
              targetType: 'key',
              targetId: key.id,
              result: 'revoked',
              ip: ipOf(req),
              bothPresent,
            },
          });
          throttleMark(throttle.usedAfterRevoke, key.id, nowMs);
        }
        return anon;
      }
      if (throttleAllows(throttle.keyTouch, key.id, nowMs)) {
        await opts.storage.touchApiKey(key.id, now);
        throttleMark(throttle.keyTouch, key.id, nowMs);
      }
      if (key.scope === 'trigger') {
        // fail-closed on a corrupt storage row: a trigger key without a task is inert
        if (typeof key.taskName !== 'string' || key.taskName.length === 0) return anon;
        return {
          subject: { kind: 'trigger', role: 'trigger', actor: key.id, key, taskName: key.taskName },
          bothPresent,
        };
      }
      if (!ROLE_SET.includes(key.scope)) return anon;
      return { subject: { kind: 'key', role: key.scope, actor: key.id, key }, bothPresent };
    }
    // Bearer present but this mode does not accept keys → fail-closed.
    return anon;
  }

  // 3. Cookie session (only users/both issue cookie sessions).
  if ((opts.mode === 'users' || opts.mode === 'both') && cookieToken !== null) {
    const lookup = await resolveSession(opts.storage, cookieToken, { now, ...(opts.session ?? {}) });
    if (!lookup) return anon;
    if (!ROLE_SET.includes(lookup.role)) return anon;
    if (throttleAllows(throttle.sessionTouch, lookup.session.id, nowMs)) {
      await opts.storage.touchSession(lookup.session.id, now);
      throttleMark(throttle.sessionTouch, lookup.session.id, nowMs);
    }
    return {
      subject: {
        kind: 'user',
        role: lookup.role,
        actor: lookup.session.userId,
        userId: lookup.session.userId,
        login: lookup.login,
        sessionId: lookup.session.id,
      },
      bothPresent,
    };
  }

  // 4. trusted-proxy (no bearer, no cookie; signature/cidrs/nonce verified by the hook).
  if (opts.mode === 'trusted-proxy' && opts.trustedProxy) {
    const verified = opts.trustedProxy(req);
    if (verified && ROLE_SET.includes(verified.role)) {
      return {
        subject: { kind: 'proxy', role: verified.role, actor: `proxy:${verified.login}`, login: verified.login },
        bothPresent,
      };
    }
  }
  return anon;
}

// --- CSRF for cookie-auth (requirements:212, task:5828) ----------------------

export type CsrfVerdict = 'ok' | 'csrf';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF rule (requirements:212 AC5): cookie-authenticated mutations (POST/PUT/
 * DELETE) must carry `Origin` equal to `scheme://host` of the request — missing,
 * `null` or foreign Origin → 403 csrf. Bearer requests need no Origin; GET never
 * mutates. `expectedOrigin` lets the config layer pass https behind a trusted
 * proxy; default is derived from the request socket + Host header.
 */
/**
 * Subject-agnostic same-origin check for mutating requests: Origin must be
 * present and equal `expectedOrigin` (or scheme://host when omitted).
 */
export function originVerdict(req: IncomingMessage, expectedOrigin?: string): CsrfVerdict {
  const method = (req.method ?? 'GET').toUpperCase();
  if (!MUTATING_METHODS.has(method)) return 'ok';
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || origin === 'null') return 'csrf';
  const host = req.headers.host;
  if (expectedOrigin === undefined && (typeof host !== 'string' || host.length === 0)) return 'csrf';
  const scheme = (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? 'https' : 'http';
  const expected = expectedOrigin ?? `${scheme}://${host ?? ''}`;
  return origin.toLowerCase() === expected.toLowerCase() ? 'ok' : 'csrf';
}

/** CSRF verdict for a resolved subject: only cookie-auth users are subject to it. */
export function csrfVerdict(req: IncomingMessage, subject: AuthSubject, expectedOrigin?: string): CsrfVerdict {
  if (subject.kind !== 'user') return 'ok'; // CSRF is a cookie-auth concern (Bearer/proxy are exempt by design)
  return originVerdict(req, expectedOrigin);
}

/** Set-Cookie value for a live session (HttpOnly, SameSite=Lax, Secure on https). */
export function sessionCookie(token: string, opts: { path?: string; secure?: boolean } = {}): string {
  const path = opts.path ?? '/';
  return `${SESSION_COOKIE}=${token}; Path=${path}; HttpOnly; SameSite=Lax${opts.secure ? '; Secure' : ''}`;
}

/** Set-Cookie value that clears the session cookie (logout). */
export function clearSessionCookie(opts: { path?: string; secure?: boolean } = {}): string {
  const path = opts.path ?? '/';
  return `${SESSION_COOKIE}=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax${opts.secure ? '; Secure' : ''}`;
}
