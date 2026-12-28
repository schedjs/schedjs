/**
 * Runtime ceilings (requirements:197 §6, §16.4; decision:105; task:5785).
 *
 * The ceiling document lives in storage (`policy` table, id 'global') and is
 * editable at runtime — no restart. tasks.json `runners` is only the FIRST-RUN
 * seed (first run wins); after init storage is the source of truth and a file
 * divergence is reported as policy-drift (WARN + API/UI flag).
 */
import { dockerToolAllowed, isSubsetOf, matchesPattern, mcpToolAllowed } from './allowlist.js';
import { runnersForSourceType } from './manifest.js';
import type { Storage } from './storage.js';
import type { RunnerCeilings } from './tasks-json.js';

/** Policy row id holding the global ceiling document. */
export const GLOBAL_POLICY_ID = 'global';

export interface SecretsCeiling {
  /** Regex (source string) of permitted secret names; absent = any name. */
  pattern?: string;
  /** Deny GLOB patterns (exact or trailing-`*`, same matcher as allowedTools) — always win (e.g. 'AWS_*'). */
  deny?: string[];
}

export interface ManifestLimits {
  maxBytes?: number;
  maxTasks?: number;
}

/** Global ceiling per runner type (same matcher as runners.*.allowedTools). */
export interface GlobalCeiling {
  /** runner → allowedTools patterns (exact or trailing-`*`; empty = allow all). */
  runners?: Record<string, string[]>;
  /** http-only SSRF guard: reject loopback/private/link-local targets. Default false. */
  httpBlockPrivate?: boolean;
  secrets?: SecretsCeiling;
  manifest?: ManifestLimits;
}

/** Per-source ceiling — must be a subset of the global ceiling. */
export interface SourceCeiling {
  runners?: Record<string, string[]>;
  maxParallelRuns?: number;
  /** Per-source manifest limits (must not exceed the global `manifest` limits). */
  manifest?: ManifestLimits;
  /** Upper bound for a manifest task's `timeoutMs` (any positive value or -1 exceeds it). */
  timeoutMsCeiling?: number;
  /** Pull interval (ms) for this source. */
  pullIntervalMs?: number;
  /** Consecutive transport failures before `degraded` (default 3). */
  degradedAfter?: number;
  /** Secret names this source may reference (subset of the global secrets pattern). */
  secretsAllowlist?: string[];
}

/** First-run seed: tasks.json `runners` allowedTools → global ceiling. */
export function globalCeilingFromRunners(runners: Record<string, RunnerCeilings>): GlobalCeiling {
  const out: Record<string, string[]> = {};
  for (const [name, cfg] of Object.entries(runners ?? {})) {
    const tools = cfg?.allowedTools;
    if (Array.isArray(tools) && tools.length > 0) out[name] = [...tools];
  }
  return Object.keys(out).length > 0 ? { runners: out } : {};
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);
}

/** Shape validation; returns a list of problems (empty = valid). */
export function validateGlobalCeiling(input: unknown): string[] {
  const errs: string[] = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return ['global ceiling must be an object'];
  const g = input as GlobalCeiling;
  if (g.runners !== undefined) {
    if (g.runners === null || typeof g.runners !== 'object' || Array.isArray(g.runners)) {
      errs.push('runners must be an object of string arrays');
    } else {
      for (const [name, tools] of Object.entries(g.runners)) {
        if (!isStringArray(tools)) errs.push(`runners.${name} must be an array of non-empty strings`);
      }
    }
  }
  if (g.httpBlockPrivate !== undefined && typeof g.httpBlockPrivate !== 'boolean') {
    errs.push('httpBlockPrivate must be a boolean');
  }
  if (g.secrets !== undefined) {
    if (g.secrets === null || typeof g.secrets !== 'object' || Array.isArray(g.secrets)) {
      errs.push('secrets must be an object');
    } else {
      if (g.secrets.pattern !== undefined) {
        if (typeof g.secrets.pattern !== 'string') errs.push('secrets.pattern must be a string');
        else {
          try {
            new RegExp(g.secrets.pattern);
          } catch {
            errs.push('secrets.pattern must be a valid regular expression');
          }
        }
      }
      if (g.secrets.deny !== undefined && !isStringArray(g.secrets.deny)) {
        errs.push('secrets.deny must be an array of non-empty strings');
      }
    }
  }
  if (g.manifest !== undefined) {
    if (g.manifest === null || typeof g.manifest !== 'object' || Array.isArray(g.manifest)) {
      errs.push('manifest must be an object');
    } else {
      for (const key of ['maxBytes', 'maxTasks'] as const) {
        const v = g.manifest[key];
        if (v !== undefined && (!Number.isInteger(v) || v <= 0)) errs.push(`manifest.${key} must be a positive integer`);
      }
    }
  }
  return errs;
}

