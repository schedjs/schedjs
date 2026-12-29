import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { outboundEventId } from '../src/outbound/events.js';
import {
  loadTasksJsonDocument,
  subscriptionIdFor,
  syncOutboundSubscriptions,
  toOutboundSubscriptions,
} from '../src/tasks-json.js';
import type { OutboundDeliveryRecord, OutboundSubscriptionRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const HOUR = 3600 * 1000;
const SECRET = `whsec_${Buffer.alloc(32, 5).toString('base64')}`;

function shaId(dedupKey: string): string {
  return `sub_${createHash('sha256').update(dedupKey).digest('hex').slice(0, 24)}`;
}

function decl(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    dedupKey: 'hooks-a',
    url: 'https://example.com/hook',
    secret: SECRET,
    types: ['run.failed'],
    ...over,
  };
}

function failMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error('expected to throw');
}

async function failMessageAsync(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error('expected to reject');
}

function makeStoredSubscription(over: Partial<OutboundSubscriptionRecord> = {}): OutboundSubscriptionRecord {
  return {
    id: shaId('hooks-a'),
    url: 'https://example.com/hook',
    secret: SECRET,
    previousSecret: null,
    previousSecretExpiresAt: null,
    types: ['run.failed'],
    taskNames: null,
    externalIds: null,
    headers: null,
    allowPrivate: false,
    timeoutMs: null,
    paused: false,
    disabled: false,
    disabledBy: null,
    disabledAt: null,
    enabledAt: new Date(NOW.getTime() - 5 * HOUR),
    lastDeliveredAt: null,
    preset: null,
    presetConfig: null,
    fileManaged: true,
    dedupKey: 'hooks-a',
    createdAt: new Date(NOW.getTime() - 24 * HOUR),
    updatedAt: new Date(NOW.getTime() - 24 * HOUR),
    ...over,
  };
}

