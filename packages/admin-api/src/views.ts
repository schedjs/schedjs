import type {
  ApiKeyRecord,
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
  UserRecord,
} from '@schedjs/core';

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
/** Wire view of an outbound subscription — never secret/previousSecret/presetConfig (C13). */
export const subscriptionView = (s: OutboundSubscriptionRecord) => ({
  id: s.id,
  url: s.url,
  types: s.types,
  taskNames: s.taskNames,
  externalIds: s.externalIds,
  headers: s.headers === null ? [] : Object.keys(s.headers),
  allowPrivate: s.allowPrivate,
  timeoutMs: s.timeoutMs,
  paused: s.paused,
  disabled: s.disabled,
  disabledBy: s.disabledBy,
  disabledAt: s.disabledAt,
  enabledAt: s.enabledAt,
  lastDeliveredAt: s.lastDeliveredAt,
  preset: s.preset,
  fileManaged: s.fileManaged,
  dedupKey: s.dedupKey,
  hasSecret: true,
  previousSecretExpiresAt: s.previousSecretExpiresAt,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
});

/** Wire view of one outbound event (C13). */
export const eventView = (e: OutboundEventRecord) => ({
  id: e.id,
  type: e.type,
  contractVersion: e.contractVersion,
  occurredAt: e.occurredAt,
  taskName: e.taskName,
  scheduleId: e.scheduleId,
  externalId: e.externalId,
  runId: e.runId,
  payload: e.payload,
  fanoutDone: e.fanoutDone,
  fanoutAttempts: e.fanoutAttempts,
  createdAt: e.createdAt,
});

/** Wire view of one outbound delivery without attemptLog/lease (C13 DeliverySummary). */
export const deliverySummaryView = (d: OutboundDeliveryRecord) => ({
  id: d.id,
  eventId: d.eventId,
  subscriptionId: d.subscriptionId,
  status: d.status,
  reason: d.reason,
  attempts: d.attempts,
  resubmitCount: d.resubmitCount,
  nextAttemptAt: d.nextAttemptAt,
  lastStatusCode: d.lastStatusCode,
  lastError: d.lastError,
  createdAt: d.createdAt,
  resubmittedAt: d.resubmittedAt,
  finishedAt: d.finishedAt,
});

/** DeliveryDetail = DeliverySummary + attemptLog + event snapshot (null when pruned). */
export const deliveryDetailView = (
  d: OutboundDeliveryRecord,
  event: OutboundEventRecord | null,
) => ({
  ...deliverySummaryView(d),
  attemptLog: d.attemptLog,
  event:
    event === null
      ? null
      : { id: event.id, type: event.type, occurredAt: event.occurredAt, payload: event.payload },
});

export const triggerApiKeyView = (k: ApiKeyRecord) => ({
  id: k.id,
  taskName: k.taskName ?? '',
  label: k.label,
  createdAt: k.createdAt,
  expiresAt: k.expiresAt,
  revokedAt: k.revokedAt,
  lastUsedAt: k.lastUsedAt,
});
