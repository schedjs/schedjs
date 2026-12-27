import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createSqliteStorage, type Storage } from '@schedjs/core';

/**
 * Contract tests for the local access commands (task:5830, requirements:210/211
 * AC11): `sched users add`, `sched keys create|list|revoke`, `sched audit prune`
 * work DIRECTLY against Storage (sqlite) — no daemon, no admin API.
 *
 * Requires `yarn workspace @schedjs/cli build` first (dist/index.js is the bin).
 */
const BIN = fileURLToPath(new URL('../dist/index.js', import.meta.url));
/** Nothing listens here: any HTTP attempt fails, so a green test proves local-only. */
const NO_DAEMON_URL = 'http://127.0.0.1:9/api';

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], opts: { stdin?: string; env?: Record<string, string> } = {}): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { ...process.env, SCHED_ADMIN_URL: NO_DAEMON_URL, ...opts.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(opts.stdin ?? '');
  });
}

function withStorage<T>(dbPath: string, fn: (s: Storage) => Promise<T>): Promise<T> {
  const db = new DatabaseSync(dbPath);
  const storage = createSqliteStorage(db);
  return fn(storage).finally(() => db.close());
}

const dirs: string[] = [];
function freshDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sched-cli-access-'));
  dirs.push(dir);
  return join(dir, 'sched.db');
}

