import { describe, expect, it } from 'vitest';
import {
  SECRET_REF_RE,
  SecretError,
  SecretStoreDisabledError,
  assertSecretRefsAllowed,
  createSecretStore,
  decryptSecret,
  encryptSecret,
  findSecretRefs,
  parseSecretRef,
  resolveConfigRefs,
  secretNameAllowed,
} from '../src/secrets.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const PLAINTEXT = 'super-secret-value-42';

describe('secret ref grammar (requirements:197 §16.2)', () => {
  it('accepts only the whole-string form secret:<name> / env:<name>', () => {
    expect(SECRET_REF_RE.test('secret:API_KEY')).toBe(true);
    expect(SECRET_REF_RE.test('env:HOME')).toBe(true);
    expect(parseSecretRef('secret:API_KEY')).toEqual({ kind: 'secret', name: 'API_KEY', ref: 'secret:API_KEY' });
    expect(parseSecretRef('env:MY.VAR-1')).toEqual({ kind: 'env', name: 'MY.VAR-1', ref: 'env:MY.VAR-1' });
    expect(parseSecretRef('Bearer secret:API_KEY')).toBeNull();
    expect(parseSecretRef('secret:')).toBeNull();
    expect(parseSecretRef('secret:bad name')).toBeNull();
    expect(parseSecretRef('other:X')).toBeNull();
    expect(parseSecretRef('plain-value')).toBeNull();
  });

  it('finds refs recursively at any depth of config (objects + arrays)', () => {
    const refs = findSecretRefs({
      url: 'https://worker',
      auth: { apiKey: 'secret:API_KEY', header: 'x-key' },
      server: { headers: { Authorization: 'secret:BEARER', 'X-Env': 'env:REGION' } },
      command: ['node', 'run.mjs', 'env:ARGS_TOKEN'],
      embedded: 'Bearer secret:NOT_A_REF',
    });
    expect(refs.map((r) => r.ref).sort()).toEqual(['env:ARGS_TOKEN', 'env:REGION', 'secret:API_KEY', 'secret:BEARER']);
    expect(refs.find((r) => r.ref === 'secret:API_KEY')!.path).toBe('auth.apiKey');
  });

  it('resolveConfigRefs replaces refs in a copy without mutating the input', async () => {
    const config = { auth: { apiKey: 'secret:API_KEY' }, list: ['env:MY_ENV', 'literal'] };
    const before = JSON.stringify(config);
    const resolved = await resolveConfigRefs(config, {
      resolve: async (kind, name) => `${kind}:${name}:value`,
    });
    expect(resolved).toEqual({ auth: { apiKey: 'secret:API_KEY:value' }, list: ['env:MY_ENV:value', 'literal'] });
    expect(JSON.stringify(config)).toBe(before);
  });
});

describe('secret policy: allowlist / deny / pattern (import + run checks)', () => {
  it('deny always wins, pattern restricts, allowlist intersects', () => {
    expect(secretNameAllowed('AWS_KEY', { deny: ['AWS_*'] })).toBe(false);
    expect(secretNameAllowed('API_KEY', { deny: ['AWS_*'] })).toBe(true);
    expect(secretNameAllowed('api_key', { pattern: '^[A-Z_]+$' })).toBe(false);
    expect(secretNameAllowed('API_KEY', { pattern: '^[A-Z_]+$', deny: ['API_*'] })).toBe(false);
    expect(secretNameAllowed('API_KEY', { allowlist: ['API_*'] })).toBe(true);
    expect(secretNameAllowed('OTHER', { allowlist: ['API_*'] })).toBe(false);
  });

  it('assertSecretRefsAllowed throws a secret: error naming the ref (import-time check)', () => {
    const refs = findSecretRefs({ a: 'secret:AWS_KEY', b: 'secret:API_KEY' });
    expect(() => assertSecretRefsAllowed(refs, { deny: ['AWS_*'] })).toThrow(SecretError);
    expect(() => assertSecretRefsAllowed(refs, { deny: ['AWS_*'] })).toThrow(/AWS_KEY/);
    expect(() => assertSecretRefsAllowed(refs, { deny: ['AWS_*'] })).toThrow(/^secret: /);
    const api = findSecretRefs({ b: 'secret:API_KEY' });
    expect(() => assertSecretRefsAllowed(api, { pattern: '^API_' })).not.toThrow();
    expect(() => assertSecretRefsAllowed(refs, { allowlist: ['OTHER'] })).toThrow(/allowlist/);
  });
});

describe('AES-256-GCM crypto primitives', () => {
  it('round-trips plaintext and never stores it in the envelope', () => {
    const envelope = encryptSecret(PLAINTEXT, 'master-key-1');
    expect(envelope).not.toContain(PLAINTEXT);
    expect(envelope.startsWith('v1:')).toBe(true);
    expect(decryptSecret(envelope, 'master-key-1')).toBe(PLAINTEXT);
    expect(() => decryptSecret(envelope, 'wrong-key')).toThrow();
    // fresh IV per encryption — same plaintext yields different ciphertext
    expect(encryptSecret(PLAINTEXT, 'master-key-1')).not.toBe(envelope);
  });
});

