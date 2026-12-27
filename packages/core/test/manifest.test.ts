import { describe, expect, it } from 'vitest';
import {
  MANIFEST_REF_PLACEHOLDER,
  MANIFEST_SCHEMA,
  canonicalJson,
  manifestDigest,
  validateManifest,
} from '../src/manifest.js';
import type { ManifestValidationOptions } from '../src/manifest.js';

const baseTask = (over: Record<string, unknown> = {}) => ({
  id: 'export-captions',
  config: { url: 'https://worker.example/run' },
  ...over,
});

const manifest = (tasks: unknown[], over: Record<string, unknown> = {}) => ({
  schema: MANIFEST_SCHEMA,
  title: 'Demo source',
  tasks,
  ...over,
});

const opts = (over: Partial<ManifestValidationOptions> = {}): ManifestValidationOptions => ({
  sourceType: 'http',
  ...over,
});

const reasonOf = (res: ReturnType<typeof validateManifest>) => {
  expect(res.ok).toBe(false);
  return res.reason;
};

describe('manifest validator — sched.manifest/v1 (task:5787)', () => {
  it('accepts a valid v1 manifest, normalizes runner and computes a digest', () => {
    const res = validateManifest(manifest([baseTask()]), opts());
    expect(res.ok).toBe(true);
    expect(res.issues).toEqual([]);
    expect(res.manifest!.tasks[0]!.runner).toBe('http');
    expect(res.manifest!.schema).toBe('sched.manifest/v1');
    expect(res.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('schema: wrong or missing schema → reason schema', () => {
    expect(reasonOf(validateManifest(manifest([baseTask()], { schema: 'sched.manifest/v2' }), opts()))).toBe('schema');
    expect(reasonOf(validateManifest({ tasks: [baseTask()] }, opts()))).toBe('schema');
    expect(reasonOf(validateManifest(null, opts()))).toBe('schema');
  });

  it('field: missing/non-array tasks, missing config, unknown top-level and task fields → reason field', () => {
    expect(reasonOf(validateManifest({ schema: MANIFEST_SCHEMA }, opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest('nope' as never), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([{ id: 'x' }]), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask()], { boss: true }), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask({ boss: true })]), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask({ config: 'not-object' })]), opts()))).toBe('field');
  });

  it('field: id missing / not a slug → reason field; duplicate id → reason duplicate-id', () => {
    expect(reasonOf(validateManifest(manifest([baseTask({ id: undefined })]), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask({ id: 'Bad Slug' })]), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask({ id: 'Has:Colon' })]), opts()))).toBe('field');
    expect(
      reasonOf(validateManifest(manifest([baseTask({ id: 'dup' }), baseTask({ id: 'dup' })]), opts())),
    ).toBe('duplicate-id');
  });

  it('runner: matrix per source type; runner not in matrix → runner; mcp forbids the runner field', () => {
    // http source only http
    expect(reasonOf(validateManifest(manifest([baseTask({ runner: 'process' })]), opts()))).toBe('runner');
    // value equal to the source default is fine and normalized
    const okHttp = validateManifest(manifest([baseTask({ runner: 'http' })]), opts());
    expect(okHttp.ok).toBe(true);
    expect(okHttp.manifest!.tasks[0]!.runner).toBe('http');
    // each matrix entry
    for (const [type, runner] of [
      ['docker', 'docker'],
      ['process', 'process'],
      ['ssh', 'ssh'],
      ['internal', 'internal'],
    ] as const) {
      const res = validateManifest(manifest([baseTask({ runner })]), opts({ sourceType: type }));
      expect(res.ok).toBe(true);
      expect(res.manifest!.tasks[0]!.runner).toBe(runner);
      expect(reasonOf(validateManifest(manifest([baseTask({ runner: 'http' })]), opts({ sourceType: type })))).toBe('runner');
    }
    // mcp source: runner forbidden in the manifest, normalized to mcp
    expect(reasonOf(validateManifest(manifest([baseTask({ runner: 'mcp' })]), opts({ sourceType: 'mcp' })))).toBe(
      'runner',
    );
    const okMcp = validateManifest(
      manifest([baseTask({ config: { server: { transport: 'stdio', command: ['node', 'srv.js'] }, tool: 'echo' } })]),
      opts({ sourceType: 'mcp' }),
    );
    expect(okMcp.ok).toBe(true);
    expect(okMcp.manifest!.tasks[0]!.runner).toBe('mcp');
  });

  it('refs: secret: refs allowed; env: refs and malformed refs → reason refs', () => {
    expect(
      validateManifest(manifest([baseTask({ config: { auth: { apiKey: 'secret:API_KEY' } } })]), opts()).ok,
    ).toBe(true);
    // env: is forbidden in manifests (tasks.json-only compatibility)
    expect(
      reasonOf(validateManifest(manifest([baseTask({ config: { auth: { apiKey: 'env:API_KEY' } } })]), opts())),
    ).toBe('refs');
    // malformed ref-looking values are rejected too
    expect(
      reasonOf(validateManifest(manifest([baseTask({ config: { auth: { apiKey: 'secret:' } } })]), opts())),
    ).toBe('refs');
    expect(
      reasonOf(validateManifest(manifest([baseTask({ config: { auth: { apiKey: 'secret:bad name' } } })]), opts())),
    ).toBe('refs');
    // nested refs at any depth are found
    expect(
      reasonOf(
        validateManifest(
          manifest([baseTask({ config: { server: { headers: { Authorization: 'env:TOKEN' } } } })]),
          opts(),
        ),
      ),
    ).toBe('refs');
    // policy: deny/pattern rejects by name at import
    expect(
      reasonOf(
        validateManifest(manifest([baseTask({ config: { auth: { apiKey: 'secret:AWS_KEY' } } })]), opts({
          secretPolicy: { deny: ['AWS_*'] },
        })),
      ),
    ).toBe('refs');
  });

  it('validate-config: runner receives placeholders, never values, and errors map to reason validate-config', () => {
    const seen: Array<{ name: string; runner: string; config: Record<string, unknown> }> = [];
    const res = validateManifest(
      manifest([
        baseTask({
          id: 'call-worker',
          config: { url: 'https://worker.example', auth: { apiKey: 'secret:API_KEY' }, headers: { X: 'secret:KEY2' } },
        }),
      ]),
      opts({
        sourceId: 'src1',
        validateConfig: (t) => {
          seen.push(t);
        },
      }),
    );
    expect(res.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.name).toBe('src1:call-worker');
    expect(seen[0]!.runner).toBe('http');
    expect(seen[0]!.config.auth).toEqual({ apiKey: MANIFEST_REF_PLACEHOLDER });
    expect(seen[0]!.config.headers).toEqual({ X: MANIFEST_REF_PLACEHOLDER });
    expect(JSON.stringify(seen[0]!.config)).not.toContain('secret:');
    // the manifest itself keeps the refs (only the validation copy gets placeholders)
    expect(res.manifest!.tasks[0]!.config.auth).toEqual({ apiKey: 'secret:API_KEY' });

    const failing = validateManifest(manifest([baseTask()]), opts({
      validateConfig: () => {
        throw new Error('missing config.url');
      },
    }));
    expect(reasonOf(failing)).toBe('validate-config');
    expect(failing.issues[0]!.message).toContain('missing config.url');
  });

  it('digest: stable across key order/whitespace, changes with any value change', () => {
    const a = manifest([baseTask({ config: { url: 'https://w', priority: 1, nested: { b: 2, a: 1 } } })]);
    const b = manifest([baseTask({ config: { nested: { a: 1, b: 2 }, priority: 1, url: 'https://w' } })]);

    expect(canonicalJson({ b: 2, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"b":2}');
    expect(canonicalJson([3, { z: 1, a: 2 }])).toBe('[3,{"a":2,"z":1}]');
    expect(manifestDigest(a)).toBe(manifestDigest(b));
    const c = manifest([baseTask({ config: { url: 'https://w2', priority: 1, nested: { b: 2, a: 1 } } })]);
    expect(manifestDigest(a)).not.toBe(manifestDigest(c));
    // semantically equal (runner omitted vs explicit default) normalize to the same digest
    const implicit = validateManifest(manifest([baseTask()]), opts());
    const explicit = validateManifest(manifest([baseTask({ runner: 'http' })]), opts());
    expect(implicit.digest).toBe(explicit.digest);
  });

  it('normalizes tasks: keeps allowed fields, fills runner, drops nothing meaningful', () => {
    const res = validateManifest(
      manifest([
        baseTask({
          id: 't1',
          title: 'T1',
          description: 'desc',
          label: 'lbl',
          tz: 'Europe/Moscow',
          priority: 5,
          timeoutMs: 1000,
          onOverlap: 'queue',
          retry: { maxAttempts: 2, backoffMs: 100 },
          schedules: [{ cron: '0 9 * * *' }],
          inputSchema: { type: 'object', properties: { x: { type: 'string' } } },
        }),
      ]),
      opts(),
    );
    expect(res.ok).toBe(true);
    const t = res.manifest!.tasks[0]!;
    expect(t).toMatchObject({
      id: 't1',
      runner: 'http',
      title: 'T1',
      description: 'desc',
      label: 'lbl',
      tz: 'Europe/Moscow',
      priority: 5,
      timeoutMs: 1000,
      onOverlap: 'queue',
      retry: { maxAttempts: 2, backoffMs: 100 },
      schedules: [{ cron: '0 9 * * *' }],
    });
    expect(res.manifest!.title).toBe('Demo source');
  });

  it('hardening: inherited sourceType keys do not crash or normalize an undefined runner', () => {
    for (const bad of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'nope']) {
      const res = validateManifest(manifest([baseTask({ runner: 'http' })]), opts({ sourceType: bad as never }));
      expect(res.ok).toBe(false);
      expect(res.reason).toBe('runner');
    }
  });

  it('hardening: non-JSON values, cycles and sparse arrays → field; refs outside config → refs', () => {
    expect(reasonOf(validateManifest(manifest([baseTask({ config: { at: new Date() } })]), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask({ config: { n: Number.NaN } })]), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask({ config: { n: Number.POSITIVE_INFINITY } })]), opts()))).toBe(
      'field',
    );
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(reasonOf(validateManifest(manifest([baseTask({ config: cyclic })]), opts()))).toBe('field');
    const sparse = [baseTask()];
    sparse.length = 2;
    expect(reasonOf(validateManifest(manifest(sparse), opts()))).toBe('field');
    const sparseCfg: unknown[] = [];
    sparseCfg.length = 1;
    expect(reasonOf(validateManifest(manifest([baseTask({ config: { arr: sparseCfg } })]), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask({ config: { fn: () => 1 } })]), opts()))).toBe('field');
    // refs outside config (schedules/inputSchema/labels) are rejected
    expect(
      reasonOf(
        validateManifest(
          manifest([baseTask({ schedules: [{ cron: '0 9 * * *', data: { token: 'secret:X' } }] })]),
          opts(),
        ),
      ),
    ).toBe('refs');
    expect(
      reasonOf(
        validateManifest(manifest([baseTask({ inputSchema: { default: 'env:TOKEN' } })]), opts()),
      ),
    ).toBe('refs');
    expect(
      reasonOf(
        validateManifest(manifest([baseTask({ label: 'secret: oops' })]), opts()),
      ),
    ).toBe('refs');
  });

  it('hardening: policy checks report the ref path and allow matching names', () => {
    const denied = validateManifest(
      manifest([baseTask({ config: { auth: { apiKey: 'secret:AWS_KEY' } } })]),
      opts({ secretPolicy: { deny: ['AWS_*'] } }),
    );
    expect(denied.ok).toBe(false);
    expect(denied.reason).toBe('refs');
    expect(denied.issues[0]!.path).toBe('tasks[0].config.auth.apiKey');
    const allowed = validateManifest(
      manifest([baseTask({ config: { auth: { apiKey: 'secret:API_KEY' } } })]),
      opts({ secretPolicy: { pattern: '^API_', allowlist: ['API_*'] } }),
    );
    expect(allowed.ok).toBe(true);
    const mcpRunner = validateManifest(manifest([baseTask({ runner: 'http' })]), opts({ sourceType: 'mcp' }));
    expect(mcpRunner.reason).toBe('runner');
    expect(reasonOf(validateManifest(manifest([baseTask({ schedules: [42] })]), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask({ onOverlap: 'bogus' })]), opts()))).toBe('field');
    expect(reasonOf(validateManifest(manifest([baseTask()], { title: 42 }), opts()))).toBe('field');
  });
});
