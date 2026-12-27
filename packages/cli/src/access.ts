/**
 * Local access-management commands (task:5830, requirements:210/211 AC11):
 * `sched users add`, `sched keys create|list|revoke`, `sched audit prune`.
 *
 * These talk to Storage DIRECTLY (sqlite file, no daemon, no admin API) — the
 * bootstrap path for a fresh install and the break-glass path when the daemon
 * is down. Validation, hashing, key minting and wire views are imported from
 * @schedjs/admin-api so the local path cannot drift from the HTTP contract.
 */
import { DatabaseSync } from 'node:sqlite';
import { StringDecoder } from 'node:string_decoder';
import { createSqliteStorage, type ApiKeyScope, type Storage, type UserRole } from '@schedjs/core';
import {
  ApiKeySpecError,
  auditDetail,
  apiKeyView,
  createAuthService,
  mintApiKey,
  parseApiKeySpec,
  userView,
  type ApiKeySpec,
} from '@schedjs/admin-api';
import { UsageError, parseCommandArgs, printJson } from './args.js';
import { formatTable, shortTime } from './table.js';

/** Default audit retention: 90 days (requirements:210). */
export const AUDIT_RETENTION_DAYS = 90;

const SCOPES: readonly ApiKeyScope[] = ['trigger', 'viewer', 'operator', 'admin'];
const ROLES: readonly UserRole[] = ['admin', 'operator', 'viewer'];

export interface LocalStorage {
  storage: Storage;
  close(): void;
  /** Run `fn` inside one sqlite write transaction (all storage calls join it). */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** Open the sqlite database file directly (schema step runs inside createSqliteStorage). */
export function openLocalStorage(dbPath: string): LocalStorage {
  const db = new DatabaseSync(dbPath);
  const storage = createSqliteStorage(db);
  return {
    storage,
    close: () => db.close(),
    async transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = await fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // BEGIN may have failed — keep the original error
        }
        throw err;
      }
    },
  };
}

/**
 * Read a password WITHOUT it ever appearing in argv: interactive hidden
 * prompt on a TTY, otherwise everything piped to stdin (one trailing newline
 * stripped). A TTY never echoes what is typed.
 */
export function readPassword(stream: NodeJS.ReadStream = process.stdin): Promise<string> {
  if (stream.isTTY) {
    const rawStream = stream as NodeJS.ReadStream & { setRawMode?: (mode: boolean) => void; unref?: () => void };
    if (typeof rawStream.setRawMode !== 'function') {
      return Promise.reject(new UsageError('users add: interactive password input requires a TTY with raw mode (pipe the password on stdin instead)'));
    }
    return new Promise((resolve, reject) => {
      process.stderr.write('Password: ');
      const decoder = new StringDecoder('utf8');
      let buf = '';
      const cleanup = (): void => {
        decoder.end();
        rawStream.setRawMode!(false);
        stream.pause();
        stream.removeListener('data', onData);
        stream.removeListener('error', onError);
        stream.removeListener('end', onEnd);
        // a paused TTY stdin can keep the event loop alive — let the CLI exit
        rawStream.unref?.();
      };
      const onError = (err: Error): void => {
        cleanup();
        reject(err);
      };
      const onEnd = (): void => {
        cleanup();
        reject(new UsageError('users add: password input ended before a password was read'));
      };
      const onData = (chunk: Buffer): void => {
        // decode via StringDecoder: a multi-byte UTF-8 char split across chunks stays intact
        for (const ch of decoder.write(chunk)) {
          if (ch === '\r' || ch === '\n') {
            cleanup();
            process.stderr.write('\n');
            resolve(buf);
            return;
          }
          if (ch === '\u0003') {
            cleanup();
            process.stderr.write('\n');
            reject(new UsageError('users add: password input aborted'));
            return;
          }
          if (ch === '\u007f' || ch === '\b') {
            buf = buf.slice(0, -1);
            continue;
          }
          buf += ch;
        }
      };
      rawStream.setRawMode!(true);
      stream.resume();
      stream.on('data', onData);
      stream.on('error', onError);
      stream.on('end', onEnd);
    });
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer | string) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')));
  });
}

