import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSqliteStorage } from '../src/sqlite.js';
import { makeTriggerToken } from '../src/storage-contract.js';

/**
 * task:5827 (requirements:211 AC7) — schema step in initialize:
 * legacy trigger_tokens rows become api_keys scope=trigger in ONE transaction,
 * idempotent on re-run, no duplicates on concurrent starts, dual-write retry
 * safe. The trigger_tokens table is NOT dropped.
 */
const T0 = 1_700_000_000_000;

function seedLegacyTriggerTokens(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE trigger_tokens (
      id TEXT PRIMARY KEY,
      task_name TEXT NOT NULL,
      label TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      revoked_at INTEGER,
      last_used_at INTEGER,
      scope TEXT NOT NULL DEFAULT 'default'
    );
  `);
  const ins = db.prepare(
    `INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at, expires_at, revoked_at, last_used_at, scope)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  ins.run('tok-1', 'task-a', 'ci', 'a'.repeat(64), T0, T0 + 86_400_000, null, null, 'default');
  ins.run('tok-2', 'task-b', 'deploy', 'b'.repeat(64), T0 + 1, null, T0 + 2, T0 + 3, 'default');
  ins.run('tok-3', 'task-c', 'ops', 'c'.repeat(64), T0 + 4, null, null, T0 + 5, 'tenant-x');
}

function apiKeyRows(db: DatabaseSync): Array<Record<string, unknown>> {
  return db
    .prepare(
      `SELECT id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by,
              created_at, expires_at, revoked_at, last_used_at
       FROM api_keys ORDER BY id`,
    )
    .all() as Array<Record<string, unknown>>;
}

function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare(`SELECT version FROM sched_schema_version LIMIT 1`).get() as
    | { version: number }
    | undefined;
  return Number(row?.version);
}

