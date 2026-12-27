import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAppConfig, scrubTokenFromUrl } from '../src/config.js';

describe('admin app entry (main.tsx) — no legacy localStorage token', () => {
  it('main.tsx never reads localStorage sched-token — stale key must not bypass the sign-in form', () => {
    const src = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/localStorage\s*\./);
    expect(src).not.toContain('TOKEN_STORAGE_KEY');
  });
});

describe('admin app config (?api/?token/?refresh/?base)', () => {
  it('defaults to /api, no token, 5000ms refresh, root appBase', () => {
    expect(parseAppConfig('')).toEqual({ apiBase: '/api', token: '', refreshMs: 5000, appBase: '/' });
  });

  it('reads api, token and refresh overrides (refresh=0 is valid)', () => {
    expect(parseAppConfig('?api=/sched/api&token=abc&refresh=0')).toEqual({
      apiBase: '/sched/api',
      token: 'abc',
      refreshMs: 0,
      appBase: '/sched',
    });
    expect(parseAppConfig('?refresh=2500').refreshMs).toBe(2500);
    expect(parseAppConfig('?refresh=nope').refreshMs).toBe(5000);
    expect(parseAppConfig('?refresh=-1').refreshMs).toBe(5000);
    expect(parseAppConfig('?refresh=Infinity').refreshMs).toBe(5000);
  });

  it('derives appBase from ?api= and accepts same-origin ?base= only', () => {
    expect(parseAppConfig('?api=/api').appBase).toBe('/');
    expect(parseAppConfig('?api=/sched/api').appBase).toBe('/sched');
    expect(parseAppConfig('?base=/embedded/').appBase).toBe('/embedded');
    expect(parseAppConfig('?base=https://evil.example').appBase).toBe('/');
    expect(parseAppConfig('?base=//evil.example').appBase).toBe('/');
  });

  it('keeps api same-origin path only (?api=https://evil must not take the token cross-origin)', () => {
    expect(parseAppConfig('?api=https://evil.example').apiBase).toBe('/api');
    expect(parseAppConfig('?api=//evil.example').apiBase).toBe('/api');
    expect(parseAppConfig('?api=/sched/api').apiBase).toBe('/sched/api');
  });

  it('scrubTokenFromUrl removes ?token= (keeps other params) so it never stays in history', () => {
    const url = scrubTokenFromUrl('http://host/sched/?api=/sched/api&token=secret-xyz&refresh=0');
    expect(url).not.toContain('token');
    expect(url).not.toContain('secret-xyz');
    expect(url).toContain('api=%2Fsched%2Fapi');
    expect(url).toContain('refresh=0');
  });

  it('scrubTokenFromUrl leaves a clean url untouched', () => {
    expect(scrubTokenFromUrl('http://host/sched/?api=/api')).toBe('http://host/sched/?api=/api');
  });
});
