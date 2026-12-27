import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { SessionRecord, Storage, UserRecord, UserRole } from '@schedjs/core';
import {
  DEFAULT_SCRYPT_PARAMS,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  createAuthThrottle,
  createSession,
  csrfVerdict,
  dummyHashFor,
  hashPassword,
  resolveAuth,
  verifyPassword,
  type AuthMode,
  type AuthResolution,
  type AuthSubject,
  type ScryptParams,
} from './auth.js';
import { HttpError, badRequest, lastAdmin, notFound, tooManyRequests, unauthorized } from '../errors.js';

// plain login (3-64 chars) or an email address (e.g. vitya.kuznetsov@gmail.com)
const LOGIN_RE = /^(?:[a-z0-9._-]{3,64}|[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/;
const LOGIN_MAX_LENGTH = 254;
export const MIN_PASSWORD_LENGTH = 12;

// --- login rate limit (requirements:210 AC6, task:5828) ----------------------

export interface LoginRateLimitOptions {
  windowMs: number;
  maxFailures: number;
  baseLockMs: number;
  maxLockMs: number;
}

const DEFAULT_RATE_LIMIT: LoginRateLimitOptions = {
  windowMs: 60_000,
  maxFailures: 5,
  baseLockMs: 60_000,
  maxLockMs: 900_000,
};

interface RateBucket {
  failures: number[];
  /** Attempts currently in flight (checked out, not yet failed/succeeded). */
  pending: number;
  lockedUntil: number | null;
}

export interface LoginRateLimiter {
  check(key: string, nowMs: number): { allowed: boolean; retryAfterSec?: number };
  /**
   * Reserve an attempt before the expensive scrypt: counts in-flight attempts
   * toward the limit so a burst of concurrent requests cannot slip past 5/60s.
   */
  begin(key: string, nowMs: number): { allowed: boolean; retryAfterSec?: number };
  fail(key: string, nowMs: number): void;
  /** Release a reserved attempt that neither failed nor succeeded (unexpected error). */
  cancel(key: string): void;
  reset(key: string): void;
}

/**
 * Sliding-window login limiter, in-process (documented limit: multi-replica
 * deployments should use keys/trusted-proxy modes). 5 failures per (login, ip)
 * within 60s → lock 60 * 2^(n-5) s, capped at 900s. A lock expiry or a
 * successful login resets the bucket.
 */
export function createLoginRateLimiter(opts: Partial<LoginRateLimitOptions> = {}): LoginRateLimiter {
  const o = { ...DEFAULT_RATE_LIMIT, ...opts };
  const buckets = new Map<string, RateBucket>();
  const prune = (b: RateBucket, nowMs: number): void => {
    b.failures = b.failures.filter((t) => nowMs - t < o.windowMs);
  };
  const gate = (key: string, nowMs: number, reserve: boolean): { allowed: boolean; retryAfterSec?: number } => {
    const b = buckets.get(key);
    if (!b) {
      if (reserve) buckets.set(key, { failures: [], pending: 1, lockedUntil: null });
      return { allowed: true };
    }
    if (b.lockedUntil !== null) {
      if (nowMs < b.lockedUntil) {
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((b.lockedUntil - nowMs) / 1000)) };
      }
      // lock expired → reset the bucket
      buckets.delete(key);
      if (reserve) buckets.set(key, { failures: [], pending: 1, lockedUntil: null });
      return { allowed: true };
    }
    prune(b, nowMs);
    // failures + still-in-flight attempts count against the 5/60s budget
    if (reserve && b.failures.length + b.pending >= o.maxFailures) {
      const oldest = b.failures[0] ?? nowMs;
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((oldest + o.windowMs - nowMs) / 1000)) };
    }
    if (b.failures.length === 0 && b.pending === 0) {
      buckets.delete(key);
      if (reserve) buckets.set(key, { failures: [], pending: 1, lockedUntil: null });
      return { allowed: true };
    }
    if (reserve) {
      // keep the in-process bucket map bounded: sweep dead buckets at the cap
      if (buckets.size >= 10_000) {
        for (const [k, other] of buckets) {
          if (other.pending === 0 && other.lockedUntil === null) {
            const alive = other.failures.some((t) => nowMs - t < o.windowMs);
            if (!alive) buckets.delete(k);
          }
        }
      }
      b.pending += 1;
    }
    return { allowed: true };
  };
  return {
    check(key, nowMs) {
      return gate(key, nowMs, false);
    },
    begin(key, nowMs) {
      return gate(key, nowMs, true);
    },
    fail(key, nowMs) {
      let b = buckets.get(key);
      if (!b) {
        b = { failures: [], pending: 0, lockedUntil: null };
        buckets.set(key, b);
      }
      if (b.pending > 0) b.pending -= 1;
      prune(b, nowMs);
      b.failures.push(nowMs);
      if (b.failures.length >= o.maxFailures) {
        const lockMs = Math.min(
          o.baseLockMs * 2 ** (b.failures.length - o.maxFailures),
          o.maxLockMs,
        );
        b.lockedUntil = nowMs + lockMs;
      }
    },
    cancel(key) {
      const b = buckets.get(key);
      if (!b) return;
      if (b.pending > 0) b.pending -= 1;
      if (b.failures.length === 0 && b.pending === 0 && b.lockedUntil === null) buckets.delete(key);
    },
    reset(key) {
      buckets.delete(key);
    },
  };
}

