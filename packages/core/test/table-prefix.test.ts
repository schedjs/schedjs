import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSqliteStorage } from '../src/sqlite.js';
import { createTableNameRewriter } from '../src/table-names.js';
import { makeTask } from '../src/storage-contract.js';

describe('table naming seam (task:6035)', () => {
  it('rewriter is the identity without options', () => {
    const rw = createTableNameRewriter({});
    const sql = 'SELECT * FROM secrets WHERE name = ?';
    expect(rw(sql)).toBe(sql);
  });

  it('rewrites sched tables and indexes with tablePrefix', () => {
    const rw = createTableNameRewriter({ tablePrefix: 'sched_' });
    expect(rw('SELECT * FROM secrets s JOIN scheduled_tasks t ON t.name = s.name')).toBe(
      'SELECT * FROM sched_secrets s JOIN sched_scheduled_tasks t ON t.name = s.name',
    );
    expect(rw('CREATE INDEX idx_due ON scheduled_tasks (next_run_at)')).toBe(
      'CREATE INDEX sched_idx_due ON sched_scheduled_tasks (next_run_at)',
    );
    // word boundary: a host table merely containing a sched name is untouched
    expect(rw('SELECT * FROM my_secrets')).toBe('SELECT * FROM my_secrets');
  });

  it('quotes schema-qualified names', () => {
    const rw = createTableNameRewriter({ tablePrefix: 'sched_', schema: 'app' });
    expect(rw('SELECT * FROM secrets')).toBe('SELECT * FROM "app"."sched_secrets"');
  });

  it('rejects invalid identifiers', () => {
    expect(() => createTableNameRewriter({ tablePrefix: 'bad-prefix' })).toThrow();
    expect(() => createTableNameRewriter({ tablePrefix: 'sched_', schema: 'bad schema' })).toThrow();
  });

  it('sqlite: tablePrefix coexists with a host table named secrets and leaves it intact', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE secrets (id INTEGER PRIMARY KEY, payload TEXT)`);
    db.exec(`INSERT INTO secrets (id, payload) VALUES (1, 'host-secret')`);

    const storage = createSqliteStorage(db, { tablePrefix: 'sched_' });
    await storage.upsertTask(makeTask({ name: 'task-a' }));
    await storage.putSecret({
      name: 'api-key',
      ciphertext: 'v1:a:b:c',
      keyVersion: 1,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect((await storage.listTasks()).map((t) => t.name)).toEqual(['task-a']);
    expect((await storage.listSecrets()).map((s) => s.name)).toEqual(['api-key']);

    // host table and its row survived, sched tables exist only with the prefix
    const hostRow = db.prepare(`SELECT payload FROM secrets WHERE id = 1`).get() as { payload: string } | undefined;
    expect(hostRow?.payload).toBe('host-secret');
    const tables = (
      db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as Array<{
        name: string;
      }>
    ).map((r) => r.name);
    expect(tables).toContain('sched_secrets');
    expect(tables).toContain('sched_scheduled_tasks');
    expect(tables).not.toContain('scheduled_tasks');
  });
});