const isoOf = (v: Date | null | undefined): string | undefined => (v instanceof Date ? v.toISOString() : undefined);

// --- sched users -------------------------------------------------------------

async function cmdUsersAdd(local: LocalStorage, args: string[], json: boolean): Promise<void> {
  const { values, positionals } = parseCommandArgs(args, { '--role': 'string' });
  if (positionals.length === 0) throw new UsageError('users add: missing <login>');
  if (positionals.length > 1) {
    throw new UsageError(
      'users add: unexpected argument — the password is read from stdin or an interactive prompt, never argv',
    );
  }
  const login = positionals[0]!;
  const roleRaw = values['--role'];
  if (typeof roleRaw !== 'string') throw new UsageError('users add: --role is required (admin|operator|viewer)');
  if (!ROLES.includes(roleRaw as UserRole)) {
    throw new UsageError(`users add: --role must be admin|operator|viewer (got '${roleRaw}')`);
  }
  const password = await readPassword();
  // createUser validates login/password (12+ chars), rejects duplicates, hashes
  // with scrypt and records the user.create audit event — same as POST /users.
  // One transaction: the user row and its audit row land together or not at all.
  const auth = createAuthService({ storage: local.storage, mode: 'users' });
  const user = await local.transaction(() =>
    auth.createUser({ login, password, role: roleRaw as UserRole, actor: 'system' }),
  );
  if (json) {
    printJson({ ok: true, user: userView(user) });
    return;
  }
  process.stdout.write(`user created: ${user.login} (${user.role}) id=${user.id}\n`);
}

async function cmdUsers(local: LocalStorage, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === 'add') return cmdUsersAdd(local, rest, json);
  throw new UsageError(sub === undefined ? 'users: missing subcommand (add)' : `users: unknown subcommand '${sub}'`);
}

// --- sched keys --------------------------------------------------------------

async function cmdKeysCreate(local: LocalStorage, args: string[], json: boolean): Promise<void> {
  const { values, positionals } = parseCommandArgs(args, {
    '--scope': 'string',
    '--label': 'string',
    '--expires': 'string',
    '--no-expiry': 'boolean',
  });
  if (positionals.length > 0) throw new UsageError(`keys create: unexpected argument '${positionals[0]}'`);
  const scopeRaw = values['--scope'];
  if (typeof scopeRaw !== 'string') {
    throw new UsageError('keys create: --scope is required (admin|operator|viewer|trigger:<task>)');
  }
  const label = values['--label'];
  if (typeof label !== 'string' || label.trim().length === 0) {
    throw new UsageError('keys create: --label is required and must not be empty');
  }
  const body: Record<string, unknown> = { label };
  if (scopeRaw.startsWith('trigger:')) {
    const taskName = scopeRaw.slice('trigger:'.length).trim();
    if (taskName.length === 0) throw new UsageError('keys create: --scope trigger:<task> requires a task name');
    body.scope = 'trigger';
    body.taskName = taskName;
  } else if (scopeRaw === 'trigger') {
    throw new UsageError('keys create: --scope trigger:<task> requires a task name');
  } else if (SCOPES.includes(scopeRaw as ApiKeyScope)) {
    body.scope = scopeRaw;
  } else {
    throw new UsageError(
      `keys create: --scope must be admin|operator|viewer|trigger:<task> (got '${scopeRaw}')`,
    );
  }
  const expiresRaw = values['--expires'];
  const noExpiry = values['--no-expiry'] === true;
  if (typeof expiresRaw === 'string' && noExpiry) {
    throw new UsageError('keys create: --expires and --no-expiry are mutually exclusive');
  }
  if (typeof expiresRaw === 'string') {
    const d = new Date(expiresRaw);
    if (Number.isNaN(d.getTime())) {
      throw new UsageError(`keys create: --expires '${expiresRaw}' is not a valid ISO-8601 timestamp`);
    }
    body.expiresAt = d.toISOString();
  }
  if (noExpiry) body.expiresAt = null;

  const now = new Date();
  let spec: ApiKeySpec;
  try {
    // The local operator IS the storage owner: explicit no-expiry is allowed.
    spec = parseApiKeySpec(body, { now, allowNoExpiry: true });
  } catch (err) {
    if (err instanceof ApiKeySpecError) throw new UsageError(`keys create: ${err.message}`);
    throw err;
  }
  const { key, plaintext } = mintApiKey(spec, { now, createdBy: null });
  const storage = local.storage;
  const auth = createAuthService({ storage, mode: 'users' });
  // One transaction: api_keys + legacy trigger_tokens mirror + audit row land
  // together, so a partial failure never leaves a key nobody saw the plaintext of.
  await local.transaction(async () => {
    await storage.createApiKey(key);
    if (key.scope === 'trigger') {
      // dual-write the legacy table (api_keys is the source of truth, requirements:211)
      await storage.createTriggerToken({
        id: key.id,
        taskName: key.taskName!,
        label: key.label,
        tokenHash: key.keyHash,
        createdAt: now,
        expiresAt: key.expiresAt,
        revokedAt: null,
        lastUsedAt: null,
      });
    }
    await auth.recordAudit({
      action: 'key.issue',
      actor: 'system',
      detail: auditDetail({
        kind: 'system',
        actorId: 'system',
        targetType: 'key',
        targetId: key.id,
        result: key.scope,
        ip: null,
        ...(spec.noExpiry ? { extra: { noExpiry: true } } : {}),
      }),
    });
  });
  if (json) {
    printJson({ ok: true, key: apiKeyView(key), plaintext });
    return;
  }
  process.stdout.write(
    `key created: ${key.id} (scope=${key.scope}${key.taskName === null ? '' : ` task=${key.taskName}`} label=${key.label})\n` +
      `plaintext (shown once): ${plaintext}\n`,
  );
}