// --- audit detail (requirements:210, task:5828) ------------------------------

export type AuditKind = 'user' | 'key' | 'token' | 'proxy' | 'anonymous' | 'system';

export interface AuditDetailInput {
  kind: AuditKind;
  actorId?: string | null;
  targetType?: string;
  targetId?: string | null;
  result?: string;
  ip?: string | null;
  bothPresent?: boolean;
  extra?: Record<string, unknown>;
}

/** Build the detail JSON persisted in source_audit.detail — never secrets. */
export function auditDetail(input: AuditDetailInput): Record<string, unknown> {
  const out: Record<string, unknown> = { kind: input.kind, actorId: input.actorId ?? null };
  if (input.targetType !== undefined) out.targetType = input.targetType;
  if (input.targetId !== undefined) out.targetId = input.targetId;
  if (input.result !== undefined) out.result = input.result;
  out.ip = input.ip ?? null;
  if (input.bothPresent !== undefined) out.bothPresent = input.bothPresent;
  if (input.extra) Object.assign(out, input.extra);
  return out;
}

export function actorKind(actor: string | null): AuditKind {
  if (actor === null) return 'anonymous';
  if (actor === 'system') return 'system';
  if (actor.startsWith('proxy:')) return 'proxy';
  return 'user';
}

// --- service (task:5828) ------------------------------------------------------

export interface AuthServiceOptions {
  storage: Storage;
  mode: AuthMode;
  now?: () => Date;
  session?: { idleMs?: number; absoluteMs?: number };
  scryptParams?: ScryptParams;
  rateLimit?: Partial<LoginRateLimitOptions>;
  adminKey?: string;
  trustedProxy?: (req: IncomingMessage) => { login: string; role: UserRole } | null;
}

export interface AuditContext {
  actor?: string | null;
  ip?: string | null;
}

export interface AuthService {
  login(input: {
    login: string;
    password: string;
    ip: string;
    userAgent?: string | null;
  }): Promise<{ user: UserRecord; token: string; session: SessionRecord }>;
  logout(input: { sessionId: string; actor?: string | null; ip?: string | null }): Promise<void>;
  createUser(input: {
    login: string;
    password: string;
    role: UserRole;
    actor?: string | null;
    ip?: string | null;
  }): Promise<UserRecord>;
  setRole(input: { id: string; role: UserRole; actor?: string | null; ip?: string | null }): Promise<UserRecord>;
  setDisabled(input: { id: string; disabled: boolean; actor?: string | null; ip?: string | null }): Promise<UserRecord>;
  setPassword(input: { id: string; password: string; actor?: string | null; ip?: string | null }): Promise<void>;
  revokeSession(input: { id: string; actor?: string | null; ip?: string | null }): Promise<void>;
  revokeUserSessions(input: { userId: string; actor?: string | null; ip?: string | null }): Promise<number>;
  countActiveAdmins(): Promise<number>;
  pruneAudit(before: Date): Promise<number>;
  resolve(req: IncomingMessage): Promise<AuthResolution>;
  csrfVerdict(req: IncomingMessage, subject: AuthSubject, expectedOrigin?: string): 'ok' | 'csrf';
  recordAudit(input: { action: string; actor: string | null; detail: Record<string, unknown> }): Promise<void>;
}

function assertLogin(login: string): void {
  if (typeof login !== 'string' || login.length > LOGIN_MAX_LENGTH || !LOGIN_RE.test(login)) {
    throw badRequest('login must match ^[a-z0-9._-]{3,64}$ or be an email address (max 254 chars)');
  }
}

