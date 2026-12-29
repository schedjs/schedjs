import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createPostgresStorage } from '../src/index.js';
import type { Storage } from '@schedjs/core';
import { makeTask, outboundStorageContractTests, storageContractTests } from '@schedjs/core/storage-contract';

/**
 * Runs the shared storage contract suite against one Postgres database.
 * Mirrors mongo.test.ts / mysql-helper.ts: same suite, different backend,
 * parity pinned by tests.
 */
export function runPostgresContractSuite(name: string, url: string): void {
  describe(`postgres adapter — ${name}`, () => {
    let pool: pg.Pool;
    let storage: Storage;

    beforeAll(async () => {
      // Deterministic baseline: drop + recreate so a half-migrated schema from
      // a crashed earlier run can never poison the next open.
      const dbName = url.split('/').pop()!;
      const base = url.replace(/\/[^/]*$/, '/postgres');
      const admin = new pg.Pool({ connectionString: base });
      try {
        await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      } catch {
        // best-effort baseline: a leaked connection from a crashed worker may
        // block the drop — the fresh CREATE below still yields a usable db.
      }
      try {
        await admin.query(`CREATE DATABASE "${dbName}"`);
      } catch (e) {
        if (!(e as { code?: string }).code?.startsWith('42P04')) throw e;
      }
      await admin.end();

      pool = new pg.Pool({ connectionString: url });
      storage = await createPostgresStorage(pool); // first open: full migration
    }, 120_000);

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
      storage = await createPostgresStorage(pool); // no-op migrate, fresh storage
    }, 15_000);

    storageContractTests({ describe, it, expect, beforeEach }, name, () => storage);
    outboundStorageContractTests({ describe, it, expect, beforeEach }, name, () => storage);

    describe('migrations', () => {
      it('first open creates both tables, indexes and the version row', async () => {
        await pool.query('DROP TABLE IF EXISTS outbound_deliveries');
        await pool.query('DROP TABLE IF EXISTS outbound_events');
        await pool.query('DROP TABLE IF EXISTS outbound_subscriptions');
        await pool.query('DROP TABLE IF EXISTS deliveries');
        await pool.query('DROP TABLE IF EXISTS webhooks');
        await pool.query('DROP TABLE IF EXISTS trigger_tokens');
        await pool.query('DROP TABLE IF EXISTS sessions');
        await pool.query('DROP TABLE IF EXISTS api_keys');
        await pool.query('DROP TABLE IF EXISTS users');
        await pool.query('DROP TABLE IF EXISTS task_runs');
        await pool.query('DROP TABLE IF EXISTS scheduled_tasks');
        await pool.query('DROP TABLE IF EXISTS schedules');
        await pool.query('DROP TABLE IF EXISTS sched_schema_version');
        await createPostgresStorage(pool);

        const tables = await pool.query(
          `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'`,
        );
        const names = tables.rows.map((r) => r.name as string).sort();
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

        const idx = await pool.query(`SELECT indexname AS name FROM pg_indexes WHERE tablename = 'scheduled_tasks'`);
        expect(idx.rows.map((r) => r.name as string)).toContain('idx_due');

        // R4: the started_at index the since/until window rides on
        const runIdx = await pool.query(`SELECT indexname AS name FROM pg_indexes WHERE tablename = 'task_runs'`);
        expect(runIdx.rows.map((r) => r.name as string)).toContain('idx_runs_started');

        // exactly one version row — never one INSERT per migration (peer-review fix)
        const v = await pool.query(`SELECT COUNT(*) AS c FROM sched_schema_version`);
        expect(Number(v.rows[0]!.c)).toBe(1);
      }, 120_000);

      it('re-open is idempotent and keeps the schema version', async () => {
        const before = await pool.query('SELECT version FROM sched_schema_version LIMIT 1');
        await createPostgresStorage(pool); // second open on migrated schema
        const res = await pool.query('SELECT version FROM sched_schema_version LIMIT 1');
        // self-relative, not a hardcoded latest: the invariant is "re-open does not
        // bump/rewrite the version row", and the next migration must not break it.
        expect(Number(res.rows[0]!.version)).toBe(Number(before.rows[0]!.version));
      });

      it('v11 widens task_runs.schedule_id to VARCHAR(255), adds idx_runs_schedule and the webhook indexes', async () => {
        const cols = await pool.query(
          `SELECT character_maximum_length AS len FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'task_runs' AND column_name = 'schedule_id'`,
        );
        expect(Number(cols.rows[0]!.len)).toBe(255);
        const idx = await pool.query(`SELECT tablename AS tbl, indexname AS name FROM pg_indexes WHERE schemaname = 'public'`);
        const keys = idx.rows.map((r) => `${r.tbl as string}.${r.name as string}`);
        expect(keys).toEqual(
          expect.arrayContaining([
            'task_runs.idx_runs_schedule',
            'webhooks.idx_webhooks_task_name',
            'deliveries.idx_deliveries_webhook_received',
            'deliveries.idx_deliveries_schedule',
          ]),
        );
        // a derived slot with the max 168-char id inserts (wh:<uuid36>:<deliveryId128>)
        const id = `wh:11111111-2222-3333-4444-555555555555:${'d'.repeat(128)}`;
        expect(id).toHaveLength(168);
        await pool.query(
          `INSERT INTO schedules (id, task_name, schedule_json, tz, created_at, updated_at) VALUES ($1, 'task-a', $2, 'UTC', 1, 1)`,
          [id, JSON.stringify({ kind: 'once', at: new Date() })],
        );
        const rows = await pool.query(`SELECT id FROM schedules WHERE id = $1`, [id]);
        expect(rows.rows[0]!.id).toBe(id);
      });

      it('v3 -> v5 upgrade synthesizes legacy task schedules (F2)', async () => {
        // Simulate a pre-entity DB exactly as storage-* 0.2.x leaves it: pin the
        // schema version to 3, drop the schedules table, insert one legacy task
        // row carrying a schedule + config.data (the admin's F2 repro shape).
        await pool.query('DROP TABLE IF EXISTS schedules');
        await pool.query('UPDATE sched_schema_version SET version = 3');
        await pool.query(
          `INSERT INTO scheduled_tasks
             (name, runner, schedule_json, tz, config_json, label, description, next_run_at, last_run_at, locked_at, fail_count, priority, retry_json, retry_count, last_run_id, paused, disabled, file_managed, created_at, updated_at)
           VALUES ($1, 'http', $2, 'UTC', $3, NULL, NULL, $4, NULL, NULL, 0, 5, $5, 0, NULL, false, false, true, $6, $7)`,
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
        await createPostgresStorage(pool); // v4 recreates schedules, v5 synthesizes
        const res = await pool.query('SELECT * FROM schedules');
        const scheds = res.rows as Array<Record<string, unknown>>;
        expect(scheds).toHaveLength(1);
        expect(scheds[0]!.id).toBe('seller-sync');
        expect(scheds[0]!.task_name).toBe('seller-sync');
        expect(scheds[0]!.dedup_key).toBe('seller-sync');
        expect(scheds[0]!.data).toBe('{"idSeller":2}');
        expect(Number(scheds[0]!.next_run_at)).toBe(1_700_000_000_000);
        expect(scheds[0]!.priority).toBe(5);
        expect(scheds[0]!.retry_json).toBe(JSON.stringify({ maxAttempts: 2, backoffMs: 1000 }));
        expect(scheds[0]!.file_managed).toBe(true);
      });

      it('v17 applies outbound tables/indexes on an existing v16 DB, keeps ms precision, re-open is no-op', { timeout: 120_000 }, async () => {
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
           VALUES ('legacy-v16', 'legacy-v16', $1, 'UTC', 1, 1)`,
          [JSON.stringify({ kind: 'once', at: 1700000000000 })],
        );

        const storage17 = await createPostgresStorage(pool);

        // non-empty DB: the pre-existing rows survive the v17 migration
        expect((await pool.query(`SELECT COUNT(*) AS c FROM scheduled_tasks WHERE name = 'legacy-v16'`)).rows[0]!.c).toBe('1');
        expect((await pool.query(`SELECT COUNT(*) AS c FROM schedules WHERE id = 'legacy-v16'`)).rows[0]!.c).toBe('1');
        // baseline right after the migration: re-open must keep exactly this schema shape
        const baselineTables = Number(
          (await pool.query(
            `SELECT COUNT(*) AS c FROM information_schema.tables
             WHERE table_schema = 'public' AND table_name LIKE 'outbound_%'`,
          )).rows[0]!.c,
        );
        const baselineIdx = Number(
          (await pool.query(
            `SELECT COUNT(*) AS c FROM (
               SELECT DISTINCT tablename, indexname FROM pg_indexes
               WHERE schemaname = 'public' AND tablename LIKE 'outbound_%' AND indexname LIKE 'idx_outbound_%'
             ) t`,
          )).rows[0]!.c,
        );
        expect(baselineTables).toBe(3);
        expect(baselineIdx).toBe(9);

        const tables = await pool.query(
          `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'`,
        );
        expect(tables.rows.map((r) => r.name as string)).toEqual(
          expect.arrayContaining(['outbound_subscriptions', 'outbound_events', 'outbound_deliveries']),
        );
        const idx = await pool.query(
          `SELECT tablename AS tbl, indexname AS name FROM pg_indexes WHERE schemaname = 'public'`,
        );
        const keys = idx.rows.map((r) => `${r.tbl as string}.${r.name as string}`);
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
        const v = await pool.query('SELECT version FROM sched_schema_version LIMIT 1');
        expect(Number(v.rows[0]!.version)).toBe(17);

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
        await createPostgresStorage(pool);
        const after = await pool.query('SELECT version FROM sched_schema_version LIMIT 1');
        expect(Number(after.rows[0]!.version)).toBe(17);
        expect((await storage17.getOutboundSubscription('sub-ms'))?.id).toBe('sub-ms');
        expect((await pool.query(`SELECT COUNT(*) AS c FROM scheduled_tasks WHERE name = 'legacy-v16'`)).rows[0]!.c).toBe('1');
        expect((await pool.query(`SELECT COUNT(*) AS c FROM schedules WHERE id = 'legacy-v16'`)).rows[0]!.c).toBe('1');
        // idempotent schema: re-open keeps the same tables/indexes as right after the migration
        const tablesAfter = await pool.query(
          `SELECT COUNT(*) AS c FROM information_schema.tables
           WHERE table_schema = 'public' AND table_name LIKE 'outbound_%'`,
        );
        expect(Number(tablesAfter.rows[0]!.c)).toBe(baselineTables);
        const idxAfter = await pool.query(
          `SELECT COUNT(*) AS c FROM (
             SELECT DISTINCT tablename, indexname FROM pg_indexes
             WHERE schemaname = 'public' AND tablename LIKE 'outbound_%' AND indexname LIKE 'idx_outbound_%'
           ) t`,
        );
        expect(Number(idxAfter.rows[0]!.c)).toBe(baselineIdx);
        // leave no fixture rows behind for the rest of the shared-DB contract suite
        await pool.query(`DELETE FROM scheduled_tasks WHERE name = 'legacy-v16'`);
        await pool.query(`DELETE FROM schedules WHERE id = 'legacy-v16'`);
      });

      it('v16 migrates legacy trigger_tokens into api_keys: idempotent, race-safe, dual-write retry', { timeout: 120_000 }, async () => {
        await pool.query('DELETE FROM api_keys');
        await pool.query('DELETE FROM trigger_tokens');
        await pool.query(
          `INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at, expires_at, revoked_at, last_used_at, scope)
           VALUES ('tok-1', 'task-a', 'ci', $1, 1000, 2000, NULL, NULL, 'default'),
                  ('tok-2', 'task-b', 'ops', $2, 1001, NULL, 1002, 1003, 'default')`,
          ['a'.repeat(64), 'b'.repeat(64)],
        );
        await pool.query('UPDATE sched_schema_version SET version = 15');

        // two concurrent starts race the v16 schema step — the migration-table
        // row lock serializes them: the loser sees version 16 and skips.
        const [s1, s2] = await Promise.all([createPostgresStorage(pool), createPostgresStorage(pool)]);

        const keys = await pool.query(
          `SELECT id, scope, label, key_hash, prefix, key_scope, task_name, subject_user_id, created_by,
                  created_at, expires_at, revoked_at, last_used_at
           FROM api_keys ORDER BY id`,
        );
        const norm = (r: Record<string, unknown>) => ({
          ...r,
          created_at: Number(r.created_at),
          expires_at: r.expires_at === null ? null : Number(r.expires_at),
          revoked_at: r.revoked_at === null ? null : Number(r.revoked_at),
          last_used_at: r.last_used_at === null ? null : Number(r.last_used_at),
        });
        expect(keys.rows.map(norm)).toEqual([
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
        const v = await pool.query('SELECT version FROM sched_schema_version LIMIT 1');
        expect(Number(v.rows[0]!.version)).toBe(17);
        // legacy table is kept (drop is a next-major decision)
        expect(Number((await pool.query('SELECT COUNT(*) AS c FROM trigger_tokens')).rows[0]!.c)).toBe(2);
        // old plaintext hashes keep authenticating
        expect((await s1.getTriggerTokenByHash('a'.repeat(64)))?.id).toBe('tok-1');
        expect((await s2.getApiKeyByHash('b'.repeat(64)))?.key.revokedAt).toEqual(new Date(1002));

        // re-open: 0 changes, no duplicates
        await createPostgresStorage(pool);
        expect(Number((await pool.query('SELECT COUNT(*) AS c FROM api_keys')).rows[0]!.c)).toBe(2);
      });

      it('v16 leaves a pre-existing api_keys row with the same keyHash untouched', { timeout: 120_000 }, async () => {
        await pool.query('DELETE FROM api_keys');
        await pool.query('DELETE FROM trigger_tokens');
        await pool.query(
          `INSERT INTO trigger_tokens (id, task_name, label, token_hash, created_at, expires_at, revoked_at, last_used_at, scope)
           VALUES ('tok-1', 'task-a', 'legacy', $1, 1000, NULL, NULL, NULL, 'default')`,
          ['c'.repeat(64)],
        );
        await pool.query(
          `INSERT INTO api_keys (id, scope, label, key_hash, prefix, key_scope, task_name, created_at)
           VALUES ('tok-1', 'default', 'operator-renamed', $1, NULL, 'trigger', 'task-a', 1000)`,
          ['c'.repeat(64)],
        );
        await pool.query('UPDATE sched_schema_version SET version = 15');
        await createPostgresStorage(pool);
        const res = await pool.query('SELECT id, label FROM api_keys');
        expect(res.rows).toEqual([{ id: 'tok-1', label: 'operator-renamed' }]);
      });

      it('dual-write: trigger_tokens step never overwrites token_hash; retry after a partial write converges', { timeout: 120_000 }, async () => {
        await pool.query('DELETE FROM api_keys');
        await pool.query('DELETE FROM trigger_tokens');
        const storage2 = await createPostgresStorage(pool);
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
        expect(Number((await pool.query('SELECT COUNT(*) AS c FROM trigger_tokens')).rows[0]!.c)).toBe(1);
        // a stale stored hash must never be overwritten by the dual-write update
        await pool.query(`UPDATE trigger_tokens SET token_hash = $1, label = 'stale' WHERE id = 'tok-9'`, [
          'z'.repeat(64),
        ]);
        await storage2.createTriggerToken({ ...tok, label: 'ci-v2' });
        const row = (await pool.query(`SELECT token_hash, label FROM trigger_tokens WHERE id = 'tok-9'`)).rows[0]!;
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
        // v17 outbound webhooks (task:6068) carry the same scope seam column
        'outbound_subscriptions',
        'outbound_events',
        'outbound_deliveries',
      ];

      it('v11 -> v12: old rows survive with scope=default, new tables and columns exist', async () => {
        // simulate a storage-postgres 0.7.x DB: pin version 11, drop the seam.
        // scheduled_tasks keeps its scope column on purpose — the migration must
        // resume cleanly from a PARTIAL run (guard: IF NOT EXISTS, one table done).
        for (const t of SCOPED_NEW) await pool.query(`DROP TABLE IF EXISTS ${t}`);
        for (const t of SCOPED_EXISTING.filter((x) => x !== 'scheduled_tasks')) {
          await pool.query(`ALTER TABLE ${t} DROP COLUMN IF EXISTS scope`);
        }
        await pool.query(`UPDATE sched_schema_version SET version = 11`);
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

        await createPostgresStorage(pool);

        // old data is intact and backfilled with scope='default'
        const task = await pool.query(`SELECT name, scope FROM scheduled_tasks WHERE name = 'old-task'`);
        expect(task.rows).toEqual([{ name: 'old-task', scope: 'default' }]);
        const sched = await pool.query(`SELECT id, scope FROM schedules WHERE id = 'old-sched'`);
        expect(sched.rows).toEqual([{ id: 'old-sched', scope: 'default' }]);

        const tables = await pool.query(
          `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'`,
        );
        expect(tables.rows.map((r) => r.name as string)).toEqual(expect.arrayContaining([...SCOPED_EXISTING, ...SCOPED_NEW]));

        for (const t of [...SCOPED_EXISTING, ...SCOPED_NEW]) {
          const col = await pool.query(
            `SELECT column_default AS dflt, is_nullable AS nullable FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'scope'`,
            [t],
          );
          expect(col.rows[0]?.dflt, `${t}.scope default`).toBe("'default'::character varying");
          expect(col.rows[0]?.nullable, `${t}.scope NOT NULL`).toBe('NO');
        }

        // a new-table insert without scope gets the default; explicit scope is stored
        await pool.query(`INSERT INTO sources (id, type, data, created_at, updated_at) VALUES ('src-b', 'http', '{}', 1, 1)`);
        await pool.query(`INSERT INTO sources (id, scope, type, data, created_at, updated_at) VALUES ('src-a', 'tenant-x', 'http', '{}', 1, 1)`);
        const src = await pool.query(`SELECT id, scope FROM sources ORDER BY id`);
        expect(src.rows).toEqual([
          { id: 'src-a', scope: 'tenant-x' },
          { id: 'src-b', scope: 'default' },
        ]);
      }, 60_000);

      it('scope is not part of any PK or unique key', async () => {
        // first prove the columns exist — an empty key list must not pass vacuously
        const cols = await pool.query(
          `SELECT table_name AS tbl FROM information_schema.columns
           WHERE table_schema = 'public' AND column_name = 'scope'`,
        );
        expect(cols.rows.map((r) => r.tbl as string).sort()).toEqual([...SCOPED_EXISTING, ...SCOPED_NEW].sort());
        const keys = await pool.query(
          `SELECT tc.table_name AS tbl, tc.constraint_type AS kind
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
           WHERE tc.table_schema = 'public' AND kcu.column_name = 'scope'
             AND tc.constraint_type IN ('PRIMARY KEY', 'UNIQUE')`,
        );
        expect(keys.rows).toEqual([]);
      }, 30_000);

      it('writes go through the injected scope resolver', async () => {
        const scoped = await createPostgresStorage(pool, { scopeResolver: { resolve: () => 'tenant-7' } });
        await scoped.upsertTask(makeTask({ name: 'resolver-task' }));
        const res = await pool.query(`SELECT scope FROM scheduled_tasks WHERE name = 'resolver-task'`);
        expect(res.rows).toEqual([{ scope: 'tenant-7' }]);
        // policy row: insert stamps the resolver scope, a re-put never moves it
        await scoped.putPolicy({ id: 'global', data: { runners: { process: ['node'] } } });
        expect((await pool.query(`SELECT scope FROM policy WHERE id = 'global'`)).rows).toEqual([{ scope: 'tenant-7' }]);
        await storage.putPolicy({ id: 'global', data: { runners: { process: ['deno'] } } });
        expect((await pool.query(`SELECT scope FROM policy WHERE id = 'global'`)).rows).toEqual([{ scope: 'tenant-7' }]);
        // scope-less read keeps working
        expect((await scoped.getTask('resolver-task'))?.name).toBe('resolver-task');
        await pool.query(`DELETE FROM scheduled_tasks WHERE name = 'resolver-task'`);
      }, 30_000);
    });

    afterAll(async () => {
      await pool.end();
    });
  });
}
