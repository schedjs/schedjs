import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import * as core from '../src/index.js';
import { DEFAULT_SCOPE, createScopeResolver, defaultScopeResolver, resolveScope } from '../src/scope.js';
import { createSqliteStorage } from '../src/sqlite.js';
import type { ScopeResolver } from '../src/scope.js';
import type { RunRecord, ScheduleRecord, TaskRecord } from '../src/types.js';

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    name: 'task-a',
    runner: 'http',
    schedule: { kind: 'cron', cron: '0 9 * * *' },
    tz: 'UTC',
    config: {},
    inputSchema: null,
    label: null,
    description: null,
    nextRunAt: new Date('2026-08-16T09:00:00Z'),
    lastRunAt: null,
    lockedAt: null,
    failCount: 0,
    priority: 0,
    retry: null,
    onOverlap: 'skip',
    retryCount: 0,
    lastRunId: null,
    timeoutMs: null,
    paused: false,
    disabled: false,
    disabledBy: null,
    fileManaged: true,
    ...overrides,
  };
}

function schedule(overrides: Partial<ScheduleRecord> = {}): ScheduleRecord {
  return {
    id: 'sched-1',
    taskName: 'task-a',
    schedule: { kind: 'cron', cron: '0 9 * * *' },
    tz: 'UTC',
    data: null,
    externalId: null,
    dedupKey: null,
    nextRunAt: new Date('2026-08-16T09:00:00Z'),
    lastRunAt: null,
    lockedAt: null,
    failCount: 0,
    priority: 0,
    retry: null,
    onOverlap: null,
    retryCount: 0,
    lastRunId: null,
    paused: false,
    disabled: false,
    disabledBy: null,
    fileManaged: true,
    ...overrides,
  };
}

function run(id: string): RunRecord {
  return {
    id,
    taskName: 'task-a',
    runner: 'http',
    startedAt: new Date('2026-08-16T09:00:00Z'),
    finishedAt: null,
    status: 'running',
    data: null,
    result: null,
    error: null,
    progress: null,
    log: null,
    artifacts: null,
    workerRef: null,
    attempt: 1,
    trigger: 'schedule',
    triggeredBy: null,
    scheduleId: null,
    temporary: false,
    retryOf: null,
  };
}

describe('scope seam — OSS resolver (requirements:197 §11, §16.3, AC11)', () => {
  it('resolves the constant default', () => {
    expect(DEFAULT_SCOPE).toBe('default');
    expect(createScopeResolver().resolve()).toBe('default');
    expect(defaultScopeResolver.resolve()).toBe('default');
    expect(resolveScope()).toBe('default');
  });

  it('re-exports the seam from @schedjs/core', () => {
    expect(core.DEFAULT_SCOPE).toBe('default');
    expect(core.createScopeResolver().resolve()).toBe('default');
    expect(core.resolveScope()).toBe('default');
  });

  it('OSS surface carries no tenant API (multi-tenancy is the paid control-plane only)', () => {
    expect(Object.keys(core).filter((name) => /tenant/i.test(name))).toEqual([]);
  });
});

