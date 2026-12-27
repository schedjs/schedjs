import type { ApiKeyRecord, UserRecord } from '@schedjs/core';

/** Wire view of a user — NEVER the password hash (requirements:210). */
export const userView = (u: UserRecord) => ({
  id: u.id,
  login: u.login,
  role: u.role,
  createdAt: u.createdAt,
  disabledAt: u.disabledAt,
  lastLoginAt: u.lastLoginAt,
});

/** Wire view of an API key — NEVER the key hash or plaintext (requirements:211). */
export const apiKeyView = (k: ApiKeyRecord) => ({
  id: k.id,
  label: k.label,
  prefix: k.prefix,
  scope: k.scope,
  taskName: k.taskName,
  subjectUserId: k.subjectUserId,
  createdBy: k.createdBy,
  createdAt: k.createdAt,
  expiresAt: k.expiresAt,
  revokedAt: k.revokedAt,
  lastUsedAt: k.lastUsedAt,
});

/** Legacy /tokens view of a scope=trigger key (requirements:211 alias). */
export const triggerApiKeyView = (k: ApiKeyRecord) => ({
  id: k.id,
  taskName: k.taskName ?? '',
  label: k.label,
  createdAt: k.createdAt,
  expiresAt: k.expiresAt,
  revokedAt: k.revokedAt,
  lastUsedAt: k.lastUsedAt,
});
