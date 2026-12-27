import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mysql from 'mysql2/promise';
import { makeTask } from '@schedjs/core/storage-contract';
import { createMysqlStorage } from '../src/index.js';

// task:6035: table naming seam — a host table named `secrets` must survive,
// sched lives under its tablePrefix.
const url = process.env.MYSQL_URL ?? 'mysql://root:test@127.0.0.1:3308/sched_test';
const base = url.replace(/\/[^/]*$/, '');
const db = 'sched_prefix_test';
let pool: mysql.Pool;

beforeAll(async () => {
  const bare = await mysql.createConnection(`${base}/`);
  await bare.query(`DROP DATABASE IF EXISTS \`${db}\``);
  await bare.query(`CREATE DATABASE \`${db}\``);
  await bare.end();
  pool = mysql.createPool(`${base}/${db}`);
  await pool.query(`CREATE TABLE secrets (id INT PRIMARY KEY, payload TEXT)`);
  await pool.query(`INSERT INTO secrets (id, payload) VALUES (1, 'host-secret')`);
}, 180_000);

afterAll(async () => {
  await pool.end();
  const bare = await mysql.createConnection(`${base}/`);
  await bare.query(`DROP DATABASE IF EXISTS \`${db}\``);
  await bare.end();
}, 180_000);

describe('mysql adapter — table naming seam (task:6035)', () => {
  it('tablePrefix keeps the host secrets table intact and stores sched tables prefixed', { timeout: 180_000 }, async () => {
    const storage = await createMysqlStorage(pool, { tablePrefix: 'sched_' });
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

    const [host] = (await pool.query(`SELECT payload FROM secrets WHERE id = 1`)) as [
      Array<{ payload: string }>,
      unknown,
    ];
    expect(host[0]?.payload).toBe('host-secret');
    const [tables] = (await pool.query(
      `SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('secrets','sched_secrets','scheduled_tasks','sched_scheduled_tasks')`,
    )) as [Array<{ name: string }>, unknown];
    const names = tables.map((r) => r.name).sort();
    expect(names).toEqual(['sched_scheduled_tasks', 'sched_secrets', 'secrets']);
  });
});
