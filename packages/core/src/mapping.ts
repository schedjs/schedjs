/**
 * Declarative webhook mapping + filter grammar (K18, task:5559).
 *
 * Template: any JSON value. Strings starting with `$` are reserved: `$.a.b`
 * is a path expression resolved against `event.body` only; any other `$`-prefixed
 * string is a template syntax error (K18). Every other string is a literal.
 * Missing paths resolve to `undefined` (omitted from objects, `null` in arrays).
 * `null`/`undefined` template passes the body through unchanged.
 *
 * Filter: an AND-list of conditions `{ path, op, value? }`. Paths address
 * `$.headers.<name>` (header names matched case-insensitively) or
 * `$.body.<a.b>` (JSON body). Operators: `equals`, `in`, `exists`, `prefix`.
 * A missing path evaluates to `false`.
 */

import type { WebhookFilter, WebhookTemplate } from './types.js';

export interface MappingEvent {
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

export class MappingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MappingValidationError';
  }
}

type PathSegment = string;

const SEGMENT_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function parsePath(path: string, where: string): string[] {
  if (typeof path !== 'string' || !path.startsWith('$.')) {
    throw new MappingValidationError(`${where}: path must start with "$."`);
  }
  const segments: PathSegment[] = [];
  let rest = path.slice(2);
  if (rest.length === 0) throw new MappingValidationError(`${where}: path is empty`);
  while (true) {
    const dot = rest.indexOf('.');
    const seg = dot === -1 ? rest : rest.slice(0, dot);
    if (!SEGMENT_RE.test(seg)) {
      throw new MappingValidationError(`${where}: invalid path segment "${seg}" in "${path}"`);
    }
    segments.push(seg);
    if (dot === -1) break;
    rest = rest.slice(dot + 1);
    if (rest.length === 0) throw new MappingValidationError(`${where}: empty path segment in "${path}"`);
  }
  return segments;
}

function validateTemplateNode(node: unknown, where: string): void {
  if (typeof node === 'string') {
    if (node.startsWith('$')) parsePath(node, where);
    return;
  }
  if (node === null || typeof node === 'number' || typeof node === 'boolean') return;
  if (Array.isArray(node)) {
    node.forEach((item, i) => validateTemplateNode(item, `${where}[${i}]`));
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      validateTemplateNode(v, `${where}.${k}`);
    }
    return;
  }
  throw new MappingValidationError(`${where}: unsupported template value type (${typeof node})`);
}

export function validateTemplate(template: WebhookTemplate | null | undefined): void {
  if (template === null || template === undefined) return;
  validateTemplateNode(template, 'template');
}

