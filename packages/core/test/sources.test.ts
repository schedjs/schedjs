import { describe, expect, it } from 'vitest';
import { createSource, createSourceSyncService, syncSource, SourceConflictError } from '../src/sources.js';
import { MANIFEST_SCHEMA, manifestDigest, validateManifest } from '../src/manifest.js';
import { GLOBAL_POLICY_ID } from '../src/policy.js';
import { toTasks } from '../src/tasks-json.js';
import type { SourceRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const manifest = (tasks: unknown[], over: Record<string, unknown> = {}) => ({
  schema: MANIFEST_SCHEMA,
  tasks,
  ...over,
});
const task = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  config: { url: 'https://worker.example/run' },
  ...over,
});

class CountingStorage extends MemoryStorage {
  writes: string[] = [];
  async putSource(s: SourceRecord): Promise<void> {
    this.writes.push('putSource');
    return super.putSource(s);
  }
  async upsertTask(t: Parameters<MemoryStorage['upsertTask']>[0]): Promise<void> {
    this.writes.push('upsertTask');
    return super.upsertTask(t);
  }
  async appendAudit(a: Parameters<MemoryStorage['appendAudit']>[0]) {
    this.writes.push('appendAudit');
    return super.appendAudit(a);
  }
}

async function seedSource(storage: MemoryStorage, over: Partial<SourceRecord> = {}): Promise<SourceRecord> {
  const src: SourceRecord = {
    id: 'src1',
    type: 'http',
    state: 'ok',
    lastError: null,
    data: { url: 'https://manifest.example/v1.json' },
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
  await storage.putSource(src);
  return src;
}

describe('source sync engine (task:5788)', () => {
  it('applies a valid manifest: maps tasks with <source>:<id>, origin=source:<id>, TaskDefinition fields', async () => {
    const storage = new CountingStorage();
    await seedSource(storage);
    const raw = manifest([
      task({
        id: 'export',
        runner: 'http',
        config: { url: 'https://w', method: 'POST' },
        tz: 'Europe/Moscow',
        priority: 5,
        timeoutMs: 1000,
        onOverlap: 'queue',
        retry: { maxAttempts: 2, backoffMs: 100 },
        label: 'lbl',
        description: 'desc',
        inputSchema: { type: 'object', properties: { x: { type: 'string' } } },
        schedules: [{ cron: '0 9 * * *', data: { x: 'hello' } }],
      }),
    ]);

    const res = await syncSource(storage, 'src1', { manifest: raw, trigger: 'refresh', now: () => NOW });
    expect(res.ok).toBe(true);
    expect(res.outcome).toBe('applied');
    expect(res.state).toBe('ok');
    expect(res.errors).toEqual([]);
    expect(res.applied.created).toEqual(['src1:export']);

    const stored = (await storage.getTask('src1:export'))!;
    expect(stored.name).toBe('src1:export');
    expect(stored.origin).toBe('source:src1');
    expect(stored.fileManaged).toBe(false);
    expect(stored.runner).toBe('http');
    expect(stored.config).toEqual({ url: 'https://w', method: 'POST' });
    expect(stored.tz).toBe('Europe/Moscow');
    expect(stored.priority).toBe(5);
    expect(stored.timeoutMs).toBe(1000);
    expect(stored.onOverlap).toBe('queue');
    expect(stored.retry).toEqual({ maxAttempts: 2, backoffMs: 100 });
    expect(stored.label).toBe('lbl');
    expect(stored.description).toBe('desc');
    expect(stored.inputSchema).toEqual({ type: 'object', properties: { x: { type: 'string' } } });
    const scheds = await storage.listSchedules();
    expect(scheds).toHaveLength(1);
    expect(scheds[0]!.taskName).toBe('src1:export');
    expect(scheds[0]!.fileManaged).toBe(false);

    const src = (await storage.getSource('src1'))!;
    expect(src.state).toBe('ok');
    expect(src.data.lastDigest).toBe(res.digest);
    expect((src.data.lastManifest as { schema: string }).schema).toBe(MANIFEST_SCHEMA);
  });

  it('audits manifest change (digest before/after + trigger) and task changes', async () => {
    const storage = new CountingStorage();
    await seedSource(storage);
    const first = await syncSource(storage, 'src1', {
      manifest: manifest([task()]),
      trigger: 'pull',
      now: () => NOW,
    });
    const audits1 = await storage.listAudit();
    const manifestAudit = audits1.find((a) => a.action === 'source.manifest.changed')!;
    expect(manifestAudit).toBeDefined();
    expect(manifestAudit.sourceId).toBe('src1');
    expect(manifestAudit.digestFrom).toBeNull();
    expect(manifestAudit.digestTo).toBe(first.digest);
    expect(manifestAudit.actor).toBe('pull');
    expect(JSON.parse(manifestAudit.detail!)).toMatchObject({ trigger: 'pull', created: ['src1:t1'] });
    const createdAudit = audits1.find((a) => a.action === 'source.task.created')!;
    expect(createdAudit.taskName).toBe('src1:t1');
    expect(createdAudit.digestTo).toBe(first.digest);

    // new digest → update audit with digestFrom = previous digest
    const second = await syncSource(storage, 'src1', {
      manifest: manifest([task({ config: { url: 'https://w2' } })]),
      trigger: 'refresh',
      actor: 'operator',
      now: () => NOW,
    });
    expect(second.digest).not.toBe(first.digest);
    const audits2 = await storage.listAudit({ action: 'source.manifest.changed' });
    expect(audits2).toHaveLength(2);
    const latest = audits2[0]!;
    expect(latest.digestFrom).toBe(first.digest);
    expect(latest.digestTo).toBe(second.digest);
    expect(latest.actor).toBe('operator');
    expect(JSON.parse(latest.detail!).trigger).toBe('refresh');
    const updatedAudit = (await storage.listAudit({ action: 'source.task.updated' }))[0]!;
    expect(updatedAudit.taskName).toBe('src1:t1');
    expect((await storage.getTask('src1:t1'))!.config).toEqual({ url: 'https://w2' });
  });

  it('invalid manifest → state=invalid, lastError, transport counter untouched, last good manifest/tasks held, no alert', async () => {
    const storage = new CountingStorage();
    await seedSource(storage, { data: { ceiling: { degradedAfter: 2 } } });
    const good = await syncSource(storage, 'src1', { manifest: manifest([task()]), now: () => NOW });
    expect(good.ok).toBe(true);
    const alerts: unknown[] = [];
    const warns: string[] = [];

    const bad = await syncSource(storage, 'src1', {
      manifest: manifest([task({ boss: true })]),
      trigger: 'pull',
      now: () => NOW,
      onAlert: (e) => {
        alerts.push(e);
      },
      warn: (m) => warns.push(m),
    });
    expect(bad.ok).toBe(false);
    expect(bad.outcome).toBe('invalid');
    expect(bad.state).toBe('invalid');
    expect(bad.issues[0]!.reason).toBe('field');

    const src = (await storage.getSource('src1'))!;
    expect(src.state).toBe('invalid');
    expect(src.lastError).toMatch(/^field: /);
    expect(src.data.transportFailures).toBe(0);
    expect(src.data.lastDigest).toBe(good.digest);
    expect((await storage.getTask('src1:t1'))!.config).toEqual({ url: 'https://worker.example/run' });
    expect(alerts).toEqual([]);
    expect(warns).toEqual([]);

    // env: in manifest → invalid reason=refs, counter still untouched
    const envBad = await syncSource(storage, 'src1', {
      manifest: manifest([task({ config: { auth: { apiKey: 'env:TOKEN' } } })]),
      now: () => NOW,
    });
    expect(envBad.outcome).toBe('invalid');
    expect(envBad.issues[0]!.reason).toBe('refs');
    expect((await storage.getSource('src1'))!.data.transportFailures).toBe(0);
  });

  it('transport failures: counter increments, degraded after N + alert + WARN, success resets to ok', async () => {
    const storage = new CountingStorage();
    await seedSource(storage, { data: { ceiling: { degradedAfter: 3 } } });
    const good = await syncSource(storage, 'src1', { manifest: manifest([task()]), now: () => NOW });
    expect(good.ok).toBe(true);

    const alerts: Array<{ type: string; error: string; consecutiveFailures: number }> = [];
    const warns: string[] = [];
    let fetched = 0;
    const opts = {
      now: () => NOW,
      onAlert: (e: { type: 'sync-failed'; error: string; consecutiveFailures: number }) => {
        alerts.push(e as { type: string; error: string; consecutiveFailures: number });
      },
      warn: (m: string) => warns.push(m),
      fetchManifest: async (): Promise<unknown> => {
        fetched += 1;
        throw new Error('ECONNREFUSED manifest host');
      },
    };

    // 1st failure — counter 1, state stays ok, no alert/warn
    const f1 = await syncSource(storage, 'src1', opts);
    expect(f1.outcome).toBe('transport-error');
    expect((await storage.getSource('src1'))!.data.transportFailures).toBe(1);
    expect((await storage.getSource('src1'))!.state).toBe('ok');
    expect(alerts).toHaveLength(0);

    // 2nd failure — counter 2, still ok
    const f2 = await syncSource(storage, 'src1', opts);
    expect(f2.outcome).toBe('transport-error');
    expect((await storage.getSource('src1'))!.data.transportFailures).toBe(2);
    expect(alerts).toHaveLength(0);

    // 3rd failure — degraded + alert + WARN
    const f3 = await syncSource(storage, 'src1', opts);
    expect(f3.outcome).toBe('degraded');
    expect(f3.state).toBe('degraded');
    const src3 = (await storage.getSource('src1'))!;
    expect(src3.state).toBe('degraded');
    expect(src3.lastError).toContain('ECONNREFUSED');
    expect(src3.data.transportFailures).toBe(3);
    expect(src3.data.lastDigest).toBe(good.digest); // last good manifest held
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.type).toBe('sync-failed');
    expect(alerts[0]!.error).toContain("source 'src1'");
    expect(alerts[0]!.consecutiveFailures).toBe(1);
    expect(warns.some((w) => w.includes("source 'src1' degraded"))).toBe(true);
    expect(fetched).toBe(3);

    // 4th failure while already degraded → stays degraded, no duplicate alert
    await syncSource(storage, 'src1', opts);
    expect(alerts).toHaveLength(1);
    expect((await storage.getSource('src1'))!.data.transportFailures).toBe(4);

    // successful sync → ok, counter 0, lastError cleared
    const recovered = await syncSource(storage, 'src1', {
      manifest: manifest([task()]),
      now: () => NOW,
    });
    expect(recovered.ok).toBe(true);
    const srcOk = (await storage.getSource('src1'))!;
    expect(srcOk.state).toBe('ok');
    expect(srcOk.lastError).toBeNull();
    expect(srcOk.data.transportFailures).toBe(0);
  });

  it('invalid→ok and degraded→ok heal on a successful valid sync (even with the same digest)', async () => {
    const storage = new CountingStorage();
    await seedSource(storage, { data: { ceiling: { degradedAfter: 1 } } });
    const good = await syncSource(storage, 'src1', { manifest: manifest([task()]), now: () => NOW });

    // invalid
    await syncSource(storage, 'src1', { manifest: manifest([task({ id: 'BAD ID' })]), now: () => NOW });
    expect((await storage.getSource('src1'))!.state).toBe('invalid');
    const healedInvalid = await syncSource(storage, 'src1', { manifest: manifest([task()]), now: () => NOW });
    expect(healedInvalid.ok).toBe(true);
    expect(healedInvalid.state).toBe('ok');
    expect(healedInvalid.digest).toBe(good.digest);
    expect((await storage.getSource('src1'))!).toMatchObject({ state: 'ok', lastError: null });

    // degraded (degradedAfter=1 → one transport failure degrades)
    const degraded = await syncSource(storage, 'src1', {
      fetchManifest: async () => {
        throw new Error('timeout');
      },
      now: () => NOW,
      warn: () => {},
    });
    expect(degraded.state).toBe('degraded');
    const healedDegraded = await syncSource(storage, 'src1', { manifest: manifest([task()]), now: () => NOW });
    expect(healedDegraded.ok).toBe(true);
    expect((await storage.getSource('src1'))!).toMatchObject({ state: 'ok', lastError: null });
    expect((await storage.getSource('src1'))!.data.transportFailures).toBe(0);
  });

  it('same digest while healthy → no-op, zero writes, fast (<1s)', async () => {
    const storage = new CountingStorage();
    await seedSource(storage);
    const raw = manifest([task()]);
    const first = await syncSource(storage, 'src1', { manifest: raw, trigger: 'pull', now: () => NOW });
    storage.writes = [];
    const before = (await storage.getSource('src1'))!;
    const started = Date.now();
    const second = await syncSource(storage, 'src1', { manifest: raw, trigger: 'pull', now: () => NOW });
    const elapsed = Date.now() - started;
    expect(second.ok).toBe(true);
    expect(second.outcome).toBe('noop');
    expect(second.digest).toBe(first.digest);
    expect(storage.writes).toEqual([]);
    expect((await storage.getSource('src1'))!.updatedAt).toEqual(before.updatedAt);
    expect(elapsed).toBeLessThan(1000);
    // no audit row for a no-op
    expect((await storage.listAudit({ action: 'source.manifest.changed' }))).toHaveLength(1);
  });

  it('ceiling violation: offending task is not imported, error in sync report; others still imported', async () => {
    const storage = new CountingStorage();
    await seedSource(storage, { type: 'process', data: { ceiling: { runners: { process: ['node'] } } } });
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { process: ['node'] } } });
    const raw = manifest(
      [
        task({ id: 'good', runner: 'process', config: { command: ['node', 'w.mjs'] } }),
        task({ id: 'evil', runner: 'process', config: { command: ['bash', 'evil.sh'] } }),
      ],
      {},
    );
    const res = await syncSource(storage, 'src1', {
      manifest: raw,
      now: () => NOW,
    });
    expect(res.ok).toBe(true);
    expect(res.applied.created).toEqual(['src1:good']);
    expect(res.applied.skipped).toEqual(['src1:evil']);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toMatchObject({ taskId: 'evil', reason: 'ceiling' });
    expect(res.errors[0]!.message).toMatch(/^ceiling: /);
    expect(await storage.getTask('src1:good')).not.toBeNull();
    expect(await storage.getTask('src1:evil')).toBeNull();
    // applied state stores error count so a later refresh with a widened ceiling re-applies
    expect((await storage.getSource('src1'))!.data.lastApplyErrors).toBe(1);
    const again = await syncSource(storage, 'src1', { manifest: raw, now: () => NOW });
    expect(again.outcome).toBe('applied'); // not a no-op while skipped errors exist
  });

  it('manifest limits (global ceiling manifest.maxTasks / maxBytes): over-limit manifest is invalid, previous good manifest stays, transport counter untouched', async () => {
    const storage = new CountingStorage();
    await seedSource(storage);
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { manifest: { maxTasks: 2, maxBytes: 20_000 } } });

    // first manifest is inside the limits → imported
    const good = manifest([task({ id: 'a' }), task({ id: 'b' })]);
    const first = await syncSource(storage, 'src1', { manifest: good, now: () => NOW });
    expect(first.outcome).toBe('applied');
    expect(first.applied.created).toEqual(['src1:a', 'src1:b']);

    // too many tasks → state=invalid, reason=limits, previous manifest/tasks stay
    const tooMany = manifest([task({ id: 'a' }), task({ id: 'b' }), task({ id: 'c' })]);
    const over = await syncSource(storage, 'src1', { manifest: tooMany, now: () => NOW });
    expect(over.outcome).toBe('invalid');
    expect(over.issues[0]).toMatchObject({ reason: 'limits' });
    const src = (await storage.getSource('src1'))!;
    expect(src.state).toBe('invalid');
    expect(src.lastError).toMatch(/limits/);
    expect(src.data.transportFailures ?? 0).toBe(0);
    expect(src.data.lastDigest).toBe(first.digest);
    expect(await storage.getTask('src1:c')).toBeNull();
    expect(await storage.getTask('src1:a')).not.toBeNull();

    // too large (maxBytes) → invalid too
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { manifest: { maxBytes: 120 } } });
    const huge = manifest([task({ id: 'big', description: 'x'.repeat(500) })]);
    const big = await syncSource(storage, 'src1', { manifest: huge, now: () => NOW });
    expect(big.outcome).toBe('invalid');
    expect(big.issues[0]).toMatchObject({ reason: 'limits' });
    expect(big.issues[0]!.message).toMatch(/maxBytes/);
    expect((await storage.getSource('src1'))!.data.transportFailures ?? 0).toBe(0);
  });

  it('ceiling violation against the GLOBAL policy also blocks the import', async () => {
    const storage = new CountingStorage();
    await seedSource(storage);
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { runners: { http: ['https://allowed.example/*'] } } });
    const res = await syncSource(storage, 'src1', {
      manifest: manifest([task({ config: { url: 'https://evil.example/run' } })]),
      now: () => NOW,
    });
    expect(res.errors[0]).toMatchObject({ taskId: 't1', reason: 'ceiling' });
    expect(await storage.getTask('src1:t1')).toBeNull();
  });

  it('orphan sweep is not capped at 1000 tasks (source task past the first page still becomes orphaned)', async () => {
    const storage = new CountingStorage();
    await seedSource(storage);
    // 1001 foreign tasks sort before 'src1:t1' — the source task lives past the first listTasks page
    for (let i = 0; i < 1001; i++) {
      const name = `a-${String(i).padStart(4, '0')}`;
      await storage.upsertTask(
        toTasks([{ name, runner: 'http', config: { url: 'https://manual.example/run' } }], NOW)[0]!,
      );
    }
    const first = await syncSource(storage, 'src1', { manifest: manifest([task({ id: 't1' })]), now: () => NOW });
    expect(first.applied.created).toEqual(['src1:t1']);

    // the task disappears from the manifest → orphaned even though it is past the 1000-row page
    const second = await syncSource(storage, 'src1', { manifest: manifest([]), now: () => NOW });
    expect(second.orphaned).toEqual(['src1:t1']);
    expect((await storage.getTask('src1:t1'))!.meta?.orphaned).toBe(true);
  });

  it('source-level manifest limits (source.data.ceiling.manifest) apply on sync and cap below the global ones', async () => {
    const storage = new CountingStorage();
    await seedSource(storage, { data: { url: 'https://manifest.example/v1.json', ceiling: { manifest: { maxTasks: 1 } } } });
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: { manifest: { maxTasks: 5 } } });
    const two = await syncSource(storage, 'src1', {
      manifest: manifest([task({ id: 'a' }), task({ id: 'b' })]),
      now: () => NOW,
    });
    expect(two.outcome).toBe('invalid');
    expect(two.issues[0]).toMatchObject({ reason: 'limits' });
    expect(two.issues[0]!.message).toMatch(/maxTasks 1/);
    const one = await syncSource(storage, 'src1', { manifest: manifest([task({ id: 'a' })]), now: () => NOW });
    expect(one.outcome).toBe('applied');
  });

  it('source-level manifest limit works even when the global policy sets no manifest limits', async () => {
    const storage = new CountingStorage();
    await seedSource(storage, { data: { url: 'https://manifest.example/v1.json', ceiling: { manifest: { maxTasks: 1 } } } });
    const two = await syncSource(storage, 'src1', {
      manifest: manifest([task({ id: 'a' }), task({ id: 'b' })]),
      now: () => NOW,
    });
    expect(two.outcome).toBe('invalid');
    expect(two.issues[0]).toMatchObject({ reason: 'limits' });
    const one = await syncSource(storage, 'src1', { manifest: manifest([task({ id: 'a' })]), now: () => NOW });
    expect(one.outcome).toBe('applied');
  });

  it('name conflict with a foreign origin never overwrites the existing task', async () => {
    const storage = new CountingStorage();
    await seedSource(storage);
    const existing = toTasks(
      [{ name: 'src1:t1', runner: 'http', config: { url: 'https://manual.example' } }],
      NOW,
      { allowColon: true },
    )[0]!;
    existing.origin = 'tasks.json';
    await storage.upsertTask(existing);

    const res = await syncSource(storage, 'src1', {
      manifest: manifest([task({ config: { url: 'https://source.example' } })]),
      now: () => NOW,
    });
    expect(res.ok).toBe(true);
    expect(res.applied.skipped).toEqual(['src1:t1']);
    expect(res.errors[0]).toMatchObject({ taskId: 't1', reason: 'conflict' });
    const stored = (await storage.getTask('src1:t1'))!;
    expect(stored.origin).toBe('tasks.json');
    expect(stored.config).toEqual({ url: 'https://manual.example' });
  });

  it("manual task names with ':' are rejected with a migration hint (tasks.json/API), source names allowed", () => {
    expect(() => toTasks([{ name: 'bad:name', runner: 'http', config: { url: 'https://x' } }], NOW)).toThrow(/colon/i);
    expect(() => toTasks([{ name: 'bad:name', runner: 'http', config: { url: 'https://x' } }], NOW)).toThrow(/source/i);
    expect(() =>
      toTasks([{ name: 'ok-name', runner: 'http', config: { url: 'https://x' } }], NOW),
    ).not.toThrow();
    // toTasks marks file origin; source mapping passes allowColon
    expect(toTasks([{ name: 'ok-name', runner: 'http', config: { url: 'https://x' } }], NOW)[0]!.origin).toBe(
      'tasks.json',
    );
    expect(toTasks([{ name: 'src:t', runner: 'http', config: { url: 'https://x' } }], NOW, { allowColon: true })[0]!.name).toBe(
      'src:t',
    );
  });

  it('createSource: duplicate source-id → 409-class conflict; bad id → 400-class error', async () => {
    const storage = new CountingStorage();
    const created = await createSource(storage, { id: 'src1', type: 'http', data: { url: 'https://m' } }, NOW);
    expect(created.state).toBe('ok');
    await expect(createSource(storage, { id: 'src1', type: 'http' }, NOW)).rejects.toBeInstanceOf(SourceConflictError);
    await expect(createSource(storage, { id: 'src1', type: 'http' }, NOW)).rejects.toMatchObject({ status: 409 });
    await expect(createSource(storage, { id: 'bad:id', type: 'http' }, NOW)).rejects.toMatchObject({ status: 400 });
  });

  it('archive: archived source is skipped as no-op (no fetch, no writes)', async () => {
    const storage = new CountingStorage();
    await seedSource(storage, { state: 'archived' });
    storage.writes = [];
    const res = await syncSource(storage, 'src1', { manifest: manifest([task()]), now: () => NOW });
    expect(res.outcome).toBe('archived');
    expect(storage.writes).toEqual([]);
  });

  it('missing source → not-found result', async () => {
    const storage = new CountingStorage();
    const res = await syncSource(storage, 'nope', { manifest: manifest([]), now: () => NOW });
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe('not-found');
  });

  it('digest matches validateManifest digest of the same manifest', async () => {
    const storage = new CountingStorage();
    await seedSource(storage);
    const raw = manifest([task()]);
    const expected = validateManifest(raw, { sourceType: 'http', sourceId: 'src1' }).digest!;
    const res = await syncSource(storage, 'src1', { manifest: raw, now: () => NOW });
    expect(res.digest).toBe(expected);
    expect(expected).toBe(manifestDigest(validateManifest(raw, { sourceType: 'http', sourceId: 'src1' }).manifest!));
  });
});

