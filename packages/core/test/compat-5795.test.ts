import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadTasksJson, syncTasks } from '../src/tasks-json.js';
import type { TaskDefinition } from '../src/tasks-json.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOON = new Date('2026-08-16T12:00:00Z');

/**
 * tasks.json backward compatibility (requirements:197 §9, §16.5, §17;
 * task:5795): legacy names without ':' load and sync as before; ':' in a manual
 * name fails load/validation with the migration hint and writes nothing.
 */
describe('tasks.json compatibility (task:5795)', () => {
  it('legacy names without ":" sync as before: origin=tasks.json, schedules materialized', async () => {
    const storage = new MemoryStorage();
    const defs: TaskDefinition[] = [
      { name: 'sync_books_1', schedules: [{ interval: 'every 5 minutes' }], config: { url: 'http://worker/sync' } },
      { name: 'daily.digest-2', schedules: [{ cron: '0 9 * * *' }], config: { url: 'http://worker/digest' } },
    ];
    await syncTasks(storage, defs, NOON);
    const tasks = await storage.listTasks();
    expect(tasks.map((t) => t.name).sort()).toEqual(['daily.digest-2', 'sync_books_1']);
    expect(tasks.every((t) => t.origin === 'tasks.json')).toBe(true);
    expect(await storage.getSchedule('sync_books_1')).toMatchObject({ taskName: 'sync_books_1' });
    expect((await storage.getSchedule('daily.digest-2'))!.schedule).toEqual({ kind: 'cron', cron: '0 9 * * *' });
  });

  it('":" in a manual task name fails validation with the migration text and leaves storage untouched', async () => {
    const storage = new MemoryStorage();
    await storage.upsertTask({
      name: 'pre-existing',
      runner: 'http',
      schedule: null,
      tz: 'UTC',
      config: { url: 'http://worker/pre' },
      label: null,
      description: null,
      nextRunAt: null,
      lastRunAt: null,
      lockedAt: null,
      failCount: 0,
      priority: 0,
      retry: null,
      retryCount: 0,
      lastRunId: null,
      paused: false,
      disabled: false,
    });
    const defs: TaskDefinition[] = [
      { name: 'good', config: { url: 'http://worker/good' } },
      { name: 'bad:name', config: { url: 'http://worker/bad' } },
    ];
    const before = await storage.listTasks();
    const err = await syncTasks(storage, defs, NOON).catch((e: Error) => e);
    expect(String(err)).toMatch(/colon is reserved for source tasks/);
    expect(String(err)).toMatch(/rename the task/);
    // no partial writes: the pre-existing task stays, neither 'good' nor 'bad:name' landed
    expect(await storage.listTasks()).toEqual(before);
    expect(await storage.listSchedules()).toEqual([]);
  });

  it('a tasks.json file with ":" fails on load/sync through the file path too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sched-compat-'));
    const file = join(dir, 'tasks.json');
    try {
      writeFileSync(
        file,
        JSON.stringify({ tasks: [{ name: 'legacy:colon', config: { url: 'http://worker/x' } }] }),
      );
      const defs = await loadTasksJson(file);
      const storage = new MemoryStorage();
      const err = await syncTasks(storage, defs, NOON).catch((e: Error) => e);
      expect(String(err)).toMatch(/colon is reserved for source tasks/);
      expect(String(err)).toMatch(/rename the task/);
      expect(await storage.listTasks()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
