import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSqliteStorage } from '../src/sqlite.js';
import { sanitizeWebhook } from '../src/webhook-sanitize.js';
import { expirePreviousSecrets } from '../src/engine.js';
import { makeWebhook } from '../src/storage-contract.js';

describe('webhook secret sanitizer (K13, requirements:161 AC3)', () => {
  it('strips secret and previousSecret values, keeps hasSecret + previousSecretExpiresAt', () => {
    const wh = makeWebhook({
      secret: 'super-secret-new',
      previousSecret: 'super-secret-old',
      previousSecretExpiresAt: new Date('2026-08-17T09:00:00Z'),
    });
    const clean = sanitizeWebhook(wh);
    expect(clean.hasSecret).toBe(true);
    expect(clean.previousSecretExpiresAt).toEqual(new Date('2026-08-17T09:00:00Z'));
    expect((clean as Record<string, unknown>).secret).toBeUndefined();
    expect((clean as Record<string, unknown>).previousSecret).toBeUndefined();
    const serialized = JSON.stringify(clean);
    expect(serialized).not.toContain('super-secret-new');
    expect(serialized).not.toContain('super-secret-old');
    // other fields survive
    expect(clean.id).toBe(wh.id);
    expect(clean.taskName).toBe(wh.taskName);
  });

  it('hasSecret is false when the secret is empty', () => {
    expect(sanitizeWebhook(makeWebhook({ secret: '' })).hasSecret).toBe(false);
  });
});

describe('expirePreviousSecrets retention sweep (K13, requirements:161 AC4)', () => {
  const NOW = new Date('2026-08-17T12:00:00Z');

  it('clears previousSecret + previousSecretExpiresAt past/boundary expiry, leaves live and unrotated webhooks', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    await storage.createWebhook(
      makeWebhook({
        id: 'wh-expired',
        secret: 'current-1',
        previousSecret: 'old-1',
        previousSecretExpiresAt: new Date('2026-08-17T11:00:00Z'),
      }),
    );
    await storage.createWebhook(
      makeWebhook({
        id: 'wh-boundary',
        secret: 'current-2',
        previousSecret: 'old-2',
        previousSecretExpiresAt: NOW, // exactly now → expired
      }),
    );
    await storage.createWebhook(
      makeWebhook({
        id: 'wh-live',
        secret: 'current-3',
        previousSecret: 'old-3',
        previousSecretExpiresAt: new Date('2026-08-17T12:00:01Z'),
      }),
    );
    await storage.createWebhook(makeWebhook({ id: 'wh-none', secret: 'current-4' }));

    expect(await expirePreviousSecrets(storage, NOW)).toBe(2);

    const expired = (await storage.getWebhook('wh-expired'))!;
    expect(expired.previousSecret).toBeNull();
    expect(expired.previousSecretExpiresAt).toBeNull();
    expect(expired.secret).toBe('current-1'); // the current secret is never touched

    const boundary = (await storage.getWebhook('wh-boundary'))!;
    expect(boundary.previousSecret).toBeNull();
    expect(boundary.previousSecretExpiresAt).toBeNull();

    const live = (await storage.getWebhook('wh-live'))!;
    expect(live.previousSecret).toBe('old-3');
    expect(live.previousSecretExpiresAt).toEqual(new Date('2026-08-17T12:00:01Z'));

    const none = (await storage.getWebhook('wh-none'))!;
    expect(none.previousSecret).toBeNull();
    expect(none.previousSecretExpiresAt).toBeNull();
  });

  it('sweeps past the first page (more than 100 webhooks)', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    for (let i = 0; i < 103; i++) {
      await storage.createWebhook(
        makeWebhook({
          id: `wh-${String(i).padStart(3, '0')}`,
          secret: `cur-${i}`,
          previousSecret: `old-${i}`,
          previousSecretExpiresAt: new Date('2026-08-17T11:00:00Z'),
        }),
      );
    }
    await storage.createWebhook(
      makeWebhook({
        id: 'wh-zz-live',
        secret: 'cur-live',
        previousSecret: 'old-live',
        previousSecretExpiresAt: new Date('2026-08-18T00:00:00Z'),
      }),
    );
    expect(await expirePreviousSecrets(storage, NOW)).toBe(103);
    expect((await storage.getWebhook('wh-zz-live'))!.previousSecret).toBe('old-live');
    expect((await storage.getWebhook('wh-102'))!.previousSecret).toBeNull();
  });

  it('is a no-op returning 0 when nothing is expired', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    await storage.createWebhook(makeWebhook({ id: 'wh-1' }));
    expect(await expirePreviousSecrets(storage, NOW)).toBe(0);
  });
});
