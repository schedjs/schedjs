import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { extractDeliveryId, isValidDeliveryId, verifyWebhookSignature } from '../src/verifiers.js';

const NOW = new Date('2026-12-17T12:00:00Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);
const SECRET = 'top-secret';

function hmacHex(secret: string, raw: Buffer | string): string {
  return createHmac('sha256', secret).update(raw).digest('hex');
}

function rawHeaders(pairs: Array<[string, string]>): string[] {
  return pairs.flatMap(([k, v]) => [k, v]);
}

const body = Buffer.from('{"b":2,"a":1}', 'utf8');

describe('verifyWebhookSignature — generic/github (task:5560)', () => {
  const sig = `sha256=${hmacHex(SECRET, body)}`;

  it('accepts sha256=<hex> HMAC over the raw body (generic)', () => {
    const res = verifyWebhookSignature({
      provider: 'generic',
      secret: SECRET,
      rawBody: body,
      rawHeaders: rawHeaders([['X-Sched-Signature-256', sig]]),
      now: NOW,
    });
    expect(res).toEqual({ ok: true });
  });

  it('accepts github X-Hub-Signature-256', () => {
    const res = verifyWebhookSignature({
      provider: 'github',
      secret: SECRET,
      rawBody: body,
      rawHeaders: rawHeaders([['x-hub-signature-256', sig]]),
      now: NOW,
    });
    expect(res).toEqual({ ok: true });
  });

  it('rejects wrong signature, wrong prefix and missing header', () => {
    const bad = `sha256=${'0'.repeat(64)}`;
    expect(
      verifyWebhookSignature({
        provider: 'generic',
        secret: SECRET,
        rawBody: body,
        rawHeaders: rawHeaders([['X-Sched-Signature-256', bad]]),
        now: NOW,
      }).ok,
    ).toBe(false);
    expect(
      verifyWebhookSignature({
        provider: 'generic',
        secret: SECRET,
        rawBody: body,
        rawHeaders: rawHeaders([['X-Sched-Signature-256', `sha1=${hmacHex(SECRET, body)}`]]),
        now: NOW,
      }).ok,
    ).toBe(false);
    expect(
      verifyWebhookSignature({
        provider: 'generic',
        secret: SECRET,
        rawBody: body,
        rawHeaders: [],
        now: NOW,
      }).ok,
    ).toBe(false);
  });

  it('rejects a duplicate signature header (rawHeaders)', () => {
    const res = verifyWebhookSignature({
      provider: 'generic',
      secret: SECRET,
      rawBody: body,
      rawHeaders: rawHeaders([
        ['X-Sched-Signature-256', sig],
        ['X-Sched-Signature-256', sig],
      ]),
      now: NOW,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('duplicate-header');
  });

  it('signs raw bytes (non-UTF8 body and reordered JSON keys verify independently)', () => {
    const nonUtf8 = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]); // invalid UTF-8
    const sigRaw = `sha256=${hmacHex(SECRET, nonUtf8)}`;
    expect(
      verifyWebhookSignature({
        provider: 'generic',
        secret: SECRET,
        rawBody: nonUtf8,
        rawHeaders: rawHeaders([['X-Sched-Signature-256', sigRaw]]),
        now: NOW,
      }).ok,
    ).toBe(true);
    const reordered = Buffer.from('{"a":1,"b":2}', 'utf8');
    const sigReordered = `sha256=${hmacHex(SECRET, reordered)}`;
    expect(
      verifyWebhookSignature({
        provider: 'github',
        secret: SECRET,
        rawBody: reordered,
        rawHeaders: rawHeaders([['X-Hub-Signature-256', sigReordered]]),
        now: NOW,
      }).ok,
    ).toBe(true);
    // a signature for the first encoding must not verify the second one
    expect(
      verifyWebhookSignature({
        provider: 'github',
        secret: SECRET,
        rawBody: reordered,
        rawHeaders: rawHeaders([['X-Hub-Signature-256', sig]]),
        now: NOW,
      }).ok,
    ).toBe(false);
  });

  it('rejects a malformed hex / wrong length without throwing', () => {
    for (const val of ['sha256=', 'sha256=zz', `sha256=${'a'.repeat(63)}`, 'sha256=' + hmacHex(SECRET, body) + 'ff']) {
      expect(
        verifyWebhookSignature({
          provider: 'generic',
          secret: SECRET,
          rawBody: body,
          rawHeaders: rawHeaders([['X-Sched-Signature-256', val]]),
          now: NOW,
        }).ok,
      ).toBe(false);
    }
  });
});

describe('verifyWebhookSignature — prev secret / rotation (AC5 req 161)', () => {
  const oldBody = Buffer.from('{"rotate":true}', 'utf8');
  const oldSig = `sha256=${hmacHex('old-secret', oldBody)}`;
  const newSig = `sha256=${hmacHex('new-secret', oldBody)}`;

  it('accepts the previous secret before expiry, rejects after expiry', () => {
    const future = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    const past = new Date(NOW.getTime() - 1000);
    const base = {
      provider: 'generic' as const,
      secret: 'new-secret',
      previousSecret: 'old-secret',
      rawBody: oldBody,
      rawHeaders: rawHeaders([['X-Sched-Signature-256', oldSig]]),
      now: NOW,
    };
    expect(verifyWebhookSignature({ ...base, previousSecretExpiresAt: future }).ok).toBe(true);
    expect(verifyWebhookSignature({ ...base, previousSecretExpiresAt: past }).ok).toBe(false);
    // new secret works immediately
    expect(
      verifyWebhookSignature({
        ...base,
        previousSecretExpiresAt: past,
        rawHeaders: rawHeaders([['X-Sched-Signature-256', newSig]]),
      }).ok,
    ).toBe(true);
  });
});

describe('verifyWebhookSignature — stripe (task:5560)', () => {
  function stripeSig(t: number, secret: string, raw: Buffer): string {
    return createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex');
  }
  const raw = Buffer.from('{"id":"evt_1"}', 'utf8');

  it('accepts t=<unix>,v1=<hex> over "<t>.<rawBody>"', () => {
    const hdr = `t=${NOW_SEC},v1=${stripeSig(NOW_SEC, SECRET, raw)}`;
    expect(
      verifyWebhookSignature({
        provider: 'stripe',
        secret: SECRET,
        rawBody: raw,
        rawHeaders: rawHeaders([['Stripe-Signature', hdr]]),
        now: NOW,
      }).ok,
    ).toBe(true);
  });

  it('accepts any matching v1 among several', () => {
    const hdr = `t=${NOW_SEC},v1=${'0'.repeat(64)},v1=${stripeSig(NOW_SEC, SECRET, raw)}`;
    expect(
      verifyWebhookSignature({
        provider: 'stripe',
        secret: SECRET,
        rawBody: raw,
        rawHeaders: rawHeaders([['Stripe-Signature', hdr]]),
        now: NOW,
      }).ok,
    ).toBe(true);
  });

  it('rejects t outside tolerance (default 300s) and honours providerConfig.toleranceSeconds', () => {
    const old = NOW_SEC - 301;
    const hdrOld = `t=${old},v1=${stripeSig(old, SECRET, raw)}`;
    const base = {
      provider: 'stripe' as const,
      secret: SECRET,
      rawBody: raw,
      rawHeaders: rawHeaders([['Stripe-Signature', hdrOld]]),
      now: NOW,
    };
    const res = verifyWebhookSignature(base);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('stale-timestamp');
    expect(verifyWebhookSignature({ ...base, providerConfig: { toleranceSeconds: 600 } }).ok).toBe(true);
  });

  it('rejects malformed header / missing t / wrong signature', () => {
    for (const hdr of [
      `v1=${stripeSig(NOW_SEC, SECRET, raw)}`,
      `t=${NOW_SEC}`,
      `t=abc,v1=${stripeSig(NOW_SEC, SECRET, raw)}`,
      `t=${NOW_SEC},v1=zz`,
      `t=${NOW_SEC},v1=${'0'.repeat(64)}`,
    ]) {
      expect(
        verifyWebhookSignature({
          provider: 'stripe',
          secret: SECRET,
          rawBody: raw,
          rawHeaders: rawHeaders([['Stripe-Signature', hdr]]),
          now: NOW,
        }).ok,
      ).toBe(false);
    }
  });
});

describe('verifyWebhookSignature — telegram (task:5560)', () => {
  it('accepts matching X-Telegram-Bot-Api-Secret-Token and rejects mismatch/duplicate/missing', () => {
    const raw = Buffer.from('{}', 'utf8');
    expect(
      verifyWebhookSignature({
        provider: 'telegram',
        secret: SECRET,
        rawBody: raw,
        rawHeaders: rawHeaders([['X-Telegram-Bot-Api-Secret-Token', SECRET]]),
        now: NOW,
      }).ok,
    ).toBe(true);
    expect(
      verifyWebhookSignature({
        provider: 'telegram',
        secret: SECRET,
        rawBody: raw,
        rawHeaders: rawHeaders([['X-Telegram-Bot-Api-Secret-Token', 'wrong']]),
        now: NOW,
      }).ok,
    ).toBe(false);
    expect(
      verifyWebhookSignature({
        provider: 'telegram',
        secret: SECRET,
        rawBody: raw,
        rawHeaders: rawHeaders([
          ['X-Telegram-Bot-Api-Secret-Token', SECRET],
          ['X-Telegram-Bot-Api-Secret-Token', SECRET],
        ]),
        now: NOW,
      }).ok,
    ).toBe(false);
    expect(
      verifyWebhookSignature({
        provider: 'telegram',
        secret: SECRET,
        rawBody: raw,
        rawHeaders: [],
        now: NOW,
      }).ok,
    ).toBe(false);
  });
});

describe('extractDeliveryId (task:5560)', () => {
  it('generic / github read their headers', () => {
    expect(
      extractDeliveryId('generic', rawHeaders([['X-Sched-Delivery-Id', 'del-1']]), {}),
    ).toBe('del-1');
    expect(extractDeliveryId('github', rawHeaders([['X-GitHub-Delivery', 'abc-123']]), {})).toBe('abc-123');
  });

  it('stripe reads event.id from the parsed body', () => {
    expect(extractDeliveryId('stripe', [], { id: 'evt_1', type: 'charge' })).toBe('evt_1');
  });

  it('telegram reads update_id (number or string)', () => {
    expect(extractDeliveryId('telegram', [], { update_id: 12345 })).toBe('12345');
    expect(extractDeliveryId('telegram', [], { update_id: 'abc:1' })).toBe('abc:1');
    expect(extractDeliveryId('telegram', [], { update_id: 1.5 })).toBeNull();
    expect(extractDeliveryId('telegram', [], {})).toBeNull();
  });

  it('rejects missing / empty / over-long / illegal characters', () => {
    expect(extractDeliveryId('github', [], {})).toBeNull();
    expect(extractDeliveryId('generic', rawHeaders([['X-Sched-Delivery-Id', '']]), {})).toBeNull();
    expect(extractDeliveryId('github', rawHeaders([['X-GitHub-Delivery', 'a'.repeat(129)]]), {})).toBeNull();
    expect(extractDeliveryId('github', rawHeaders([['X-GitHub-Delivery', 'a b']]), {})).toBeNull();
    expect(extractDeliveryId('stripe', [], { id: 'evt/1' })).toBeNull();
    expect(extractDeliveryId('stripe', [], { id: 42 })).toBeNull();
  });

  it('allows [A-Za-z0-9_.:-] and exactly 128 chars', () => {
    const ok = 'A-z_0.9:' + 'x'.repeat(120);
    expect(ok.length).toBe(128);
    expect(extractDeliveryId('github', rawHeaders([['X-GitHub-Delivery', ok]]), {})).toBe(ok);
    expect(isValidDeliveryId(ok)).toBe(true);
    expect(isValidDeliveryId('a'.repeat(129))).toBe(false);
    expect(isValidDeliveryId('a#b')).toBe(false);
  });

  it('rejects a duplicate delivery-id header', () => {
    expect(
      extractDeliveryId(
        'github',
        rawHeaders([
          ['X-GitHub-Delivery', 'a'],
          ['X-GitHub-Delivery', 'b'],
        ]),
        {},
      ),
    ).toBeNull();
  });
});
