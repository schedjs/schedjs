/**
 * Parity gate normalizer (task:5625).
 *
 * React and Vue bindings of one item drive the same `@ui-sdk` agent scenario,
 * but their raw `agent.snapshot()` entries carry binding-specific noise
 * (`ref` counters, dev-only `source` paths, key order). This module reduces an
 * entry to the canonical schema `{ role, label, value, state }` and provides a
 * deterministic stringify + a path-naming diff, so "React snapshot vs Vue
 * snapshot" becomes a plain deep-equal with diff 0.
 */

export const CANONICAL_STATE_EXCLUDED = ['ref', 'component', 'label', 'value', 'source'] as const;
const EXCLUDED = new Set<string>(CANONICAL_STATE_EXCLUDED);

export type AgentEntry = {
  ref?: string;
  component: string;
  label?: string;
  value?: unknown;
  source?: string;
  [key: string]: unknown;
};

export type CanonicalNode = {
  role: string;
  label: string;
  value: unknown;
  state: Record<string, unknown>;
};

export type CanonicalSnapshot = {
  item: string;
  nodes: CanonicalNode[];
};

export type CanonicalScenario = {
  item: string;
  steps: Array<{ name: string; snapshot: CanonicalSnapshot }>;
};

/** Normalize any JSON-ish value: plain objects get sorted keys, `undefined` fields drop, arrays keep order. */
function normalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => normalizeValue(entry));
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const next = source[key];
      if (next === undefined) continue;
      out[key] = normalizeValue(next);
    }
    return out;
  }
  return value;
}

/** Canonize a single agent snapshot entry. */
export function canonizeNode(entry: AgentEntry): CanonicalNode {
  const state: Record<string, unknown> = {};
  for (const key of Object.keys(entry).sort()) {
    if (EXCLUDED.has(key)) continue;
    const value = entry[key];
    if (value === undefined || typeof value === 'function') continue;
    state[key] = normalizeValue(value);
  }
  if (Array.isArray(state.actions)) {
    state.actions = [...(state.actions as string[])].sort();
  }
  const role = typeof entry.component === 'string' ? entry.component : String(entry.component ?? '');
  return {
    role,
    label: typeof entry.label === 'string' ? entry.label : entry.label === undefined || entry.label === null ? '' : String(entry.label),
    value: entry.value === undefined ? null : normalizeValue(entry.value),
    state,
  };
}

/** Canonize a whole snapshot; the root is the item name (never the binding name). */
export function canonizeSnapshot(item: string, entries: AgentEntry[]): CanonicalSnapshot {
  return { item, nodes: entries.map((entry) => canonizeNode(entry)) };
}

/** Deterministic JSON: sorted object keys at every depth, no whitespace. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => sortDeep(entry));
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const next = source[key];
      if (next === undefined) continue;
      out[key] = sortDeep(next);
    }
    return out;
  }
  return value;
}

/**
 * Compare two canonical scenarios and return `[]` for diff 0, or one path line
 * per difference (`steps[i].snapshot.nodes[j].label: react "A" vs vue "B"`).
 */
export function parityDiff(left: CanonicalScenario, right: CanonicalScenario): string[] {
  const diffs: string[] = [];
  const walk = (path: string, a: unknown, b: unknown): void => {
    if (Object.is(a, b)) return;
    if (Array.isArray(a) && Array.isArray(b)) {
      const max = Math.max(a.length, b.length);
      for (let i = 0; i < max; i += 1) {
        if (i >= a.length || i >= b.length) {
          diffs.push(`${path}[${i}]: react ${short(a[i])} vs vue ${short(b[i])}`);
        } else {
          walk(`${path}[${i}]`, a[i], b[i]);
        }
      }
      return;
    }
    const aObj = a && typeof a === 'object' && !Array.isArray(a);
    const bObj = b && typeof b === 'object' && !Array.isArray(b);
    if (aObj && bObj) {
      const keys = [...new Set([...Object.keys(a as object), ...Object.keys(b as object)])].sort();
      for (const key of keys) {
        walk(`${path ? `${path}.` : ''}${key}`, (a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]);
      }
      return;
    }
    diffs.push(`${path}: react ${short(a)} vs vue ${short(b)}`);
  };
  walk('', left, right);
  return diffs;
}

function short(value: unknown): string {
  const text = stableStringify(value === undefined ? null : value);
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}