function assertPassword(password: string): void {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw badRequest(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
}

function assertRole(role: UserRole): void {
  if (role !== 'admin' && role !== 'operator' && role !== 'viewer') {
    throw badRequest('role must be admin|operator|viewer');
  }
}

const isActiveAdmin = (u: UserRecord): boolean => u.role === 'admin' && u.disabledAt === null;

/**
 * Auth service layer (task:5828): scrypt passwords + rehash, server sessions
 * with idle/absolute TTL and revocation ordering, login rate-limit, audit
 * events, last-admin invariant and the resolveAuth/csrf glue for routes (5829).
 */
export function createAuthService(options: AuthServiceOptions): AuthService {
  const { storage, mode } = options;
  const clock = options.now ?? (() => new Date());
  const params = options.scryptParams ?? DEFAULT_SCRYPT_PARAMS;
  const idleMs = options.session?.idleMs ?? SESSION_IDLE_MS;
  const absoluteMs = options.session?.absoluteMs ?? SESSION_ABSOLUTE_MS;
  const rateLimit = createLoginRateLimiter(options.rateLimit ?? {});
  const throttle = createAuthThrottle();

  const recordAudit: AuthService['recordAudit'] = async (input) => {
    await storage.appendAudit({
      action: input.action,
      actor: input.actor,
      detail: JSON.stringify(input.detail),
    });
  };

  const loadUser = async (id: string): Promise<UserRecord> => {
    const user = await storage.getUserById(id);
    if (!user) throw notFound();
    return user;
  };

  const service: AuthService = {
    async login({ login, password, ip, userAgent = null }) {
      const now = clock();
      const nowMs = now.getTime();
      const bucketKey = `${login}|${ip}`;
      // begin reserves the attempt BEFORE scrypt, so concurrent guesses cannot
      // race past the 5-failures/60s budget (each in-flight attempt counts).
      const gate = rateLimit.begin(bucketKey, nowMs);
      if (!gate.allowed) throw tooManyRequests(gate.retryAfterSec ?? 1);
      let settled = false;
      const fail = (): void => {
        settled = true;
        rateLimit.fail(bucketKey, nowMs);
      };
      try {
        const user = await storage.getUserByLogin(login);
        if (!user) {
          // unknown login: one scrypt against the dummy hash → same timing as a real one
          await verifyPassword(password, await dummyHashFor(params), params);
          fail();
          await recordAudit({
            action: 'auth.login.fail',
            actor: null,
            detail: auditDetail({ kind: 'anonymous', actorId: null, targetType: 'user', targetId: null, result: 'fail', ip }),
          });
          throw unauthorized();
        }

        const verified = await verifyPassword(password, user.passwordHash, params);
        if (!verified.ok || user.disabledAt !== null) {
          fail();
          await recordAudit({
            action: 'auth.login.fail',
            actor: null,
            detail: auditDetail({ kind: 'anonymous', actorId: null, targetType: 'user', targetId: user.id, result: 'fail', ip }),
          });
          throw unauthorized();
        }

        const nextHash = verified.needsRehash ? await hashPassword(password, params) : user.passwordHash;
        const updated: UserRecord = { ...user, passwordHash: nextHash, lastLoginAt: now };
        // rehash/lastLoginAt only — sessions survive (requirements:210)
        await storage.updateUser(updated);
        const { session, token } = await createSession(storage, {
          userId: user.id,
          now,
          ip,
          userAgent,
          idleMs,
          absoluteMs,
        });
        await recordAudit({
          action: 'auth.login.ok',
          actor: user.id,
          detail: auditDetail({ kind: 'user', actorId: user.id, targetType: 'session', targetId: session.id, result: 'ok', ip }),
        });
        // a successful login clears the failure history (only after it really succeeded)
        rateLimit.reset(bucketKey);
        settled = true;
        return { user: updated, token, session };
      } catch (err) {
        if (!settled) rateLimit.cancel(bucketKey);
        throw err;
      }
    },

    async logout({ sessionId, actor = null, ip = null }) {
      const now = clock();
      await storage.revokeSession(sessionId, now);
      await recordAudit({
        action: 'auth.logout',
        actor,
        detail: auditDetail({ kind: actorKind(actor), actorId: actor, targetType: 'session', targetId: sessionId, result: 'ok', ip }),
      });
    },

    async createUser({ login, password, role, actor = null, ip = null }) {
      assertLogin(login);
      assertPassword(password);
      assertRole(role);
      if (await storage.getUserByLogin(login)) throw new HttpError(409, 'login-exists');
      const now = clock();
      const user: UserRecord = {
        id: randomUUID(),
        login,
        passwordHash: await hashPassword(password, params),
        role,
        createdAt: now,
        disabledAt: null,
        lastLoginAt: null,
      };
      await storage.createUser(user);
      await recordAudit({
        action: 'user.create',
        actor,
        detail: auditDetail({ kind: actorKind(actor), actorId: actor, targetType: 'user', targetId: user.id, result: role, ip }),
      });
      return user;
    },

    async setRole({ id, role, actor = null, ip = null }) {
      assertRole(role);
      const before = await loadUser(id);
      const next: UserRecord = { ...before, role };
      const removesAdmin = isActiveAdmin(before) && !isActiveAdmin(next);
      if (removesAdmin && (await service.countActiveAdmins()) <= 1) throw lastAdmin();
      // fail-safe order (requirements:210): revoke sessions FIRST, then the row.
      // If the second step fails, access is already lost (500) — never gained.
      await storage.revokeUserSessions(id, clock());
      await storage.updateUser(next);
      if (removesAdmin && (await service.countActiveAdmins()) === 0) {
        await storage.updateUser(before); // race: another admin was demoted concurrently — roll back
        // Sessions stay revoked: fail-safe ordering (requirements:210) — access is
        // already lost, never regained; a demote race costs a re-login, not rights.
        throw lastAdmin();
      }
      await recordAudit({
        action: 'user.role',
        actor,
        detail: auditDetail({ kind: actorKind(actor), actorId: actor, targetType: 'user', targetId: id, result: role, ip }),
      });
      return next;
    },

    async setDisabled({ id, disabled, actor = null, ip = null }) {
      const before = await loadUser(id);
      const next: UserRecord = { ...before, disabledAt: disabled ? clock() : null };
      const removesAdmin = isActiveAdmin(before) && !isActiveAdmin(next);
      if (removesAdmin && (await service.countActiveAdmins()) <= 1) throw lastAdmin();
      if (disabled) await storage.revokeUserSessions(id, clock());
      await storage.updateUser(next);
      if (removesAdmin && (await service.countActiveAdmins()) === 0) {
        await storage.updateUser(before);
        throw lastAdmin();
      }
      await recordAudit({
        action: disabled ? 'user.disable' : 'user.enable',
        actor,
        detail: auditDetail({ kind: actorKind(actor), actorId: actor, targetType: 'user', targetId: id, result: 'ok', ip }),
      });
      return next;
    },

    async setPassword({ id, password, actor = null, ip = null }) {
      assertPassword(password);
      const before = await loadUser(id);
      const passwordHash = await hashPassword(password, params);
      // fail-safe order: revoke sessions first, then write the new hash
      await storage.revokeUserSessions(id, clock());
      await storage.updateUser({ ...before, passwordHash });
      await recordAudit({
        action: 'user.password.reset',
        actor,
        detail: auditDetail({ kind: actorKind(actor), actorId: actor, targetType: 'user', targetId: id, result: 'ok', ip }),
      });
    },

    async revokeSession({ id, actor = null, ip = null }) {
      await storage.revokeSession(id, clock());
      await recordAudit({
        action: 'session.revoke',
        actor,
        detail: auditDetail({ kind: actorKind(actor), actorId: actor, targetType: 'session', targetId: id, result: 'ok', ip }),
      });
    },

    async revokeUserSessions({ userId, actor = null, ip = null }) {
      const revoked = await storage.revokeUserSessions(userId, clock());
      await recordAudit({
        action: 'session.revoke',
        actor,
        detail: auditDetail({
          kind: actorKind(actor),
          actorId: actor,
          targetType: 'user',
          targetId: userId,
          result: 'ok',
          ip,
          extra: { revoked },
        }),
      });
      return revoked;
    },

    async countActiveAdmins() {
      let count = 0;
      let offset = 0;
      for (;;) {
        const page = await storage.listUsers({ limit: 1000, offset });
        for (const u of page) if (isActiveAdmin(u)) count += 1;
        if (page.length < 1000) break;
        offset += page.length;
      }
      return count;
    },

    pruneAudit(before) {
      return storage.pruneAudit(before);
    },

    async resolve(req) {
      return resolveAuth(req, {
        storage,
        mode,
        now: clock,
        ...(options.adminKey !== undefined ? { adminKey: options.adminKey } : {}),
        session: { idleMs },
        ...(options.trustedProxy ? { trustedProxy: options.trustedProxy } : {}),
        throttle,
        onAudit: (entry) =>
          recordAudit({
            action: entry.action,
            actor: entry.actor,
            detail: entry.detail,
          }),
      });
    },

    csrfVerdict,
    recordAudit,
  };

  return service;
}