async function cmdKeysList(storage: Storage, args: string[], json: boolean): Promise<void> {
  const { values, positionals } = parseCommandArgs(args, {
    '--scope': 'string',
    '--task': 'string',
    '--limit': 'string',
    '--offset': 'string',
  });
  if (positionals.length > 0) throw new UsageError(`keys list: unexpected argument '${positionals[0]}'`);
  const filter: { scope?: ApiKeyScope; taskName?: string; limit?: number; offset?: number } = {};
  const scopeRaw = values['--scope'];
  if (typeof scopeRaw === 'string') {
    if (!SCOPES.includes(scopeRaw as ApiKeyScope)) {
      throw new UsageError(`keys list: --scope must be trigger|viewer|operator|admin (got '${scopeRaw}')`);
    }
    filter.scope = scopeRaw as ApiKeyScope;
  }
  if (typeof values['--task'] === 'string') filter.taskName = values['--task'];
  for (const key of ['--limit', '--offset'] as const) {
    if (typeof values[key] !== 'string') continue;
    const n = Number(values[key]);
    if (!Number.isInteger(n) || n < 0) {
      throw new UsageError(`keys list: ${key} must be a non-negative integer (got '${values[key]}')`);
    }
    if (key === '--limit') filter.limit = n;
    else filter.offset = n;
  }
  const keys = await storage.listApiKeys(filter);
  const views = keys.map(apiKeyView);
  if (json) {
    printJson({ keys: views });
    return;
  }
  if (views.length === 0) {
    process.stdout.write('no keys\n');
    return;
  }
  process.stdout.write(
    formatTable(
      ['ID', 'SCOPE', 'TASK', 'LABEL', 'PREFIX', 'CREATED', 'EXPIRES', 'REVOKED', 'LAST USED'],
      views.map((k) => [
        k.id,
        k.scope,
        k.taskName ?? '—',
        k.label,
        k.prefix ?? '—',
        shortTime(isoOf(k.createdAt)),
        k.expiresAt === null ? 'never' : shortTime(isoOf(k.expiresAt)),
        k.revokedAt === null ? '—' : shortTime(isoOf(k.revokedAt)),
        shortTime(isoOf(k.lastUsedAt)),
      ]),
    ) + '\n',
  );
}

async function findApiKey(storage: Storage, id: string): Promise<Awaited<ReturnType<Storage['listApiKeys']>>[number] | null> {
  for (let offset = 0; ; offset += 1000) {
    const page = await storage.listApiKeys({ limit: 1000, offset });
    const hit = page.find((k) => k.id === id);
    if (hit) return hit;
    if (page.length < 1000) return null;
  }
}

