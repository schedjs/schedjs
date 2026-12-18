import type { WebhookRecord } from './types.js';

/** Wire-safe webhook shape — no secret values, only `hasSecret` + the rotation deadline (K13). */
export type SanitizedWebhook = Omit<WebhookRecord, 'secret' | 'previousSecret'> & { hasSecret: boolean };

/**
 * Strip `secret` / `previousSecret` from a webhook before it leaves the process
 * (GET/list/MCP/UI, task:5550). `hasSecret` says whether a secret is set and
 * `previousSecretExpiresAt` tells the operator when the old one stops working.
 */
export function sanitizeWebhook(record: WebhookRecord): SanitizedWebhook {
  const { secret, previousSecret: _previousSecret, ...rest } = record;
  return { ...rest, hasSecret: secret.length > 0 };
}
