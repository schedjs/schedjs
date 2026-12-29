import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createDaemon } from '../src/daemon.js';
import type { RunOutcome, Runner } from '@schedjs/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/tasks.json', import.meta.url));
const NOW = new Date('2026-08-16T12:00:00Z');

function makeRunner(): Runner {
  return {
    async run(): Promise<RunOutcome> {
      return { status: 'succeeded' };
    },
  };
}

describe('daemon outbound emitters (task:6071)', () => {
  it('a dispatched run lands run.started + run.succeeded in outbound events', async () => {
    const daemon = createDaemon({
      tasksPath: FIXTURE,
      dbPath: ':memory:',
      runners: { test: makeRunner() },
      now: () => NOW,
    });
    await daemon.start();

    // advance past the every-minute schedule → one run
    await daemon.engine.runOnce(new Date('2026-08-16T12:02:00Z'));

    const { items } = await daemon.storage.listOutboundEvents({ limit: 50 });
    expect(items.map((e) => e.type).sort()).toEqual(['run.started', 'run.succeeded']);
    const started = items.find((e) => e.type === 'run.started')!;
    expect(started.taskName).toBe('every-minute');
    expect(started.payload).toMatchObject({ version: 1, event: 'run.started', task: { name: 'every-minute' } });
    const runs = await daemon.storage.listRuns();
    expect(runs).toHaveLength(1);
    expect(started.runId).toBe(runs[0]!.id);

    daemon.stop();
  });

  it('outbound.enabled=false silences every daemon-side event', async () => {
    const daemon = createDaemon({
      tasksPath: FIXTURE,
      dbPath: ':memory:',
      runners: { test: makeRunner() },
      now: () => NOW,
      outbound: { enabled: false },
    });
    await daemon.start();

    await daemon.engine.runOnce(new Date('2026-08-16T12:02:00Z'));

    expect((await daemon.storage.listRuns()).length).toBeGreaterThan(0);
    expect((await daemon.storage.listOutboundEvents({ limit: 50 })).items).toEqual([]);

    daemon.stop();
  });

  it('sync.failed is emitted once per failure streak (consecutiveFailures===1)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sched-outbound-sync-'));
    const tasksPath = join(dir, 'tasks.json');
    writeFileSync(tasksPath, JSON.stringify({ tasks: [] }), 'utf8');
    const daemon = createDaemon({
      tasksPath,
      dbPath: ':memory:',
      runners: { test: makeRunner() },
      now: () => NOW,
      outbound: { enabled: true },
    });
    try {
      await daemon.start();
      expect((await daemon.storage.listOutboundEvents({ limit: 50 })).items).toEqual([]);

      // broken file at runtime → streak 1 → one event
      writeFileSync(tasksPath, '{ not json', 'utf8');
      await daemon.runSyncOnce();
      await daemon.runSyncOnce(); // streak 2 — no second event
      const afterBreak = (await daemon.storage.listOutboundEvents({ limit: 50 })).items.filter(
        (e) => e.type === 'sync.failed',
      );
      expect(afterBreak).toHaveLength(1);
      expect(afterBreak[0]!.taskName).toBeNull();
      expect(afterBreak[0]!.payload).toEqual({
        version: 1,
        event: 'sync.failed',
        type: 'sync.failed',
        timestamp: NOW.toISOString(),
        error: expect.stringContaining('JSON'),
        consecutiveFailures: 1,
      });
      expect(afterBreak[0]!.id).toMatch(/^evt_[0-9a-f]{12}$/);

      // heal (streak resets), break again → a new incident event
      writeFileSync(tasksPath, JSON.stringify({ tasks: [] }), 'utf8');
      await daemon.runSyncOnce();
      writeFileSync(tasksPath, '{ broken again', 'utf8');
      await daemon.runSyncOnce();
      const total = (await daemon.storage.listOutboundEvents({ limit: 50 })).items.filter(
        (e) => e.type === 'sync.failed',
      );
      expect(total).toHaveLength(2);
    } finally {
      daemon.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