async function cmdKeysRevoke(local: LocalStorage, args: string[], json: boolean): Promise<void> {
  const { positionals } = parseCommandArgs(args, {});
  if (positionals.length === 0) throw new UsageError('keys revoke: missing <id>');
  if (positionals.length > 1) throw new UsageError(`keys revoke: unexpected argument '${positionals[1]}'`);
  const id = positionals[0]!;
  const storage = local.storage;
  const existing = await findApiKey(storage, id);
  let revoked = false;
  let status: 'revoked' | 'already-revoked' | 'not-found' = 'not-found';
  if (existing) {
    const at = new Date();
    revoked = existing.revokedAt === null;
    status = revoked ? 'revoked' : 'already-revoked';
    const auth = createAuthService({ storage, mode: 'users' });
    // One transaction: revoke + audit land together.
    await local.transaction(async () => {
      // revokeTriggerToken is the dual-write legacy alias: it revokes BOTH the
      // api_keys row (source of truth) and the trigger_tokens mirror
      if (existing.scope === 'trigger') await storage.revokeTriggerToken(id, at);
      else await storage.revokeApiKey(id, at);
      await auth.recordAudit({
        action: 'key.revoke',
        actor: 'system',
        detail: auditDetail({
          kind: 'system',
          actorId: 'system',
          targetType: 'key',
          targetId: id,
          result: existing.scope,
          ip: null,
        }),
      });
    });
  }
  if (json) {
    printJson({ ok: true, id, revoked, status });
    return;
  }
  process.stdout.write(
    existing === null ? `key ${id} not found (no-op)\n` : revoked ? `key ${id} revoked\n` : `key ${id} already revoked\n`,
  );
}

async function cmdKeys(local: LocalStorage, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'create':
      return cmdKeysCreate(local, rest, json);
    case 'list':
      return cmdKeysList(local.storage, rest, json);
    case 'revoke':
      return cmdKeysRevoke(local, rest, json);
    default:
      throw new UsageError(
        sub === undefined ? 'keys: missing subcommand (create|list|revoke)' : `keys: unknown subcommand '${sub}'`,
      );
  }
}

// --- sched audit -------------------------------------------------------------

async function cmdAuditPrune(storage: Storage, args: string[], json: boolean): Promise<void> {
  const { values, positionals } = parseCommandArgs(args, { '--before': 'string' });
  if (positionals.length > 0) throw new UsageError(`audit prune: unexpected argument '${positionals[0]}'`);
  let before: Date;
  const beforeRaw = values['--before'];
  if (typeof beforeRaw === 'string') {
    before = new Date(beforeRaw);
    if (Number.isNaN(before.getTime())) {
      throw new UsageError(`audit prune: --before '${beforeRaw}' is not a valid ISO-8601 timestamp`);
    }
    if (before.getTime() > Date.now()) {
      // one typo (--before 2099-…) must not wipe the whole journal
      throw new UsageError(`audit prune: --before '${beforeRaw}' is in the future`);
    }
  } else {
    before = new Date(Date.now() - AUDIT_RETENTION_DAYS * 86_400_000);
  }
  const deleted = await storage.pruneAudit(before);
  if (json) {
    printJson({ ok: true, deleted, before: before.toISOString() });
    return;
  }
  process.stdout.write(`pruned ${deleted} audit row(s) older than ${before.toISOString()}\n`);
}

async function cmdAudit(local: LocalStorage, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === 'prune') return cmdAuditPrune(local.storage, rest, json);
  throw new UsageError(sub === undefined ? 'audit: missing subcommand (prune)' : `audit: unknown subcommand '${sub}'`);
}

/** Dispatch a local (storage-backed, daemon-less) command. */
export async function runLocalCommand(
  local: LocalStorage,
  command: 'users' | 'keys' | 'audit',
  args: string[],
  json: boolean,
): Promise<void> {
  switch (command) {
    case 'users':
      return cmdUsers(local, args, json);
    case 'keys':
      return cmdKeys(local, args, json);
    case 'audit':
      return cmdAudit(local, args, json);
  }
}