function resolveSegments(root: unknown, segments: string[]): unknown {
  let cur: unknown = root;
  for (const seg of segments) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function resolveTemplateNode(node: unknown, body: unknown, pathPrefix: string): unknown {
  if (typeof node === 'string') {
    if (node.startsWith('$')) {
      return resolveSegments(body, parsePath(node, pathPrefix));
    }
    return node;
  }
  if (node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map((item, i) => {
      const v = resolveTemplateNode(item, body, `${pathPrefix}[${i}]`);
      return v === undefined ? null : v;
    });
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    const resolved = resolveTemplateNode(v, body, `${pathPrefix}.${k}`);
    if (resolved !== undefined) {
      // defineProperty, not `out[k] = `: a template key `__proto__` (JSON.parse
      // keeps it as an own key) must not mutate the output's prototype.
      Object.defineProperty(out, k, { value: resolved, enumerable: true, writable: true, configurable: true });
    }
  }
  return out;
}

export function applyTemplate(template: WebhookTemplate | null | undefined, event: MappingEvent): unknown {
  if (template === null || template === undefined) return event.body;
  validateTemplate(template);
  return resolveTemplateNode(template, event.body, 'template');
}

const FILTER_OPS = ['equals', 'in', 'exists', 'prefix'] as const;
type FilterOp = (typeof FILTER_OPS)[number];
const CONDITION_KEYS = new Set(['path', 'op', 'value']);

interface FilterCondition {
  path: string;
  op: FilterOp;
  value?: unknown;
}

function parseFilterCondition(cond: unknown, index: number): FilterCondition {
  const where = `filter[${index}]`;
  if (cond === null || typeof cond !== 'object' || Array.isArray(cond)) {
    throw new MappingValidationError(`${where}: condition must be an object`);
  }
  const obj = cond as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!CONDITION_KEYS.has(key)) throw new MappingValidationError(`${where}: unknown field "${key}"`);
  }
  if (typeof obj.path !== 'string') throw new MappingValidationError(`${where}: path is required`);
  const segments = parsePath(obj.path, where);
  if (segments[0] !== 'headers' && segments[0] !== 'body') {
    throw new MappingValidationError(`${where}: path must start with "$.headers." or "$.body."`);
  }
  if (segments[0] === 'headers' && segments.length !== 2) {
    throw new MappingValidationError(`${where}: header path must be "$.headers.<name>"`);
  }
  if (segments[0] === 'body' && segments.length < 2) {
    throw new MappingValidationError(`${where}: body path must address a field`);
  }
  if (typeof obj.op !== 'string' || !(FILTER_OPS as readonly string[]).includes(obj.op)) {
    throw new MappingValidationError(`${where}: op must be one of ${FILTER_OPS.join('|')}`);
  }
  const op = obj.op as FilterOp;
  if (op === 'exists') {
    if ('value' in obj) throw new MappingValidationError(`${where}: op "exists" takes no value`);
    return { path: obj.path, op };
  }
  if (!('value' in obj) || obj.value === undefined) {
    throw new MappingValidationError(`${where}: op "${op}" requires a value`);
  }
  if (op === 'in' && !Array.isArray(obj.value)) {
    throw new MappingValidationError(`${where}: op "in" requires an array value`);
  }
  if (op === 'prefix' && typeof obj.value !== 'string') {
    throw new MappingValidationError(`${where}: op "prefix" requires a string value`);
  }
  return { path: obj.path, op, value: obj.value };
}

function parseFilter(filter: unknown): FilterCondition[] {
  if (filter === null || filter === undefined) return [];
  if (!Array.isArray(filter)) throw new MappingValidationError('filter: must be an array of conditions');
  return filter.map((c, i) => parseFilterCondition(c, i));
}

export function validateFilter(filter: WebhookFilter | null | undefined): void {
  parseFilter(filter);
}

function resolveHeader(headers: MappingEvent['headers'], name: string): unknown {
  if (headers === null || headers === undefined || typeof headers !== 'object') return undefined;
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== want) continue;
    if (Array.isArray(v)) return v.length === 1 ? v[0] : v;
    return v;
  }
  return undefined;
}

function resolveEventPath(path: string, event: MappingEvent): unknown {
  const segments = parsePath(path, 'filter');
  if (segments[0] === 'headers' && segments[1] !== undefined) return resolveHeader(event.headers, segments[1]);
  if (segments[0] === 'body' && segments.length > 1) return resolveSegments(event.body, segments.slice(1));
  return undefined;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  return ak.length === bk.length && ak.every((k) => Object.prototype.hasOwnProperty.call(bo, k) && deepEqual(ao[k], bo[k]));
}

function matchCondition(cond: FilterCondition, event: MappingEvent): boolean {
  const actual = resolveEventPath(cond.path, event);
  if (cond.op === 'exists') return actual !== undefined;
  if (actual === undefined) return false;
  switch (cond.op) {
    case 'equals':
      return deepEqual(actual, cond.value);
    case 'in':
      return (cond.value as unknown[]).some((v) => deepEqual(actual, v));
    case 'prefix':
      return typeof actual === 'string' && actual.startsWith(cond.value as string);
  }
}

export function matchesFilter(filter: WebhookFilter | null | undefined, event: MappingEvent): boolean {
  const conditions = parseFilter(filter);
  return conditions.every((c) => matchCondition(c, event));
}
