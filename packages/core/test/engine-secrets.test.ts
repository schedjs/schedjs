import { describe, expect, it } from 'vitest';
import { createEngine } from '../src/engine.js';
import type { Runner, RunnerRunHooks, RunOutcome } from '../src/engine.js';
import type { Storage } from '../src/storage.js';
import type { TaskRecord } from '../src/types.js';
import { GLOBAL_POLICY_ID } from '../src/policy.js';
import { makeTask } from '../src/storage-contract.js';
import { createSecretStore } from '../src/secrets.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const PLAINTEXT = 'super-secret-value-42';
const ENV_VALUE = 'env-value-77';

async function seed(storage: Storage, task: TaskRecord): Promise<void> {
  await storage.upsertTask(task);
  if (task.schedule) {
    await storage.createSchedule({
      id: task.name,
      taskName: task.name,
      schedule: task.schedule,
      tz: task.tz,
      data: null,
      externalId: null,
      dedupKey: null,
      nextRunAt: task.nextRunAt,
      lastRunAt: task.lastRunAt,
      lockedAt: task.lockedAt,
      failCount: task.failCount,
      priority: task.priority,
      retry: task.retry,
      onOverlap: task.onOverlap ?? null,
      retryCount: task.retryCount,
      lastRunId: task.lastRunId,
      paused: task.paused,
      disabled: task.disabled,
      fileManaged: true,
    });
  }
}

interface Captured {
  task: TaskRecord;
  hooks: RunnerRunHooks | undefined;
}

function fakeRunner(impl?: (task: TaskRecord, hooks: RunnerRunHooks | undefined) => Promise<RunOutcome> | RunOutcome): {
  runner: Runner;
  captured: Captured[];
} {
  const captured: Captured[] = [];
  const runner: Runner = {
    async run(task, _runId, _startedAt, hooks): Promise<RunOutcome> {
      captured.push({ task, hooks });
      if (impl) return impl(task, hooks);
      return { status: 'succeeded' };
    },
  };
  return { runner, captured };
}

function secretTask(config: Record<string, unknown>, extra: Partial<TaskRecord> = {}): TaskRecord {
  return makeTask({
    name: 'secret-task',
    runner: 'http',
    schedule: { kind: 'interval', ms: 600_000 },
    nextRunAt: NOW,
    config,
    retry: { maxAttempts: 3, backoffMs: 1000 },
    ...extra,
  });
}

