import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSqliteStorage } from '../src/sqlite.js';

/** Existing tables that gain the portability-seam `scope` column. */
const SCOPED_EXISTING = ['scheduled_tasks', 'schedules', 'task_runs', 'webhooks', 'deliveries', 'trigger_tokens'];
/** New tables created already carrying `scope` (requirements:197 §16.3). */
const SCOPED_NEW = ['sources', 'source_tokens', 'secrets', 'policy', 'source_audit', 'source_task_drift'];
const SCOPED_ALL = [...SCOPED_EXISTING, ...SCOPED_NEW];

/**
 * Literal pre-scope schema snapshot (the state just before the scope migration,
 * storage-* 0.7.x) — NOT derived from the code under test, so the migration is
 * proven against a real old file.
 */
const PRE_SCOPE_DDL = `
  CREATE TABLE scheduled_tasks (
    name TEXT PRIMARY KEY, runner TEXT NOT NULL DEFAULT 'http', schedule_json TEXT NOT NULL,
    tz TEXT NOT NULL DEFAULT 'UTC', config_json TEXT NOT NULL DEFAULT '{}', input_schema TEXT,
    label TEXT, description TEXT, next_run_at INTEGER, last_run_at INTEGER, locked_at INTEGER,
    fail_count INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 0, retry_json TEXT,
    on_overlap TEXT, retry_count INTEGER NOT NULL DEFAULT 0, last_run_id TEXT, timeout_ms INTEGER,
    paused INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0, disabled_by TEXT,
    file_managed INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE schedules (
    id TEXT PRIMARY KEY, task_name TEXT NOT NULL, schedule_json TEXT NOT NULL,
    tz TEXT NOT NULL DEFAULT 'UTC', data TEXT, external_id TEXT, dedup_key TEXT UNIQUE,
    next_run_at INTEGER, last_run_at INTEGER, locked_at INTEGER, fail_count INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0, retry_json TEXT, on_overlap TEXT,
    retry_count INTEGER NOT NULL DEFAULT 0, last_run_id TEXT, paused INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0, disabled_by TEXT, file_managed INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE task_runs (
    id TEXT PRIMARY KEY, task_name TEXT NOT NULL, runner TEXT NOT NULL DEFAULT 'http',
    started_at INTEGER NOT NULL, finished_at INTEGER, status TEXT NOT NULL, data TEXT, result TEXT,
    error TEXT, progress INTEGER, log TEXT, artifacts TEXT, worker_ref TEXT,
    attempt INTEGER NOT NULL DEFAULT 1, "trigger" TEXT NOT NULL DEFAULT 'schedule', triggered_by TEXT,
    schedule_id TEXT, temporary INTEGER NOT NULL DEFAULT 0, retry_of TEXT
  );
  CREATE TABLE webhooks (
    id TEXT PRIMARY KEY, task_name TEXT NOT NULL, provider TEXT NOT NULL, provider_config TEXT,
    secret TEXT NOT NULL, previous_secret TEXT, previous_secret_expires_at INTEGER, filter_json TEXT,
    template_json TEXT, priority INTEGER NOT NULL DEFAULT 0, retry_json TEXT, dedup_key TEXT UNIQUE,
    paused INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0, disabled_by TEXT,
    file_managed INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE deliveries (
    id TEXT PRIMARY KEY, webhook_id TEXT NOT NULL, delivery_id TEXT NOT NULL,
    received_at INTEGER NOT NULL, status TEXT NOT NULL, reason TEXT, reason_code TEXT,
    payload_digest TEXT NOT NULL, payload_size INTEGER NOT NULL, payload TEXT NOT NULL,
    schedule_id TEXT, data TEXT, UNIQUE (webhook_id, delivery_id)
  );
  CREATE TABLE trigger_tokens (
    id TEXT PRIMARY KEY, task_name TEXT NOT NULL, label TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER,
    revoked_at INTEGER, last_used_at INTEGER
  );
`;

/** Pre-scope fixture rows: one per existing scoped table. */
const PRE_SCOPE_ROWS = `
  INSERT INTO scheduled_tasks (name, runner, schedule_json, tz, config_json, created_at, updated_at)
    VALUES ('old-task', 'http', '{"kind":"cron","cron":"0 9 * * *"}', 'UTC', '{}', 1, 1);
  INSERT INTO schedules (id, task_name, schedule_json, tz, created_at, updated_at)
    VALUES ('old-sched', 'old-task', '{"kind":"cron","cron":"0 9 * * *"}', 'UTC', 1, 1);
  INSERT INTO task_runs (id, task_name, runner, started_at, status)
    VALUES ('old-run', 'old-task', 'http', 1, 'succeeded');
  INSERT INTO webhooks (id, task_name, provider, secret, created_at, updated_at)
    VALUES ('old-wh', 'old-task', 'generic', 's3cr3t', 1, 1);
  INSERT INTO deliveries (id, webhook_id, delivery_id, received_at, status, payload_digest, payload_size, payload)
    VALUES ('old-del', 'old-wh', 'd-1', 1, 'dispatched', 'sha256:abc', 2, '{}');
  INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at)
    VALUES ('old-tok', 'old-task', 'ci', '${'b'.repeat(64)}', 1);
`;