describe('secret store (write-only, rotation, audit)', () => {
  it('set → get round-trip; storage keeps ciphertext only; list returns meta only', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: 'master-key-1', actor: 'tester' });
    expect(store.enabled).toBe(true);

    await store.set('API_KEY', PLAINTEXT);
    expect(await store.get('API_KEY')).toBe(PLAINTEXT);
    expect(await store.get('MISSING')).toBeNull();

    const rows = await storage.listSecrets();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ciphertext).not.toContain(PLAINTEXT);
    expect(JSON.stringify(rows)).not.toContain(PLAINTEXT);

    const meta = await store.list();
    expect(meta).toHaveLength(1);
    expect(meta[0]).toMatchObject({ name: 'API_KEY', keyVersion: 1, updatedBy: 'tester' });
    expect('ciphertext' in meta[0]!).toBe(false);
    expect(JSON.stringify(meta)).not.toContain(PLAINTEXT);
  });

  it('grep plaintext across storage rows + audit journal = 0 hits', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: 'master-key-1', actor: 'tester' });
    await store.set('API_KEY', PLAINTEXT);
    await store.remove('API_KEY');
    const dump = JSON.stringify(await storage.listSecrets()) + JSON.stringify(storage.audits);
    expect(dump).not.toContain(PLAINTEXT);
    const actions = storage.audits.map((a) => a.action);
    expect(actions).toContain('secret.set');
    expect(actions).toContain('secret.delete');
    expect(storage.audits.every((a) => a.detail === null || a.detail.includes('API_KEY'))).toBe(true);
  });

  it('disabled without a master key: set/remove/get throw, list stays name-only', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: null, previousKey: null });
    expect(store.enabled).toBe(false);
    await expect(store.set('API_KEY', PLAINTEXT)).rejects.toBeInstanceOf(SecretStoreDisabledError);
    await expect(store.get('API_KEY')).rejects.toBeInstanceOf(SecretStoreDisabledError);
    expect(await store.list()).toEqual([]);
  });

  it('master key rotation: dual-key window reads old rows, re-encrypt bumps keyVersion, new key alone reads', async () => {
    const storage = new MemoryStorage();
    const oldStore = createSecretStore(storage, { masterKey: 'key-1' });
    await oldStore.set('API_KEY', PLAINTEXT);
    await oldStore.set('OTHER', 'other-value');

    // Dual-key store: current key-2 + previous key-1 — old rows still decrypt.
    const dualStore = createSecretStore(storage, { masterKey: 'key-2', previousKey: 'key-1' });
    expect(await dualStore.get('API_KEY')).toBe(PLAINTEXT);

    const result = await dualStore.rotate('key-3');
    expect(result.reencrypted).toBe(2);
    expect(result.keyVersion).toBe(2);

    const rows = await storage.listSecrets();
    expect(rows.every((r) => r.keyVersion === 2)).toBe(true);
    expect(rows.every((r) => !r.ciphertext.includes(PLAINTEXT))).toBe(true);

    // The rotated store still reads (current key-3) and its previous (key-2) window works.
    expect(await dualStore.get('API_KEY')).toBe(PLAINTEXT);
    expect(await dualStore.get('OTHER')).toBe('other-value');

    // A store holding ONLY the new key reads every row (re-encrypt really happened).
    const newStore = createSecretStore(storage, { masterKey: 'key-3' });
    expect(await newStore.get('API_KEY')).toBe(PLAINTEXT);
    expect(await newStore.get('OTHER')).toBe('other-value');

    // A store holding only the OLD key cannot read the re-encrypted rows.
    const staleStore = createSecretStore(storage, { masterKey: 'key-1' });
    await expect(staleStore.get('API_KEY')).rejects.toBeInstanceOf(SecretError);

    const rotateAudit = storage.audits.find((a) => a.action === 'secret.rotate');
    expect(rotateAudit).toBeDefined();
    expect(rotateAudit!.detail).toContain('"reencrypted":2');
  });

  it('binds ciphertext to the row: copying one secret\'s ciphertext into another name fails to decrypt', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: 'key-1' });
    await store.set('API_KEY', PLAINTEXT);
    await store.set('OTHER_KEY', 'other-value');
    const api = (await storage.getSecret('API_KEY'))!;
    await storage.putSecret({ ...api, name: 'OTHER_KEY' }); // row swap
    await expect(store.get('OTHER_KEY')).rejects.toThrow(/^secret: /);
  });

  it('rejects an invalid secret name and keeps the error prefix secret:', async () => {
    const storage = new MemoryStorage();
    const store = createSecretStore(storage, { masterKey: 'key-1' });
    await expect(store.set('bad name', 'x')).rejects.toThrow(/^secret: /);
    expect(() => assertSecretRefsAllowed(findSecretRefs({ a: 'secret:X' }), { deny: ['X'] })).toThrow(/^secret: /);
  });
});
