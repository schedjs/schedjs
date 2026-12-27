/**
 * Secret store + ref resolver seam (requirements:197 §7, §16.2; decision:104;
 * task:5786).
 *
 * - Storage: AES-256-GCM ciphertext in the `secrets` table, master key from
 *   `SCHED_SECRET_KEY` env or an embedding option. No key → store disabled and
 *   every `secret:` ref fails the run explicitly (sync keeps working).
 * - Rotation: two keys (current + previous) decrypt; `rotate()` re-encrypts
 *   every row under the new key and bumps `keyVersion`.
 * - Refs: a config string value that WHOLLY matches `^(secret|env):[A-Za-z0-9._-]+$`;
 *   discovery is recursive over every string value of `config` at any depth.
 * - Write-only: `list()` returns names/meta only (never ciphertext or value);
 *   the HTTP/API write-only surface is built on top in task:5791.
 * - Audit: set/rotate/delete and per-run name usage (names only, never values).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { AuditEntry, AuditRecord, SecretMeta } from './types.js';
import type { Storage } from './storage.js';

/** Whole-string ref grammar: `secret:<name>` | `env:<name>`. */
export const SECRET_REF_RE = /^(secret|env):([A-Za-z0-9._-]+)$/;
/** Secret name grammar (also the ref name part). */
export const SECRET_NAME_RE = /^[A-Za-z0-9._-]+$/;

export type SecretRefKind = 'secret' | 'env';

export interface SecretRef {
  kind: SecretRefKind;
  name: string;
  /** Full ref text (`secret:FOO`), what audit carries. */
  ref: string;
  /** Dotted path inside config (e.g. `auth.apiKey`). */
  path: string;
}

/** Parse a string as a ref; null when the whole string is not a ref. */
export function parseSecretRef(value: string): { kind: SecretRefKind; name: string; ref: string } | null {
  const m = SECRET_REF_RE.exec(value);
  if (!m) return null;
  return { kind: m[1] as SecretRefKind, name: m[2]!, ref: value };
}

/**
 * Recursively collect every `secret:`/`env:` ref in string values of a config
 * document at any depth (objects and arrays alike). A ref is the WHOLE string
 * value — embedded refs inside a longer string are not refs.
 */
export function findSecretRefs(value: unknown, path: string[] = []): SecretRef[] {
  const out: SecretRef[] = [];
  const walk = (v: unknown, at: string[]): void => {
    if (typeof v === 'string') {
      const parsed = parseSecretRef(v);
      if (parsed) out.push({ ...parsed, path: at.join('.') });
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, [...at, String(i)]));
      return;
    }
    if (v !== null && typeof v === 'object') {
      for (const [k, item] of Object.entries(v as Record<string, unknown>)) walk(item, [...at, k]);
    }
  };
  walk(value, path);
  return out;
}

function isPlainObject(v: object): boolean {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Resolves one ref to its runtime value; throws SecretError on any failure. */
export interface SecretRefResolver {
  resolve(kind: SecretRefKind, name: string): Promise<string>;
}

/**
 * Deep-copy `config` with every ref string replaced by its resolved runtime
 * value. The input object is never mutated — the persisted snapshot keeps the
 * refs as they are (requirements:197 §16.2).
 */
export async function resolveConfigRefs<T>(config: T, resolver: SecretRefResolver): Promise<T> {
  const walk = async (v: unknown): Promise<unknown> => {
    if (typeof v === 'string') {
      const parsed = parseSecretRef(v);
      if (parsed) return resolver.resolve(parsed.kind, parsed.name);
      return v;
    }
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (const item of v) out.push(await walk(item));
      return out;
    }
    if (v !== null && typeof v === 'object' && isPlainObject(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, item] of Object.entries(v as Record<string, unknown>)) {
        // defineProperty keeps a hostile `__proto__` key an own data property
        // instead of mutating the output prototype
        Object.defineProperty(out, k, { value: await walk(item), enumerable: true, writable: true, configurable: true });
      }
      return out;
    }
    return v;
  };
  return (await walk(config)) as T;
}

/** Failure of secret storage/resolution. Message always starts with `secret: `. */
export class SecretError extends Error {
  readonly code = 'secret';
  constructor(message: string) {
    super(message.startsWith('secret:') ? message : `secret: ${message}`);
    this.name = 'SecretError';
  }
}

/** Raised when the store is disabled (no master key configured). */
export class SecretStoreDisabledError extends SecretError {
  constructor() {
    super('secret store is disabled (SCHED_SECRET_KEY is not set)');
    this.name = 'SecretStoreDisabledError';
  }
}

// --- ref policy (allowlist / deny / pattern) -------------------------------

