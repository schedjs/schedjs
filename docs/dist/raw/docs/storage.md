# Storage

> The pluggable storage contract — SQLite, MySQL/MariaDB, Postgres, Mongo, or build-your-own

sched talks to persistence through a single `Storage` contract. SQLite is the default
(embedded, zero-config, shipped inside `@schedjs/core`); MySQL/MariaDB, Postgres and Mongo
are separate adapter packages you install when history must live elsewhere (shared prod
DB, multi-replica).

<table>
<thead>
  <tr>
    <th>
      Backend
    </th>
    
    <th>
      Package
    </th>
    
    <th>
      Driver
    </th>
    
    <th>
      Page
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      SQLite (default)
    </td>
    
    <td>
      <code>
        @schedjs/core
      </code>
    </td>
    
    <td>
      built-in (<code>
        node:sqlite
      </code>
      
      )
    </td>
    
    <td>
      <a href="/docs/storage/adapters/sqlite">
        sqlite
      </a>
    </td>
  </tr>
  
  <tr>
    <td>
      MySQL / MariaDB
    </td>
    
    <td>
      <code>
        @schedjs/storage-mysql
      </code>
    </td>
    
    <td>
      <code>
        mysql2
      </code>
      
       (one driver, both dialects)
    </td>
    
    <td>
      <a href="/docs/storage/adapters/mysql">
        mysql
      </a>
    </td>
  </tr>
  
  <tr>
    <td>
      Postgres
    </td>
    
    <td>
      <code>
        @schedjs/storage-postgres
      </code>
    </td>
    
    <td>
      <code>
        pg
      </code>
    </td>
    
    <td>
      <a href="/docs/storage/adapters/postgres">
        postgres
      </a>
    </td>
  </tr>
  
  <tr>
    <td>
      Mongo
    </td>
    
    <td>
      <code>
        @schedjs/storage-mongo
      </code>
    </td>
    
    <td>
      <code>
        mongodb
      </code>
    </td>
    
    <td>
      <a href="/docs/storage/adapters/mongo">
        mongo
      </a>
    </td>
  </tr>
  
  <tr>
    <td>
      Anything else
    </td>
    
    <td>
      your own adapter
    </td>
    
    <td>
      any driver
    </td>
    
    <td>
      <a href="/docs/storage/custom">
        custom
      </a>
    </td>
  </tr>
</tbody>
</table>

Each adapter is a thin package over the same contract: install it, pass it to
`createEngine` / `createDaemon`, done. Versions are independent, so an adapter can
move at its own pace without forcing a core bump.

### The CLI-ready surface — `createStorage(env)`

Every adapter package also exports a `createStorage(env: NodeJS.ProcessEnv): Promise<Storage>` helper — the **same** BYO contract a custom adapter uses (see
[custom](/docs/storage/custom)). It reads its own connection-string env vars and
returns a ready `Storage`:

<table>
<thead>
  <tr>
    <th>
      Package
    </th>
    
    <th>
      Reads
    </th>
    
    <th>
      Returns
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        @schedjs/storage-mongo
      </code>
    </td>
    
    <td>
      <code>
        MONGO_URL
      </code>
      
       (+<code>
        MONGO_DB
      </code>
      
      , fallback db name from the URI path)
    </td>
    
    <td>
      adapter over a connected mongo client
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        @schedjs/storage-mysql
      </code>
    </td>
    
    <td>
      <code>
        MYSQL_URL
      </code>
    </td>
    
    <td>
      adapter over a mysql2 pool
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        @schedjs/storage-postgres
      </code>
    </td>
    
    <td>
      <code>
        PG_URL
      </code>
    </td>
    
    <td>
      adapter over a pg pool
    </td>
  </tr>
</tbody>
</table>

```ts
import { createStorage } from '@schedjs/storage-mongo';

const storage = await createStorage(process.env); // reads MONGO_URL / MONGO_DB
createDaemon({ tasksPath: 'tasks.json', storage });
```

