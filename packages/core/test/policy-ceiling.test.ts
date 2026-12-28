import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSqliteStorage } from '../src/sqlite.js';
import {
  GLOBAL_POLICY_ID,
  ceilingViolation,
  ensurePolicyInitialized,
  globalCeilingFromRunners,
  globalChangeConflicts,
  policyDrift,
  sourceCeilingViolations,
  effectiveManifestLimits,
  validateGlobalCeiling,
  validateSourceCeiling,
} from '../src/policy.js';
import type { GlobalCeiling, SourceCeiling } from '../src/policy.js';

function task(
  runner: string,
  config: Record<string, unknown>,
  over: { name?: string; timeoutMs?: number | null } = {},
): { name: string; runner: string; config: Record<string, unknown>; timeoutMs: number | null } {
  return { name: over.name ?? 't', runner, config, timeoutMs: over.timeoutMs ?? null };
}

describe('policy — global ceiling from tasks.json runners (task:5785)', () => {
  it('maps allowedTools of the runners block to global ceiling runners', () => {
    expect(
      globalCeilingFromRunners({
        process: { allowedTools: ['node', 'npm'] },
        docker: { allowedTools: ['alpine:*'] },
        http: {},
      }),
    ).toEqual({ runners: { process: ['node', 'npm'], docker: ['alpine:*'] } });
  });

  it('validateGlobalCeiling rejects malformed ceilings', () => {
    expect(validateGlobalCeiling({})).toEqual([]);
    expect(
      validateGlobalCeiling({
        runners: { process: ['node'] },
        httpBlockPrivate: true,
        secrets: { pattern: '^APP_', deny: ['AWS_*'] },
        manifest: { maxBytes: 1024, maxTasks: 10 },
      }),
    ).toEqual([]);
    const errs = validateGlobalCeiling({
      runners: { process: 'node' as unknown as string[] },
      secrets: { pattern: '(' },
      manifest: { maxBytes: -1 },
    });
    expect(errs).toEqual(
      expect.arrayContaining([
        expect.stringContaining('runners.process'),
        expect.stringContaining('secrets.pattern'),
        expect.stringContaining('manifest.maxBytes'),
      ]),
    );
  });
});