/** Policy view of allowed secret names (global pattern/deny + source allowlist). */
export interface SecretPolicy {
  /** Regex (source string) of permitted names; absent = any. */
  pattern?: string;
  /** Deny patterns (exact or trailing `*`); ALWAYS win. */
  deny?: string[];
  /** Source allowlist (exact or trailing `*`); absent/empty = all globally allowed. */
  allowlist?: string[];
}

function matchesNameList(name: string, patterns: string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return false;
  return patterns.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : name === p));
}

/** Is the secret/env name allowed by the policy? Deny always wins. */
export function secretNameAllowed(name: string, policy: SecretPolicy = {}): boolean {
  if (matchesNameList(name, policy.deny)) return false;
  if (policy.pattern !== undefined && !new RegExp(policy.pattern).test(name)) return false;
  if (policy.allowlist !== undefined && policy.allowlist.length > 0 && !matchesNameList(name, policy.allowlist)) {
    return false;
  }
  return true;
}

/**
 * Check a list of refs against the policy (import-time and run-start check,
 * requirements:197 §16.2). Throws {@link SecretError} naming the first denied
 * ref — names only, never values.
 */
export function assertSecretRefsAllowed(refs: SecretRef[], policy: SecretPolicy = {}): void {
  for (const r of refs) {
    if (!secretNameAllowed(r.name, policy)) {
      const reason = matchesNameList(r.name, policy.deny)
        ? 'denied by secrets.deny'
        : policy.pattern !== undefined && !new RegExp(policy.pattern).test(r.name)
          ? 'outside secrets.pattern'
          : 'outside the source allowlist';
      throw new SecretError(`name '${r.name}' is ${reason}`);
    }
  }
}

// --- AES-256-GCM secret store ----------------------------------------------

const CIPHER = 'aes-256-gcm';
const ENVELOPE_VERSION = 'v1';

/** Derive a 32-byte AES key from the master-key string (sha256). */
function deriveKey(masterKey: string): Buffer {
  return createHash('sha256').update(masterKey, 'utf8').digest();
}

/** Per-row AAD: binds the ciphertext to the secret name + key generation (no row swapping). */
function rowAad(name: string, keyVersion: number): string {
  return `${name}\u0000${keyVersion}`;
}

/** Encrypt plaintext → `v1:<iv>:<tag>:<ciphertext>` (base64 parts); optional AAD binds the row. */
export function encryptSecret(plaintext: string, masterKey: string, aad?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(CIPHER, deriveKey(masterKey), iv);
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [ENVELOPE_VERSION, iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
}

/** Decrypt a stored envelope; throws {@link SecretError} on key mismatch/corruption. */
export function decryptSecret(ciphertext: string, masterKey: string, aad?: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new SecretError('malformed ciphertext envelope');
  }
  try {
    const iv = Buffer.from(parts[1]!, 'base64');
    const tag = Buffer.from(parts[2]!, 'base64');
    const ct = Buffer.from(parts[3]!, 'base64');
    const decipher = createDecipheriv(CIPHER, deriveKey(masterKey), iv);
    if (aad !== undefined) decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    throw new SecretError('cannot decrypt secret (master key mismatch or corrupted ciphertext)');
  }
}

export interface SecretStoreOptions {
  /** Current master key; falls back to env `SCHED_SECRET_KEY` (null = explicitly disabled). */
  masterKey?: string | null | undefined;
  /** Previous master key (rotation window); falls back to env `SCHED_SECRET_KEY_PREVIOUS`. */
  previousKey?: string | null | undefined;
  /** Env source; default process.env. */
  env?: Record<string, string | undefined>;
  /** Actor stamped on audit rows (`secret.set`/`delete`/`rotate`). */
  actor?: string;
}

export interface SecretStore {
  /** False when no master key is configured — every `secret:` ref fails explicitly. */
  readonly enabled: boolean;
  /** Encrypt + upsert a secret (write path). Audits `secret.set` (name only). */
  set(name: string, value: string, opts?: { by?: string }): Promise<void>;
  /** Delete a secret. Audits `secret.delete`. */
  remove(name: string, opts?: { by?: string }): Promise<void>;
  /** Names + meta only — never ciphertext, never value. */
  list(): Promise<SecretMeta[]>;
  /** Decrypt one secret for the resolver seam; null when absent. Internal — not an API read path. */
  get(name: string): Promise<string | null>;
  /** Rotate the master key: current + previous both decrypt, every row is re-encrypted under `nextKey`. */
  rotate(nextKey: string, opts?: { by?: string }): Promise<{ reencrypted: number; keyVersion: number }>;
}

/**
 * Create the secret store over a storage adapter. Master key = option or env
 * `SCHED_SECRET_KEY` (previous = option or `SCHED_SECRET_KEY_PREVIOUS`); no key
 * → `enabled: false`.
 */