interface ColumnInfo {
  name: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

function columnsOf(db: DatabaseSync, table: string): ColumnInfo[] {
  return db.prepare(`PRAGMA table_info(${table})`).all() as unknown as ColumnInfo[];
}

function tableNames(db: DatabaseSync): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(
    (r) => r.name,
  );
}

/** Column names of every UNIQUE index on `table` (PK autoindex included). */
function uniqueIndexColumns(db: DatabaseSync, table: string): string[][] {
  const idxs = db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string; unique: number }>;
  return idxs
    .filter((i) => i.unique === 1)
    .map((i) =>
      (db.prepare(`PRAGMA index_info(${i.name})`).all() as Array<{ name: string | null }>).map(
        (c) => c.name ?? '<expr>',
      ),
    );
}

describe('sqlite scope seam (requirements:197 §16.3, AC8/AC11)', () => {
  it('creates the new scoped tables and adds `scope` DEFAULT default to every scoped table', () => {
    const db = new DatabaseSync(':memory:');
    createSqliteStorage(db);
    expect(tableNames(db)).toEqual(expect.arrayContaining(SCOPED_ALL));
    for (const table of SCOPED_ALL) {
      const scope = columnsOf(db, table).find((c) => c.name === 'scope');
      expect(scope, `${table}.scope`).toBeDefined();
      expect(scope!.notnull, `${table}.scope NOT NULL`).toBe(1);
      expect(scope!.dflt_value, `${table}.scope default`).toBe("'default'");
      expect(scope!.pk, `${table}.scope is not part of the PK`).toBe(0);
    }
    const indexes = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all() as Array<{ name: string }>).map(
      (r) => r.name,
    );
    expect(indexes).toEqual(
      expect.arrayContaining([
        'idx_sources_scope',
        'idx_source_tokens_source',
        'idx_source_tokens_scope',
        'idx_secrets_scope',
        'idx_policy_scope',
        'idx_source_audit_source_at',
        'idx_source_audit_at',
        'idx_source_audit_scope',
        'idx_source_task_drift_scope',
      ]),
    );
  });

  it('migrates a literal pre-scope database with data: rows survive and read scope=default', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(PRE_SCOPE_DDL);
    db.exec(PRE_SCOPE_ROWS);

    const storage = createSqliteStorage(db);

    // old rows are intact and mapped through the public API
    expect((await storage.getTask('old-task'))?.name).toBe('old-task');
    expect((await storage.getSchedule('old-sched'))?.taskName).toBe('old-task');
    expect((await storage.listRuns()).map((r) => r.id)).toEqual(['old-run']);
    expect((await storage.getWebhook('old-wh'))?.secret).toBe('s3cr3t');
    expect((await storage.getDelivery('old-del'))?.status).toBe('dispatched');
    expect((await storage.getTriggerTokenByHash('b'.repeat(64)))?.id).toBe('old-tok');

    // new tables were created
    expect(tableNames(db)).toEqual(expect.arrayContaining(SCOPED_ALL));

    // every scoped table carries scope NOT NULL DEFAULT 'default'; old rows backfilled
    for (const table of SCOPED_ALL) {
      const scope = columnsOf(db, table).find((c) => c.name === 'scope');
      expect(scope, `${table}.scope added`).toBeDefined();
      expect(scope!.notnull, `${table}.scope NOT NULL`).toBe(1);
      expect(scope!.dflt_value, `${table}.scope default`).toBe("'default'");
    }
    for (const table of SCOPED_EXISTING) {
      const rows = db.prepare(`SELECT scope FROM ${table}`).all() as Array<{ scope: string }>;
      expect(rows.length, `${table} kept its rows`).toBe(1);
      expect(rows[0]!.scope, `${table} backfilled scope=default`).toBe('default');
    }
  });

  it('resumes a partial migration: some tables already carry scope, others do not', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(PRE_SCOPE_DDL);
    db.exec(PRE_SCOPE_ROWS);
    // simulate a crash halfway through the migration: 2 of 6 columns already added
    db.exec(`ALTER TABLE scheduled_tasks ADD COLUMN scope TEXT NOT NULL DEFAULT 'default'`);
    db.exec(`ALTER TABLE task_runs ADD COLUMN scope TEXT NOT NULL DEFAULT 'default'`);

    const storage = createSqliteStorage(db);
    for (const table of SCOPED_ALL) {
      const scope = columnsOf(db, table).find((c) => c.name === 'scope');
      expect(scope, `${table}.scope`).toBeDefined();
      expect(scope!.notnull, `${table}.scope NOT NULL`).toBe(1);
      expect(scope!.dflt_value, `${table}.scope default`).toBe("'default'");
    }
    // rows still intact and default-scoped on all six migrated tables
    for (const table of SCOPED_EXISTING) {
      const rows = db.prepare(`SELECT scope FROM ${table}`).all() as Array<{ scope: string }>;
      expect(rows[0]!.scope, `${table} scope after resume`).toBe('default');
    }
    expect(storage).toBeDefined();
  });

  it('scope is not part of any PK or unique key (OSS declares no cross-scope name independence)', () => {
    const db = new DatabaseSync(':memory:');
    createSqliteStorage(db);
    for (const table of SCOPED_ALL) {
      for (const cols of uniqueIndexColumns(db, table)) {
        expect(cols, `${table} unique key must not include scope`).not.toContain('scope');
      }
      const pkCols = columnsOf(db, table)
        .filter((c) => c.pk > 0)
        .map((c) => c.name);
      expect(pkCols, `${table} PK must not include scope`).not.toContain('scope');
    }
    // dedup_key uniqueness stays global: a second row with the same dedup_key under
    // another scope must still violate it.
    const insert = db.prepare(
      `INSERT INTO schedules (id, task_name, schedule_json, tz, dedup_key, scope, created_at, updated_at)
       VALUES (?, 'task-a', '{"kind":"cron","cron":"* * * * *"}', 'UTC', 'dedup-1', ?, 1, 1)`,
    );
    insert.run('s-1', 'default');
    expect(() => insert.run('s-2', 'tenant-x')).toThrow();
  });

  it('old queries without scope keep working on rows written under another scope', async () => {
    const db = new DatabaseSync(':memory:');
    const storage = createSqliteStorage(db);
    await storage.upsertTask({
      name: 'tenant-scoped',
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
    });
    db.prepare(`UPDATE scheduled_tasks SET scope = 'tenant-x' WHERE name = 'tenant-scoped'`).run();
    expect((await storage.getTask('tenant-scoped'))?.name).toBe('tenant-scoped');
    expect((await storage.listTasks()).map((t) => t.name)).toContain('tenant-scoped');
  });

  it('new tables round-trip writes with column defaults and explicit scope', () => {
    const db = new DatabaseSync(':memory:');
    createSqliteStorage(db);
    const now = Date.now();
    // minimal required columns only — defaults must fill the rest
    db.prepare(`INSERT INTO sources (id, type, created_at, updated_at) VALUES ('src-default', 'http', ?, ?)`).run(now, now);
    db.prepare(
      `INSERT INTO sources (id, scope, type, created_at, updated_at) VALUES ('src-tenant', 'tenant-x', 'http', ?, ?)`,
    ).run(now, now);
    expect(db.prepare(`SELECT id, scope, state, data FROM sources ORDER BY id`).all()).toEqual([
      { id: 'src-default', scope: 'default', state: 'ok', data: '{}' },
      { id: 'src-tenant', scope: 'tenant-x', state: 'ok', data: '{}' },
    ]);

    db.prepare(`INSERT INTO source_tokens (id, source_id, label, token_hash, created_at) VALUES ('st-1', 'src-default', 'ci', ?, ?)`).run(
      'c'.repeat(64),
      now,
    );
    db.prepare(`INSERT INTO secrets (name, ciphertext, created_at, updated_at) VALUES ('api-key', 'ENC', ?, ?)`).run(now, now);
    db.prepare(`INSERT INTO policy (id, data, updated_at) VALUES ('global', '{"ceiling":{}}', ?)`).run(now);
    db.prepare(
      `INSERT INTO source_audit (id, at, action, source_id, digest_to) VALUES ('aud-1', ?, 'sync', 'src-default', 'sha256:x')`,
    ).run(now);
    db.prepare(
      `INSERT INTO source_task_drift (source_id, task_name, digest, rejected_at) VALUES ('src-default', 'task-a', 'sha256:y', ?)`,
    ).run(now);

    const pick = (sql: string) => db.prepare(sql).get();
    expect(pick(`SELECT scope FROM source_tokens WHERE id = 'st-1'`)).toEqual({ scope: 'default' });
    expect(pick(`SELECT scope, key_version FROM secrets WHERE name = 'api-key'`)).toEqual({ scope: 'default', key_version: 1 });
    expect(pick(`SELECT scope FROM policy WHERE id = 'global'`)).toEqual({ scope: 'default' });
    expect(pick(`SELECT scope FROM source_audit WHERE id = 'aud-1'`)).toEqual({ scope: 'default' });
    expect(pick(`SELECT scope FROM source_task_drift WHERE source_id = 'src-default'`)).toEqual({ scope: 'default' });
  });

  it('migrates an old DB for source ownership columns (meta_json, owner; task:5789)', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(PRE_SCOPE_DDL);
    db.exec(PRE_SCOPE_ROWS);
    const storage = createSqliteStorage(db);
    const oldTask = (await storage.getTask('old-task'))!;
    expect(oldTask.meta ?? null).toBeNull();
    expect((await storage.getSchedule('old-sched'))!.owner ?? null).toBeNull();
    await storage.upsertTask({ ...oldTask, meta: { orphaned: true, pinned: false, lastAccepted: { id: 't' } } });
    await storage.updateSchedule('old-sched', { owner: 'operator' });
    expect((await storage.getTask('old-task'))!.meta).toEqual({ orphaned: true, pinned: false, lastAccepted: { id: 't' } });
    expect((await storage.getSchedule('old-sched'))!.owner).toBe('operator');
  });
});
