/**
 * Incoming-webhook ingestion pipeline (K3 steps 3–12, task:5562).
 *
 * Steps 1–2 (body cap, rate limit) belong to the ingress listener; this module
 * starts at step 3: auth (identical 401), JSON parse, deliveryId validation,
 * dedup, filter, template + inputSchema, recordDelivery and createDerivedSlot.
 * All status transitions are create-if-absent at ingest and CAS afterwards (K22).
 */

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { buildDerivedSlot, truncatePayload } from './engine.js';
import { validateInput } from './input-schema.js';
import { applyTemplate, matchesFilter } from './mapping.js';
import type { Storage } from './storage.js';
import type { DeliveryRecord } from './types.js';
import { extractDeliveryId, verifyWebhookSignature } from './verifiers.js';

export interface IngestRequest {
  hookId: string;
  rawBody: Buffer;
  rawHeaders: readonly string[];
  now?: Date;
}

export interface IngestResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface IngestOptions {
  now?: () => Date;
  /** Compared against when the hook id is unknown (constant-ish 401 timing, K3). */
  dummySecret?: string;
}

const DUMMY_SECRET = 'sched-dummy-webhook-secret';

/** rawHeaders → plain header map (duplicates kept as arrays for case-insensitive filter lookup). */
function headersFromRaw(rawHeaders: readonly string[]): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = rawHeaders[i]!;
    const value = rawHeaders[i + 1] ?? '';
    const existing = out[name];
    if (existing === undefined) out[name] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else out[name] = [existing, value];
  }
  return out;
}

const UNAUTHORIZED = { status: 401, body: { error: 'unauthorized' } };

/**
 * Run the K3 ingestion pipeline for one request (already body-capped and
 * rate-limited by the ingress listener). Never throws for client errors;
 * returns the HTTP status + body.
 */
export async function ingestWebhook(
  storage: Storage,
  req: IngestRequest,
  options: IngestOptions = {},
): Promise<IngestResponse> {
  try {
    return await ingestWebhookUnsafe(storage, req, options);
  } catch (err) {
    // K19/K20: a storage failure on ingest is a 503 (never a 500 with driver
    // text); a client retry is idempotent. Log only the message — no secrets.
    console.warn('[sched] webhook ingest storage error:', err instanceof Error ? err.message : String(err));
    return { status: 503, body: { error: 'storage error' } };
  }
}

