/** Runtime config from query overrides: ?api=, ?token=, ?refresh=, ?base=. */
import { appBaseFromApi, normalizeAppBase } from './router.js';

export interface AppConfig {
  apiBase: string;
  token: string;
  refreshMs: number;
  /** SPA mount path for History API routes: '/' standalone, '/sched' embedded. */
  appBase: string;
}

export function parseAppConfig(search: string): AppConfig {
  const params = new URLSearchParams(search);
  const rawRefresh = params.get('refresh');
  let refreshMs = 5000;
  if (rawRefresh !== null) {
    const n = Number(rawRefresh);
    if (Number.isFinite(n) && n >= 0) refreshMs = Math.min(n, 2_147_483_647);
  }
  const rawApi = params.get('api') ?? '';
  // Same-origin path only: a cross-origin ?api= would send the Bearer token away.
  const apiBase = /^\/(?!\/)/.test(rawApi) ? rawApi : '/api';
  const rawBase = params.get('base') ?? '';
  const appBase = /^\/(?!\/)/.test(rawBase) ? normalizeAppBase(rawBase) : appBaseFromApi(apiBase);
  return {
    apiBase,
    token: params.get('token') || '',
    refreshMs,
    appBase,
  };
}

/**
 * Remove ?token= from a URL before it lands in browser history. Returns the
 * input unchanged when there is no token (no needless re-encoding).
 */
export function scrubTokenFromUrl(href: string): string {
  const url = new URL(href);
  if (!url.searchParams.has('token')) return href;
  url.searchParams.delete('token');
  return url.toString();
}
