import { useCallback, useEffect, useState } from 'react';

/** History API routes (decision:125) — real views, no hash anchors. */
export type RouteId =
  | 'overview'
  | 'runs'
  | 'schedules'
  | 'tasks'
  | 'sources'
  | 'webhooks'
  | 'outbound/subscriptions'
  | 'outbound/deliveries'
  | 'outbound/events'
  | 'tokens'
  | 'access/users'
  | 'access/keys'
  | 'access/audit';

export const ROUTES: RouteId[] = [
  'overview',
  'runs',
  'schedules',
  'tasks',
  'sources',
  'webhooks',
  'outbound/subscriptions',
  'outbound/deliveries',
  'outbound/events',
  'tokens',
  'access/users',
  'access/keys',
  'access/audit',
];

export interface NavItem {
  id: RouteId;
  label: string;
}

export const NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  { label: 'Monitor', items: [{ id: 'overview', label: 'Overview' }, { id: 'runs', label: 'Runs' }] },
  { label: 'Configure', items: [{ id: 'schedules', label: 'Schedules' }, { id: 'tasks', label: 'Tasks' }, { id: 'sources', label: 'Sources' }] },
  { label: 'Access', items: [{ id: 'webhooks', label: 'Webhooks' }, { id: 'tokens', label: 'Tokens' }] },
  { label: 'Admin', items: [{ id: 'access/users', label: 'Users' }, { id: 'access/keys', label: 'Keys' }, { id: 'access/audit', label: 'Audit' }] },
];

const EXTRA_LABELS: Partial<Record<RouteId, string>> = {
  'outbound/subscriptions': 'Outbound subscriptions',
  'outbound/deliveries': 'Outbound deliveries',
  'outbound/events': 'Outbound events',
};

export function routeLabel(route: RouteId): string {
  for (const g of NAV_GROUPS) for (const item of g.items) if (item.id === route) return item.label;
  return EXTRA_LABELS[route] ?? 'Overview';
}

/** Routes the admin API serves to the admin role only (server role matrix). */
export function isAdminOnlyRoute(route: RouteId): boolean {
  return route.startsWith('access/') || route === 'tokens';
}

/** Normalize a same-origin base path: '/sched/' -> '/sched', '' -> '/'. */
export function normalizeAppBase(raw: string): string {
  const noSlash = raw.trim().replace(/\/+$/, '');
  if (noSlash === '' || noSlash === '/') return '/';
  return noSlash.startsWith('/') ? noSlash : '/' + noSlash;
}

/** Derive the SPA base from ?api=: '/sched/api' -> '/sched', '/api' -> '/'. */
export function appBaseFromApi(apiBase: string): string {
  const clean = normalizeAppBase(apiBase);
  if (clean.endsWith('/api')) return normalizeAppBase(clean.slice(0, -'/api'.length));
  return '/';
}

function stripBase(pathname: string, appBase: string): string {
  const base = normalizeAppBase(appBase);
  let p = pathname || '/';
  if (base !== '/') {
    if (p === base) p = '';
    else if (p.startsWith(base + '/')) p = p.slice(base.length);
  }
  return p.replace(/^\/+|\/+$/g, '');
}

/** Route + optional entity id from the path: /schedules/s1 -> { route: 'schedules', id: 's1' }. */
export interface RouteLocation {
  route: RouteId;
  id: string | null;
}

export function parseLocation(pathname: string, appBase = '/'): RouteLocation {
  const rest = stripBase(pathname, appBase);
  if (rest === '' || rest === 'runs') return { route: 'runs', id: null };
  if (rest === 'overview') return { route: 'overview', id: null };
  if ((ROUTES as string[]).includes(rest)) return { route: rest as RouteId, id: null };
  // /<route>/<id> — entity detail page (or 'new' for the create form)
  for (const r of ROUTES) {
    if (rest.startsWith(r + '/')) {
      const id = rest.slice(r.length + 1);
      return { route: r, id: id === '' ? null : decodeURIComponent(id) };
    }
  }
  return { route: 'runs', id: null };
}

export function parseRoute(pathname: string, appBase = '/'): RouteId {
  return parseLocation(pathname, appBase).route;
}

/** Path for a route, or 'route/id' for an entity detail page. */
export function routePath(appBase: string, route: string): string {
  const base = normalizeAppBase(appBase);
  return (base === '/' ? '' : base) + '/' + route;
}

/** 'schedules/s1' target helper: encodes the id, keeps the route segment. */
export function entityPath(route: RouteId, id: string): string {
  return route + '/' + encodeURIComponent(id);
}

const LEGACY_HASHES: Record<string, RouteId> = {
  '#runs': 'runs',
  '#schedules': 'schedules',
  '#tasks': 'tasks',
  '#sources': 'sources',
};

/** Current location from the History API; navigate() uses pushState/replaceState. */
export function useRouter(
  appBase: string,
): [RouteLocation, (target: string, opts?: { replace?: boolean }) => void] {
  const [location, setLocation] = useState<RouteLocation>(() => parseLocation(window.location.pathname, appBase));

  const navigate = useCallback(
    (target: string, opts: { replace?: boolean } = {}) => {
      const path = routePath(appBase, target);
      if (window.location.pathname !== path) {
        if (opts.replace) window.history.replaceState(null, '', path);
        else window.history.pushState(null, '', path);
      }
      setLocation(parseLocation(path, appBase));
    },
    [appBase],
  );

  useEffect(() => {
    // legacy #runs links from the anchor-era shell -> /runs (replace, no history entry)
    const legacy = LEGACY_HASHES[window.location.hash];
    if (legacy) {
      window.history.replaceState(null, '', routePath(appBase, legacy));
      setLocation({ route: legacy, id: null });
    } else {
      setLocation(parseLocation(window.location.pathname, appBase));
    }
    const onPop = () => setLocation(parseLocation(window.location.pathname, appBase));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [appBase]);

  return [location, navigate];
}
