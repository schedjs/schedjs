import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Storage, TriggerToken } from '@schedjs/core';

/**
 * Result of the admin-API auth gate (K12). `admin` = SCHED_ADMIN_KEY (or dev
 * mode with no key configured); `token` = a live TriggerToken bound to one
 * task; `anon` = missing/wrong/expired/revoked credentials → 401.
 */
export type AuthResult =
  | { kind: 'admin' }
  | { kind: 'token'; token: TriggerToken }
  | { kind: 'anon' };

/** sha256 hex — what storage keeps for a trigger token (plaintext never stored). */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** New opaque trigger-token plaintext (URL-safe, 256 bits). */
export function newTokenPlaintext(): string {
  return randomBytes(32).toString('base64url');
}

function constantTimeEqualString(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function bearerOf(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  const value = header.slice('Bearer '.length);
  return value.length > 0 ? value : null;
}

/**
 * Async auth gate (K12): admin key is checked FIRST (constant-time), then the
 * Bearer value is hashed (sha256) and looked up by UNIQUE token_hash; a token
 * that is revoked or past expiresAt is `anon`. No apiKey configured = dev
 * mode: the API is open and tokens are not checked.
 */
export async function resolveAuth(
  req: IncomingMessage,
  opts: { apiKey?: string; storage: Storage; now: () => Date },
): Promise<AuthResult> {
  if (!opts.apiKey) return { kind: 'admin' };
  const header = req.headers.authorization;
  if (typeof header === 'string' && constantTimeEqualString(header, `Bearer ${opts.apiKey}`)) {
    return { kind: 'admin' };
  }
  const bearer = bearerOf(req);
  if (bearer === null) return { kind: 'anon' };
  const token = await opts.storage.getTriggerTokenByHash(sha256Hex(bearer));
  if (!token) return { kind: 'anon' };
  if (token.revokedAt !== null) return { kind: 'anon' };
  if (token.expiresAt !== null && token.expiresAt.getTime() <= opts.now().getTime()) return { kind: 'anon' };
  return { kind: 'token', token };
}