describe('tasks.json subscriptions[] parser (task:6078, AC2/AC5)', () => {
  it('builds a file-managed record with deterministic id from the trimmed dedupKey', () => {
    const records = toOutboundSubscriptions([decl({ dedupKey: '  hooks-a  ' })], NOW, {} as NodeJS.ProcessEnv);
    expect(records).toHaveLength(1);
    const r = records[0]!;
    expect(r.id).toBe(shaId('hooks-a'));
    expect(r.id).toBe(subscriptionIdFor('hooks-a'));
    expect(r.id).toMatch(/^sub_[0-9a-f]{24}$/);
    expect(r.dedupKey).toBe('hooks-a'); // trimmed
    expect(r.url).toBe('https://example.com/hook');
    expect(r.secret).toBe(SECRET);
    expect(r.types).toEqual(['run.failed']);
    expect(r.taskNames).toBeNull();
    expect(r.externalIds).toBeNull();
    expect(r.headers).toBeNull();
    expect(r.allowPrivate).toBe(false);
    expect(r.timeoutMs).toBeNull();
    expect(r.paused).toBe(false);
    expect(r.disabled).toBe(false);
    expect(r.disabledBy).toBeNull();
    expect(r.disabledAt).toBeNull();
    expect(r.preset).toBeNull();
    expect(r.fileManaged).toBe(true);
    expect(r.createdAt).toEqual(NOW);
    expect(r.enabledAt).toEqual(NOW);
    expect(r.previousSecret).toBeNull();
    expect(r.lastDeliveredAt).toBeNull();
  });

  it('passes optional fields through', () => {
    const r = toOutboundSubscriptions(
      [
        decl({
          types: ['run.failed', 'run.succeeded'],
          taskNames: ['task-*'],
          externalIds: ['ext-1'],
          headers: { 'X-Custom': 'v' },
          allowPrivate: true,
          timeoutMs: 5000,
          paused: true,
        }),
      ],
      NOW,
      {} as NodeJS.ProcessEnv,
    )[0]!;
    expect(r.types).toEqual(['run.failed', 'run.succeeded']);
    expect(r.taskNames).toEqual(['task-*']);
    expect(r.externalIds).toEqual(['ext-1']);
    expect(r.headers).toEqual({ 'X-Custom': 'v' });
    expect(r.allowPrivate).toBe(true);
    expect(r.timeoutMs).toBe(5000);
    expect(r.paused).toBe(true);
  });

  it('resolves ${ENV} only in secret and header values; missing env fails fast', () => {
    const env = { OUT_SECRET: SECRET, OUT_HEADER: 'from-env' } as NodeJS.ProcessEnv;
    const r = toOutboundSubscriptions(
      [decl({ secret: '${OUT_SECRET}', headers: { 'X-Env': '${OUT_HEADER}' } })],
      NOW,
      env,
    )[0]!;
    expect(r.secret).toBe(SECRET);
    expect(r.headers).toEqual({ 'X-Env': 'from-env' });

    const missingSecret = failMessage(() =>
      toOutboundSubscriptions([decl({ secret: '${MISSING_SECRET}' })], NOW, {} as NodeJS.ProcessEnv),
    );
    expect(missingSecret).toContain(`outbound subscription ${shaId('hooks-a')}: missing env MISSING_SECRET`);

    const missingHeader = failMessage(() =>
      toOutboundSubscriptions(
        [decl({ headers: { 'X-Env': '${MISSING_HEADER}' } })],
        NOW,
        {} as NodeJS.ProcessEnv,
      ),
    );
    expect(missingHeader).toContain('missing env MISSING_HEADER');

    // env is NOT substituted in url: an unset var there is not an env error
    const urlUntouched = toOutboundSubscriptions(
      [decl({ url: 'https://example.com/${MISSING_URL}' })],
      NOW,
      {} as NodeJS.ProcessEnv,
    )[0]!;
    expect(urlUntouched.url).toBe('https://example.com/${MISSING_URL}');
  });

  it('fails fast on reserved dedupKey (alerts / alerts:*) after trim', () => {
    for (const key of ['alerts', ' alerts ', 'alerts:task-a']) {
      const msg = failMessage(() => toOutboundSubscriptions([decl({ dedupKey: key })], NOW, {} as NodeJS.ProcessEnv));
      expect(msg).toContain('reserved-dedup-key');
      expect(msg).toContain('alerts');
    }
  });

  it('fails fast on missing/duplicate dedupKey and unknown fields', () => {
    expect(failMessage(() => toOutboundSubscriptions([decl({ dedupKey: undefined })], NOW, {} as NodeJS.ProcessEnv))).toContain(
      'dedupKey',
    );
    expect(failMessage(() => toOutboundSubscriptions([decl({ dedupKey: '  ' })], NOW, {} as NodeJS.ProcessEnv))).toContain(
      'dedupKey',
    );
    expect(
      failMessage(() =>
        toOutboundSubscriptions([decl({ dedupKey: 'dup' }), decl({ dedupKey: ' dup ' })], NOW, {} as NodeJS.ProcessEnv),
      ),
    ).toContain('duplicate');
    expect(
      failMessage(() => toOutboundSubscriptions([decl({ nope: 1 })], NOW, {} as NodeJS.ProcessEnv)),
    ).toContain('nope');
    expect(failMessage(() => toOutboundSubscriptions('not-an-array' as unknown, NOW, {} as NodeJS.ProcessEnv))).toContain(
      'subscriptions',
    );
    expect(toOutboundSubscriptions(undefined, NOW, {} as NodeJS.ProcessEnv)).toEqual([]);
  });

  it.each([
    ['invalid-url', { url: 'ftp://example.com/hook' }],
    ['invalid-url', { url: 'http://127.0.0.1/hook' }],
    ['invalid-timeout', { timeoutMs: 500 }],
    ['invalid-type', { types: [] }],
    ['invalid-type', { types: ['run.nope'] }],
    ['invalid-glob', { taskNames: ['bad glob'] }],
    ['invalid-header', { headers: { 'Content-Type': 'text/plain' } }],
    ['invalid-secret', { secret: 'whsec_short' }],
  ])('validation error %s (%o) fails fast with the canon code', (code, over) => {
    const msg = failMessage(() => toOutboundSubscriptions([decl(over)], NOW, {} as NodeJS.ProcessEnv));
    expect(msg).toContain(code);
    expect(msg).toContain(shaId('hooks-a'));
  });

  it('allowPrivate=true lifts the private-literal URL ban', () => {
    const r = toOutboundSubscriptions(
      [decl({ url: 'http://127.0.0.1:8080/hook', allowPrivate: true })],
      NOW,
      {} as NodeJS.ProcessEnv,
    )[0]!;
    expect(r.url).toBe('http://127.0.0.1:8080/hook');
  });
});