describe('policy — source subset of global (AC6)', () => {
  const global: GlobalCeiling = {
    runners: {
      process: ['node'],
      docker: ['alpine:*', 'node:20'],
      mcp: ['srv:read*'],
      http: ['https://api.example.com/*'],
    },
    secrets: { pattern: '^APP_', deny: ['APP_SECRET_*'] },
  };

  it('accepts a source ceiling that is a subset of global', () => {
    const src: SourceCeiling = {
      runners: { process: ['node'], docker: ['alpine:3'], mcp: ['srv:read'], http: ['https://api.example.com/v1/*'] },
      maxParallelRuns: 2,
      timeoutMsCeiling: 60_000,
      secretsAllowlist: ['APP_KEY'],
    };
    expect(sourceCeilingViolations(src, global)).toEqual([]);
  });

  it('flags a source tool not covered by the global ceiling', () => {
    expect(sourceCeilingViolations({ runners: { process: ['bash'] } }, global)[0]).toMatch(/process/);
    expect(sourceCeilingViolations({ runners: { docker: ['busybox:*'] } }, global)[0]).toMatch(/docker/);
    // wildcard source under an exact-only global ceiling is NOT a subset
    expect(sourceCeilingViolations({ runners: { docker: ['alpine:*'] } }, { runners: { docker: ['alpine:3'] } })[0]).toMatch(
      /docker/,
    );
    expect(sourceCeilingViolations({ runners: { docker: ['alpine:3', 'node:20'] } }, global)).toEqual([]);
    expect(sourceCeilingViolations({ runners: { mcp: ['srv:write'] } }, global)[0]).toMatch(/mcp/);
  });

  it('effectiveManifestLimits: source limit when set, global otherwise, and the tighter wins (fail closed)', () => {
    expect(effectiveManifestLimits(undefined, undefined)).toBeUndefined();
    expect(effectiveManifestLimits({ maxTasks: 5 }, undefined)).toEqual({ maxTasks: 5 });
    expect(effectiveManifestLimits(undefined, { maxTasks: 3 })).toEqual({ maxTasks: 3 });
    expect(effectiveManifestLimits({ maxTasks: 5 }, { maxTasks: 2 })).toEqual({ maxTasks: 2 });
    // a bad row (source limit above global) must not loosen the global ceiling
    expect(effectiveManifestLimits({ maxTasks: 5 }, { maxTasks: 9 })).toEqual({ maxTasks: 5 });
    expect(effectiveManifestLimits({ maxBytes: 100 }, { maxTasks: 2 })).toEqual({ maxBytes: 100, maxTasks: 2 });
  });

  it('source manifest limits must be a subset of the global manifest limits (source ⊆ global)', () => {
    expect(sourceCeilingViolations({ manifest: { maxTasks: 3 } }, { manifest: { maxTasks: 5 } })).toEqual([]);
    expect(sourceCeilingViolations({ manifest: { maxBytes: 500 } }, { manifest: { maxTasks: 5 } })).toEqual([]);
    expect(sourceCeilingViolations({ manifest: { maxTasks: 9 } }, { manifest: { maxTasks: 5 } })[0]).toMatch(/maxTasks/);
    expect(sourceCeilingViolations({ manifest: { maxBytes: 999 } }, { manifest: { maxBytes: 100 } })[0]).toMatch(/maxBytes/);
  });

  it('global with no ceiling for a runner allows any source restriction for it', () => {
    expect(sourceCeilingViolations({ runners: { ssh: ['ls'] } }, {})).toEqual([]);
  });

  it('flags a source secret allowlist name outside the global secrets pattern', () => {
    expect(sourceCeilingViolations({ secretsAllowlist: ['DB_PASS'] }, global)[0]).toMatch(/secrets/);
    expect(sourceCeilingViolations({ secretsAllowlist: ['APP_KEY'] }, global)).toEqual([]);
  });

  it('global secrets.deny always wins: a source allowlisting a denied name is a violation', () => {
    // deny pattern 'APP_SECRET_*' is in the fixture ceiling; APP_SECRET_X matches the
    // pattern '^APP_' but is denied globally → NOT a valid source allowlist entry
    expect(sourceCeilingViolations({ secretsAllowlist: ['APP_SECRET_X'] }, global)[0]).toMatch(/secrets/);
    // adding a deny later is a global edit that conflicts with the source
    const sources = [{ id: 's1', ceiling: { secretsAllowlist: ['APP_SECRET_X'] } }];
    expect(globalChangeConflicts(global, sources)).toEqual(['s1']);
  });

  it('tool subset math: exact vs wildcard ceiling in both directions, and ceiling ["*"]', () => {
    // exact spec under wildcard ceiling → covered
    expect(sourceCeilingViolations({ runners: { docker: ['alpine:3'] } }, { runners: { docker: ['alpine*'] } })).toEqual([]);
    // wildcard spec under exact ceiling → NOT covered
    expect(sourceCeilingViolations({ runners: { docker: ['alpine:3*'] } }, { runners: { docker: ['alpine:3'] } })).toHaveLength(1);
    // universal wildcard ceiling covers any spec
    expect(sourceCeilingViolations({ runners: { process: ['anything', 'any*'] } }, { runners: { process: ['*'] } })).toEqual([]);
    // narrower wildcard under wider wildcard prefix → covered; wider under narrower → not
    expect(sourceCeilingViolations({ runners: { process: ['node*'] } }, { runners: { process: ['no*'] } })).toEqual([]);
    expect(sourceCeilingViolations({ runners: { process: ['no*'] } }, { runners: { process: ['node*'] } })).toHaveLength(1);
  });

  it('validateSourceCeiling rejects malformed numeric ceilings', () => {
    expect(validateSourceCeiling({ maxParallelRuns: 0, degradedAfter: 0, timeoutMsCeiling: -5 })).toHaveLength(3);
    expect(validateSourceCeiling({ maxParallelRuns: 2, degradedAfter: 3, timeoutMsCeiling: 1000 })).toEqual([]);
  });

  it('globalChangeConflicts lists every source id broken by a narrowing global edit', () => {
    const sources = [
      { id: 'alpha', ceiling: { runners: { process: ['node'] } } },
      { id: 'beta', ceiling: { runners: { docker: ['alpine:3'] } } },
      { id: 'gamma', ceiling: { runners: { process: ['node', 'npm'] } } },
    ];
    const narrowed: GlobalCeiling = { runners: { process: ['node'], docker: ['node:20'] } };
    expect(globalChangeConflicts(narrowed, sources)).toEqual(['beta', 'gamma']);
    // a global edit that keeps every source inside is accepted (empty conflict list)
    const compatible = [
      { id: 'alpha', ceiling: { runners: { process: ['node'] } } },
      { id: 'beta', ceiling: { runners: { docker: ['alpine:3'] } } },
      { id: 'delta', ceiling: { runners: { mcp: ['srv:read'] } } },
    ];
    expect(globalChangeConflicts(global, compatible)).toEqual([]);
  });
});

