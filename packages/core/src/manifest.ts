/**
 * Source manifest validator — `sched.manifest/v1` (requirements:197 §3, §16.5,
 * §17; decision:104; task:5787).
 *
 * Pure validation + canonical digest; the sync engine (task:5788) owns fetch,
 * states and storage. Rules:
 * - top-level: schema (exact v1), title?, description?, tasks[] — unknown key
 *   fails fast (`field`).
 * - tasks[]: id (slug, unique), runner (from the source-type matrix; forbidden
 *   for mcp), config (object, required), plus optional TaskDefinition fields —
 *   unknown key fails fast (`field`).
 * - refs in config strings: only `secret:<name>`; `env:` and malformed
 *   ref-looking strings are rejected (`refs`); names are checked against the
 *   optional secret policy (deny/pattern/allowlist).
 * - `runner.validateConfig` runs on PLACEHOLDERS (a ref becomes a fake value of
 *   the right shape) — the validator never touches secrets or the network.
 * - digest = sha256 of the canonical JSON of the normalized manifest (sorted
 *   keys, no whitespace) — idempotency key for sync.
 */
import { createHash } from 'node:crypto';
import { parseSecretRef, secretNameAllowed } from './secrets.js';
import type { SecretPolicy, SecretRef } from './secrets.js';

export const MANIFEST_SCHEMA = 'sched.manifest/v1';

/**
 * Placeholder substituted for `secret:` refs before `runner.validateConfig`
 * (shape-neutral: a valid URL, non-empty string, single command token).
 */
export const MANIFEST_REF_PLACEHOLDER = 'https://secret-placeholder.invalid';

export type ManifestSourceType = 'http' | 'docker' | 'process' | 'ssh' | 'internal' | 'mcp';

export type ManifestReason = 'schema' | 'field' | 'runner' | 'refs' | 'duplicate-id' | 'validate-config' | 'limits';

export interface ManifestIssue {
  reason: ManifestReason;
  /** Dotted path into the manifest (`tasks[0].config.auth.apiKey`). */
  path: string;
  message: string;
}

/** Normalized manifest task: TaskDefinition fields + id + concrete runner. */
export interface ManifestTask {
  id: string;
  runner: string;
  config: Record<string, unknown>;
  inputSchema?: unknown;
  schedules?: unknown[];
  tz?: string;
  priority?: number;
  retry?: Record<string, unknown>;
  onOverlap?: string;
  timeoutMs?: number;
  label?: string;
  title?: string;
  description?: string;
}

export interface NormalizedManifest {
  schema: typeof MANIFEST_SCHEMA;
  title?: string;
  description?: string;
  tasks: ManifestTask[];
}

export interface ManifestValidationOptions {
  /** Source type — selects the runner matrix (requirements:197 §3). */
  sourceType: ManifestSourceType;
  /** Source id — when given, `validateConfig` gets the task name `<source>:<id>`. */
  sourceId?: string;
  /** Runner config validator (e.g. `runner.validateConfig`); receives placeholders only. */
  validateConfig?: (task: { name: string; runner: string; config: Record<string, unknown> }) => void;
  /** Secret-name policy (global deny/pattern + source allowlist) checked by ref name. */
  secretPolicy?: SecretPolicy;
}

export interface ManifestValidationResult {
  ok: boolean;
  /** First issue's reason — the code sync reports (`state=invalid`, reason=...). */
  reason?: ManifestReason;
  issues: ManifestIssue[];
  manifest?: NormalizedManifest;
  digest?: string;
}

/** Runner matrix per source type; `mcp` always runs `mcp` and forbids the field. */
const RUNNER_MATRIX: Record<ManifestSourceType, string[]> = {
  http: ['http'],
  docker: ['docker'],
  process: ['process'],
  ssh: ['ssh'],
  internal: ['internal'],
  mcp: ['mcp'],
};

/** Runners a manifest of the given source type may declare (matrix; undefined = unknown type). */
export function runnersForSourceType(sourceType: string): string[] | undefined {
  return Object.hasOwn(RUNNER_MATRIX, sourceType) ? RUNNER_MATRIX[sourceType as ManifestSourceType] : undefined;
}

const TOP_LEVEL_FIELDS = new Set(['schema', 'title', 'description', 'tasks']);

const TASK_FIELDS = new Set([
  'id',
  'runner',
  'config',
  'inputSchema',
  'schedules',
  'tz',
  'priority',
  'retry',
  'onOverlap',
  'timeoutMs',
  'label',
  'title',
  'description',
]);

