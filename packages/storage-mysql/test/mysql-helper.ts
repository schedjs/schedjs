import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mysql from 'mysql2/promise';
import { createMysqlStorage } from '../src/index.js';
import type { Storage } from '@schedjs/core';
import { makeTask, outboundStorageContractTests, storageContractTests } from '@schedjs/core/storage-contract';

/**
 * Runs the shared storage contract suite against one MySQL-family database
 * (MariaDB or MySQL — same `mysql2` driver, two dialects). Mirrors
 * mongo.test.ts: same suite, different backend, parity pinned by tests.
 *
 * Perf note: MySQL 8's atomic DDL (DROP/CREATE TABLE) is fsync-heavy in
 * docker-on-Windows, so the full migration runs ONCE in beforeAll; per-test
 * cleanup uses DELETE (plain DML). The migration path is explicitly tested in
 * the `migrations` describe below.
 */
export function runMysqlContractSuite(name: string, url: string): void {
  describe(`mysql adapter — ${name}`, () => {
    let pool: mysql.Pool;
    let storage: Storage;

    beforeAll(async () => {
      // Deterministic baseline: start from a dropped database every run. A
      // crashed earlier run must never leave a half-migrated schema that makes
      // the next open fail (version row missing → v1 re-runs → duplicate index).
      const dbName = url.split('/').pop()!;
      const bare = await mysql.createConnection(url.replace(/\/[^/]*$/, '/'));
      await bare.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
      await bare.query(`CREATE DATABASE \`${dbName}\``);
      await bare.end();
      pool = mysql.createPool(url);
      storage = await createMysqlStorage(pool); // first open: full migration
    }, 300_000);

    beforeEach(async () => {
      await pool.query('DELETE FROM outbound_deliveries');
      await pool.query('DELETE FROM outbound_events');
      await pool.query('DELETE FROM outbound_subscriptions');
      await pool.query('DELETE FROM deliveries');
      await pool.query('DELETE FROM webhooks');
      await pool.query('DELETE FROM trigger_tokens');
      await pool.query('DELETE FROM sessions');
      await pool.query('DELETE FROM api_keys');
      await pool.query('DELETE FROM users');
      await pool.query('DELETE FROM task_runs');
      await pool.query('DELETE FROM scheduled_tasks');
      await pool.query('DELETE FROM schedules');
      await pool.query('DELETE FROM source_task_drift');
      await pool.query('DELETE FROM source_audit');
      await pool.query('DELETE FROM policy');
      await pool.query('DELETE FROM secrets');
      await pool.query('DELETE FROM source_tokens');
      await pool.query('DELETE FROM sources');
      storage = await createMysqlStorage(pool); // no-op migrate, fresh storage
    }, 15_000);

    storageContractTests({ describe, it, expect, beforeEach }, name, () => storage);
    outboundStorageContractTests({ describe, it, expect, beforeEach }, name, () => storage);

    describe('migrations', () => {
      it('first open creates both tables, indexes and the version row', async () => {
        await pool.query('DROP TABLE IF EXISTS deliveries');
        await pool.query('DROP TABLE IF EXISTS webhooks');
        await pool.query('DROP TABLE IF EXISTS trigger_tokens');
        await pool.query('DROP TABLE IF EXISTS sessions');
        await pool.query('DROP TABLE IF EXISTS api_keys');
        await pool.query('DROP TABLE IF EXISTS users');
        await pool.query('DROP TABLE IF EXISTS task_runs');
        await pool.query('DROP TABLE IF EXISTS scheduled_tasks');
        await pool.query('DROP TABLE IF EXISTS schedules');
        for (const t of [
          'sources',
          'source_tokens',
          'secrets',
          'policy',
          'source_audit',
          'source_task_drift',
          'outbound_deliveries',
          'outbound_events',
          'outbound_subscriptions',
        ]) {
          await pool.query(`DROP TABLE IF EXISTS \`${t}\``);
        }
        await pool.query('DROP TABLE IF EXISTS sched_schema_version');
        await createMysqlStorage(pool);

        const [tables] = await pool.query(
          `SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()`,
        );
        const names = (tables as Array<{ name: string }>).map((t) => t.name).sort();
        expect(names).toEqual([
          'api_keys',
          'deliveries',
          'outbound_deliveries',
          'outbound_events',
          'outbound_subscriptions',
          'policy',
          'sched_schema_version',
          'scheduled_tasks',
          'schedules',
          'secrets',
          'sessions',
          'source_audit',
          'source_task_drift',
          'source_tokens',
          'sources',
          'task_runs',
          'trigger_tokens',
          'users',
          'webhooks',
        ]);

        const [idx] = await pool.query(
          `SELECT INDEX_NAME AS name FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'scheduled_tasks'`,
        );
        expect((idx as Array<{ name: string }>).map((i) => i.name)).toContain('idx_due');

        // R4: the started_at index the since/until window rides on
        const [runIdx] = await pool.query(
          `SELECT INDEX_NAME AS name FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_runs'`,
        );
        expect((runIdx as Array<{ name: string }>).map((i) => i.name)).toContain('idx_runs_started');

        // exactly one version row — never one INSERT per migration (peer-review fix)
        const [v] = await pool.query(`SELECT COUNT(*) AS c FROM sched_schema_version`);
        expect(Number((v as Array<{ c: string | number }>)[0]!.c)).toBe(1);
      }, 300_000);

      it('re-open is idempotent and keeps the schema version', async () => {
        const [beforeRows] = await pool.query('SELECT version FROM sched_schema_version');
        await createMysqlStorage(pool); // second open on migrated schema
        const [rows] = await pool.query('SELECT version FROM sched_schema_version');
        // self-relative, not a hardcoded latest: the invariant is "re-open does not
        // bump/rewrite the version row", and the next migration must not break it.
        const versionOf = (r: unknown) => Number((r as Array<{ version: number }>)[0]!.version);
        expect(versionOf(rows)).toBe(versionOf(beforeRows));
      });

      it('v11 widens task_runs.schedule_id to VARCHAR(255), adds idx_runs_schedule and the webhook indexes', async () => {
        const [cols] = await pool.query(
          `SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM INFORMATION_SCHEMA.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_runs' AND COLUMN_NAME = 'schedule_id'`,
        );
        expect(Number((cols as Array<{ len: string | number }>)[0]!.len)).toBe(255);
        const [idx] = await pool.query(
          `SELECT TABLE_NAME AS tbl, INDEX_NAME AS name FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE()`,
        );
        const keys = (idx as Array<{ tbl: string; name: string }>).map((i) => `${i.tbl}.${i.name}`);
        expect(keys).toEqual(
          expect.arrayContaining([
            'task_runs.idx_runs_schedule',
            'webhooks.idx_webhooks_task_name',
            'deliveries.idx_deliveries_webhook_received',
            'deliveries.idx_deliveries_schedule',
          ]),
        );
        // a derived slot with the max 168-char id inserts (wh:<uuid36>:<deliveryId128>)
        const webhookId = '11111111-2222-3333-4444-555555555555';
        const id = `wh:${webhookId}:${'d'.repeat(128)}`;
        expect(id).toHaveLength(168);
        await pool.query(
          `INSERT INTO schedules (id, task_name, schedule_json, tz, created_at, updated_at) VALUES (?, 'task-a', ?, 'UTC', 1, 1)`,
          [id, JSON.stringify({ kind: 'once', at: new Date() })],
        );
        const [rows] = await pool.query(`SELECT id FROM schedules WHERE id = ?`, [id]);
        expect((rows as Array<{ id: string }>)[0]!.id).toBe(id);
      });

      it('v3 -> v5 upgrade synthesizes legacy task schedules (F2)', { timeout: 30_000 }, async () => {
        // Simulate a pre-entity DB exactly as storage-* 0.2.x leaves it: pin the
        // schema version to 3, drop the schedules table, insert one legacy task
        // row carrying a schedule + config.data (the admin's F2 repro shape).
        await pool.query('DROP TABLE IF EXISTS schedules');
        await pool.query('UPDATE sched_schema_version SET version = 3');
        await pool.query(
          `INSERT INTO scheduled_tasks
             (name, runner, schedule_json, tz, config_json, label, description, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, retry_count, last_run_id, paused, disabled, file_managed, created_at, updated_at)
           VALUES (?, 'http', ?, 'UTC', ?, NULL, NULL, ?, NULL, NULL, 0, 5, ?, 0, NULL, 0, 0, 1, ?, ?)`,
          [
            'seller-sync',
            JSON.stringify({ cron: '* * * * *' }),
            JSON.stringify({ url: 'http://worker:3000/x', data: { idSeller: 2 } }),
            1_700_000_000_000,
            JSON.stringify({ maxAttempts: 2, backoffMs: 1000 }),
            Date.now(),
            Date.now(),
          ],
        );
        await createMysqlStorage(pool); // v4 recreates schedules, v5 synthesizes
        const [rows] = await pool.query('SELECT * FROM schedules');
        const scheds = rows as Array<Record<string, unknown>>;
        expect(scheds).toHaveLength(1);
        expect(scheds[0]!.id).toBe('seller-sync');
        expect(scheds[0]!.task_name).toBe('seller-sync');
        expect(scheds[0]!.dedup_key).toBe('seller-sync');
        expect(scheds[0]!.data).toBe('{"idSeller":2}');
        expect(Number(scheds[0]!.next_run_at)).toBe(1_700_000_000_000);
        expect(scheds[0]!.priority).toBe(5);
        expect(scheds[0]!.retry_json).toBe(JSON.stringify({ maxAttempts: 2, backoffMs: 1000 }));
        expect(scheds[0]!.file_managed).toBe(1);
      });

      it('v17 applies outbound tables/indexes on an existing v16 DB, keeps ms precision, re-open is no-op', { timeout: 180_000 }, async () => {
        // simulate an existing v16 database with REAL data: legacy task + schedule rows,
        // outbound schema absent, version pinned to 16 (requirements:272 AC3)
        await pool.query('DROP TABLE IF EXISTS outbound_deliveries');
        await pool.query('DROP TABLE IF EXISTS outbound_events');
        await pool.query('DROP TABLE IF EXISTS outbound_subscriptions');
        await pool.query('UPDATE sched_schema_version SET version = 16');
        // explicit guards: never depend on a previous it() having cleaned these rows
        await pool.query(`DELETE FROM scheduled_tasks WHERE name = 'legacy-v16'`);
        await pool.query(`DELETE FROM schedules WHERE id = 'legacy-v16'`);
        await pool.query(
          `INSERT INTO scheduled_tasks (name, runner, schedule_json, tz, config_json, created_at, updated_at)
           VALUES ('legacy-v16', 'http', '{}', 'UTC', '{}', 1700000000000, 1700000000000)`,
        );
        await pool.query(
          `INSERT INTO schedules (id, task_name, schedule_json, tz, created_at, updated_at)
           VALUES ('legacy-v16', 'legacy-v16', ?, 'UTC', 1, 1)`,
          [JSON.stringify({ kind: 'once', at: 1700000000000 })],
        );

        const storage17 = await createMysqlStorage(pool);

        // non-empty DB: the pre-existing rows survive the v17 migration
        const [legacyTaskRows] = await pool.query(`SELECT COUNT(*) AS c FROM scheduled_tasks WHERE name = 'legacy-v16'`);
        expect(Number((legacyTaskRows as Array<{ c: number }>)[0]!.c)).toBe(1);
        const [legacySchedRows] = await pool.query(`SELECT COUNT(*) AS c FROM schedules WHERE id = 'legacy-v16'`);
        expect(Number((legacySchedRows as Array<{ c: number }>)[0]!.c)).toBe(1);
        // baseline right after the migration: re-open must keep exactly this schema shape
        const [baselineTablesRows] = await pool.query(
          `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.TABLES
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'outbound_%'`,
        );
        const [baselineIdxRows] = await pool.query(
          `SELECT COUNT(*) AS c FROM (
             SELECT DISTINCT TABLE_NAME, INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'outbound_%' AND INDEX_NAME LIKE 'idx_outbound_%'
           ) t`,
        );
        const baselineTables = Number((baselineTablesRows as Array<{ c: number }>)[0]!.c);
        const baselineIdx = Number((baselineIdxRows as Array<{ c: number }>)[0]!.c);
        expect(baselineTables).toBe(3);
        expect(baselineIdx).toBe(9);

        const [tables] = await pool.query(
          `SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()`,
        );
        expect((tables as Array<{ name: string }>).map((t) => t.name)).toEqual(
          expect.arrayContaining(['outbound_subscriptions', 'outbound_events', 'outbound_deliveries']),
        );
        const [idx] = await pool.query(
          `SELECT TABLE_NAME AS tbl, INDEX_NAME AS name FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE()`,
        );
        const keys = (idx as Array<{ tbl: string; name: string }>).map((i) => `${i.tbl}.${i.name}`);
        expect(keys).toEqual(
          expect.arrayContaining([
            'outbound_subscriptions.idx_outbound_subs_dedup',
            'outbound_events.idx_outbound_events_type_at',
            'outbound_events.idx_outbound_events_at',
            'outbound_events.idx_outbound_events_fanout',
            'outbound_deliveries.idx_outbound_del_sub_at',
            'outbound_deliveries.idx_outbound_del_claim',
            'outbound_deliveries.idx_outbound_del_lease',
            'outbound_deliveries.idx_outbound_del_event',
            'outbound_deliveries.idx_outbound_del_event_sub',
          ]),
        );
        const [vRows] = await pool.query('SELECT version FROM sched_schema_version LIMIT 1');
        expect(Number((vRows as Array<{ version: number }>)[0]!.version)).toBe(17);

        // millisecond precision survives a round-trip on the new tables
        const stamp = new Date('2026-08-16T09:00:00.123Z');
        await storage17.upsertOutboundSubscription({
          id: 'sub-ms',
          url: 'https://hooks.example.test/ms',
          secret: 'whsec_ms',
          previousSecret: null,
          previousSecretExpiresAt: null,
          types: ['run.failed'],
          taskNames: null,
          externalIds: null,
          headers: null,
          allowPrivate: false,
          timeoutMs: null,
          paused: false,
          disabled: false,
          disabledBy: null,
          disabledAt: null,
          enabledAt: stamp,
          lastDeliveredAt: null,
          preset: null,
          presetConfig: null,
          fileManaged: false,
          dedupKey: null,
          createdAt: stamp,
          updatedAt: stamp,
        });
        const got = (await storage17.getOutboundSubscription('sub-ms'))!;
        expect(got.createdAt.getTime()).toBe(stamp.getTime());
        expect(got.enabledAt?.getTime()).toBe(stamp.getTime());

        // re-open: no version bump, no schema error, legacy + outbound data survives
        const before = Number((vRows as Array<{ version: number }>)[0]!.version);
        await createMysqlStorage(pool);
        const [after] = await pool.query('SELECT version FROM sched_schema_version LIMIT 1');
        expect(Number((after as Array<{ version: number }>)[0]!.version)).toBe(before);
        expect((await storage17.getOutboundSubscription('sub-ms'))?.id).toBe('sub-ms');
        const [legacyTaskRows2] = await pool.query(`SELECT COUNT(*) AS c FROM scheduled_tasks WHERE name = 'legacy-v16'`);
        expect(Number((legacyTaskRows2 as Array<{ c: number }>)[0]!.c)).toBe(1);
        const [legacySchedRows2] = await pool.query(`SELECT COUNT(*) AS c FROM schedules WHERE id = 'legacy-v16'`);
        expect(Number((legacySchedRows2 as Array<{ c: number }>)[0]!.c)).toBe(1);
        // idempotent schema: re-open keeps the same tables/indexes as right after the migration
        const [outboundCount] = await pool.query(
          `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.TABLES
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'outbound_%'`,
        );
        expect(Number((outboundCount as Array<{ c: number }>)[0]!.c)).toBe(baselineTables);
        const [idxAfter] = await pool.query(
          `SELECT COUNT(*) AS c FROM (
             SELECT DISTINCT TABLE_NAME, INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'outbound_%' AND INDEX_NAME LIKE 'idx_outbound_%'
           ) t`,
        );
        expect(Number((idxAfter as Array<{ c: number }>)[0]!.c)).toBe(baselineIdx);
        // leave no fixture rows behind for the rest of the shared-DB contract suite
        await pool.query(`DELETE FROM scheduled_tasks WHERE name = 'legacy-v16'`);
        await pool.query(`DELETE FROM schedules WHERE id = 'legacy-v16'`);
      });

      it('v16 migrates legacy trigger_tokens into api_keys: idempotent, race-safe, dual-write retry', { timeout: 180_000 }, async () => {
        await pool.query('DELETE FROM api_keys');
        await pool.query('DELETE FROM trigger_tokens');
        await pool.query(
          `INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at, expires_at, revoked_at, last_used_at, scope)
           VALUES ('tok-1', 'task-a', 'ci', ?, 1000, 2000, NULL, NULL, 'default'),
                  ('tok-2', 'task-b', 'ops', ?, 1001, NULL, 1002, 1003, 'default')`,
          ['a'.repeat(64), 'b'.repeat(64)],
        );
        await pool.query('UPDATE sched_schema_version SET version = 15');

        // two concurrent starts race the v16 schema step — the migration-table
        // row lock serializes them: the loser sees version 16 and skips.
        const [s1, s2] = await Promise.all([createMysqlStorage(pool), createMysqlStorage(pool)]);

        const [rawKeys] = await pool.query(
          `SELECT id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by,
                  created_at, expires_at, revoked_at, last_used_at
           FROM api_keys ORDER BY id`,
        );
        const keys = (rawKeys as Array<Record<string, unknown>>).map((r) => ({
          ...r,
          created_at: Number(r.created_at),
          expires_at: r.expires_at === null ? null : Number(r.expires_at),
          revoked_at: r.revoked_at === null ? null : Number(r.revoked_at),
          last_used_at: r.last_used_at === null ? null : Number(r.last_used_at),
        }));
        expect(keys).toEqual([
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
            created_at: 1000,
            expires_at: 2000,
            revoked_at: null,
            last_used_at: null,
          },
          {
            id: 'tok-2',
            scope: 'default',
            label: 'ops',
            key_hash: 'b'.repeat(64),
            prefix: null,
            key_scope: 'trigger',
            task_name: 'task-b',
            subject_user_id: null,
            created_by: null,
            created_at: 1001,
            expires_at: null,
            revoked_at: 1002,
            last_used_at: 1003,
          },
        ]);
        const [vRows] = await pool.query('SELECT version FROM sched_schema_version LIMIT 1');
        expect(Number((vRows as Array<{ version: number }>)[0]!.version)).toBe(17);
        // legacy table is kept (drop is a next-major decision)
        const [tokCount] = await pool.query('SELECT COUNT(*) AS c FROM trigger_tokens');
        expect(Number((tokCount as Array<{ c: number | string }>)[0]!.c)).toBe(2);
        // old plaintext hashes keep authenticating
        expect((await s1.getTriggerTokenByHash('a'.repeat(64)))?.id).toBe('tok-1');
        expect((await s2.getApiKeyByHash('b'.repeat(64)))?.key.revokedAt).toEqual(new Date(1002));

        // re-open: 0 changes, no duplicates
        await createMysqlStorage(pool);
        const [keyCount] = await pool.query('SELECT COUNT(*) AS c FROM api_keys');
        expect(Number((keyCount as Array<{ c: number | string }>)[0]!.c)).toBe(2);
      });

      it('v16 leaves a pre-existing api_keys row with the same keyHash untouched', { timeout: 180_000 }, async () => {
        await pool.query('DELETE FROM api_keys');
        await pool.query('DELETE FROM trigger_tokens');
        await pool.query(
          `INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at, expires_at, revoked_at, last_used_at, scope)
           VALUES ('tok-1', 'task-a', 'legacy', ?, 1000, NULL, NULL, NULL, 'default')`,
          ['c'.repeat(64)],
        );
        await pool.query(
          `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, created_at)
           VALUES ('tok-1', 'default', 'operator-renamed', ?, NULL, 'trigger', 'task-a', 1000)`,
          ['c'.repeat(64)],
        );
        await pool.query('UPDATE sched_schema_version SET version = 15');
        await createMysqlStorage(pool);
        const [res] = await pool.query('SELECT id, label FROM api_keys');
        expect(res).toEqual([{ id: 'tok-1', label: 'operator-renamed' }]);
      });

      it('dual-write: trigger_tokens step never overwrites token_hash; retry after a partial write converges', { timeout: 180_000 }, async () => {
        await pool.query('DELETE FROM api_keys');
        await pool.query('DELETE FROM trigger_tokens');
        const storage2 = await createMysqlStorage(pool);
        const tok = {
          id: 'tok-9',
          taskName: 'task-a',
          label: 'ci',
          tokenHash: 'n'.repeat(64),
          createdAt: new Date(1000),
          expiresAt: null,
          revokedAt: null,
          lastUsedAt: null,
        };
        // partial failure: api_keys is the first (source-of-truth) write and has
        // landed, the trigger_tokens step never ran.
        await storage2.createApiKey({
          id: 'tok-9',
          label: 'ci',
          keyHash: 'n'.repeat(64),
          prefix: null,
          scope: 'trigger',
          taskName: 'task-a',
          subjectUserId: null,
          createdBy: null,
          createdAt: new Date(1000),
          expiresAt: null,
          revokedAt: null,
          lastUsedAt: null,
        });
        await expect(storage2.createTriggerToken(tok)).resolves.toBeUndefined();
        const [cnt] = await pool.query('SELECT COUNT(*) AS c FROM trigger_tokens');
        expect(Number((cnt as Array<{ c: number | string }>)[0]!.c)).toBe(1);
        // a stale stored hash must never be overwritten by the dual-write update
        await pool.query(`UPDATE trigger_tokens SET token_hash = ?, label = 'stale' WHERE id = 'tok-9'`, [
          'z'.repeat(64),
        ]);
        await storage2.createTriggerToken({ ...tok, label: 'ci-v2' });
        const [rows] = await pool.query(`SELECT token_hash, label FROM trigger_tokens WHERE id = 'tok-9'`);
        const row = (rows as Array<{ token_hash: string; label: string }>)[0]!;
        expect(row.token_hash).toBe('z'.repeat(64));
        expect(row.label).toBe('ci-v2');
      });
    });

    describe('scope seam (requirements:197 §16.3, task:5784)', () => {
      const SCOPED_EXISTING = ['scheduled_tasks', 'schedules', 'task_runs', 'webhooks', 'deliveries', 'trigger_tokens'];
      const SCOPED_NEW = [
        'sources',
        'source_tokens',
        'secrets',
        'policy',
        'source_audit',
        'source_task_drift',
        'users',
        'api_keys',
        'sessions',
        // v17 outbound webhooks (task:6067) carry the same scope seam column
        'outbound_subscriptions',
        'outbound_events',
        'outbound_deliveries',
      ];

      it('v11 -> v12: old rows survive with scope=default, new tables and columns exist', { timeout: 180_000 }, async () => {
        // scheduled_tasks keeps its scope column on purpose — the migration must
        // resume cleanly from a PARTIAL run (guard: column exists, version still 11).
        for (const t of SCOPED_NEW) await pool.query(`DROP TABLE IF EXISTS \`${t}\``);
        for (const t of SCOPED_EXISTING.filter((x) => x !== 'scheduled_tasks')) {
          await pool.query(`ALTER TABLE \`${t}\` DROP COLUMN scope`);
        }
        await pool.query('UPDATE sched_schema_version SET version = 11');
        await pool.query('DELETE FROM deliveries');
        await pool.query('DELETE FROM webhooks');
        await pool.query('DELETE FROM trigger_tokens');
        await pool.query('DELETE FROM task_runs');
        await pool.query('DELETE FROM scheduled_tasks');
        await pool.query('DELETE FROM schedules');
        await pool.query(
          `INSERT INTO scheduled_tasks (name, runner, schedule_json, tz, config_json, created_at, updated_at)
           VALUES ('old-task', 'http', '{"kind":"cron","cron":"* * * * *"}', 'UTC', '{}', 1, 1)`,
        );
        await pool.query(
          `INSERT INTO schedules (id, task_name, schedule_json, tz, created_at, updated_at)
           VALUES ('old-sched', 'old-task', '{"kind":"cron","cron":"* * * * *"}', 'UTC', 1, 1)`,
        );

        await createMysqlStorage(pool);

        const [taskRows] = await pool.query(`SELECT name, scope FROM scheduled_tasks WHERE name = 'old-task'`);
        expect(taskRows).toEqual([{ name: 'old-task', scope: 'default' }]);
        const [schedRows] = await pool.query(`SELECT id, scope FROM schedules WHERE id = 'old-sched'`);
        expect(schedRows).toEqual([{ id: 'old-sched', scope: 'default' }]);

        const [tables] = await pool.query(
          `SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()`,
        );
        expect((tables as Array<{ name: string }>).map((t) => t.name)).toEqual(
          expect.arrayContaining([...SCOPED_EXISTING, ...SCOPED_NEW]),
        );

        for (const t of [...SCOPED_EXISTING, ...SCOPED_NEW]) {
          const [cols] = await pool.query(
            `SELECT COLUMN_DEFAULT AS dflt, IS_NULLABLE AS nullable FROM INFORMATION_SCHEMA.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'scope'`,
            [t],
          );
          const col = (cols as Array<{ dflt: string | null; nullable: string }>)[0];
          // MySQL reports 'default', MariaDB reports "'default'" — normalize both.
          expect(String(col?.dflt ?? '').replace(/^'(.*)'$/, '$1'), `${t}.scope default`).toBe('default');
          expect(col?.nullable, `${t}.scope NOT NULL`).toBe('NO');
        }

        await pool.query(`INSERT INTO sources (id, type, data, created_at, updated_at) VALUES ('src-b', 'http', '{}', 1, 1)`);
        await pool.query(`INSERT INTO sources (id, scope, type, data, created_at, updated_at) VALUES ('src-a', 'tenant-x', 'http', '{}', 1, 1)`);
        const [src] = await pool.query(`SELECT id, scope FROM sources ORDER BY id`);
        expect(src).toEqual([
          { id: 'src-a', scope: 'tenant-x' },
          { id: 'src-b', scope: 'default' },
        ]);
      });

      it('scope is not part of any PK or unique key', async () => {
        // first prove the columns exist — an empty key list must not pass vacuously
        const [cols] = await pool.query(
          `SELECT TABLE_NAME AS tbl FROM INFORMATION_SCHEMA.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'scope'`,
        );
        expect((cols as Array<{ tbl: string }>).map((r) => r.tbl).sort()).toEqual([...SCOPED_EXISTING, ...SCOPED_NEW].sort());
        const [rows] = await pool.query(
          `SELECT TABLE_NAME AS tbl, CONSTRAINT_NAME AS name FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
           WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'scope'`,
        );
        expect(rows).toEqual([]);
      });

      it('writes go through the injected scope resolver', async () => {
        const scoped = await createMysqlStorage(pool, { scopeResolver: { resolve: () => 'tenant-7' } });
        await scoped.upsertTask(makeTask({ name: 'resolver-task' }));
        const [res] = await pool.query(`SELECT scope FROM scheduled_tasks WHERE name = 'resolver-task'`);
        expect(res).toEqual([{ scope: 'tenant-7' }]);
        // policy row: insert stamps the resolver scope, a re-put never moves it
        await scoped.putPolicy({ id: 'global', data: { runners: { process: ['node'] } } });
        const [p1] = await pool.query(`SELECT scope FROM policy WHERE id = 'global'`);
        expect(p1).toEqual([{ scope: 'tenant-7' }]);
        await storage.putPolicy({ id: 'global', data: { runners: { process: ['deno'] } } });
        const [p2] = await pool.query(`SELECT scope FROM policy WHERE id = 'global'`);
        expect(p2).toEqual([{ scope: 'tenant-7' }]);
        // scope-less read keeps working
        expect((await scoped.getTask('resolver-task'))?.name).toBe('resolver-task');
        await pool.query(`DELETE FROM scheduled_tasks WHERE name = 'resolver-task'`);
      });
    });

    afterAll(async () => {
      await pool.end();
    });
  });
}