describe('@schedjs/cli local access commands (no daemon)', { timeout: 30_000 }, () => {
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  describe('sched users add', () => {
    it('creates a user from a stdin password, prints no secret, stores a scrypt hash', async () => {
      const db = freshDb();
      const password = 'correct-horse-battery';
      const res = await runCli(['users', 'add', 'alice', '--role', 'admin', '--db', db, '--json'], {
        stdin: `${password}\n`,
      });
      expect(res.code).toBe(0);
      const body = JSON.parse(res.stdout);
      expect(body.ok).toBe(true);
      expect(body.user.login).toBe('alice');
      expect(body.user.role).toBe('admin');
      expect(body.user.passwordHash).toBeUndefined();
      expect(res.stdout).not.toContain(password);
      expect(res.stderr).not.toContain(password);

      const user = await withStorage(db, (s) => s.getUserByLogin('alice'));
      expect(user).not.toBeNull();
      expect(user!.role).toBe('admin');
      expect(user!.passwordHash.startsWith('N=32768,r=8,p=1$')).toBe(true);
      expect(user!.passwordHash).not.toContain(password);

      const audit = await withStorage(db, (s) => s.listAudit({ action: 'user.create' }));
      expect(audit.length).toBe(1);
    });

    it('refuses a password passed in argv (--password flag is unknown, exit 2, no user)', async () => {
      const db = freshDb();
      const res = await runCli(
        ['users', 'add', 'bob', '--role', 'viewer', '--password', 'hunter2hunter2', '--db', db],
        { stdin: '' },
      );
      expect(res.code).toBe(2);
      expect(res.stderr).toContain('--password');
      expect(res.stderr).not.toContain('hunter2hunter2');
      expect(await withStorage(db, (s) => s.getUserByLogin('bob'))).toBeNull();
    });

    it('refuses a bare positional password (exit 2, no user)', async () => {
      const db = freshDb();
      const res = await runCli(['users', 'add', 'bob', 'hunter2hunter2', '--role', 'viewer', '--db', db], {
        stdin: '',
      });
      expect(res.code).toBe(2);
      expect(res.stderr).not.toContain('hunter2hunter2');
      expect(await withStorage(db, (s) => s.getUserByLogin('bob'))).toBeNull();
    });

    it('rejects a password shorter than 12 characters (exit 1, no user)', async () => {
      const db = freshDb();
      const res = await runCli(['users', 'add', 'carol', '--role', 'operator', '--db', db], {
        stdin: 'short-pass\n',
      });
      expect(res.code).toBe(1);
      expect(res.stderr).toContain('12');
      expect(res.stderr).not.toContain('short-pass');
      expect(await withStorage(db, (s) => s.getUserByLogin('carol'))).toBeNull();
    });

    it('rejects a duplicate login (exit 1, exactly one row)', async () => {
      const db = freshDb();
      const first = await runCli(['users', 'add', 'dave', '--role', 'viewer', '--db', db], {
        stdin: 'long-enough-password\n',
      });
      expect(first.code).toBe(0);
      const dup = await runCli(['users', 'add', 'dave', '--role', 'admin', '--db', db], {
        stdin: 'another-long-password\n',
      });
      expect(dup.code).toBe(1);
      expect(dup.stderr).toMatch(/login-exists|exist/i);
      const rows = await withStorage(db, (s) => s.listUsers({ limit: 10 }));
      expect(rows.length).toBe(1);
      expect(rows[0]!.role).toBe('viewer');
    });

    it('rejects an invalid login and an invalid role', async () => {
      const db = freshDb();
      const badLogin = await runCli(['users', 'add', 'BAD LOGIN', '--role', 'viewer', '--db', db], {
        stdin: 'long-enough-password\n',
      });
      expect(badLogin.code).toBe(1);
      expect(await withStorage(db, (s) => s.listUsers({ limit: 10 }))).toEqual([]);

      const badRole = await runCli(['users', 'add', 'erin', '--role', 'root', '--db', db], {
        stdin: 'long-enough-password\n',
      });
      expect(badRole.code).toBe(2);
      expect(await withStorage(db, (s) => s.getUserByLogin('erin'))).toBeNull();
    });
  });

  describe('sched keys create', () => {
    it('creates a role key: plaintext once, sha256 in storage, 90-day default TTL', async () => {
      const db = freshDb();
      const before = Date.now();
      const res = await runCli(['keys', 'create', '--scope', 'viewer', '--label', 'ci-reader', '--db', db, '--json']);
      expect(res.code).toBe(0);
      const body = JSON.parse(res.stdout);
      expect(body.ok).toBe(true);
      expect(body.plaintext).toMatch(/^sched_[A-Za-z0-9_-]{43}$/);
      expect(body.key.scope).toBe('viewer');
      expect(body.key.label).toBe('ci-reader');
      expect(body.key.taskName).toBeNull();
      expect(body.key.prefix).toBe(body.plaintext.slice('sched_'.length, 'sched_'.length + 8));
      expect(body.key.keyHash).toBeUndefined();

      const keys = await withStorage(db, (s) => s.listApiKeys());
      expect(keys.length).toBe(1);
      expect(keys[0]!.keyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(keys[0]!.keyHash).not.toBe(body.plaintext);
      const ttl = keys[0]!.expiresAt!.getTime() - before;
      expect(ttl).toBeGreaterThan(89 * 86_400_000);
      expect(ttl).toBeLessThan(91 * 86_400_000);

      const audit = await withStorage(db, (s) => s.listAudit({ action: 'key.issue' }));
      expect(audit.length).toBe(1);
      expect(audit[0]!.detail ?? '').not.toContain(body.plaintext);
    });

    it('--no-expiry → expiresAt null + audit noExpiry; --expires ISO → that instant', async () => {
      const db = freshDb();
      const noExp = await runCli([
        'keys',
        'create',
        '--scope',
        'operator',
        '--label',
        'forever',
        '--no-expiry',
        '--db',
        db,
        '--json',
      ]);
      expect(noExp.code).toBe(0);
      const exp = await runCli([
        'keys',
        'create',
        '--scope',
        'admin',
        '--label',
        'timed',
        '--expires',
        '2030-01-01T00:00:00Z',
        '--db',
        db,
        '--json',
      ]);
      expect(exp.code).toBe(0);
      const keys = await withStorage(db, (s) => s.listApiKeys());
      const forever = keys.find((k) => k.label === 'forever')!;
      const timed = keys.find((k) => k.label === 'timed')!;
      expect(forever.expiresAt).toBeNull();
      expect(timed.expiresAt!.toISOString()).toBe('2030-01-01T00:00:00.000Z');
      const audit = await withStorage(db, (s) => s.listAudit({ action: 'key.issue' }));
      const noExpiryRow = audit.find((a) => a.detail?.includes('noExpiry'));
      expect(noExpiryRow).toBeDefined();

      const both = await runCli([
        'keys',
        'create',
        '--scope',
        'admin',
        '--label',
        'clash',
        '--expires',
        '2030-01-01T00:00:00Z',
        '--no-expiry',
        '--db',
        db,
      ]);
      expect(both.code).toBe(2);
      expect((await withStorage(db, (s) => s.listApiKeys())).length).toBe(2);
    });

    it('creates a trigger key (scope trigger:<task>): sched_ prefix + legacy dual-write', async () => {
      const db = freshDb();
      const res = await runCli([
        'keys',
        'create',
        '--scope',
        'trigger:sync-seller',
        '--label',
        'bot',
        '--db',
        db,
        '--json',
      ]);
      expect(res.code).toBe(0);
      const body = JSON.parse(res.stdout);
      expect(body.plaintext).toMatch(/^sched_/);
      expect(body.key.scope).toBe('trigger');
      expect(body.key.taskName).toBe('sync-seller');
      expect(body.key.expiresAt).toBeNull();

      const legacy = await withStorage(db, (s) => s.listTriggerTokens());
      expect(legacy.length).toBe(1);
      expect(legacy[0]!.taskName).toBe('sync-seller');
    });

    it('rejects bad scope, empty task, missing label (exit 2)', async () => {
      const db = freshDb();
      for (const args of [
        ['keys', 'create', '--scope', 'root', '--label', 'x', '--db', db],
        ['keys', 'create', '--scope', 'trigger:', '--label', 'x', '--db', db],
        ['keys', 'create', '--scope', 'admin', '--label', '   ', '--db', db],
        ['keys', 'create', '--scope', 'admin', '--db', db],
        ['keys', 'create', '--label', 'x', '--db', db],
        ['keys', 'create', '--scope', 'admin', '--label', 'past', '--expires', '2020-01-01T00:00:00Z', '--db', db],
      ]) {
        const res = await runCli(args);
        expect(res.code, args.join(' ')).toBe(2);
      }
      expect((await withStorage(db, (s) => s.listApiKeys())).length).toBe(0);
    });
  });

  describe('sched keys list / revoke', () => {
    it('list prints table and JSON views — never plaintext or keyHash', async () => {
      const db = freshDb();
      const a = await runCli(['keys', 'create', '--scope', 'viewer', '--label', 'reader', '--db', db, '--json']);
      const b = await runCli(['keys', 'create', '--scope', 'trigger:nightly', '--label', 'bot', '--db', db, '--json']);
      const pa = JSON.parse(a.stdout).plaintext as string;
      const pb = JSON.parse(b.stdout).plaintext as string;

      const all = await runCli(['keys', 'list', '--db', db, '--json']);
      expect(all.code).toBe(0);
      const body = JSON.parse(all.stdout);
      expect(body.keys.map((k: { label: string }) => k.label).sort()).toEqual(['bot', 'reader']);
      for (const k of body.keys) {
        expect(k.keyHash).toBeUndefined();
        expect(k.plaintext).toBeUndefined();
      }
      expect(all.stdout).not.toContain(pa);
      expect(all.stdout).not.toContain(pb);

      const filtered = await runCli(['keys', 'list', '--scope', 'trigger', '--db', db, '--json']);
      expect(JSON.parse(filtered.stdout).keys.map((k: { label: string }) => k.label)).toEqual(['bot']);

      const human = await runCli(['keys', 'list', '--db', db]);
      expect(human.code).toBe(0);
      expect(human.stdout).toContain('reader');
      expect(human.stdout).toContain('nightly');
      expect(human.stdout).not.toContain(pa);
    });

    it('revoke sets revokedAt, unknown id is a no-op success, audit recorded', async () => {
      const db = freshDb();
      const created = await runCli(['keys', 'create', '--scope', 'admin', '--label', 'ci', '--db', db, '--json']);
      const id = JSON.parse(created.stdout).key.id as string;
      const rev = await runCli(['keys', 'revoke', id, '--db', db, '--json']);
      expect(rev.code).toBe(0);
      expect(JSON.parse(rev.stdout).revoked).toBe(true);
      expect(JSON.parse(rev.stdout).status).toBe('revoked');
      const keys = await withStorage(db, (s) => s.listApiKeys());
      expect(keys[0]!.revokedAt).not.toBeNull();

      const again = await runCli(['keys', 'revoke', id, '--db', db, '--json']);
      expect(again.code).toBe(0);
      expect(JSON.parse(again.stdout).status).toBe('already-revoked');
      const unknown = await runCli(['keys', 'revoke', 'no-such-key', '--db', db, '--json']);
      expect(unknown.code).toBe(0);
      expect(JSON.parse(unknown.stdout).revoked).toBe(false);
      expect(JSON.parse(unknown.stdout).status).toBe('not-found');

      const audit = await withStorage(db, (s) => s.listAudit({ action: 'key.revoke' }));
      expect(audit.length).toBeGreaterThanOrEqual(1);
    });

    it('revoking a trigger key also revokes the legacy trigger_tokens row', async () => {
      const db = freshDb();
      const created = await runCli([
        'keys',
        'create',
        '--scope',
        'trigger:nightly',
        '--label',
        'bot',
        '--db',
        db,
        '--json',
      ]);
      const id = JSON.parse(created.stdout).key.id as string;
      const rev = await runCli(['keys', 'revoke', id, '--db', db]);
      expect(rev.code).toBe(0);
      const legacy = await withStorage(db, (s) => s.listTriggerTokens());
      expect(legacy[0]!.revokedAt).not.toBeNull();
    });
  });

  describe('sched audit prune', () => {
    it('--before deletes strictly older rows and reports the count', async () => {
      const db = freshDb();
      await withStorage(db, async (s) => {
        await s.appendAudit({ action: 'old.event', actor: null, at: new Date('2026-01-01T00:00:00Z') });
        await s.appendAudit({ action: 'new.event', actor: null, at: new Date('2026-06-01T00:00:00Z') });
      });
      const res = await runCli(['audit', 'prune', '--before', '2026-03-01T00:00:00Z', '--db', db, '--json']);
      expect(res.code).toBe(0);
      const body = JSON.parse(res.stdout);
      expect(body.deleted).toBe(1);
      expect(body.before).toBe('2026-03-01T00:00:00.000Z');
      const rows = await withStorage(db, (s) => s.listAudit());
      expect(rows.map((r) => r.action)).toEqual(['new.event']);
    });

    it('default retention is 90 days; recent rows survive', async () => {
      const db = freshDb();
      const now = Date.now();
      await withStorage(db, async (s) => {
        await s.appendAudit({ action: 'ancient', actor: null, at: new Date(now - 91 * 86_400_000) });
        await s.appendAudit({ action: 'fresh', actor: null, at: new Date(now - 10 * 86_400_000) });
      });
      const res = await runCli(['audit', 'prune', '--db', db, '--json']);
      expect(res.code).toBe(0);
      expect(JSON.parse(res.stdout).deleted).toBe(1);
      const rows = await withStorage(db, (s) => s.listAudit());
      expect(rows.map((r) => r.action)).toEqual(['fresh']);
    });

    it('invalid --before is a usage error (exit 2)', async () => {
      const db = freshDb();
      const res = await runCli(['audit', 'prune', '--before', 'yesterday-ish', '--db', db]);
      expect(res.code).toBe(2);
    });

    it('--before in the future is refused (exit 2, nothing deleted)', async () => {
      const db = freshDb();
      await withStorage(db, (s) => s.appendAudit({ action: 'keep.me', actor: null }));
      const res = await runCli(['audit', 'prune', '--before', '2099-01-01T00:00:00Z', '--db', db]);
      expect(res.code).toBe(2);
      expect((await withStorage(db, (s) => s.listAudit())).map((r) => r.action)).toEqual(['keep.me']);
    });
  });

  describe('local commands refuse network credentials', () => {
    it('--api-key / --admin-url on users/keys/audit are a usage error (exit 2)', async () => {
      const db = freshDb();
      for (const args of [
        ['users', 'add', 'gina', '--role', 'viewer', '--api-key', 'k', '--db', db],
        ['keys', 'list', '--admin-url', 'http://127.0.0.1:9/api', '--db', db],
        ['audit', 'prune', '--api-key', 'k', '--db', db],
      ]) {
        const res = await runCli(args, { stdin: 'long-enough-password\n' });
        expect(res.code, args.join(' ')).toBe(2);
      }
      expect(await withStorage(db, (s) => s.getUserByLogin('gina'))).toBeNull();
    });
  });

  describe('db path resolution', () => {
    it('reads SCHED_DB_PATH from env when --db is not given', async () => {
      const db = freshDb();
      const res = await runCli(['users', 'add', 'frank', '--role', 'viewer', '--json'], {
        stdin: 'long-enough-password\n',
        env: { SCHED_DB_PATH: db },
      });
      expect(res.code).toBe(0);
      expect(await withStorage(db, (s) => s.getUserByLogin('frank'))).not.toBeNull();
    });
  });
});
