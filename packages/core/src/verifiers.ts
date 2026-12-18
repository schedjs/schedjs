/**
 * Webhook provider verifiers (K14, task:5560).
 *
 * Signatures are always checked over the RAW request body Buffer (before
 * JSON.parse); delivery ids are extracted only after the signature passed.
 * Rejects duplicate signature headers (Node rawHeaders) and uses
 * timingSafeEqual with length checks (no timing oracle).
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { WebhookProvider, WebhookProviderConfig } from './types.js';

export interface WebhookVerifyInput {
  provider: WebhookProvider;
  providerConfig?: WebhookProviderConfig;
  secret: string;
  /** Rotated-out secret, still valid until previousSecretExpiresAt (K13). */
  previousSecret?: string | null;
  previousSecretExpiresAt?: Date | null;
  /** Raw HTTP body bytes before JSON.parse. */
  rawBody: Uint8Array;
  /** Node IncomingMessage.rawHeaders (name, value, name, value, …). */
  rawHeaders: readonly string[];
  /** Current time (tests inject it); defaults to Date.now(). */
  now?: Date;
}

export type WebhookVerifyFailure =
  | 'missing-header'
  | 'duplicate-header'
  | 'bad-format'
  | 'bad-signature'
  | 'stale-timestamp';

export type WebhookVerifyResult = { ok: true } | { ok: false; reason: WebhookVerifyFailure };

const DEFAULT_STRIPE_TOLERANCE_SECONDS = 300;
const DELIVERY_ID_MAX_LEN = 128;
const DELIVERY_ID_RE = /^[A-Za-z0-9_.:-]+$/;

interface HeaderRead {
  kind: 'ok' | 'missing' | 'duplicate';
  value?: string;
}

/** Read one header from rawHeaders; duplicates are reported, never merged. */
function readSingleHeader(rawHeaders: readonly string[], name: string): HeaderRead {
  const want = name.toLowerCase();
  const values: string[] = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    if ((rawHeaders[i] ?? '').toLowerCase() === want) values.push(rawHeaders[i + 1] ?? '');
  }
  if (values.length === 0) return { kind: 'missing' };
  if (values.length > 1) return { kind: 'duplicate' };
  return { kind: 'ok', value: values[0]! };
}

/** Constant-time comparison of two hex strings of the expected byte length. */
function hexEquals(expected: Buffer, providedHex: string): boolean {
  if (providedHex.length !== expected.length * 2) return false;
  if (!/^[0-9a-fA-F]+$/.test(providedHex)) return false;
  const provided = Buffer.from(providedHex, 'hex');
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(expected, provided);
}

/** Constant-time equality of two arbitrary strings (hash both → equal-length buffers). */
function stringEquals(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

function candidateSecrets(input: WebhookVerifyInput, now: Date): string[] {
  const secrets = [input.secret];
  const prev = input.previousSecret;
  if (prev && prev.length > 0) {
    const exp = input.previousSecretExpiresAt;
    if (exp === null || exp === undefined || exp.getTime() > now.getTime()) secrets.push(prev);
  }
  return secrets;
}

function verifyHexHmac(headerName: string, input: WebhookVerifyInput, now: Date): WebhookVerifyResult {
  const hdr = readSingleHeader(input.rawHeaders, headerName);
  if (hdr.kind === 'missing') return { ok: false, reason: 'missing-header' };
  if (hdr.kind === 'duplicate') return { ok: false, reason: 'duplicate-header' };
  const value = hdr.value!;
  if (!value.startsWith('sha256=')) return { ok: false, reason: 'bad-format' };
  const provided = value.slice('sha256='.length);
  if (!/^[0-9a-f]{64}$/i.test(provided)) return { ok: false, reason: 'bad-format' };
  const raw = Buffer.from(input.rawBody);
  // Evaluate every candidate (current + previous) before deciding, so a timing
  // observer cannot tell which secret matched.
  let matched = false;
  for (const secret of candidateSecrets(input, now)) {
    const expected = createHmac('sha256', secret).update(raw).digest();
    if (hexEquals(expected, provided)) matched = true;
  }
  return matched ? { ok: true } : { ok: false, reason: 'bad-signature' };
}

function verifyStripe(input: WebhookVerifyInput, now: Date): WebhookVerifyResult {
  const hdr = readSingleHeader(input.rawHeaders, 'Stripe-Signature');
  if (hdr.kind === 'missing') return { ok: false, reason: 'missing-header' };
  if (hdr.kind === 'duplicate') return { ok: false, reason: 'duplicate-header' };
  let t: string | null = null;
  const v1s: string[] = [];
  for (const part of hdr.value!.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 't') {
      if (t !== null) return { ok: false, reason: 'bad-format' };
      t = v;
    } else if (k === 'v1') {
      v1s.push(v);
    }
  }
  if (t === null || v1s.length === 0 || !/^\d{1,12}$/.test(t)) return { ok: false, reason: 'bad-format' };
  const tolerance = input.providerConfig?.toleranceSeconds ?? DEFAULT_STRIPE_TOLERANCE_SECONDS;
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(t)) > tolerance) {
    return { ok: false, reason: 'stale-timestamp' };
  }
  const signed = Buffer.concat([Buffer.from(`${t}.`, 'utf8'), Buffer.from(input.rawBody)]);
  for (const secret of candidateSecrets(input, now)) {
    const expected = createHmac('sha256', secret).update(signed).digest();
    for (const v1 of v1s) {
      if (hexEquals(expected, v1)) return { ok: true };
    }
  }
  return { ok: false, reason: 'bad-signature' };
}