describe('policy — run-time task ceiling check', () => {
  const global: GlobalCeiling = {
    runners: {
      http: ['https://api.example.com/*'],
      docker: ['alpine:*'],
      process: ['node'],
      ssh: ['ls'],
      mcp: ['srv:read*'],
    },
  };

  it('passes tasks inside the global ceiling and flags ones outside', () => {
    expect(ceilingViolation(task('process', { command: ['node', 'w.js'] }), global)).toBeNull();
    expect(ceilingViolation(task('process', { command: ['bash', 'evil.sh'] }), global)).toMatch(/process/);
    expect(ceilingViolation(task('docker', { image: 'alpine:3' }), global)).toBeNull();
    expect(ceilingViolation(task('docker', { image: 'busybox' }), global)).toMatch(/docker/);
    expect(ceilingViolation(task('http', { url: 'https://api.example.com/v1' }), global)).toBeNull();
    expect(ceilingViolation(task('http', { url: 'https://evil.example.net/' }), global)).toMatch(/http/);
    expect(ceilingViolation(task('ssh', { host: 'h', user: 'u', command: 'ls -la' }), global)).toBeNull();
    expect(ceilingViolation(task('ssh', { host: 'h', user: 'u', command: 'rm -rf /' }), global)).toMatch(/ssh/);
    expect(ceilingViolation(task('mcp', { server: { transport: 'stdio', command: ['srv'] }, tool: 'read_x' }), global)).toBeNull();
    expect(ceilingViolation(task('mcp', { server: { transport: 'stdio', command: ['srv'] }, tool: 'delete_x' }), global)).toMatch(/mcp/);
  });

  it('flags task config.allowedTools that is not a subset of the ceiling', () => {
    expect(
      ceilingViolation(task('process', { command: ['node', 'x'], allowedTools: ['bash'] }), global),
    ).toMatch(/allowedTools/);
    expect(
      ceilingViolation(task('process', { command: ['node', 'x'], allowedTools: ['node'] }), global),
    ).toBeNull();
  });

  it('httpBlockPrivate rejects loopback/private targets (SSRF guard), public hosts pass', () => {
    const g: GlobalCeiling = { httpBlockPrivate: true };
    const bad = [
      'http://127.0.0.1:8080/x',
      'http://169.254.169.254/latest',
      'http://10.1.2.3/x',
      'http://192.168.1.5/x',
      'http://172.20.0.1/x',
      'http://localhost:3000/x',
      'http://localhost./x', // trailing dot
      'http://0.1.2.3/x', // 0.0.0.0/8
      'http://[::1]/x',
      'http://[::]/x',
      'http://[0:0:0:0:0:0:0:1]/x', // expanded loopback
      'http://[::ffff:127.0.0.1]/x', // IPv4-mapped
      'http://[::ffff:169.254.169.254]/x',
      'http://[fd12:3456::1]/x', // ULA
      'http://[fe80::1]/x', // link-local
    ];
    for (const url of bad) {
      expect(ceilingViolation(task('http', { url }), g), url).toMatch(/private|loopback/);
    }
    expect(ceilingViolation(task('http', { url: 'https://api.example.com/x' }), g)).toBeNull();
  });

  it('source timeoutMsCeiling bounds the task timeoutMs', () => {
    const src: SourceCeiling = { timeoutMsCeiling: 1000 };
    expect(ceilingViolation(task('process', { command: ['node'] }, { timeoutMs: 500 }), global, src)).toBeNull();
    expect(ceilingViolation(task('process', { command: ['node'] }, { timeoutMs: 5000 }), global, src)).toMatch(/timeout/);
    // -1 = "never terminate" — also above a finite ceiling
    expect(ceilingViolation(task('process', { command: ['node'] }, { timeoutMs: -1 }), global, src)).toMatch(/timeout/);
    expect(ceilingViolation(task('process', { command: ['node'] }, { timeoutMs: null }), global, src)).toBeNull();
  });

  it('a legacy task whose config.allowedTools is outside the ceiling now fails (documented tightening)', () => {
    const g: GlobalCeiling = { runners: { process: ['node'] } };
    // was valid while the runner accepted any command with a matching allowedTools;
    // under the runtime ceiling the declared allowedTools must be a subset of the ceiling
    expect(ceilingViolation(task('process', { command: ['node', 'x'], allowedTools: ['npm'] }), g)).toMatch(/allowedTools/);
  });

  it('no policy row (empty ceiling) imposes no restriction — legacy tasks keep running', () => {
    expect(ceilingViolation(task('process', { command: ['bash', 'x'] }), {})).toBeNull();
    expect(ceilingViolation(task('process', { command: ['bash', 'x'] }), { runners: {} })).toBeNull();
  });
});