The daemon binary uses the same helper for `--storage mongo|mysql|postgres`
(see [CLI](/docs/cli#storage-selection-storage)) — it never imports the drivers, only
this one function. Connection strings are read from env, never passed as
arguments.

## What the contract covers

- **Tasks** — upsert/list/get, claim (locking), pause/resume, disable
- **Schedules** — create (dedup-aware upsert), get/update/delete, list (per-task filter)
- **Runs** — create, mid-flight update (`progress`/`log`/`result`), terminal finish,
list with filters, get, delete; every run carries `scheduleId` (which schedule fired)
- **Locking** — atomic claim + release (zombie reaping by `lockTtlMs`)
- **Scope seam** — every scoped table carries a `scope` column (see below)

Storage adapters ship with a **contract test-suite** — the same tests run against SQLite,
MySQL/MariaDB, Postgres and Mongo, so parity is enforced, not assumed.

## Scope seam (tenant portability)

Every scoped table has a `scope` column, `DEFAULT 'default'`, and it is **never part of
a primary key or unique key** (sched does not promise cross-scope name independence).
OSS sched is one instance = one tenant: the scope resolver from `@schedjs/core`
(`resolveScope()` / `createScopeResolver()`, constant `DEFAULT_SCOPE = 'default'`) always
returns `'default'`. There is no tenant API, UI or quota — multi-tenant control-plane is
a separate commercial edition; the column + resolver are the portability primitive only.

Scoped tables: `scheduled_tasks`, `schedules`, `task_runs`, `webhooks`, `deliveries`,
`trigger_tokens` (existing — migrated with `ADD COLUMN`; old rows read `scope='default'`),
plus `sources`, `source_tokens`, `secrets`, `policy`, `source_audit`, `source_task_drift`
(created with the column). Old scope-less queries keep working unchanged; on Mongo the
migration is a one-shot backfill of `scope='default'` on legacy documents at open.
Inserts stamp the resolved scope; updates and re-upserts keep the stored scope (scope is
ownership, it never moves on an update — on Mongo the upsert uses `$setOnInsert`). The `policy`
table accessors (`Storage.getPolicy` / `putPolicy`, runtime ceiling document) are
live; the remaining source/secret/audit/drift accessors land with the sources/
secrets/policy surfaces. Only the new tables carry a `scope` index — the six legacy tables stay
unindexed by scope because OSS never filters on it.

All writes go through one resolver. Every adapter constructor takes an optional
`scopeResolver` (`{ resolve(): string }`); when omitted it resolves `'default'`:

```ts
import { createSqliteStorage } from '@schedjs/core';

const storage = createSqliteStorage(db); // OSS: scope = 'default'
// createSqliteStorage(db, { scopeResolver: { resolve: () => 'tenant-42' } })
```

The same option exists on `createMysqlStorage(pool, opts)`, `createPostgresStorage(pool, opts)`
and `createMongoStorage(db, opts)`, resolved per write (not once at open). Existing
scope-less statements are deliberately scope-agnostic in OSS; a commercial build supplies
the resolver and its own enforcement layer on top.

## Table names in a shared database

sched's SQL tables have short generic names (`scheduled_tasks`, `task_runs`, `schedules`,
`webhooks`, `deliveries`, `trigger_tokens`, `sources`, `source_tokens`, `secrets`, `policy`,
`source_audit`, `source_task_drift`, `users`, `api_keys`, `sessions`) and its indexes are
`idx_*`. An embedding host that shares one database with sched can have a table with the
same name (e.g. its own `secrets`). Two opt-in options move sched out of the way — with
neither set, names stay exactly as before:

- `tablePrefix` (SQLite, Postgres, MySQL) — prepended to every sched table and index name,
e.g. `sched_` → `sched_secrets`, `sched_scheduled_tasks`. Invalid identifiers
(`[A-Za-z_][A-Za-z0-9_]*`) throw at open.
- `schema` (Postgres only) — a dedicated PostgreSQL schema for all sched tables (created on
migrate). Index names are never schema-qualified (Postgres puts them in the table's schema).

```ts
// Postgres: dedicated schema + prefix — the host's public.secrets stays untouched
const storage = await createPostgresStorage(pool, { schema: 'sched', tablePrefix: 'sched_' });
// SQLite / MySQL: prefix only
const storage = createSqliteStorage(db, { tablePrefix: 'sched_' });
```

The prefix rewrites executed SQL only; a host table whose name merely contains a sched
name (`my_secrets`) is untouched. Existing databases stay on the default (unprefixed)
names: pick the option on a fresh database, or rename the tables yourself before opening
with a prefix (`ALTER TABLE secrets RENAME TO sched_secrets;` for every table listed above;
on Postgres `ALTER TABLE public.secrets SET SCHEMA sched`). Mongo collections are already
namespaced (`sched_tasks`, `sched_runs`, …) and can be renamed per collection with
`createMongoStorage(db, { collections })`.

## Run-record schema

Runs are stored as full records. The fields split into four groups:

**Identity & lifecycle**

- `id` — run UUID
- `taskName` — the task that ran
- `runner` — `'http' | 'docker' | 'internal' | custom`
- `status` — `queued | running | succeeded | failed | cancelled`
- `startedAt` / `finishedAt` — timestamps (`finishedAt` null while running)

**Data & outcome**

- `data` — run parameters snapshot at dispatch (JSON)
- `result` — final result reported by the worker (JSON)
- `error` — error message, null on success
- `progress` — 0–100, written mid-flight
- `log` — captured stdout/stderr, soft-capped
- `artifacts` — `ArtifactRef[]` (S3 keys, email receipts, URLs)
- `workerRef` — statusUrl (http) / container id (docker)

**Run metadata**

- `trigger` — `'schedule'` (the tick) or `'manual'` (`triggerTask` / retry)
- `triggeredBy` — caller identity of a manual run (null for schedule runs)
- `temporary` — retention class: true = 24h TTL, false = 30d
- `retryOf` — predecessor run id (manual retry / engine auto-retry); null = fresh
- `attempt` — 1-based attempt within the retry cycle (1 = first try)
- `scheduleId` — the schedule that fired the run (null for manual runs)

**Relations**

- Tasks carry `lastRunId` (retry-linking); schedules carry `lastRunId` too (their
own last run). `data`/`result`/`artifacts` are JSON columns (`null` ↔ SQL `NULL`).