describe('sqlite adapter — access schema step (task:5827)', () => {
  it('migrates K legacy trigger_tokens rows into K api_keys rows (same hashes, fields mapped)', async () => {
    const db = new DatabaseSync(':memory:');
    seedLegacyTriggerTokens(db);
    const storage = createSqliteStorage(db);

    expect(apiKeyRows(db)).toEqual([
      {
        id: 'tok-1',
        scope: 'default',
        label: 'ci',
        key_hash: 'a'.repeat(64),
        prefix: null,
        key_scope: 'trigger',
        task_name: 'task-a',
        subject_user_id: null,
        created_by: null,
        created_at: T0,
        expires_at: T0 + 86_400_000,
        revoked_at: null,
        last_used_at: null,
      },
      {
        id: 'tok-2',
        scope: 'default',
        label: 'deploy',
        key_hash: 'b'.repeat(64),
        prefix: null,
        key_scope: 'trigger',
        task_name: 'task-b',
        subject_user_id: null,
        created_by: null,
        created_at: T0 + 1,
        expires_at: null,
        revoked_at: T0 + 2,
        last_used_at: T0 + 3,
      },
      {
        id: 'tok-3',
        scope: 'tenant-x',
        label: 'ops',
        key_hash: 'c'.repeat(64),
        prefix: null,
        key_scope: 'trigger',
        task_name: 'task-c',
        subject_user_id: null,
        created_by: null,
        created_at: T0 + 4,
        expires_at: null,
        revoked_at: null,
        last_used_at: T0 + 5,
      },
    ]);
    // the legacy table is kept intact (drop is a next-major decision)
    expect((db.prepare('SELECT COUNT(*) AS c FROM trigger_tokens').get() as { c: number }).c).toBe(3);
    expect(schemaVersion(db)).toBe(16);

    // old plaintext hashes keep authenticating, through both the legacy alias and api_keys
    expect(await storage.getTriggerTokenByHash('a'.repeat(64))).toEqual({
      id: 'tok-1',
      taskName: 'task-a',
      label: 'ci',
      tokenHash: 'a'.repeat(64),
      createdAt: new Date(T0),
      expiresAt: new Date(T0 + 86_400_000),
      revokedAt: null,
      lastUsedAt: null,
    });
    const throughKey = (await storage.getApiKeyByHash('b'.repeat(64)))!;
    expect(throughKey.key.id).toBe('tok-2');
    expect(throughKey.key.scope).toBe('trigger');
    expect(throughKey.key.taskName).toBe('task-b');
    expect(throughKey.key.revokedAt).toEqual(new Date(T0 + 2));
    expect(throughKey.key.lastUsedAt).toEqual(new Date(T0 + 3));
    expect((await storage.listApiKeys({ scope: 'trigger' })).map((k) => k.id)).toEqual(['tok-1', 'tok-2', 'tok-3']);
  });

  it('re-open is idempotent: 0 changes, no duplicate rows', async () => {
    const db = new DatabaseSync(':memory:');
    seedLegacyTriggerTokens(db);
    createSqliteStorage(db);
    const before = apiKeyRows(db);

    createSqliteStorage(db);
    createSqliteStorage(db);
    expect(apiKeyRows(db)).toEqual(before);
    expect(schemaVersion(db)).toBe(16);
  });

  it('a pre-existing api_keys row with the same keyHash is left untouched (field check)', () => {
    const db = new DatabaseSync(':memory:');
    seedLegacyTriggerTokens(db);
    // simulate an api_keys row that already exists for tok-1 with operator-edited fields
    db.exec(`
      CREATE TABLE api_keys (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL DEFAULT 'default', label TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE, prefix TEXT, key_scope TEXT NOT NULL, task_name TEXT,
        subject_user_id TEXT, created_by TEXT, created_at INTEGER NOT NULL, expires_at INTEGER,
        revoked_at INTEGER, last_used_at INTEGER
      );
    `);
    db.prepare(
      `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, created_at)
       VALUES ('tok-1', 'default', 'operator-renamed', ?, NULL, 'trigger', 'task-a', ?)`,
    ).run('a'.repeat(64), T0);

    createSqliteStorage(db);
    const rows = apiKeyRows(db);
    expect(rows.map((r) => r.id)).toEqual(['tok-1', 'tok-2', 'tok-3']);
    expect(rows.find((r) => r.id === 'tok-1')!.label).toBe('operator-renamed');
  });

  it('double start on the same database file yields no duplicates', () => {
    // two connections on a file DB: both opens run the schema step; the
    // BEGIN IMMEDIATE transaction serializes them → second sees version 16.
    const dir = `${process.env.TMPDIR ?? process.env.TEMP ?? '/tmp'}`.replace(/\\/g, '/');
    const file = `${dir}/sched-sqlite-migration-${process.pid}-${Date.now()}.db`;
    const db1 = new DatabaseSync(file);
    seedLegacyTriggerTokens(db1);
    const db2 = new DatabaseSync(file);
    try {
      createSqliteStorage(db1);
      createSqliteStorage(db2);
      const c = (db2.prepare('SELECT COUNT(*) AS c FROM api_keys').get() as { c: number }).c;
      expect(c).toBe(3);
      expect((db1.prepare('SELECT COUNT(*) AS c FROM api_keys').get() as { c: number }).c).toBe(3);
      expect(schemaVersion(db2)).toBe(16);
    } finally {
      db1.close();
      db2.close();
    }
  });

  it('dual-write: createTriggerToken retry after a partial write is idempotent', async () => {
    const db = new DatabaseSync(':memory:');
    const storage = createSqliteStorage(db);
    const tok = makeTriggerToken({ id: 'tok-1', tokenHash: 'd'.repeat(64), taskName: 'task-a', label: 'ci' });
    // partial failure: api_keys step committed, trigger_tokens step never ran
    db.prepare(
      `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by, created_at, expires_at, revoked_at, last_used_at)
       VALUES (?, 'default', ?, ?, NULL, 'trigger', ?, NULL, NULL, ?, ?, ?, ?)`,
    ).run(
      tok.id,
      tok.label,
      tok.tokenHash,
      tok.taskName,
      tok.createdAt.getTime(),
      null,
      null,
      null,
    );

    await expect(storage.createTriggerToken(tok)).resolves.toBeUndefined();
    expect((db.prepare('SELECT COUNT(*) AS c FROM api_keys').get() as { c: number }).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS c FROM trigger_tokens').get() as { c: number }).c).toBe(1);
    const legacy = db.prepare('SELECT * FROM trigger_tokens WHERE id = ?').get('tok-1') as Record<string, unknown>;
    expect(legacy.token_hash).toBe(tok.tokenHash);
    expect(legacy.label).toBe('ci');
  });

  it('dual-write: the trigger_tokens step never overwrites token_hash', async () => {
    const db = new DatabaseSync(':memory:');
    const storage = createSqliteStorage(db);
    const createdAt = new Date(T0);
    // stale trigger_tokens row carrying the same id but a different stored hash
    db.prepare(
      `INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at, expires_at, revoked_at, last_used_at, scope)
       VALUES ('tok-9', 'task-a', 'stale', ?, ?, NULL, NULL, NULL, 'default')`,
    ).run('z'.repeat(64), T0);
    // api_keys is the source of truth and already carries the current hash
    await storage.createApiKey({
      id: 'tok-9',
      label: 'ci',
      keyHash: 'n'.repeat(64),
      prefix: null,
      scope: 'trigger',
      taskName: 'task-a',
      subjectUserId: null,
      createdBy: null,
      createdAt,
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
    });

    await storage.createTriggerToken({
      id: 'tok-9',
      taskName: 'task-a',
      label: 'ci-v2',
      tokenHash: 'n'.repeat(64),
      createdAt,
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
    });
    const row = db.prepare('SELECT * FROM trigger_tokens WHERE id = ?').get('tok-9') as Record<string, unknown>;
    expect(row.token_hash).toBe('z'.repeat(64));
    expect(row.label).toBe('ci-v2');
  });
});
