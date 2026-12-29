/**
 * Table-naming seam for embedded hosts (task:6035).
 *
 * sched's SQL tables carry generic names (`secrets`, `sources`, `sessions`,
 * `schedules`, …). When an embedding host shares its database with sched, its
 * own tables can collide (a host's `secrets` vs sched's `secrets` in Postgres).
 * `tablePrefix` (SQLite/Postgres/MySQL) and `schema` (Postgres) resolve the
 * collision: with either set, every sched table and index name in executed SQL
 * is rewritten; with neither set the rewriter is the identity so existing
 * databases keep working bit-identically.
 */

export interface TableNamingOptions {
  /** Prefix prepended to every sched table/index name, e.g. `sched_`. */
  tablePrefix?: string | undefined;
  /** Postgres schema for sched's tables (created on migrate). */
  schema?: string | undefined;
}

/** sched's SQL tables (schema-qualified when a schema option is set). */
const SCHED_TABLE_NAMES = [
  'sched_schema_version',
  'outbound_subscriptions',
  'outbound_events',
  'outbound_deliveries',
  'source_task_drift',
  'scheduled_tasks',
  'source_tokens',
  'trigger_tokens',
  'source_audit',
  'deliveries',
  'sessions',
  'webhooks',
  'api_keys',
  'sources',
  'secrets',
  'policy',
  'users',
  'schedules',
  'task_runs',
] as const;

/** sched's index/constraint names (prefixed, never schema-qualified). */
const SCHED_OTHER_NAMES = [
  'idx_outbound_subs_dedup',
  'idx_outbound_events_type_at',
  'idx_outbound_events_at',
  'idx_outbound_events_fanout',
  'idx_outbound_del_sub_at',
  'idx_outbound_del_claim',
  'idx_outbound_del_lease',
  'idx_outbound_del_event',
  'idx_outbound_del_event_sub',
  'idx_deliveries_webhook_received',
  'idx_source_audit_source_at',
  'idx_source_task_drift_scope',
  'idx_deliveries_schedule',
  'idx_webhooks_task_name',
  'idx_source_tokens_source',
  'idx_api_keys_subject',
  'idx_api_keys_task_name',
  'idx_source_audit_scope',
  'idx_source_tokens_scope',
  'idx_source_audit_at',
  'idx_schedules_task',
  'idx_sessions_user',
  'idx_runs_started',
  'idx_runs_schedule',
  'idx_sessions_scope',
  'idx_users_scope',
  'idx_sources_scope',
  'idx_policy_scope',
  'idx_secrets_scope',
  'uq_deliveries_webhook_delivery',
  'uq_webhooks_dedup_key',
  'idx_runs_task',
  'idx_due',
] as const;

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TABLES = new Set<string>(SCHED_TABLE_NAMES);
const NAMES_RE = new RegExp(String.raw`\b(${[...new Set([...SCHED_TABLE_NAMES, ...SCHED_OTHER_NAMES])]
  .sort((a, b) => b.length - a.length)
  .join('|')})\b`, 'g');

export function createTableNameRewriter(options: TableNamingOptions): (sql: string) => string {
  const prefix = options.tablePrefix ?? '';
  const schema = options.schema;
  if (!prefix && !schema) return (sql) => sql;
  if (prefix && !IDENT.test(prefix)) {
    throw new Error(`sched: invalid tablePrefix "${prefix}" (expected [A-Za-z_][A-Za-z0-9_]*)`);
  }
  if (schema && !IDENT.test(schema)) {
    throw new Error(`sched: invalid schema "${schema}" (expected [A-Za-z_][A-Za-z0-9_]*)`);
  }
  const rename = (name: string) => {
    if (!TABLES.has(name)) return `${prefix}${name}`;
    return schema ? `"${schema}"."${prefix}${name}"` : `${prefix}${name}`;
  };
  return (sql) => sql.replace(NAMES_RE, (_m, name: string) => rename(name));
}
