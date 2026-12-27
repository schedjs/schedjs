/**
 * Scope seam — the tenant-portability primitive, NOT multi-tenancy
 * (requirements:197 §11, decision:106).
 *
 * Every scoped storage resource carries a `scope` column (`DEFAULT 'default'`,
 * never part of a PK/unique key). All writes go through one resolver; in OSS
 * the resolver is the constant `'default'` (one instance = one tenant). The
 * commercial control-plane (ПОРА! SaaS / enterprise) swaps the resolver for a
 * real tenant resolution — the OSS surface has no tenant API/UI/quotas.
 */
export const DEFAULT_SCOPE = 'default';

/** Resolves the scope for a scoped storage operation. */
export interface ScopeResolver {
  resolve(): string;
}

/** OSS resolver — always `'default'`. Commercial builds inject their own. */
export function createScopeResolver(): ScopeResolver {
  return { resolve: () => DEFAULT_SCOPE };
}

/** The OSS resolver instance (stateless constant). */
export const defaultScopeResolver: ScopeResolver = createScopeResolver();

/** Resolve a scope through a resolver; defaults to the OSS one (`'default'`). */
export function resolveScope(resolver: ScopeResolver = defaultScopeResolver): string {
  return resolver.resolve();
}