describe('tasks.json document loader exposes top-level subscriptions', () => {
  it('loadTasksJsonDocument returns tasks and subscriptions; loadTasksJson keeps returning tasks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sched-subs-'));
    try {
      const file = join(dir, 'tasks.json');
      writeFileSync(
        file,
        JSON.stringify({ tasks: [], subscriptions: [decl()] }),
        'utf8',
      );
      const doc = await loadTasksJsonDocument(file);
      expect(doc.tasks).toEqual([]);
      expect(doc.subscriptions).toHaveLength(1);
      expect((doc.subscriptions as Array<{ dedupKey: string }>)[0]!.dedupKey).toBe('hooks-a');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('syncOutboundSubscriptions (task:6078 AC2)', () => {
  const env = {} as NodeJS.ProcessEnv;

  async function seedDelivery(
    storage: MemoryStorage,
    n: number,
    id: string,
    subscriptionId: string,
    over: Partial<OutboundDeliveryRecord> = {},
  ) {
    const occurredAt = NOW;
    const eventId = outboundEventId(`run.failed:run-${n}:1`);
    await storage.appendOutboundEvent({
      id: eventId,
      type: 'run.failed',
      contractVersion: 1,
      occurredAt,
      taskName: 'task-a',
      scheduleId: null,
      externalId: null,
      runId: `run-${n}`,
      payload: { version: 1, event: 'run.failed', type: 'run.failed', timestamp: occurredAt.toISOString() },
      fanoutDone: true,
      fanoutAttempts: 1,
      createdAt: occurredAt,
    });
    await storage.createOutboundDelivery({
      id,
      eventId,
      subscriptionId,
      status: 'pending',
      reason: null,
      attempts: 0,
      attemptLogSeq: 0,
      nextAttemptAt: NOW,
      leaseToken: null,
      leaseUntil: null,
      lastStatusCode: null,
      lastError: null,
      attemptLog: [],
      createdAt: NOW,
      resubmittedAt: null,
      resubmitCount: 0,
      finishedAt: null,
      ...over,
    });
  }

  it('creates file-managed rows and re-sync is idempotent (createdAt/lastDeliveredAt preserved)', async () => {
    const storage = new MemoryStorage();
    await syncOutboundSubscriptions(storage, [decl()], NOW, env);
    const created = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(created.fileManaged).toBe(true);
    expect(created.createdAt).toEqual(NOW);

    const stored = makeStoredSubscription({
      createdAt: new Date(NOW.getTime() - 10 * HOUR),
      lastDeliveredAt: new Date(NOW.getTime() - HOUR),
      enabledAt: new Date(NOW.getTime() - 5 * HOUR),
    });
    await storage.upsertOutboundSubscription(stored);
    await syncOutboundSubscriptions(storage, [decl()], NOW, env);
    const again = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(again.createdAt).toEqual(new Date(NOW.getTime() - 10 * HOUR));
    expect(again.lastDeliveredAt).toEqual(new Date(NOW.getTime() - HOUR));
    expect(again.enabledAt).toEqual(new Date(NOW.getTime() - 5 * HOUR));
  });

  it('updates file fields on change and leaves runtime subscriptions untouched', async () => {
    const storage = new MemoryStorage();
    const runtime: OutboundSubscriptionRecord = makeStoredSubscription({
      id: 'sub_runtime',
      dedupKey: null,
      fileManaged: false,
      url: 'https://runtime.test/hook',
    });
    await storage.upsertOutboundSubscription(runtime);
    await syncOutboundSubscriptions(storage, [decl()], NOW, env);
    await syncOutboundSubscriptions(
      storage,
      [decl({ url: 'https://example.com/v2', types: ['run.succeeded'], timeoutMs: 7000, paused: true })],
      new Date(NOW.getTime() + HOUR),
      env,
    );
    const updated = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(updated.url).toBe('https://example.com/v2');
    expect(updated.types).toEqual(['run.succeeded']);
    expect(updated.timeoutMs).toBe(7000);
    expect(updated.paused).toBe(true);
    expect(updated.updatedAt).toEqual(new Date(NOW.getTime() + HOUR));
    // runtime row still present and untouched
    expect(await storage.getOutboundSubscription('sub_runtime')).toEqual(runtime);
  });

  it('removed from file → disabledBy sync + pending cancelled; runtime and operator rows untouched', async () => {
    const storage = new MemoryStorage();
    const syncRow = makeStoredSubscription();
    const operatorRow = makeStoredSubscription({
      id: shaId('hooks-op'),
      dedupKey: 'hooks-op',
      disabled: true,
      disabledBy: 'operator',
      disabledAt: new Date(NOW.getTime() - HOUR),
    });
    const runtimeRow = makeStoredSubscription({ id: 'sub_runtime', dedupKey: null, fileManaged: false });
    await storage.upsertOutboundSubscription(syncRow);
    await storage.upsertOutboundSubscription(operatorRow);
    await storage.upsertOutboundSubscription(runtimeRow);
    await seedDelivery(storage, 1, 'dlv_pending', syncRow.id);

    await syncOutboundSubscriptions(storage, [], NOW, env);

    const gone = (await storage.getOutboundSubscription(syncRow.id))!;
    expect(gone.disabled).toBe(true);
    expect(gone.disabledBy).toBe('sync');
    expect(gone.disabledAt).toEqual(NOW);
    const dlv = (await storage.getOutboundDelivery('dlv_pending'))!;
    expect(dlv.status).toBe('cancelled');
    expect(dlv.reason).toBe('subscription-disabled');
    expect(dlv.finishedAt).toEqual(NOW);

    // operator stop stays operator; runtime row is never touched
    expect((await storage.getOutboundSubscription(operatorRow.id))!.disabledBy).toBe('operator');
    expect((await storage.getOutboundSubscription('sub_runtime'))!.disabled).toBe(false);
    expect(await storage.getOutboundSubscription('sub_runtime')).toEqual(runtimeRow);
  });

  it('returning to the file lifts a sync-disable: enabledAt=now, cancelled stays cancelled', async () => {
    const storage = new MemoryStorage();
    const row = makeStoredSubscription({
      disabled: true,
      disabledBy: 'sync',
      disabledAt: new Date(NOW.getTime() - HOUR),
      enabledAt: new Date(NOW.getTime() - 5 * HOUR),
    });
    await storage.upsertOutboundSubscription(row);
    await seedDelivery(storage, 1, 'dlv_cancelled', row.id, {
      status: 'cancelled',
      reason: 'subscription-disabled',
      finishedAt: new Date(NOW.getTime() - HOUR),
    });

    await syncOutboundSubscriptions(storage, [decl()], NOW, env);

    const back = (await storage.getOutboundSubscription(row.id))!;
    expect(back.disabled).toBe(false);
    expect(back.disabledBy).toBeNull();
    expect(back.disabledAt).toBeNull();
    expect(back.enabledAt).toEqual(NOW);
    expect((await storage.getOutboundDelivery('dlv_cancelled'))!.status).toBe('cancelled');
  });

  it('operator-disabled row present in the file stays operator-disabled', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(
      makeStoredSubscription({
        disabled: true,
        disabledBy: 'operator',
        disabledAt: new Date(NOW.getTime() - HOUR),
      }),
    );
    await syncOutboundSubscriptions(storage, [decl({ url: 'https://example.com/v2' })], NOW, env);
    const row = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(row.disabled).toBe(true);
    expect(row.disabledBy).toBe('operator');
    expect(row.url).toBe('https://example.com/v2');
  });

  it.each(['auto', 'gone'] as const)('changing url or secret lifts a %s disable; other changes keep it', async (by) => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(
      makeStoredSubscription({
        disabled: true,
        disabledBy: by,
        disabledAt: new Date(NOW.getTime() - HOUR),
        enabledAt: new Date(NOW.getTime() - 2 * HOUR),
      }),
    );
    // unrelated field change → still disabled
    await syncOutboundSubscriptions(storage, [decl({ types: ['run.succeeded'] })], NOW, env);
    let row = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(row.disabled).toBe(true);
    expect(row.disabledBy).toBe(by);

    // url change → disable lifted, enabledAt restarts
    await syncOutboundSubscriptions(storage, [decl({ url: 'https://example.com/v2' })], NOW, env);
    row = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(row.disabled).toBe(false);
    expect(row.disabledBy).toBeNull();
    expect(row.disabledAt).toBeNull();
    expect(row.enabledAt).toEqual(NOW);

    // secret change also lifts (fresh row disabled by gone)
    const storage2 = new MemoryStorage();
    await storage2.upsertOutboundSubscription(
      makeStoredSubscription({ disabled: true, disabledBy: by, disabledAt: new Date(NOW.getTime() - HOUR) }),
    );
    const newSecret = `whsec_${Buffer.alloc(32, 8).toString('base64')}`;
    await syncOutboundSubscriptions(storage2, [decl({ secret: newSecret })], NOW, env);
    const row2 = (await storage2.getOutboundSubscription(shaId('hooks-a')))!;
    expect(row2.disabled).toBe(false);
    expect(row2.enabledAt).toEqual(NOW);
    expect(row2.secret).toBe(newSecret);
    expect(row2.previousSecret).toBe(SECRET);
  });

  it('secret change rotates through rotateOutboundSecret (previousSecret 24h); unchanged secret does not rotate', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeStoredSubscription());
    const newSecret = `whsec_${Buffer.alloc(32, 9).toString('base64')}`;
    await syncOutboundSubscriptions(storage, [decl({ secret: newSecret })], NOW, env);
    let row = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(row.secret).toBe(newSecret);
    expect(row.previousSecret).toBe(SECRET);
    expect(row.previousSecretExpiresAt).toEqual(new Date(NOW.getTime() + 24 * HOUR));

    // re-sync with the same new secret: no rotation, previousSecret/expiry stay
    await syncOutboundSubscriptions(storage, [decl({ secret: newSecret })], new Date(NOW.getTime() + HOUR), env);
    row = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(row.previousSecret).toBe(SECRET);
    expect(row.previousSecretExpiresAt).toEqual(new Date(NOW.getTime() + 24 * HOUR));
  });

  it('rotation CAS miss retries once with the re-read secret', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeStoredSubscription());
    const newSecret = `whsec_${Buffer.alloc(32, 10).toString('base64')}`;
    const concurrent = `whsec_${Buffer.alloc(32, 11).toString('base64')}`;
    const realRotate = storage.rotateOutboundSecret.bind(storage);
    const seen: string[] = [];
    vi.spyOn(storage, 'rotateOutboundSecret').mockImplementation(async (id, rotation) => {
      seen.push(rotation.expectSecret);
      if (seen.length === 1) {
        await storage.upsertOutboundSubscription(makeStoredSubscription({ secret: concurrent }));
        return false;
      }
      return realRotate(id, rotation);
    });
    await syncOutboundSubscriptions(storage, [decl({ secret: newSecret })], NOW, env);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(concurrent);
    const row = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(row.secret).toBe(newSecret);
    expect(row.previousSecret).toBe(concurrent);
  });

  it('rotation CAS miss twice: logs and skips without throwing; other rows still sync', async () => {
    const storage = new MemoryStorage();
    await storage.upsertOutboundSubscription(makeStoredSubscription());
    const otherId = shaId('hooks-b');
    await storage.upsertOutboundSubscription(
      makeStoredSubscription({ id: otherId, dedupKey: 'hooks-b', url: 'https://example.com/b' }),
    );
    vi.spyOn(storage, 'rotateOutboundSecret').mockResolvedValue(false);
    const logs: string[] = [];
    const newSecret = `whsec_${Buffer.alloc(32, 12).toString('base64')}`;
    await expect(
      syncOutboundSubscriptions(
        storage,
        [decl({ secret: newSecret }), decl({ dedupKey: 'hooks-b', url: 'https://example.com/b2' })],
        NOW,
        env,
        (m) => logs.push(m),
      ),
    ).resolves.toBeUndefined();
    expect(logs.some((l) => l.includes('rotate') || l.includes('skip'))).toBe(true);
    const skipped = (await storage.getOutboundSubscription(shaId('hooks-a')))!;
    expect(skipped.secret).toBe(SECRET); // unchanged
    expect((await storage.getOutboundSubscription(otherId))!.url).toBe('https://example.com/b2');
  });

  it('env error is fail-fast before any DB mutation (existing rows untouched)', async () => {
    const storage = new MemoryStorage();
    const existing = makeStoredSubscription({ url: 'https://example.com/old' });
    await storage.upsertOutboundSubscription(existing);
    const msg = await failMessageAsync(
      syncOutboundSubscriptions(
        storage,
        [decl({ secret: '${MISSING_OUTBOUND_SECRET}' })],
        NOW,
        {} as NodeJS.ProcessEnv,
      ),
    );
    expect(msg).toContain('missing env MISSING_OUTBOUND_SECRET');
    expect(await storage.getOutboundSubscription(existing.id)).toEqual(existing);
  });
});