/**
 * Effective manifest limits for one source: per key the tighter of the source
 * and global values (a source limit above the global one — bad write, legacy
 * row — must never loosen the global ceiling: fail closed).
 */
export function effectiveManifestLimits(
  global: ManifestLimits | undefined,
  source: ManifestLimits | undefined,
): ManifestLimits | undefined {
  if (!global && !source) return undefined;
  const out: ManifestLimits = {};
  const minOf = (a: number | undefined, b: number | undefined): number | undefined =>
    a === undefined ? b : b === undefined ? a : Math.min(a, b);
  // fail closed: a source limit above the global one (bad write / legacy row)
  // must not loosen the global ceiling — take the tighter value.
  const maxBytes = minOf(source?.maxBytes, global?.maxBytes);
  const maxTasks = minOf(source?.maxTasks, global?.maxTasks);
  if (maxBytes !== undefined) out.maxBytes = maxBytes;
  if (maxTasks !== undefined) out.maxTasks = maxTasks;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Source ceiling stored inside a source record's `data.ceiling` (shape-guarded). */
export function sourceCeilingOfData(data: unknown): SourceCeiling | undefined {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const c = (data as { ceiling?: unknown }).ceiling;
  if (c === null || typeof c !== 'object' || Array.isArray(c)) return undefined;
  return c as SourceCeiling;
}

/**
 * Shape validation for a source ceiling; returns a list of problems.
 * With `sourceType` given, `runners` keys must be runners of that source
 * type's matrix (requirements:197 §6: «раннеры из матрицы типа»).
 */
export function validateSourceCeiling(input: unknown, sourceType?: string): string[] {
  const errs: string[] = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return ['source ceiling must be an object'];
  const src = input as SourceCeiling;
  if (src.runners !== undefined) {
    if (src.runners === null || typeof src.runners !== 'object' || Array.isArray(src.runners)) {
      errs.push('runners must be an object of string arrays');
    } else {
      const allowedRunners = sourceType !== undefined ? runnersForSourceType(sourceType) : undefined;
      for (const [name, tools] of Object.entries(src.runners)) {
        if (!isStringArray(tools)) errs.push(`runners.${name} must be an array of non-empty strings`);
        else if (allowedRunners && !allowedRunners.includes(name)) {
          errs.push(`runners.${name} is not a runner of source type '${sourceType}' (expected ${allowedRunners.join('|')})`);
        }
      }
    }
  }
  if (src.manifest !== undefined) {
    if (src.manifest === null || typeof src.manifest !== 'object' || Array.isArray(src.manifest)) {
      errs.push('manifest must be an object');
    } else {
      for (const key of ['maxBytes', 'maxTasks'] as const) {
        const v = src.manifest[key];
        if (v !== undefined && (!Number.isInteger(v) || v <= 0)) errs.push(`manifest.${key} must be a positive integer`);
      }
    }
  }
  for (const key of ['maxParallelRuns', 'timeoutMsCeiling', 'pullIntervalMs', 'degradedAfter'] as const) {
    const v = src[key];
    if (v !== undefined && (!Number.isInteger(v) || v <= 0)) errs.push(`${key} must be a positive integer`);
  }
  if (src.secretsAllowlist !== undefined && !isStringArray(src.secretsAllowlist)) {
    errs.push('secretsAllowlist must be an array of non-empty strings');
  }
  return errs;
}

/** Is one tool-spec pattern covered by the ceiling patterns (empty ceiling = allow all)? */
function toolSpecCovered(spec: string, ceiling: string[] | undefined): boolean {
  if (!ceiling || ceiling.length === 0) return true;
  return ceiling.some((c) => {
    if (matchesPattern(spec, [c])) return true;
    // wildcard spec under a wildcard ceiling: its prefix must sit inside the ceiling prefix
    return c.endsWith('*') && spec.endsWith('*') && spec.slice(0, -1).startsWith(c.slice(0, -1));
  });
}

/** Name allowed by the global secrets ceiling: deny patterns always win, then pattern. */
function secretNameAllowed(name: string, ceiling: SecretsCeiling | undefined): boolean {
  if (ceiling?.deny && matchesPattern(name, ceiling.deny)) return false;
  if (ceiling?.pattern !== undefined && !new RegExp(ceiling.pattern).test(name)) return false;
  return true;
}

/**
 * Canonical JSON for drift comparison: object keys sorted, string arrays sorted.
 * Only safe because every ceiling array is an unordered pattern/name list — do
 * not reuse for order-sensitive data.
 */
export function stableCeilingJson(value: unknown): string {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const items = v.map(canon);
      return items.every((x) => typeof x === 'string')
        ? [...(items as string[])].sort()
        : items;
    }
    if (v !== null && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        out[k] = canon((v as Record<string, unknown>)[k]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(canon(value));
}

/**
 * Invariant `source ⊆ global`: violations list (empty = subset). Every source
 * runner pattern must be covered by the global ceiling for that runner; every
 * allowlisted secret name must satisfy the global secrets pattern.
 */
export function sourceCeilingViolations(source: SourceCeiling, global: GlobalCeiling): string[] {
  const violations: string[] = [];
  for (const [runner, patterns] of Object.entries(source.runners ?? {})) {
    const globalPatterns = global.runners?.[runner];
    for (const p of patterns) {
      if (!toolSpecCovered(p, globalPatterns)) {
        violations.push(`runners.${runner}: '${p}' is not covered by the global ceiling`);
      }
    }
  }
  for (const name of source.secretsAllowlist ?? []) {
    if (!secretNameAllowed(name, global.secrets)) {
      violations.push(`secretsAllowlist: '${name}' is outside the global secrets ceiling`);
    }
  }
  for (const key of ['maxBytes', 'maxTasks'] as const) {
    const src = source.manifest?.[key];
    const glob = global.manifest?.[key];
    if (src !== undefined && glob !== undefined && src > glob) {
      violations.push(`manifest.${key}: ${src} exceeds the global manifest.${key} ${glob}`);
    }
  }
  return violations;
}

/** Ids of sources broken by a proposed global ceiling edit (409 conflict list). */
export function globalChangeConflicts(
  next: GlobalCeiling,
  sources: Array<{ id: string; ceiling: SourceCeiling }>,
): string[] {
  return sources
    .filter((s) => sourceCeilingViolations(s.ceiling, next).length > 0)
    .map((s) => s.id)
    .sort();
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

/**
 * Literal private/loopback/link-local target check (no DNS — conservative SSRF
 * guard). Handles dotted/decimal IPv4 forms normalized by WHATWG URL, IPv6
 * loopback/unspecified/ULA/link-local, IPv4-mapped IPv6 (::ffff:127.0.0.1 and
 * ::ffff:7f00:1), `localhost` (with trailing dot) and 0.0.0.0/8.
 */
export function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return isPrivateIPv4(h);
  if (h === '::1' || h === '::' || /^0(:0)*:0?1$/.test(h)) return true;
  if (h.startsWith('::ffff:')) {
    const rest = h.slice(7);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(rest)) return isPrivateIPv4(rest);
    const m = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (m) {
      const hi = parseInt(m[1]!, 16);
      const lo = parseInt(m[2]!, 16);
      return isPrivateIPv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    return true; // unknown mapped form — fail closed
  }
  // ULA (fc00::/7) and link-local (fe80::/10)
  if (/^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h)) return true;
  return false;
}

type TaskTool =
  | { kind: 'plain'; value: string }
  | { kind: 'docker'; image: string; command?: string }
  | { kind: 'mcp'; server: string; tool: string };

/** The task-side tool identity of a runner config (mirrors the runners' own checks). */
function taskToolOf(runner: string, cfg: Record<string, unknown>): TaskTool | null {
  switch (runner) {
    case 'process': {
      const cmd = cfg.command;
      const first = Array.isArray(cmd) ? cmd[0] : typeof cmd === 'string' ? cmd.trim().split(/\s+/)[0] : undefined;
      return typeof first === 'string' && first.length > 0 ? { kind: 'plain', value: first } : null;
    }
    case 'ssh': {
      const cmd = cfg.command;
      const first = typeof cmd === 'string' ? cmd.trim().split(/\s+/)[0] : Array.isArray(cmd) ? cmd[0] : undefined;
      return typeof first === 'string' && first.length > 0 ? { kind: 'plain', value: first } : null;
    }
    case 'docker': {
      const image = cfg.image;
      if (typeof image !== 'string' || image.length === 0) return null;
      const cmd = cfg.command;
      const command = Array.isArray(cmd) && typeof cmd[0] === 'string' && cmd[0].length > 0 ? cmd[0] : undefined;
      return { kind: 'docker', image, ...(command !== undefined ? { command } : {}) };
    }
    case 'http': {
      const url = cfg.url;
      return typeof url === 'string' && url.length > 0 ? { kind: 'plain', value: url } : null;
    }
    case 'mcp': {
      const server = cfg.server as { transport?: string; url?: string; command?: string[] } | undefined;
      const tool = cfg.tool;
      if (!server || typeof tool !== 'string' || tool.length === 0) return null;
      const key = server.transport === 'http' ? server.url : server.command?.[0];
      if (typeof key !== 'string' || key.length === 0) return null;
      return { kind: 'mcp', server: key, tool };
    }
    default:
      return null;
  }
}

function checkAgainstRunnerCeiling(
  task: { name: string; runner: string; config: Record<string, unknown> },
  runner: string,
  patterns: string[] | undefined,
): string | null {
  if (!patterns || patterns.length === 0) return null;
  const cfg = task.config ?? {};
  // per-task allowedTools declaration must be a subset of the ceiling
  const declared = cfg.allowedTools;
  if (declared !== undefined) {
    if (!Array.isArray(declared) || declared.some((x) => typeof x !== 'string' || x.length === 0)) {
      return `config.allowedTools must be an array of non-empty strings`;
    }
    if (!isSubsetOf(declared as string[], patterns)) {
      return `config.allowedTools ${JSON.stringify(declared)} is not a subset of the ceiling ${JSON.stringify(patterns)}`;
    }
  }
  const tool = taskToolOf(runner, cfg);
  if (!tool) return null; // shape errors are the runner's validateConfig job
  if (tool.kind === 'plain') {
    if (!matchesPattern(tool.value, patterns)) {
      return `${runner} tool '${tool.value}' is not in the ceiling ${JSON.stringify(patterns)}`;
    }
    return null;
  }
  if (tool.kind === 'docker') {
    if (!dockerToolAllowed(tool.image, tool.command, patterns)) {
      return `docker image/command '${tool.image}${tool.command ? '@' + tool.command : ''}' is not in the ceiling ${JSON.stringify(patterns)}`;
    }
    return null;
  }
  if (!mcpToolAllowed(tool.server, tool.tool, patterns)) {
    return `mcp tool '${tool.server}:${tool.tool}' is not in the ceiling ${JSON.stringify(patterns)}`;
  }
  return null;
}

/**
 * Run-time ceiling check for one task: global ceiling always, the source
 * ceiling only when supplied (tasks with origin tasks.json/api carry none —
 * they are checked against global only, requirements:197 §16.4).
 * Returns a violation message (without the `ceiling: ` prefix) or null.
 */
export function ceilingViolation(
  task: { name: string; runner: string; config: Record<string, unknown>; timeoutMs?: number | null },
  global: GlobalCeiling,
  source?: SourceCeiling,
): string | null {
  const cfg = (task.config ?? {}) as Record<string, unknown>;
  if (task.runner === 'http' && global.httpBlockPrivate && typeof cfg.url === 'string') {
    try {
      const host = new URL(cfg.url).hostname;
      if (isPrivateHost(host)) return `http target '${host}' is a private/loopback host (httpBlockPrivate)`;
    } catch {
      // malformed url — runner validateConfig reports it
    }
  }
  const g = checkAgainstRunnerCeiling(task, task.runner, global.runners?.[task.runner]);
  if (g) return g;
  if (source) {
    const s = checkAgainstRunnerCeiling(task, task.runner, source.runners?.[task.runner]);
    if (s) return s;
    if (
      source.timeoutMsCeiling !== undefined &&
      task.timeoutMs !== null &&
      task.timeoutMs !== undefined &&
      (task.timeoutMs === -1 || task.timeoutMs > source.timeoutMsCeiling)
    ) {
      return `timeoutMs ${task.timeoutMs} exceeds the source ceiling ${source.timeoutMsCeiling}`;
    }
  }
  return null;
}

function parseGlobalCeiling(data: unknown): GlobalCeiling {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return {};
  return data as GlobalCeiling;
}

export interface PolicyInitResult {
  initialized: boolean;
  drift: boolean;
  global: GlobalCeiling;
}

/**
 * First-run policy init (requirements:197 §16.4): if no 'global' row exists it
 * is seeded from the tasks.json `runners` block (first run wins); later starts
 * never overwrite storage. A divergence between the file block and the stored
 * policy is a `policy-drift` — WARN logged, flag returned for API/UI.
 */
export async function ensurePolicyInitialized(
  storage: Pick<Storage, 'getPolicy' | 'putPolicy'>,
  fileRunners: Record<string, RunnerCeilings>,
  opts: { warn?: (message: string) => void } = {},
): Promise<PolicyInitResult> {
  const fromFile = globalCeilingFromRunners(fileRunners);
  const row = await storage.getPolicy(GLOBAL_POLICY_ID);
  if (!row) {
    await storage.putPolicy({ id: GLOBAL_POLICY_ID, data: fromFile });
    return { initialized: true, drift: false, global: fromFile };
  }
  const stored = parseGlobalCeiling(row.data);
  const drift = stableCeilingJson(stored) !== stableCeilingJson(fromFile);
  if (drift) {
    opts.warn?.(
      `policy-drift: tasks.json runners block differs from the stored global policy (storage wins, file ignored): file=${JSON.stringify(fromFile)} storage=${JSON.stringify(stored)}`,
    );
  }
  return { initialized: false, drift, global: stored };
}

/** Read the global ceiling + drift flag for API/UI (null policy = not initialized). */
export async function readPolicyStatus(
  storage: Pick<Storage, 'getPolicy'>,
  fileRunners: Record<string, RunnerCeilings>,
): Promise<{ global: GlobalCeiling | null; drift: boolean }> {
  const row = await storage.getPolicy(GLOBAL_POLICY_ID);
  if (!row) return { global: null, drift: false };
  const stored = parseGlobalCeiling(row.data);
  const fromFile = globalCeilingFromRunners(fileRunners);
  return { global: stored, drift: stableCeilingJson(stored) !== stableCeilingJson(fromFile) };
}

/** True when the tasks.json runners block disagrees with the stored policy. */
export async function policyDrift(
  storage: Pick<Storage, 'getPolicy'>,
  fileRunners: Record<string, RunnerCeilings>,
): Promise<boolean> {
  return (await readPolicyStatus(storage, fileRunners)).drift;
}
