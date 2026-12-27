import { describe, expect, it } from 'vitest';
import { createEngine } from '../src/engine.js';
import type { Runner } from '../src/engine.js';
import { MANIFEST_SCHEMA } from '../src/manifest.js';
import {
  acceptSourceTaskDrift,
  createSource,
  deleteSource,
  pinSourceTask,
  purgeSourceTask,
  rejectSourceTaskDrift,
  syncSource,
} from '../src/sources.js';
import type { SourceRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const manifest = (tasks: unknown[]) => ({ schema: MANIFEST_SCHEMA, tasks });
const task = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  config: { url: 'https://worker.example/run' },
  schedules: [{ cron: '0 9 * * *' }],
  ...over,
});

async function seedSource(storage: MemoryStorage): Promise<SourceRecord> {
  return createSource(storage, { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } }, NOW);
}

const sync = (storage: MemoryStorage, m: unknown, extra: Record<string, unknown> = {}) =>
  syncSource(storage, 'src1', { manifest: m, trigger: 'refresh', now: () => NOW, ...extra });

describe('source ownership (task:5789)', () => {
  it('schedule.owner=manifest: sync updates the schedule silently and audits it', async () => {
    const storage = new MemoryStorage();
    await seedSource(storage);
    await sync(storage, manifest([task()]));
    const s1 = (await storage.getSchedule('src1:t1'))!;
    expect(s1.owner).toBe('manifest');
    expect(s1.schedule).toEqual({ kind: 'cron', cron: '0 9 * * *' });

    const res = await sync(storage, manifest([task({ schedules: [{ cron: '0 10 * * *' }] })]));
    expect(res.drifted).toEqual([]);
    const s2 = (await storage.getSchedule('src1:t1'))!;
    expect(s2.schedule).toEqual({ kind: 'cron', cron: '0 10 * * *' });
    expect(s2.owner).toBe('manifest');
    expect((await storage.listAudit({ action: 'source.task.updated' })).length).toBeGreaterThan(0);
  });

  it('schedule.owner=operator: sync holds the rule, drift is visible, accept applies and keeps owner=operator', async () => {
    const storage = new MemoryStorage();
    await seedSource(storage);
    await sync(storage, manifest([task()]));
    await storage.updateSchedule('src1:t1', { owner: 'operator' });

    const changed = manifest([task({ schedules: [{ cron: '0 11 * * *' }] })]);
    const res = await sync(storage, changed);
    expect(res.drifted).toEqual(['src1:t1']);
    const held = (await storage.getSchedule('src1:t1'))!;
    expect(held.schedule).toEqual({ kind: 'cron', cron: '0 9 * * *' }); // not overwritten

    await acceptSourceTaskDrift(storage, 'src1', 'src1:t1', { actor: 'op', now: NOW });
    const accepted = (await storage.getSchedule('src1:t1'))!;
    expect(accepted.schedule).toEqual({ kind: 'cron', cron: '0 11 * * *' });
    expect(accepted.owner).toBe('operator'); // owner stays operator
    const t = (await storage.getTask('src1:t1'))!;
    expect((t.meta!.lastAccepted as { schedules: unknown[] }).schedules).toEqual([{ cron: '0 11 * * *' }]);
    expect((await storage.listAudit({ action: 'source.task.accepted' })).length).toBeGreaterThan(0);
  });

  it('reject records drift_rejected[digest]: hidden for that digest, visible again on a new digest', async () => {
    const storage = new MemoryStorage();
    await seedSource(storage);
    await sync(storage, manifest([task()]));
    await storage.updateSchedule('src1:t1', { owner: 'operator' });

    const changed = manifest([task({ schedules: [{ cron: '0 12 * * *' }] })]);
    expect((await sync(storage, changed)).drifted).toEqual(['src1:t1']);
    await rejectSourceTaskDrift(storage, 'src1', 'src1:t1', { actor: 'op', now: NOW });
    const rows = await storage.listSourceTaskDrift('src1');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.taskName).toBe('src1:t1');

    // Same digest again (force a non-noop pass by dropping the stored digest):
    // the rejected drift stays hidden.
    const src = (await storage.getSource('src1'))!;
    await storage.putSource({ ...src, data: { ...src.data, lastDigest: undefined } });
    const hidden = await sync(storage, changed);
    expect(hidden.drifted).toEqual([]);

    // New digest → drift shows again.
    const later = manifest([task({ schedules: [{ cron: '0 13 * * *' }] })]);
    expect((await sync(storage, later)).drifted).toEqual(['src1:t1']);
  });

  it('pinned: sync holds config/inputSchema/timeoutMs and shows drift; accept updates config and clears pin', async () => {
    const storage = new MemoryStorage();
    await seedSource(storage);
    await sync(storage, manifest([task()]));
    await pinSourceTask(storage, 'src1', 'src1:t1', { actor: 'op' });

    const changed = manifest([task({ config: { url: 'https://v2.example/run' }, timeoutMs: 5000 })]);
    const res = await sync(storage, changed);
    expect(res.drifted).toEqual(['src1:t1']);
    const held = (await storage.getTask('src1:t1'))!;
    expect(held.config).toEqual({ url: 'https://worker.example/run' });
    expect(held.timeoutMs).toBeNull();
    expect(held.meta!.pinned).toBe(true);

    await acceptSourceTaskDrift(storage, 'src1', 'src1:t1', { actor: 'op', now: NOW });
    const accepted = (await storage.getTask('src1:t1'))!;
    expect(accepted.config).toEqual({ url: 'https://v2.example/run' });
    expect(accepted.timeoutMs).toBe(5000);
    expect(accepted.meta!.pinned).toBe(false);
  });

  it('pinned reject hides the drift until a new digest', async () => {
    const storage = new MemoryStorage();
    await seedSource(storage);
    await sync(storage, manifest([task()]));
    await pinSourceTask(storage, 'src1', 'src1:t1', { actor: 'op' });

    const changed = manifest([task({ config: { url: 'https://v2.example/run' } })]);
    expect((await sync(storage, changed)).drifted).toEqual(['src1:t1']);
    await rejectSourceTaskDrift(storage, 'src1', 'src1:t1', { actor: 'op', now: NOW });
    expect((await storage.getTask('src1:t1'))!.config).toEqual({ url: 'https://worker.example/run' });

    const src = (await storage.getSource('src1'))!;
    await storage.putSource({ ...src, data: { ...src.data, lastDigest: undefined } });
    expect((await sync(storage, changed)).drifted).toEqual([]);

    const later = manifest([task({ config: { url: 'https://v3.example/run' } })]);
    expect((await sync(storage, later)).drifted).toEqual(['src1:t1']);
  });

  it('pinned survives orphaned and return; per-task last accepted (incl. schedules) gives no false drift', async () => {
    const storage = new MemoryStorage();
    await seedSource(storage);
    await sync(storage, manifest([task()]));
    await pinSourceTask(storage, 'src1', 'src1:t1', { actor: 'op' });
    const schedBefore = (await storage.getSchedule('src1:t1'))!;
    await storage.updateSchedule('src1:t1', { paused: true }); // operator left it paused

    // Task leaves the manifest → orphaned; schedules/enabled/owner/pinned untouched.
    const gone = await sync(storage, manifest([]));
    expect(gone.orphaned).toEqual(['src1:t1']);
    const orphan = (await storage.getTask('src1:t1'))!;
    expect(orphan.meta!.orphaned).toBe(true);
    expect(orphan.meta!.pinned).toBe(true);
    const schedOrphan = (await storage.getSchedule('src1:t1'))!;
    expect(schedOrphan.paused).toBe(true);
    expect(schedOrphan.disabled).toBe(schedBefore.disabled);
    expect(schedOrphan.owner).toBe('manifest');
    expect(orphan.meta!.lastAccepted).toEqual((await storage.getTask('src1:t1'))!.meta!.lastAccepted);

    // Task returns with the same definition → restored, no false drift,
    // operator's paused stays (no auto-enable).
    const back = await sync(storage, manifest([task()]));
    expect(back.restored).toEqual(['src1:t1']);
    expect(back.drifted).toEqual([]);
    const returned = (await storage.getTask('src1:t1'))!;
    expect(returned.meta!.orphaned).toBe(false);
    expect(returned.meta!.pinned).toBe(true);
    expect((await storage.getSchedule('src1:t1'))!.paused).toBe(true);
  });

  it('orphaned: enabled/paused untouched, engine does not start new runs, running finishes', async () => {
    const storage = new MemoryStorage();
    await seedSource(storage);
    await sync(storage, manifest([task({ schedules: [{ cron: '* * * * *' }] })]));
    const schedule = (await storage.getSchedule('src1:t1'))!;
    // make it due now for the engine tick
    await storage.updateSchedule(schedule.id, { nextRunAt: NOW });

    const calls: string[] = [];
    const runner: Runner = {
      async run(t) {
        calls.push(t.name);
        return { status: 'succeeded' };
      },
    };
    const engine = createEngine({ storage, runner, now: () => NOW });

    // orphan it: manifest without the task; schedule stays enabled
    const gone = await sync(storage, manifest([]));
    expect(gone.orphaned).toEqual(['src1:t1']);
    expect((await storage.getSchedule('src1:t1'))!.disabled).toBe(false);
    expect((await storage.getSchedule('src1:t1'))!.paused).toBe(false);

    const runsBefore = (await storage.listRuns()).length;
    await engine.runOnce(NOW);
    expect(calls).toEqual([]);
    expect((await storage.listRuns()).length).toBe(runsBefore);
    await expect(engine.triggerTask('src1:t1', {}, NOW)).resolves.toBeNull();

    // a run already running is not cancelled by the orphan flag
    const running = {
      id: 'run-running',
      taskName: 'src1:t1',
      runner: 'http',
      startedAt: NOW,
      finishedAt: null,
      status: 'running' as const,
      data: null,
      result: null,
      error: null,
      progress: null,
      log: null,
      artifacts: null,
      workerRef: null,
      attempt: 1,
      trigger: 'schedule' as const,
      triggeredBy: null,
      scheduleId: 'src1:t1',
      temporary: false,
      retryOf: null,
    };
    await storage.createRun(running);
    await engine.runOnce(NOW);
    expect((await storage.getRun('run-running'))!.status).toBe('running');
  });

  it('manifest-owned schedule that leaves and returns re-enables (sync-owned disabled flag cleared)', async () => {
    const storage = new MemoryStorage();
    await seedSource(storage);
    await sync(storage, manifest([task({ schedules: [{ cron: '0 9 * * *' }, { cron: '0 10 * * *' }] })]));
    expect((await storage.getSchedule('src1:t1#1'))!.disabled).toBe(false);
    // second schedule leaves the manifest → sync disables it
    await sync(storage, manifest([task({ schedules: [{ cron: '0 9 * * *' }] })]));
    const gone = (await storage.getSchedule('src1:t1#1'))!;
    expect(gone.disabled).toBe(true);
    expect(gone.disabledBy).toBe('sync');
    // comes back with the same rule → revived
    await sync(storage, manifest([task({ schedules: [{ cron: '0 9 * * *' }, { cron: '0 10 * * *' }] })]));
    const back = (await storage.getSchedule('src1:t1#1'))!;
    expect(back.disabled).toBe(false);
    expect(back.disabledBy).toBeNull();
  });

  it('soft delete → archived + orphaned; purge explicit; repeated source picks tasks up again', async () => {
    const storage = new MemoryStorage();
    await seedSource(storage);
    await sync(storage, manifest([task()]));

    const del = await deleteSource(storage, 'src1', { actor: 'op', now: NOW });
    expect(del.archived).toBe(true);
    expect(del.orphaned).toEqual(['src1:t1']);
    expect((await storage.getSource('src1'))!.state).toBe('archived');
    expect((await storage.getTask('src1:t1'))!.meta!.orphaned).toBe(true);
    expect(await storage.getSchedule('src1:t1')).not.toBeNull(); // task + history kept

    // same source id re-registered → revives; next sync un-orphans the task
    const again = await createSource(storage, { id: 'src1', type: 'http', data: { url: 'https://m.example/v1.json' } }, NOW);
    expect(again.state).toBe('ok');
    const res = await sync(storage, manifest([task()]));
    expect(res.restored).toEqual(['src1:t1']);
    const t = (await storage.getTask('src1:t1'))!;
    expect(t.meta!.orphaned).toBe(false);

    // purge one task explicitly
    expect(await purgeSourceTask(storage, 'src1', 'src1:t1', { actor: 'op' })).toBe(true);
    expect(await storage.getTask('src1:t1')).toBeNull();
    expect(await storage.getSchedule('src1:t1')).toBeNull();

    // purgeTasks on delete
    await sync(storage, manifest([task({ label: 'v2' })]));
    const purged = await deleteSource(storage, 'src1', { purgeTasks: true, actor: 'op', now: NOW });
    expect(purged.purged).toEqual(['src1:t1']);
    expect(await storage.getTask('src1:t1')).toBeNull();
  });
});
