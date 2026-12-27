import { randomBytes, randomUUID } from 'node:crypto';
import type { ApiKeyRecord, ApiKeyScope } from '@schedjs/core';
import { sha256Hex } from './auth.js';

/**
 * Shared API-key minting contract (requirements:211, task:5830): used by both
 * the admin API `POST /keys` route and the local CLI (`sched keys create`), so
 * validation, TTL defaults, prefix scheme and hash layout cannot drift apart.
 */
export const ROLE_KEY_DEFAULT_TTL_MS = 90 * 86_400_000;

/** Validation failure of a key request; `status` mirrors the HTTP contract (400/403). */
export class ApiKeySpecError extends Error {
  readonly status: 400 | 403;

  constructor(status: 400 | 403, message: string) {
    super(message);
    this.name = 'ApiKeySpecError';
    this.status = status;
  }
}

export interface ApiKeySpec {
  label: string;
  scope: ApiKeyScope;
  taskName: string | null;
  expiresAt: Date | null;
  /** True only when the caller explicitly asked for "no expiry" (expiresAt:null). */
  noExpiry: boolean;
}

export interface ParseApiKeySpecOptions {
  now: Date;
  /** Explicit no-expiry (`expiresAt: null`) is an admin-only privilege (requirements:211). */
  allowNoExpiry: boolean;
  /** /tokens alias forces scope=trigger regardless of what the body says. */
  scopeOverride?: ApiKeyScope;
}

export function parseApiKeySpec(body: Record<string, unknown>, opts: ParseApiKeySpecOptions): ApiKeySpec {
  const scopeRaw = opts.scopeOverride ?? body.scope;
  if (typeof scopeRaw !== 'string' || !['trigger', 'viewer', 'operator', 'admin'].includes(scopeRaw)) {
    throw new ApiKeySpecError(400, 'scope must be trigger|viewer|operator|admin');
  }
  const scope = scopeRaw as ApiKeyScope;
  const label = body.label;
  if (typeof label !== 'string' || label.trim().length === 0) {
    throw new ApiKeySpecError(400, 'label must be a non-empty string');
  }
  let taskName: string | null = null;
  if (scope === 'trigger') {
    if (typeof body.taskName !== 'string' || body.taskName.trim().length === 0) {
      throw new ApiKeySpecError(400, 'taskName is required for scope=trigger');
    }
    taskName = body.taskName.trim();
  } else if (body.taskName !== undefined && body.taskName !== null) {
    throw new ApiKeySpecError(400, 'taskName is only allowed for scope=trigger');
  }
  let expiresAt: Date | null =
    scope === 'trigger' ? null : new Date(opts.now.getTime() + ROLE_KEY_DEFAULT_TTL_MS);
  let noExpiry = false;
  if ('expiresAt' in body) {
    const raw = body.expiresAt;
    if (raw === null) {
      if (scope === 'trigger') {
        // trigger keys are unbounded by default — explicit null is not a privilege
        expiresAt = null;
      } else {
        if (!opts.allowNoExpiry) throw new ApiKeySpecError(403, 'forbidden');
        expiresAt = null;
        noExpiry = true;
      }
    } else if (typeof raw === 'string') {
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) {
        throw new ApiKeySpecError(400, `invalid expiresAt '${raw}' (expected ISO-8601)`);
      }
      if (d.getTime() <= opts.now.getTime()) {
        throw new ApiKeySpecError(400, `expiresAt '${raw}' must be in the future`);
      }
      expiresAt = d;
    } else if (raw !== undefined) {
      throw new ApiKeySpecError(400, 'expiresAt must be an ISO-8601 string or null');
    }
  }
  return { label, scope, taskName, expiresAt, noExpiry };
}

/**
 * Mint a key record from a parsed spec: one product prefix (`sched_`) for
 * every key — trigger and role keys are told apart by `scope` in storage, not
 * by the token string — + 32 random bytes base64url; storage gets sha256 only
 * and the plaintext is returned exactly once. `prefix` = first 8 chars of the secret.
 */
export function mintApiKey(
  spec: ApiKeySpec,
  opts: { now: Date; createdBy: string | null },
): { key: ApiKeyRecord; plaintext: string } {
  const secret = randomBytes(32).toString('base64url');
  const plaintext = `sched_${secret}`;
  const key: ApiKeyRecord = {
    id: randomUUID(),
    label: spec.label,
    keyHash: sha256Hex(plaintext),
    prefix: secret.slice(0, 8),
    scope: spec.scope,
    taskName: spec.taskName,
    subjectUserId: null,
    createdBy: opts.createdBy,
    createdAt: opts.now,
    expiresAt: spec.expiresAt,
    revokedAt: null,
    lastUsedAt: null,
  };
  return { key, plaintext };
}