function verifyTelegram(input: WebhookVerifyInput, now: Date): WebhookVerifyResult {
  const hdr = readSingleHeader(input.rawHeaders, 'X-Telegram-Bot-Api-Secret-Token');
  if (hdr.kind === 'missing') return { ok: false, reason: 'missing-header' };
  if (hdr.kind === 'duplicate') return { ok: false, reason: 'duplicate-header' };
  const provided = hdr.value!;
  let matched = false;
  for (const secret of candidateSecrets(input, now)) {
    if (stringEquals(provided, secret)) matched = true;
  }
  return matched ? { ok: true } : { ok: false, reason: 'bad-signature' };
}

type ProviderVerifier = (input: WebhookVerifyInput, now: Date) => WebhookVerifyResult;

const VERIFIERS: Record<WebhookProvider, ProviderVerifier> = {
  generic: (input, now) => verifyHexHmac('X-Sched-Signature-256', input, now),
  github: (input, now) => verifyHexHmac('X-Hub-Signature-256', input, now),
  stripe: (input, now) => verifyStripe(input, now),
  telegram: (input, now) => verifyTelegram(input, now),
};

/** Verify a provider signature over the raw body (K14). Never throws. */
export function verifyWebhookSignature(input: WebhookVerifyInput): WebhookVerifyResult {
  const now = input.now ?? new Date();
  const verifier = VERIFIERS[input.provider];
  if (!verifier) return { ok: false, reason: 'bad-format' };
  return verifier(input, now);
}

export function isValidDeliveryId(id: string): boolean {
  return id.length > 0 && id.length <= DELIVERY_ID_MAX_LEN && DELIVERY_ID_RE.test(id);
}

function headerDeliveryId(rawHeaders: readonly string[], name: string): string | null {
  const hdr = readSingleHeader(rawHeaders, name);
  if (hdr.kind !== 'ok' || !isValidDeliveryId(hdr.value!)) return null;
  return hdr.value!;
}

/**
 * Extract the provider's delivery id AFTER the signature has been verified
 * (K14). Returns null when missing/empty/too long/illegal — caller answers 400.
 */
export function extractDeliveryId(provider: WebhookProvider, rawHeaders: readonly string[], body: unknown): string | null {
  if (provider === 'generic') return headerDeliveryId(rawHeaders, 'X-Sched-Delivery-Id');
  if (provider === 'github') return headerDeliveryId(rawHeaders, 'X-GitHub-Delivery');
  const obj = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (provider === 'stripe') {
    let id: unknown = obj?.id;
    if (id === undefined && obj?.event && typeof obj.event === 'object' && !Array.isArray(obj.event)) {
      id = (obj.event as Record<string, unknown>).id;
    }
    return typeof id === 'string' && isValidDeliveryId(id) ? id : null;
  }
  if (provider === 'telegram') {
    const raw = obj?.update_id;
    const id = typeof raw === 'number' ? (Number.isSafeInteger(raw) ? String(raw) : null) : raw;
    return typeof id === 'string' && isValidDeliveryId(id) ? id : null;
  }
  return null;
}