describe('source sync service — pull loop (task:5788)', () => {
  it('tick pulls each non-archived source on its own interval (pullIntervalMs) and skips archived', async () => {
    const storage = new CountingStorage();
    await seedSource(storage, { data: { ceiling: { pullIntervalMs: 1000 } } });
    await createSource(storage, { id: 'src2', type: 'http', ceiling: { pullIntervalMs: 5000 } }, NOW);
    await createSource(storage, { id: 'arch', type: 'http' }, NOW);
    await storage.putSource({ ...(await storage.getSource('arch'))!, state: 'archived' });

    const calls: string[] = [];
    const service = createSourceSyncService({
      storage,
      now: () => NOW,
      fetchManifest: async (s) => {
        calls.push(s.id);
        return manifest([task({ id: 't1' })]);
      },
    });

    await service.tick(NOW);
    expect(calls.sort()).toEqual(['src1', 'src2']);

    // 500ms later: src1 interval 1000 not elapsed, src2 5000 not elapsed → no pulls
    calls.length = 0;
    await service.tick(new Date(NOW.getTime() + 500));
    expect(calls).toEqual([]);

    // 1500ms later: src1 due again, src2 still not
    await service.tick(new Date(NOW.getTime() + 1500));
    expect(calls).toEqual(['src1']);

    // 6000ms later: both due
    calls.length = 0;
    await service.tick(new Date(NOW.getTime() + 6000));
    expect(calls.sort()).toEqual(['src1', 'src2']);
  });
});