async function ingestWebhookUnsafe(
  storage: Storage,
  req: IngestRequest,
  options: IngestOptions,
): Promise<IngestResponse> {
  const now = req.now ?? options.now?.() ?? new Date();
  const webhook = await storage.getWebhook(req.hookId);

  // Step 3–4: auth — unknown/disabled id and bad signature are indistinguishable:
  // same 401, same body, HMAC always computed (dummy secret for unknown ids).
  if (!webhook) {
    const dummy = options.dummySecret ?? DUMMY_SECRET;
    // Unconditional HMAC work regardless of headers: verifyWebhookSignature
    // short-circuits on a missing/duplicate header, while a known id computes at
    // least one HMAC — AC9 "близкое время" needs the unknown-id path to pay the
    // same baseline work (K3 step 3).
    createHmac('sha256', dummy).update(req.rawBody).digest();
    verifyWebhookSignature({
      provider: 'generic',
      secret: dummy,
      rawBody: req.rawBody,
      rawHeaders: req.rawHeaders,
      now,
    });
    return UNAUTHORIZED;
  }
  const verified = verifyWebhookSignature({
    provider: webhook.provider,
    providerConfig: webhook.providerConfig,
    secret: webhook.secret,
    previousSecret: webhook.previousSecret,
    previousSecretExpiresAt: webhook.previousSecretExpiresAt,
    rawBody: req.rawBody,
    rawHeaders: req.rawHeaders,
    now,
  });
  if (webhook.disabled || !verified.ok) return UNAUTHORIZED;

  // Step 5: JSON parse — 400 without recording.
  let parsed: unknown;
  try {
    parsed = JSON.parse(req.rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: { error: 'invalid json' } };
  }

  // Step 6: deliveryId (only after signature verification); invalid → 400.
  const deliveryId = extractDeliveryId(webhook.provider, req.rawHeaders, parsed);
  if (deliveryId === null) return { status: 400, body: { error: 'invalid delivery id' } };

  // Step 7: already seen → 200 duplicate, no further work.
  if (await storage.getDeliveryByKey(webhook.id, deliveryId)) {
    return { status: 200, body: { status: 'duplicate', deliveryId } };
  }

  const payloadFull = req.rawBody.toString('utf8');
  const payloadDigest = `sha256:${createHash('sha256').update(req.rawBody).digest('hex')}`;
  const payloadSize = req.rawBody.length;
  const headers = headersFromRaw(req.rawHeaders);
  const base: Omit<DeliveryRecord, 'status' | 'reason' | 'reasonCode' | 'scheduleId' | 'data' | 'payload'> = {
    id: randomUUID(),
    webhookId: webhook.id,
    deliveryId,
    receivedAt: now,
    payloadDigest,
    payloadSize,
  };

  async function recordTerminal(
    status: 'filtered' | 'rejected',
    reason: string | null,
    reasonCode: DeliveryRecord['reasonCode'],
  ): Promise<IngestResponse> {
    const recorded = await storage.recordDelivery({
      ...base,
      status,
      reason,
      reasonCode,
      payload: truncatePayload(payloadFull), // terminal at insert → ≤64 KB immediately (K5)
      scheduleId: null,
      data: null,
    });
    if (!recorded.created) return { status: 200, body: { status: 'duplicate', deliveryId } };
    if (status === 'filtered') return { status: 202, body: { status: 'filtered', deliveryId } };
    return { status: 422, body: { status: 'rejected', reason, reasonCode } };
  }

  // Step 8: filter — no match → filtered (202), no slot.
  if (webhook.filter !== null && !matchesFilter(webhook.filter, { headers, body: parsed })) {
    return recordTerminal('filtered', 'filter not matched', null);
  }

  // Step 9: template → data, then inputSchema validation (task from storage).
  const mapped = applyTemplate(webhook.template, { headers, body: parsed });
  const task = await storage.getTask(webhook.taskName);
  let data = mapped;
  if (task && task.inputSchema !== null && task.inputSchema !== undefined) {
    const res = validateInput(task.inputSchema as Record<string, unknown>, mapped);
    if (!res.ok) {
      const reason = res.issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ');
      return recordTerminal('rejected', reason, 'bad-schema');
    }
    data = res.data;
  }

  // Step 10: scheduled delivery BEFORE slot creation (K3 10–12, K22).
  const scheduleId = `wh:${webhook.id}:${deliveryId}`;
  const delivery: DeliveryRecord = {
    ...base,
    status: 'scheduled',
    reason: null,
    reasonCode: null,
    payload: payloadFull,
    scheduleId,
    data: data ?? null,
  };
  const recorded = await storage.recordDelivery(delivery);
  if (!recorded.created) {
    // Lost the race to a concurrent identical POST → 200 duplicate, no slot.
    return { status: 200, body: { status: 'duplicate', deliveryId } };
  }

  // Step 11: derived slot (create-if-absent). Storage failure → 503, delivery
  // stays scheduled with reasonCode 'storage-error' (CAS patch) — retry/reaper recover.
  try {
    await storage.createDerivedSlot(buildDerivedSlot(webhook, deliveryId, data ?? null, now));
  } catch (err) {
    console.warn('[sched] webhook slot creation failed:', err instanceof Error ? err.message : String(err));
    await storage.updateDelivery(delivery.id, {
      expect: 'scheduled',
      patch: { reasonCode: 'storage-error', reason: 'storage error' },
    });
    return { status: 503, body: { error: 'storage error' } };
  }
  return { status: 202, body: { status: 'accepted', deliveryId } };
}

/** Build an ingress `onHook` handler wired to the K3 pipeline (daemon wiring, task:5562). */
export function createIngestionHandler(
  storage: Storage,
  options: IngestOptions = {},
): (req: IngestRequest) => Promise<IngestResponse> {
  return (req) => ingestWebhook(storage, req, options);
}