const TASK_SLUG_RE = /^[a-z0-9._-]+$/;
const ON_OVERLAP_VALUES = new Set(['skip', 'queue', 'cancel']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Canonical JSON: object keys sorted recursively, no whitespace, arrays keep
 * order, undefined object members dropped (JSON semantics otherwise).
 */
export function canonicalJson(value: unknown): string {
  const canon = (v: unknown): string => {
    if (v === null) return 'null';
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new TypeError('canonicalJson: non-finite number');
      return JSON.stringify(v);
    }
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'string') return JSON.stringify(v);
    if (Array.isArray(v)) {
      const parts: string[] = [];
      for (let i = 0; i < v.length; i++) parts.push(canon(v[i]));
      return `[${parts.join(',')}]`;
    }
    if (typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(obj[k])}`).join(',')}}`;
    }
    return 'null'; // undefined / functions / symbols
  };
  return canon(value);
}

/** sha256 hex of the canonical JSON — the manifest digest (ETag/idempotency). */
export function manifestDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/**
 * Deep-copy a config replacing every valid `secret:` ref string with the
 * shape-neutral placeholder — what `runner.validateConfig` may see.
 */
export function placeholderConfig(config: unknown, placeholder: string = MANIFEST_REF_PLACEHOLDER): unknown {
  if (typeof config === 'string') {
    const parsed = parseSecretRef(config);
    return parsed?.kind === 'secret' ? placeholder : config;
  }
  if (Array.isArray(config)) return config.map((item) => placeholderConfig(item, placeholder));
  if (isPlainObject(config)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(config)) {
      Object.defineProperty(out, k, {
        value: placeholderConfig(v, placeholder),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return config;
}

/** True when a string looks like a ref prefix at all (valid or not). */
function looksLikeRef(value: string): boolean {
  return value.startsWith('secret:') || value.startsWith('env:');
}

/** True when a config string looks like a ref (starts with secret:/env:) but is not valid. */
function isMalformedRef(value: string): boolean {
  return parseSecretRef(value) === null && looksLikeRef(value);
}

/**
 * JSON-shape check for manifest data: only null/boolean/finite number/string,
 * plain objects and dense arrays, no cycles, no undefined/function/symbol/bigint.
 */
function jsonShapeIssue(value: unknown, path: string, seen: WeakSet<object>): ManifestIssue | null {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? null : { reason: 'field', path, message: 'number must be finite' };
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return { reason: 'field', path, message: 'circular reference is not allowed' };
    seen.add(value);
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) return { reason: 'field', path: `${path}[${i}]`, message: 'sparse arrays are not allowed' };
      const issue = jsonShapeIssue(value[i], `${path}[${i}]`, seen);
      if (issue) return issue;
    }
    seen.delete(value);
    return null;
  }
  if (typeof value === 'object') {
    if (!isPlainObject(value)) return { reason: 'field', path, message: 'value must be a plain JSON object' };
    if (seen.has(value)) return { reason: 'field', path, message: 'circular reference is not allowed' };
    seen.add(value);
    for (const [k, item] of Object.entries(value)) {
      if (item === undefined) return { reason: 'field', path: `${path}.${k}`, message: 'undefined is not JSON' };
      const issue = jsonShapeIssue(item, `${path}.${k}`, seen);
      if (issue) return issue;
    }
    seen.delete(value);
    return null;
  }
  return { reason: 'field', path, message: `unsupported JSON value type '${typeof value}'` };
}