export function createSecretStore(storage: Storage, options: SecretStoreOptions = {}): SecretStore {
  const env = options.env ?? process.env;
  let currentKey: string | undefined = (options.masterKey !== undefined ? options.masterKey : env.SCHED_SECRET_KEY) || undefined;
  let previousKey: string | undefined =
    (options.previousKey !== undefined ? options.previousKey : env.SCHED_SECRET_KEY_PREVIOUS) || undefined;
  const actor = options.actor ?? 'system';
  /** Current key generation stamped on new/updated rows (bumped by rotate). */
  let keyVersion = previousKey ? 2 : 1;

  const enabled = (): boolean => typeof currentKey === 'string' && currentKey.length > 0;

  const requireKey = (): string => {
    if (!enabled()) throw new SecretStoreDisabledError();
    return currentKey!;
  };

  const audit = (entry: AuditEntry): Promise<AuditRecord> => storage.appendAudit(entry);

  /** Mutations (set/remove/rotate) are serialized so a rotate never interleaves with a set. */
  let mutationChain: Promise<unknown> = Promise.resolve();
  const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = mutationChain.then(fn, fn);
    mutationChain = next.catch(() => undefined);
    return next;
  };

  return {
    get enabled() {
      return enabled();
    },

    async set(name, value, opts) {
      return serialize(async () => {
        const key = requireKey();
        if (!SECRET_NAME_RE.test(name)) throw new SecretError(`invalid secret name '${name}'`);
        if (typeof value !== 'string') throw new SecretError('secret value must be a string');
        const existing = await storage.getSecret(name);
        const now = new Date();
        // Never regress an already-rotated row's generation; new rows carry the
        // store's current generation (2 when a previous key is in the window).
        const version = existing ? Math.max(existing.keyVersion, keyVersion) : keyVersion;
        await storage.putSecret({
          name,
          ciphertext: encryptSecret(value, key, rowAad(name, version)),
          keyVersion: version,
          updatedBy: opts?.by ?? actor,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        });
        await audit({ action: 'secret.set', actor: opts?.by ?? actor, detail: JSON.stringify({ name }) });
      });
    },

    async remove(name, opts) {
      return serialize(async () => {
        requireKey();
        if (!SECRET_NAME_RE.test(name)) throw new SecretError(`invalid secret name '${name}'`);
        await storage.deleteSecret(name);
        await audit({ action: 'secret.delete', actor: opts?.by ?? actor, detail: JSON.stringify({ name }) });
      });
    },

    async list() {
      const rows = await storage.listSecrets();
      return rows
        .map(({ ciphertext: _ciphertext, ...meta }): SecretMeta => meta)
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async get(name) {
      const key = requireKey();
      const row = await storage.getSecret(name);
      if (!row) return null;
      const aad = rowAad(row.name, row.keyVersion);
      try {
        return decryptSecret(row.ciphertext, key, aad);
      } catch {
        if (previousKey) {
          try {
            return decryptSecret(row.ciphertext, previousKey, aad);
          } catch {
            // fall through to the explicit error
          }
        }
        throw new SecretError(`cannot decrypt '${name}' (master key mismatch)`);
      }
    },

    async rotate(nextKey, opts) {
      return serialize(async () => {
        requireKey();
        if (typeof nextKey !== 'string' || nextKey.length === 0) {
          throw new SecretError('next master key must be a non-empty string');
        }
        const oldKey = currentKey!;
        const rows = await storage.listSecrets();
        const nextVersion = rows.reduce((max, r) => Math.max(max, r.keyVersion), 1) + 1;
        const now = new Date();
        const by = opts?.by ?? actor;
        // Phase 1: decrypt + validate EVERY row before touching storage — a bad
        // row aborts the rotation with nothing re-encrypted.
        const plaintexts = rows.map((row) => {
          const aad = rowAad(row.name, row.keyVersion);
          try {
            return { row, plaintext: decryptSecret(row.ciphertext, oldKey, aad) };
          } catch (first) {
            if (!previousKey) throw first;
            try {
              return { row, plaintext: decryptSecret(row.ciphertext, previousKey, aad) };
            } catch {
              throw new SecretError(`cannot decrypt '${row.name}' (master key mismatch)`);
            }
          }
        });
        // Phase 2: accept the new key (old stays valid as previous) BEFORE the
        // writes, so a partial failure/interleaved get never strands a row.
        previousKey = oldKey;
        currentKey = nextKey;
        keyVersion = nextVersion;
        for (const { row, plaintext } of plaintexts) {
          await storage.putSecret({
            ...row,
            ciphertext: encryptSecret(plaintext, nextKey, rowAad(row.name, nextVersion)),
            keyVersion: nextVersion,
            updatedBy: by,
            updatedAt: now,
          });
        }
        await audit({
          action: 'secret.rotate',
          actor: by,
          detail: JSON.stringify({ reencrypted: plaintexts.length, keyVersion: nextVersion }),
        });
        return { reencrypted: plaintexts.length, keyVersion: nextVersion };
      });
    },
  };
}