describe('policy — first-run init from tasks.json + drift (task:5785)', () => {
  it('initializes global policy from the file runners block on first run', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    const res = await ensurePolicyInitialized(storage, { process: { allowedTools: ['node'] } });
    expect(res.initialized).toBe(true);
    expect(res.drift).toBe(false);
    const row = await storage.getPolicy(GLOBAL_POLICY_ID);
    expect(row?.data).toEqual({ runners: { process: ['node'] } });
  });

  it('does not overwrite a stored policy on later starts; file divergence is drift + WARN', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    await ensurePolicyInitialized(storage, { process: { allowedTools: ['node'] } });
    const warnings: string[] = [];
    const res = await ensurePolicyInitialized(
      storage,
      { process: { allowedTools: ['node', 'npm'] } },
      { warn: (m) => warnings.push(m) },
    );
    expect(res.initialized).toBe(false);
    expect(res.drift).toBe(true);
    expect(warnings.join('\n')).toMatch(/policy-drift/);
    // the file did NOT change storage — first run wins
    expect((await storage.getPolicy(GLOBAL_POLICY_ID))?.data).toEqual({ runners: { process: ['node'] } });
  });

  it('drift is semantic: object key order and pattern order never cause a false policy-drift', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    await storage.putPolicy({
      id: GLOBAL_POLICY_ID,
      data: { runners: { docker: ['alpine:*'] }, httpBlockPrivate: true },
    });
    const warnings: string[] = [];
    const res = await ensurePolicyInitialized(
      storage,
      { docker: { allowedTools: ['alpine:*'] } },
      { warn: (m) => warnings.push(m) },
    );
    // file has no httpBlockPrivate → real drift here; now store the same shape both ways
    expect(res.drift).toBe(true);
    await storage.putPolicy({
      id: GLOBAL_POLICY_ID,
      data: { runners: { docker: ['alpine:*'], process: ['npm', 'node'] } },
    });
    const same = await ensurePolicyInitialized(
      storage,
      { process: { allowedTools: ['node', 'npm'] }, docker: { allowedTools: ['alpine:*'] } },
      { warn: (m) => warnings.push(m) },
    );
    // key order + pattern order differ, semantics identical → no drift, no WARN
    expect(same.drift).toBe(false);
    expect(warnings).toHaveLength(1);
  });

  it('drift clears once storage and file agree again', async () => {
    const storage = createSqliteStorage(new DatabaseSync(':memory:'));
    await ensurePolicyInitialized(storage, { process: { allowedTools: ['node'] } });
    const warnings: string[] = [];
    const same = await ensurePolicyInitialized(storage, { process: { allowedTools: ['node'] } }, { warn: (m) => warnings.push(m) });
    expect(same.drift).toBe(false);
    expect(warnings).toEqual([]);
    expect(await policyDrift(storage, { process: { allowedTools: ['node'] } })).toBe(false);
    expect(await policyDrift(storage, { process: { allowedTools: ['other'] } })).toBe(true);
  });
});
