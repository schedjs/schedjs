import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { makeTask } from '@schedjs/core/storage-contract';
import { createPostgresStorage } from '../src/index.js';

// task:6035: table naming seam — a host table named `secrets` in public must
// survive, sched lives in its own schema/prefix.
const baseUrl = (process.env.POSTGRES_URL ?? 'postgres://postgres:test@127.0.0.1:5433/sched_test').replace(/\/[^/]*$/, '');
const db = 'sched_prefix_test';
const admin = new pg.Pool({ connectionString: `${baseUrl}/postgres` });
let pool: pg.Pool;

beforeAll(async () => {
  await admin.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`).catch(() => undefined);
  await admin.query(`CREATE DATABASE "${db}"`);
  pool = new pg.Pool({ connectionString: `${baseUrl}/${db}` });
  await pool.query(`CREATE TABLE public.secrets (id INT PRIMARY KEY, payload TEXT)`);
  await pool.query(`INSERT INTO public.secrets (id, payload) VALUES (1, 'host-secret')`);
}, 120_000);

afterAll(async () => {
  await pool.end();
  await admin.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`).catch(() => undefined);
  await admin.end();
}, 120_000);

describe('postgres adapter — table naming seam (task:6035)', () => {
  it('schema + tablePrefix keeps the host secrets table intact and stores sched tables prefixed', { timeout: 120_000 }, async () => {
    const storage = await createPostgresStorage(pool, { tablePrefix: 'sched_', schema: 'sched_app' });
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
    // regression: countRuns must go through the same rewritten query path as listRuns
    expect(await storage.countRuns()).toBe(0);
    expect(await storage.countRuns({ taskName: 'task-a' })).toBe(0);

    const host = await pool.query(`SELECT payload FROM public.secrets WHERE id = 1`);
    expect(host.rows[0]?.payload).toBe('host-secret');
    const rel = await pool.query(
      `SELECT to_regclass('sched_app.sched_secrets') AS sched_secrets,
              to_regclass('sched_app.sched_scheduled_tasks') AS sched_tasks,
              to_regclass('public.sched_scheduled_tasks') AS bare_tasks,
              to_regclass('public.secrets') AS host_secrets`,
    );
    expect(rel.rows[0].sched_secrets).toBeTruthy();
    expect(rel.rows[0].sched_tasks).toBeTruthy();
    expect(rel.rows[0].bare_tasks).toBeNull();
    expect(rel.rows[0].host_secrets).toBeTruthy();
  });
});
