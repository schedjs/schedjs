import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { loadTasksJson, toTasks, toWebhooks, upsertTaskDefinition } from '../src/tasks-json.js';
import type { TaskDefinition } from '../src/tasks-json.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOON = new Date('2026-08-16T12:00:00Z');
const asDef = (d: unknown) => d as TaskDefinition;

const baseTask = (name: string, webhooks?: unknown): TaskDefinition =>
  asDef({
    name,
    schedules: [{ interval: 'every 5 minutes' }],
    config: { url: 'http://worker:3000/tasks/x' },
    ...(webhooks !== undefined ? { webhooks } : {}),
  });

const wh = (over?: Record<string, unknown>) => ({
  provider: 'github',
  dedupKey: 'repo-push',
  secret: 's3cr3t',
  template: { repo: '$.repository.name', event: 'push' },
  filter: [{ path: '$.headers.x-github-event', op: 'equals', value: 'push' }],
  ...over,
});

describe('tasks.json webhooks[] (task:5551)', () => {
  it('parses a valid declaration into a file-managed WebhookRecord', () => {
    const defs = [baseTask('deploy', [wh({ priority: 5, retry: { maxAttempts: 2, backoffMs: 100 }, previousSecret: 'old', providerConfig: { toleranceSeconds: 400 } })])];
    const [w] = toWebhooks(defs, NOON);
    expect(w).toBeDefined();
    const expectedId = 'wh_' + createHash('sha256').update('deploy\0repo-push').digest('hex').slice(0, 24);
    expect(w).toEqual({
      id: expectedId,
      taskName: 'deploy',
      provider: 'github',
      providerConfig: { toleranceSeconds: 400 },
      secret: 's3cr3t',
      previousSecret: 'old',
      previousSecretExpiresAt: null,
      filter: [{ path: '$.headers.x-github-event', op: 'equals', value: 'push' }],
      template: { repo: '$.repository.name', event: 'push' },
      priority: 5,
      retry: { maxAttempts: 2, backoffMs: 100 },
      dedupKey: 'repo-push',
      paused: false,
      disabled: false,
      disabledBy: null,
      fileManaged: true,
      createdAt: NOON,
      updatedAt: NOON,
    });
  });

  it('defaults priority 0, retry null, filter/template/providerConfig empty', () => {
    const [w] = toWebhooks([baseTask('t', [{ provider: 'generic', dedupKey: 'k1', secret: 's' }])], NOON);
    expect(w!.priority).toBe(0);
    expect(w!.retry).toBeNull();
    expect(w!.filter).toBeNull();
    expect(w!.template).toBeNull();
    expect(w!.providerConfig).toEqual({});
    expect(w!.previousSecret).toBeNull();
    expect(w!.previousSecretExpiresAt).toBeNull();
  });

  it('accepts all four providers', () => {
    const list = ['generic', 'github', 'stripe', 'telegram'].map((provider, i) => ({
      provider,
      dedupKey: `k${i}`,
      secret: 's',
    }));
    expect(toWebhooks([baseTask('t', list)], NOON).map((w) => w.provider)).toEqual(['generic', 'github', 'stripe', 'telegram']);
  });

  it('rejects an unknown provider', () => {
    expect(() => toWebhooks([baseTask('t', [wh({ provider: 'gitlab' })])], NOON)).toThrow(/t.*provider|provider.*gitlab/i);
    expect(() => toWebhooks([baseTask('t', [wh({ provider: undefined })])], NOON)).toThrow(/provider/i);
  });

  it('requires dedupKey', () => {
    expect(() => toWebhooks([baseTask('t', [wh({ dedupKey: undefined })])], NOON)).toThrow(/dedupKey/);
    expect(() => toWebhooks([baseTask('t', [wh({ dedupKey: '' })])], NOON)).toThrow(/dedupKey/);
  });

  it('rejects duplicate dedupKey within one task and across tasks', () => {
    expect(() => toWebhooks([baseTask('t', [wh({ dedupKey: 'dup' }), wh({ dedupKey: 'dup' })])], NOON)).toThrow(
      /duplicate.*dedupKey.*dup/i,
    );
    expect(() =>
      toWebhooks([baseTask('a', [wh({ dedupKey: 'dup' })]), baseTask('b', [wh({ dedupKey: 'dup' })])], NOON),
    ).toThrow(/duplicate.*dedupKey.*dup.*b|b.*dup/i);
  });

  it('validates template and filter at declaration with task context', () => {
    expect(() => toWebhooks([baseTask('t', [wh({ template: { a: '$.x..y' } })])], NOON)).toThrow(/task "t"/);
    expect(() => toWebhooks([baseTask('t', [wh({ filter: [{ path: '$.body.a', op: 'nope', value: 1 }] })])], NOON)).toThrow(
      /task "t"/,
    );
  });

  it('rejects an empty previousSecret string or unknown providerConfig key', () => {
    expect(() => toWebhooks([baseTask('t', [wh({ providerConfig: { toleranceSecond: 5 } })])], NOON)).toThrow(
      /providerConfig/,
    );
    expect(() => toWebhooks([baseTask('t', [wh({ previousSecret: '' })])], NOON)).toThrow(/previousSecret/);
  });

  it('toTasks rejects a duplicate dedupKey across tasks (whole-file validation)', () => {
    const defs = [
      baseTask('a', [wh({ dedupKey: 'shared' })]),
      baseTask('b', [wh({ dedupKey: 'shared' })]),
    ];
    expect(() => toTasks(defs, NOON)).toThrow(/dedupKey/);
  });

  it('rejects bad secret/providerConfig/priority/retry shapes', () => {
    expect(() => toWebhooks([baseTask('t', [wh({ secret: undefined })])], NOON)).toThrow(/secret/);
    expect(() => toWebhooks([baseTask('t', [wh({ previousSecret: 42 })])], NOON)).toThrow(/previousSecret/);
    expect(() => toWebhooks([baseTask('t', [wh({ providerConfig: { toleranceSeconds: 0 } })])], NOON)).toThrow(
      /toleranceSeconds/,
    );
    expect(() => toWebhooks([baseTask('t', [wh({ priority: -1 })])], NOON)).toThrow(/priority/);
    expect(() => toWebhooks([baseTask('t', [wh({ retry: { maxAttempts: 0, backoffMs: 0 } })])], NOON)).toThrow(
      /retry/,
    );
    expect(() => toWebhooks([baseTask('t', [wh({ bogus: true })])], NOON)).toThrow(/bogus/);
  });

  it('toTasks eagerly rejects a malformed webhooks[] declaration', () => {
    expect(() => toTasks([baseTask('t', [wh({ dedupKey: undefined })])], NOON)).toThrow(/dedupKey/);
    expect(() => toTasks([baseTask('t', 'not-an-array')], NOON)).toThrow(/webhooks must be an array/);
  });

  it('loadTasksJson keeps the raw webhooks[] block', async () => {
    const file = join(tmpdir(), `sched-webhooks-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify({ tasks: [baseTask('t', [wh()])] }));
    try {
      const defs = await loadTasksJson(file);
      expect(defs[0]!.webhooks).toHaveLength(1);
      expect(toWebhooks(defs, NOON)[0]!.dedupKey).toBe('repo-push');
    } finally {
      rmSync(file, { force: true });
    }
  });
});

describe('tasks.json webhooks env substitution (task:5552)', () => {
  it('substitutes ${ENV_VAR} in secret and previousSecret (file path)', () => {
    const env = { HOOK_SECRET: 'from-env', OLD_SECRET: 'old-env' } as NodeJS.ProcessEnv;
    const [w] = toWebhooks(
      [baseTask('t', [wh({ secret: '${HOOK_SECRET}', previousSecret: '${OLD_SECRET}' })])],
      NOON,
      env,
    );
    expect(w!.secret).toBe('from-env');
    expect(w!.previousSecret).toBe('old-env');
  });

  it('substitutes multiple placeholders and mixed literals', () => {
    const env = { A: 'x', B: 'y' } as NodeJS.ProcessEnv;
    const [w] = toWebhooks([baseTask('t', [wh({ secret: 'pre-${A}-${B}-post' })])], NOON, env);
    expect(w!.secret).toBe('pre-x-y-post');
  });

  it('fails fast on an unset variable naming the variable and not leaking values', () => {
    const env = { SET_ME: 'super-secret-value' } as NodeJS.ProcessEnv;
    let err: unknown;
    try {
      toWebhooks([baseTask('t', [wh({ secret: '${SET_ME}-${MISSING_ONE}' })])], NOON, env);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/MISSING_ONE/);
    expect((err as Error).message).toContain('task "t"');
    expect((err as Error).message).not.toContain('super-secret-value');
  });

  it('fails on a malformed placeholder', () => {
    expect(() => toWebhooks([baseTask('t', [wh({ secret: '${not-closed' })])], NOON, {})).toThrow(/placeholder/i);
  });

  it('toTasks / runtime path does NOT substitute env (POST /tasks keeps literal)', async () => {
    const defs = [baseTask('t', [wh({ secret: '${HOOK_SECRET}' })])];
    const tasks = toTasks(defs, NOON);
    expect(tasks).toHaveLength(1);
    // declaration stays raw — no substitution, no env lookup on the runtime path
    expect(defs[0]!.webhooks![0]!.secret).toBe('${HOOK_SECRET}');
    const storage = new MemoryStorage();
    const prev = process.env.HOOK_SECRET;
    delete process.env.HOOK_SECRET;
    try {
      await expect(upsertTaskDefinition(storage, defs[0]!, NOON)).resolves.toBeDefined();
    } finally {
      if (prev !== undefined) process.env.HOOK_SECRET = prev;
    }
  });

  it('plain secrets (no placeholder) pass through untouched', () => {
    const [w] = toWebhooks([baseTask('t', [wh({ secret: 'plain$secret' })])], NOON, {});
    expect(w!.secret).toBe('plain$secret');
  });
});