describe('engine — secret store + resolver seam (task:5786, AC7)', () => {
  it('resolves secret:/env: refs at any depth into the runtime config; run snapshot keeps refs; audits names only', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: 'master-key-1', actor: 'tester' });
    await store.set('API_KEY', PLAINTEXT);

    const task = secretTask({
      url: 'https://worker',
      auth: { apiKey: 'secret:API_KEY', header: 'x-worker-key' },
      headers: { 'X-Env': 'env:MY_ENV' },
      nested: { args: ['secret:API_KEY', 'env:MY_ENV', 'literal'] },
      data: { token: 'secret:API_KEY' },
    });
    await seed(storage, task);
    const { runner, captured } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, secretStore: store, env: { MY_ENV: ENV_VALUE } });

    await engine.runOnce(NOW);

    expect(captured).toHaveLength(1);
    expect(captured[0]!.task.config).toEqual({
      url: 'https://worker',
      auth: { apiKey: PLAINTEXT, header: 'x-worker-key' },
      headers: { 'X-Env': ENV_VALUE },
      nested: { args: [PLAINTEXT, ENV_VALUE, 'literal'] },
      data: { token: PLAINTEXT },
    });

    const runs = await storage.listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe('succeeded');
    // the run snapshot keeps refs as they are — no plaintext anywhere persisted
    expect(runs[0]!.data).toEqual({ token: 'secret:API_KEY' });
    expect(JSON.stringify(runs)).not.toContain(PLAINTEXT);
    expect(JSON.stringify(await storage.listSecrets())).not.toContain(PLAINTEXT);
    expect(JSON.stringify(await storage.listAudit())).not.toContain(PLAINTEXT);

    // audit: which run used which names (names only)
    const uses = await storage.listAudit({ action: 'secret.use' });
    const names = uses.map((u) => JSON.parse(u.detail!).name).sort();
    expect(names).toContain('secret:API_KEY');
    expect(names).toContain('env:MY_ENV');
    expect(uses.every((u) => u.taskName === 'secret-task')).toBe(true);
    expect(uses.every((u) => JSON.parse(u.detail!).runId === runs[0]!.id)).toBe(true);
  });

  it('missing secret → run failed(reason=secret), no retry, runner never called', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: 'master-key-1' });
    const task = secretTask({ auth: { apiKey: 'secret:ABSENT' } });
    await seed(storage, task);
    const { runner, captured } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, secretStore: store, env: {} });

    await engine.runOnce(NOW);

    expect(captured).toHaveLength(0);
    const runs = await storage.listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe('failed');
    expect(runs[0]!.error).toMatch(/^secret: /);
    expect(runs[0]!.error).toContain('ABSENT');
    // no retry scheduled: no second run after the backoff window
    await engine.runOnce(new Date(NOW.getTime() + 10_000));
    expect(await storage.listRuns()).toHaveLength(1);
  });

  it('disabled store (no master key) → secret: ref fails the run explicitly; sync/seed stays healthy', async () => {
    const storage = new MemoryStorage();
    const task = secretTask({ auth: { apiKey: 'secret:API_KEY' } });
    await seed(storage, task);
    const { runner, captured } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, secretStore: null, env: {} });

    await engine.runOnce(NOW);

    expect(captured).toHaveLength(0);
    const runs = await storage.listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe('failed');
    expect(runs[0]!.error).toMatch(/^secret: .*disabled/);
  });

  it('global deny/pattern blocks at run start (no runner call)', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: 'master-key-1' });
    await store.set('AWS_KEY', PLAINTEXT);
    await storage.putPolicy({
      id: GLOBAL_POLICY_ID,
      data: { secrets: { deny: ['AWS_*'], pattern: '^[A-Z_]+$' } },
    });
    const task = secretTask({ auth: { apiKey: 'secret:AWS_KEY' } });
    await seed(storage, task);
    const { runner, captured } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, secretStore: store, env: {} });

    await engine.runOnce(NOW);

    expect(captured).toHaveLength(0);
    const runs = await storage.listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe('failed');
    expect(runs[0]!.error).toMatch(/^secret: /);
    expect(runs[0]!.error).toContain('AWS_KEY');
    expect(JSON.stringify(runs)).not.toContain(PLAINTEXT);
  });

  it('source allowlist (via sourceCeiling seam AND policy row source:<id>) blocks outside names at run', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: 'master-key-1' });
    await store.set('API_KEY', PLAINTEXT);
    await store.set('OTHER_KEY', 'other');
    const task = secretTask({ auth: { apiKey: 'secret:OTHER_KEY' } });
    await seed(storage, task);

    const { runner, captured } = fakeRunner();
    const engine = createEngine({
      storage,
      runner,
      now: () => NOW,
      secretStore: store,
      env: {},
      sourceCeiling: () => ({ secretsAllowlist: ['API_*'] }),
    });
    await engine.runOnce(NOW);
    expect(captured).toHaveLength(0);
    const runs = await storage.listRuns();
    expect(runs[0]!.status).toBe('failed');
    expect(runs[0]!.error).toMatch(/^secret: /);
    expect(runs[0]!.error).toContain('OTHER_KEY');

    // default seam: origin=source:<id> reads the `policy` row with that id
    const storage2 = new MemoryStorage();
    const store2 = createSecretStore(storage2, { masterKey: 'master-key-1' });
    await store2.set('OTHER_KEY', 'other');
    await storage2.putPolicy({ id: 'source:src1', data: { secretsAllowlist: ['API_*'] } });
    const task2 = secretTask({ auth: { apiKey: 'secret:OTHER_KEY' } }, { name: 'origin-task' });
    (task2 as unknown as { origin: string }).origin = 'source:src1';
    await seed(storage2, task2);
    const { runner: runner2, captured: captured2 } = fakeRunner();
    const engine2 = createEngine({ storage: storage2, runner: runner2, now: () => NOW, secretStore: store2, env: {} });
    await engine2.runOnce(NOW);
    expect(captured2).toHaveLength(0);
    expect((await storage2.listRuns())[0]!.error).toMatch(/^secret: /);
  });

  it('source record ceiling (source.data.ceiling.secretsAllowlist) blocks outside names at run — no policy row needed', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: 'master-key-1' });
    await store.set('OTHER_KEY', 'other');
    await store.set('API_KEY', PLAINTEXT);
    await storage.putSource({
      id: 'src1',
      type: 'http',
      state: 'ok',
      lastError: null,
      data: { ceiling: { secretsAllowlist: ['API_*'] } },
      createdAt: NOW,
      updatedAt: NOW,
    });
    const blocked = secretTask({ auth: { apiKey: 'secret:OTHER_KEY' } }, { name: 'src1:blocked' });
    (blocked as unknown as { origin: string }).origin = 'source:src1';
    const allowed = secretTask({ auth: { apiKey: 'secret:API_KEY' } }, { name: 'src1:allowed' });
    (allowed as unknown as { origin: string }).origin = 'source:src1';
    await seed(storage, blocked);
    await seed(storage, allowed);

    const { runner, captured } = fakeRunner();
    const engine = createEngine({ storage, runner, now: () => NOW, secretStore: store, env: {} });
    await engine.runOnce(NOW);

    const runs = await storage.listRuns();
    const blockedRun = runs.find((r) => r.taskName === 'src1:blocked')!;
    expect(blockedRun.status).toBe('failed');
    expect(blockedRun.error).toMatch(/^secret: /);
    expect(blockedRun.error).toContain('OTHER_KEY');
    expect(runs.find((r) => r.taskName === 'src1:allowed')!.status).toBe('succeeded');
    expect(captured.map((c) => c.task.name)).toEqual(['src1:allowed']);
  });

  it('env: ref resolves through the resolver (injected env, not the runner) and is audited', async () => {
    const storage = new MemoryStorage();
    const task = secretTask({ headers: { Authorization: 'env:TASKS_JSON_TOKEN' } });
    await seed(storage, task);
    const { runner, captured } = fakeRunner();
    const engine = createEngine({
      storage,
      runner,
      now: () => NOW,
      secretStore: null,
      env: { TASKS_JSON_TOKEN: ENV_VALUE },
    });

    await engine.runOnce(NOW);

    expect(captured).toHaveLength(1);
    expect(captured[0]!.task.config.headers).toEqual({ Authorization: ENV_VALUE });
    const runs = await storage.listRuns();
    expect(runs[0]!.status).toBe('succeeded');
    expect(JSON.stringify(runs)).not.toContain(ENV_VALUE);
    const uses = await storage.listAudit({ action: 'secret.use' });
    expect(uses.map((u) => JSON.parse(u.detail!).name)).toContain('env:TASKS_JSON_TOKEN');
    expect(JSON.stringify(uses)).not.toContain(ENV_VALUE);
  });

  it('runner resolve hook (ssh keyFromEnv / mcp headers) goes through the engine resolver and is audited', async () => {
    const storage = new MemoryStorage();
    const task = secretTask({ auth: { keyFromEnv: 'SSH_KEY' } });
    await seed(storage, task);
    let resolved: string | undefined;
    const { runner } = fakeRunner(async (_task, hooks) => {
      resolved = await hooks!.resolve!('env:SSH_KEY');
      return { status: 'succeeded' };
    });
    const engine = createEngine({
      storage,
      runner,
      now: () => NOW,
      secretStore: null,
      env: { SSH_KEY: ENV_VALUE },
    });

    await engine.runOnce(NOW);

    expect(resolved).toBe(ENV_VALUE);
    expect((await storage.listRuns())[0]!.status).toBe('succeeded');
    expect(JSON.stringify(await storage.listRuns())).not.toContain(ENV_VALUE);
    const uses = await storage.listAudit({ action: 'secret.use' });
    expect(uses.map((u) => JSON.parse(u.detail!).name)).toContain('env:SSH_KEY');

    // A missing hook ref fails the run explicitly with reason secret
    const storage2 = new MemoryStorage();
    const task2 = secretTask({ auth: { keyFromEnv: 'MISSING_SSH_KEY' } });
    await seed(storage2, task2);
    const { runner: runner2 } = fakeRunner(async (_task, hooks) => {
      try {
        await hooks!.resolve!('env:MISSING_SSH_KEY');
        return { status: 'succeeded' };
      } catch (e) {
        return { status: 'failed', error: e instanceof Error ? e.message : String(e) };
      }
    });
    const engine2 = createEngine({ storage: storage2, runner: runner2, now: () => NOW, secretStore: null, env: {} });
    await engine2.runOnce(NOW);
    const run2 = (await storage2.listRuns())[0]!;
    expect(run2.status).toBe('failed');
    expect(run2.error).toMatch(/^secret: /);
  });
});
