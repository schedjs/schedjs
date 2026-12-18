import { describe, it, expect } from 'vitest';
import {
  applyTemplate,
  matchesFilter,
  validateTemplate,
  validateFilter,
  MappingValidationError,
} from '../src/mapping.js';

describe('mapping — applyTemplate (task:5559)', () => {
  const event = {
    headers: { 'X-GitHub-Event': 'push' },
    body: { repository: { name: 'sched', owner: { login: 'victor' } }, ref: 'refs/heads/master', n: 3 },
  };

  it('resolves $.a.b paths from body and keeps literals', () => {
    const out = applyTemplate(
      {
        repo: '$.repository.name',
        owner: '$.repository.owner.login',
        ref: '$.ref',
        event: 'push',
        count: 7,
        flag: true,
        nothing: null,
        nested: { clone: '$.repository.name' },
        list: ['$.ref', 'literal'],
      },
      event,
    );
    expect(out).toEqual({
      repo: 'sched',
      owner: 'victor',
      ref: 'refs/heads/master',
      event: 'push',
      count: 7,
      flag: true,
      nothing: null,
      nested: { clone: 'sched' },
      list: ['refs/heads/master', 'literal'],
    });
  });

  it('missing path → undefined (dropped from objects, null in arrays)', () => {
    const out = applyTemplate({ gone: '$.a.b.c', keep: '$.ref', arr: ['$.missing', '$.ref'] }, event) as Record<string, unknown>;
    expect(out.keep).toBe('refs/heads/master');
    expect('gone' in out).toBe(false);
    expect(out.arr).toEqual([null, 'refs/heads/master']);
  });

  it('null/undefined template passes the body through', () => {
    expect(applyTemplate(null, event)).toEqual(event.body);
    expect(applyTemplate(undefined, event)).toEqual(event.body);
  });

  it('does not resolve paths through headers (template paths are body-only)', () => {
    const out = applyTemplate({ h: '$.headers.X-GitHub-Event' }, event) as Record<string, unknown>;
    expect('h' in out).toBe(false);
  });

  it('rejects malformed template at declaration', () => {
    expect(() => validateTemplate({ a: '$.x..y' })).toThrow(MappingValidationError);
    expect(() => validateTemplate({ a: '$x' })).toThrow(MappingValidationError);
    expect(() => validateTemplate({ a: '$.1bad' })).toThrow(/1bad|a/);
    expect(() => validateTemplate(['$.ok', 'fine'])).not.toThrow();
    expect(() => validateTemplate(null)).not.toThrow();
    expect(() => validateTemplate({})).not.toThrow();
  });

  it('applyTemplate throws on invalid template', () => {
    expect(() => applyTemplate({ a: '$.x..y' }, event)).toThrow(MappingValidationError);
  });

  it('template key __proto__ becomes an own property without polluting the prototype', () => {
    const template = JSON.parse('{"__proto__":{"isAdmin":true},"ok":"$.ref"}') as Record<string, unknown>;
    const out = applyTemplate(template, event) as Record<string, unknown>;
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
  });
});

describe('mapping — filter (task:5559)', () => {
  const event = {
    headers: { 'X-GitHub-Event': 'push', 'X-Sched-Token': 'abc-123' },
    body: { action: 'opened', repository: { name: 'sched' }, labels: ['bug'], count: 5 },
  };

  it('null/empty filter matches', () => {
    expect(matchesFilter(null, event)).toBe(true);
    expect(matchesFilter(undefined, event)).toBe(true);
    expect(matchesFilter([], event)).toBe(true);
  });

  it('equals on body and case-insensitive header, AND semantics', () => {
    const filter = [
      { path: '$.headers.x-github-event', op: 'equals', value: 'push' },
      { path: '$.body.action', op: 'equals', value: 'opened' },
      { path: '$.body.repository.name', op: 'equals', value: 'sched' },
    ];
    expect(matchesFilter(filter, event)).toBe(true);
    expect(matchesFilter([...filter, { path: '$.body.action', op: 'equals', value: 'closed' }], event)).toBe(false);
  });

  it('in operator', () => {
    expect(matchesFilter([{ path: '$.body.action', op: 'in', value: ['opened', 'reopened'] }], event)).toBe(true);
    expect(matchesFilter([{ path: '$.body.action', op: 'in', value: ['closed'] }], event)).toBe(false);
  });

  it('exists operator', () => {
    expect(matchesFilter([{ path: '$.body.labels', op: 'exists' }], event)).toBe(true);
    expect(matchesFilter([{ path: '$.body.missing.deep', op: 'exists' }], event)).toBe(false);
    expect(matchesFilter([{ path: '$.headers.x-sched-token', op: 'exists' }], event)).toBe(true);
  });

  it('prefix operator', () => {
    expect(matchesFilter([{ path: '$.headers.x-sched-token', op: 'prefix', value: 'abc-' }], event)).toBe(true);
    expect(matchesFilter([{ path: '$.headers.x-sched-token', op: 'prefix', value: 'zzz' }], event)).toBe(false);
    expect(matchesFilter([{ path: '$.body.count', op: 'prefix', value: '5' }], event)).toBe(false);
  });

  it('missing path → false without error', () => {
    expect(matchesFilter([{ path: '$.body.nope', op: 'equals', value: 'x' }], event)).toBe(false);
    expect(matchesFilter([{ path: '$.body.nope', op: 'prefix', value: 'x' }], event)).toBe(false);
    expect(matchesFilter([{ path: '$.body.nope', op: 'in', value: ['x'] }], event)).toBe(false);
    expect(matchesFilter([{ path: '$.headers.nope', op: 'exists' }], event)).toBe(false);
  });

  it('rejects invalid filter grammar', () => {
    expect(() => validateFilter('nope')).toThrow(MappingValidationError);
    expect(() => validateFilter([{ path: '$.body.a', op: 'bogus', value: 1 }])).toThrow(/op|bogus/);
    expect(() => validateFilter([{ path: '$.body.a', op: 'equals' }])).toThrow(/value/);
    expect(() => validateFilter([{ path: '$.body.a', op: 'in', value: 'not-array' }])).toThrow(/array/);
    expect(() => validateFilter([{ path: '$.body.a', op: 'prefix', value: 1 }])).toThrow(/string/);
    expect(() => validateFilter([{ path: '$.nope.a', op: 'exists' }])).toThrow(MappingValidationError);
    expect(() => validateFilter([{ op: 'exists' }])).toThrow(MappingValidationError);
    expect(() => validateFilter([{ path: '$.body.a', op: 'exists', extra: 1 }])).toThrow(MappingValidationError);
    expect(() => validateFilter(null)).not.toThrow();
    expect(() => validateFilter(undefined)).not.toThrow();
  });
});