export function validateManifest(input: unknown, options: ManifestValidationOptions): ManifestValidationResult {
  const issues: ManifestIssue[] = [];
  const fail = (reason: ManifestReason, path: string, message: string): void => {
    issues.push({ reason, path, message });
  };
  const done = (): ManifestValidationResult => {
    if (issues.length > 0) return { ok: false, reason: issues[0]!.reason, issues };
    return { ok: true, issues: [] };
  };

  if (!isPlainObject(input)) {
    fail('schema', '', `manifest must be an object with schema "${MANIFEST_SCHEMA}"`);
    return done();
  }
  if (input.schema !== MANIFEST_SCHEMA) {
    fail('schema', 'schema', `unsupported manifest schema ${JSON.stringify(input.schema)} (expected "${MANIFEST_SCHEMA}")`);
  }
  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL_FIELDS.has(key)) fail('field', key, `unknown top-level field '${key}'`);
  }
  for (const key of ['title', 'description'] as const) {
    if (input[key] !== undefined && typeof input[key] !== 'string') {
      fail('field', key, `${key} must be a string`);
    }
  }
  const matrix: string[] | undefined = Object.hasOwn(RUNNER_MATRIX, options.sourceType)
    ? RUNNER_MATRIX[options.sourceType]
    : undefined;
  if (!matrix) {
    fail('runner', '', `unknown source type '${String(options.sourceType)}'`);
  }
  if (input.tasks === undefined) {
    fail('field', 'tasks', 'tasks is required');
  } else if (!Array.isArray(input.tasks)) {
    fail('field', 'tasks', 'tasks must be an array');
  } else {
    const seenIds = new Set<string>();
    const tasksIn = input.tasks;
    for (let i = 0; i < tasksIn.length; i++) {
      const p = `tasks[${i}]`;
      if (!(i in tasksIn)) {
        fail('field', p, 'sparse arrays are not allowed');
        continue;
      }
      const raw = tasksIn[i];
      if (!isPlainObject(raw)) {
        fail('field', p, 'task must be an object');
        continue;
      }
      // --- id ---
      if (raw.id === undefined) {
        fail('field', `${p}.id`, 'id is required');
      } else if (typeof raw.id !== 'string' || !TASK_SLUG_RE.test(raw.id)) {
        fail('field', `${p}.id`, `id must be a slug matching [a-z0-9._-]+ (got ${JSON.stringify(raw.id)})`);
      } else if (seenIds.has(raw.id)) {
        fail('duplicate-id', `${p}.id`, `duplicate task id '${raw.id}'`);
      } else {
        seenIds.add(raw.id);
      }
      // --- unknown / typed fields ---
      for (const key of Object.keys(raw)) {
        if (!TASK_FIELDS.has(key)) fail('field', `${p}.${key}`, `unknown task field '${key}'`);
      }
      if (raw.config === undefined) {
        fail('field', `${p}.config`, 'config is required');
      } else if (!isPlainObject(raw.config)) {
        fail('field', `${p}.config`, 'config must be an object');
      }
      if (raw.schedules !== undefined && !Array.isArray(raw.schedules)) {
        fail('field', `${p}.schedules`, 'schedules must be an array');
      }
      if (raw.tz !== undefined && typeof raw.tz !== 'string') fail('field', `${p}.tz`, 'tz must be a string');
      if (raw.priority !== undefined && (typeof raw.priority !== 'number' || !Number.isFinite(raw.priority))) {
        fail('field', `${p}.priority`, 'priority must be a number');
      }
      if (raw.timeoutMs !== undefined && (typeof raw.timeoutMs !== 'number' || !Number.isFinite(raw.timeoutMs))) {
        fail('field', `${p}.timeoutMs`, 'timeoutMs must be a number');
      }
      if (raw.retry !== undefined && !isPlainObject(raw.retry)) {
        fail('field', `${p}.retry`, 'retry must be an object');
      }
      if (Array.isArray(raw.schedules)) {
        raw.schedules.forEach((entry, j) => {
          if (!isPlainObject(entry)) fail('field', `${p}.schedules[${j}]`, 'schedule entry must be an object');
        });
      }
      for (const key of ['config', 'inputSchema', 'schedules', 'retry'] as const) {
        const v = raw[key];
        if (v === undefined) continue;
        const issue = jsonShapeIssue(v, `${p}.${key}`, new WeakSet<object>());
        if (issue) fail('field', issue.path, issue.message);
      }
      if (raw.onOverlap !== undefined && (typeof raw.onOverlap !== 'string' || !ON_OVERLAP_VALUES.has(raw.onOverlap))) {
        fail('field', `${p}.onOverlap`, `onOverlap must be one of ${[...ON_OVERLAP_VALUES].join('|')}`);
      }
      if (raw.inputSchema !== undefined && !isPlainObject(raw.inputSchema)) {
        fail('field', `${p}.inputSchema`, 'inputSchema must be an object');
      }
      for (const key of ['label', 'title', 'description'] as const) {
        if (raw[key] !== undefined && typeof raw[key] !== 'string') {
          fail('field', `${p}.${key}`, `${key} must be a string`);
        }
      }
      // --- runner matrix ---
      if (matrix) {
        if (options.sourceType === 'mcp') {
          if (raw.runner !== undefined) {
            fail('runner', `${p}.runner`, 'the runner field is not allowed for mcp sources (runner is always mcp)');
          }
        } else if (raw.runner !== undefined) {
          if (typeof raw.runner !== 'string' || !matrix.includes(raw.runner)) {
            fail(
              'runner',
              `${p}.runner`,
              `runner ${JSON.stringify(raw.runner)} is not allowed for source type '${options.sourceType}' (expected ${matrix.join('|')})`,
            );
          }
        }
      }
      // --- refs (config only; ref-looking strings elsewhere are rejected too) ---
      {
        const secretRefs: SecretRef[] = [];
        const seen = new WeakSet<object>();
        const walk = (v: unknown, at: string, inConfig: boolean): void => {
          if (typeof v === 'string') {
            if (!inConfig) {
              if (looksLikeRef(v)) fail('refs', at, `refs are allowed only in config ('${v}')`);
              return;
            }
            const parsed = parseSecretRef(v);
            if (parsed?.kind === 'env') {
              fail('refs', at, `env: refs are not allowed in manifests ('${v}')`);
            } else if (parsed?.kind === 'secret') {
              secretRefs.push({ ...parsed, path: at });
            } else if (isMalformedRef(v)) {
              fail('refs', at, `malformed secret ref '${v}'`);
            }
            return;
          }
          if (Array.isArray(v)) {
            if (seen.has(v)) return;
            seen.add(v);
            for (let idx = 0; idx < v.length; idx++) walk(v[idx], `${at}[${idx}]`, inConfig);
            seen.delete(v);
            return;
          }
          if (isPlainObject(v)) {
            if (seen.has(v)) return;
            seen.add(v);
            for (const [k, item] of Object.entries(v)) walk(item, `${at}.${k}`, inConfig);
            seen.delete(v);
          }
        };
        for (const [k, v] of Object.entries(raw)) {
          const inConfig = k === 'config';
          if (inConfig && !isPlainObject(v)) continue; // already reported as field
          walk(v, `${p}.${k}`, inConfig);
        }
        for (const ref of secretRefs) {
          if (options.secretPolicy && !secretNameAllowed(ref.name, options.secretPolicy)) {
            fail('refs', ref.path, `secret name '${ref.name}' is denied by policy`);
          }
        }
      }
    }
  }

  const early = done();
  if (!early.ok) return early;

  // --- normalize (only reached when the shape is clean) ---
  const tasksIn = input.tasks as Array<Record<string, unknown>>;
  const normalizedTasks: ManifestTask[] = tasksIn.map((raw) => {
    const runner = options.sourceType === 'mcp' ? 'mcp' : ((raw.runner as string | undefined) ?? matrix![0]!);
    const task: ManifestTask = { id: raw.id as string, runner, config: structuredClone(raw.config as Record<string, unknown>) };
    if (raw.inputSchema !== undefined) task.inputSchema = structuredClone(raw.inputSchema);
    if (raw.schedules !== undefined) task.schedules = structuredClone(raw.schedules as unknown[]);
    if (raw.tz !== undefined) task.tz = raw.tz as string;
    if (raw.priority !== undefined) task.priority = raw.priority as number;
    if (raw.retry !== undefined) task.retry = structuredClone(raw.retry as Record<string, unknown>);
    if (raw.onOverlap !== undefined) task.onOverlap = raw.onOverlap as string;
    if (raw.timeoutMs !== undefined) task.timeoutMs = raw.timeoutMs as number;
    if (raw.label !== undefined) task.label = raw.label as string;
    if (raw.title !== undefined) task.title = raw.title as string;
    if (raw.description !== undefined) task.description = raw.description as string;
    return task;
  });
  const normalized: NormalizedManifest = { schema: MANIFEST_SCHEMA, tasks: normalizedTasks };
  if (typeof input.title === 'string') normalized.title = input.title;
  if (typeof input.description === 'string') normalized.description = input.description;

  // --- runner.validateConfig on placeholders (never real secret values) ---
  if (options.validateConfig) {
    normalizedTasks.forEach((task, i) => {
      const name = options.sourceId ? `${options.sourceId}:${task.id}` : task.id;
      const cfg = placeholderConfig(task.config) as Record<string, unknown>;
      try {
        options.validateConfig!({ name, runner: task.runner, config: cfg });
      } catch (err) {
        fail('validate-config', `tasks[${i}].config`, err instanceof Error ? err.message : String(err));
      }
    });
  }
  const afterValidate = done();
  if (!afterValidate.ok) return afterValidate;

  return { ok: true, issues: [], manifest: normalized, digest: manifestDigest(normalized) };
}

// end of manifest validator