describe('scope seam — storage writes go through the resolver (task:5784)', () => {
  it('default storage stamps scope=default on every existing-entity write', async () => {
    const db = new DatabaseSync(':memory:');
    const storage = createSqliteStorage(db);
    await storage.upsertTask(task());
    await storage.createSchedule(schedule());
    await storage.createRun(run('run-1'));
    await storage.createWebhook({
      id: 'wh-1',
      taskName: 'task-a',
      provider: 'generic',
      providerConfig: {},
      secret: 's3cr3t',
      previousSecret: null,
      previousSecretExpiresAt: null,
      filter: null,
      template: null,
      priority: 0,
      retry: null,
      dedupKey: null,
      paused: false,
      disabled: false,
      disabledBy: null,
      fileManaged: false,
      createdAt: new Date('2026-08-16T09:00:00Z'),
      updatedAt: new Date('2026-08-16T09:00:00Z'),
    });
    await storage.recordDelivery({
      id: 'del-1',
      webhookId: 'wh-1',
      deliveryId: 'delivery-1',
      receivedAt: new Date('2026-08-16T09:00:00Z'),
      status: 'scheduled',
      reason: null,
      reasonCode: null,
      payloadDigest: 'sha256:abc',
      payloadSize: 2,
      payload: '{}',
      scheduleId: null,
      data: null,
    });
    await storage.createTriggerToken({
      id: 'tok-1',
      taskName: 'task-a',
      label: 'ci',
      tokenHash: 'a'.repeat(64),
      createdAt: new Date(),
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
    });
    for (const table of ['scheduled_tasks', 'schedules', 'task_runs', 'webhooks', 'deliveries', 'trigger_tokens']) {
      const rows = db.prepare(`SELECT scope FROM ${table}`).all() as Array<{ scope: string }>;
      expect(rows.length, `${table} has rows`).toBe(1);
      expect(rows[0]!.scope, `${table}.scope`).toBe('default');
    }
  });

  it('an injected resolver stamps its value on writes while reads stay scope-less', async () => {
    const db = new DatabaseSync(':memory:');
    const tenantResolver: ScopeResolver = { resolve: () => 'tenant-42' };
    const storage = createSqliteStorage(db, { scopeResolver: tenantResolver });

    await storage.upsertTask(task());
    await storage.createSchedule(schedule());
    await storage.createRun(run('run-1'));

    expect((db.prepare(`SELECT scope FROM scheduled_tasks WHERE name = 'task-a'`).get() as { scope: string }).scope).toBe(
      'tenant-42',
    );
    expect((db.prepare(`SELECT scope FROM schedules WHERE id = 'sched-1'`).get() as { scope: string }).scope).toBe(
      'tenant-42',
    );
    expect((db.prepare(`SELECT scope FROM task_runs WHERE id = 'run-1'`).get() as { scope: string }).scope).toBe(
      'tenant-42',
    );

    // reads carry no scope field and are not filtered by it (OSS contract)
    const got = await storage.getTask('task-a');
    expect(got?.name).toBe('task-a');
    expect(Object.keys(got ?? {})).not.toContain('scope');
  });

  it('inserts stamp the resolved scope; re-upserts and updates keep the stored scope', async () => {
    const db = new DatabaseSync(':memory:');
    const storage = createSqliteStorage(db);
    await storage.upsertTask(task());
    await storage.createRun(run('run-1'));
    // a row that belongs to another scope (written by a different resolver build)
    db.prepare(`UPDATE scheduled_tasks SET scope = 'tenant-x' WHERE name = 'task-a'`).run();
    db.prepare(`UPDATE task_runs SET scope = 'tenant-x' WHERE id = 'run-1'`).run();

    // default-scoped re-upsert + mutations must not steal the row's scope
    await storage.upsertTask(task({ priority: 5 }));
    await storage.updateRun('run-1', { progress: 50 });
    await storage.finishRun('run-1', { status: 'succeeded' });

    const taskScope = db.prepare(`SELECT scope FROM scheduled_tasks WHERE name = 'task-a'`).get() as { scope: string };
    expect(taskScope.scope).toBe('tenant-x');
    const runScope = db.prepare(`SELECT scope FROM task_runs WHERE id = 'run-1'`).get() as { scope: string };
    expect(runScope.scope).toBe('tenant-x');
    // scope-less reads still see the row
    expect((await storage.listRuns()).map((r) => r.id)).toEqual(['run-1']);
    expect((await storage.getTask('task-a'))?.priority).toBe(5);
  });

  it('resolves per write, not once at open (a dynamic resolver is honoured)', async () => {
    const db = new DatabaseSync(':memory:');
    let call = 0;
    const storage = createSqliteStorage(db, { scopeResolver: { resolve: () => `scope-${++call}` } });
    await storage.upsertTask(task({ name: 'first' }));
    await storage.upsertTask(task({ name: 'second' }));
    const rows = db.prepare(`SELECT name, scope FROM scheduled_tasks ORDER BY name`).all() as Array<{
      name: string;
      scope: string;
    }>;
    expect(rows).toEqual([
      { name: 'first', scope: 'scope-1' },
      { name: 'second', scope: 'scope-2' },
    ]);
  });
});
