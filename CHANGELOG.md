# Changelog

## [1.3.1] — 2026-12-30

ui 1.3.1

### Fixed

- **Admin UI pill tabs** — the Webhooks section tabs (`Incoming | Outgoing`)
  and the Outgoing sub-tabs (`Subscriptions | Deliveries | Events`) render as
  pill tabs in the keyframery/shadcn style, with no extra gap between the tab
  rows and the content card.
- **Deep links for outgoing webhooks** — `/outbound/subscriptions`,
  `/outbound/deliveries/:id` and `/outbound/events` are now part of the History
  API SPA fallback in `@schedjs/ui`'s `serve` and the custom single-binary
  entry; refreshing those URLs no longer answers `not found`.

## [0.65.0] — 2026-12-29

core 0.65.0 · storage-mongo 0.10.0 · storage-mysql 0.10.0 · storage-postgres 0.10.0 · admin-api 0.10.0 · mcp 0.9.0 · ui-headless 1.0.1 · ui 1.3.0 · daemon 0.17.1 · cli 0.4.4

### Added

- **Outgoing webhooks for every task** — a native outbound event layer.
  - **12 event types**: `run.started`, `run.succeeded`, `run.failed`,
    `run.cancelled`, `run.orphaned`, `run.retry.scheduled`, `schedule.missed`,
    `schedule.overlap-skipped`, `sync.failed`, `queue.paused`, `queue.resumed`,
    `subscription.disabled`. Each payload is one flat envelope
    `{version, event, type, timestamp, task, run, …}`; reconcilable events carry
    a deterministic `evt_<sha256(key)[:24]>` id, transient events a random id.
  - **Subscriptions** — runtime (`sub_<uuid>`) via admin API/MCP, or file-managed
    `subscriptions[]` in `tasks.json` (`dedupKey` → `sub_<sha256(dedupKey)[:24]>`,
    `${ENV}` in `secret` and header values, fail-fast on a missing variable,
    reserved `alerts`/`alerts:*` keys rejected). Glob filters on `taskNames` and
    `externalIds` (`*`, case-sensitive, `[A-Za-z0-9_.:-]`, `422 invalid-glob`).
  - **Signed delivery** — Standard Webhooks v1 (`webhook-id`,
    `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256(key,
    "id.ts.body")>`, `User-Agent: sched/<version>`); `whsec_` keys are 32-byte
    base64; rotation keeps the old secret for 24 h with a dual signature
    (`409 rotate-conflict` on a lost race).
  - **Durable delivery** — `pending → inflight → delivered|dead|cancelled|discarded`
    with CAS lease, 1 s tick + nudge, retry ladder `5s/5m/30m/2h/5h/10h/14h/20h/24h`
    (+10 % jitter, `Retry-After` honoured up to 24 h), 10 attempts, 96 h lifetime,
    8 global / 2 per-subscription concurrency; `attemptLog` keeps 40 entries with
    response bodies (2048 bytes) on the 3 newest; response read cap 8 KB; timeout
    1..60 s (default 15 s).
  - **DLQ** — `dead` deliveries can be resubmitted (attempts reset, lifetime
    restarts, log kept) or discarded; HTTP 410 disables the subscription (`gone`),
    and an auto-disable after a dead delivery follows the 24 h / 24 h / 7 d rule
    (`subscription.disabled` event emitted).
  - **SSRF guard** — URL/header/secret/timeout validation at create and send,
    full IPv4/IPv6 block list (recursive embedded IPv4), DNS pinning in the
    connect path (TLS SNI on the hostname), no redirects; `allowPrivate: true` is
    an explicit trust grant.
  - **Retention** — the hourly retention pass prunes terminal deliveries and
    their completed events after 30 days; `dead`/`pending`/`inflight` and events
    with live deliveries stay.
  - **Admin API** — 15 routes under `/outbound/*` (event types, stats,
    subscriptions CRUD, pause/resume/disable/enable/rotate, events, deliveries,
    resubmit/discard) with endpoint-specific keyset cursors, write-only secrets,
    and error codes `invalid-url/type/glob/timeout/header/secret/id/cursor`,
    `file-managed`, `delivery-not-resubmittable`, `subscription-inactive`,
    `not-dead`, `rotate-conflict`, `*-not-found`; OpenAPI spec + regenerated
    TypeScript/Python clients.
  - **MCP** — 14 outbound tools (`list_outbound_subscriptions`,
    `get_outbound_subscription`, `create_outbound_subscription`,
    `update_outbound_subscription`, `delete_outbound_subscription`,
    `outbound_subscription_action`, `list_outbound_event_types`,
    `list_outbound_events`, `get_outbound_event`, `list_outbound_deliveries`,
    `get_outbound_delivery`, `outbound_stats`, `resubmit_outbound_delivery`,
    `discard_outbound_delivery`).
  - **Admin UI** — Webhooks split into Incoming | Outgoing tabs with
    subscriptions, deliveries (filters, payload + attempt log as text,
    resubmit/discard) and events screens; Overview shows DLQ counters; new
    registry items `outbound-subscriptions` and `outbound-deliveries`
    (React + Vue).
  - **Daemon option** — `outbound: { enabled?, concurrency?,
    perSubscriptionConcurrency?, reconcileIntervalMs?, reconcileWindowMs?,
    deliveryMaxLifetimeMs? }`; emit → fanout → nudge → worker and the 60 s
    reconciler (24 h window) are on by default.
  - **`@schedjs/core` exports** — `fanoutEvent`, `createOutboundReconciler`,
    `isFanoutCandidate`, `selectFanoutSubscriptions`, `matchGlob`,
    `isValidGlob`, `validateGlob`, `OutboundGlobError`, `OUTBOUND_GLOB_RE`,
    `OUTBOUND_FANOUT_MAX_ATTEMPTS`, `OUTBOUND_RECONCILE_INTERVAL_MS`,
    `OUTBOUND_RECONCILE_WINDOW_MS`, `OUTBOUND_HISTORY_SCAN_LIMIT`;
    `createOutboundEmitter`; `createOutboundWorker`, `deriveWebhookKey`,
    `signWebhookV1`, `buildWebhookSignatureHeader`, `truncateResponseBody`,
    `outboundLeaseMs`, `parseRetryAfterMs`, `resubmitOutboundDelivery`,
    `discardOutboundDelivery`, the `OUTBOUND_DEFAULT_*` /
    `OUTBOUND_RETRY_LADDER_MS` / `OUTBOUND_MAX_ATTEMPTS` /
    `OUTBOUND_ATTEMPT_LOG_*` / `OUTBOUND_RESPONSE_BODY_MAX_BYTES` constants;
    `OutboundError`, `RESERVED_HEADERS`, `createPinnedLookup`, `formatIp`,
    `isLocalhostName`, `isPrivateIp`, `parseIpLiteral`, `postOutbound`,
    `resolvePinnedAddress`, `validateOutboundSecret`,
    `validateOutboundSubscription`, `validateOutboundUrl`;
    `pauseOutboundSubscription`, `resumeOutboundSubscription`,
    `disableOutboundSubscription`, `enableOutboundSubscription`,
    `deleteOutboundSubscription`, `rotateOutboundSubscriptionSecret`;
    `toAlertPresetSubscriptions`, `syncAlertPresetSubscriptions`,
    `alertsPresetMatcher`, `alertPresetSubId`,
    `legacyAlertsSignatureHeader`, `ALERTS_PRESET_TYPES`,
    `ALERTS_SIGNATURE_HEADER`; `toOutboundSubscriptions`,
    `syncOutboundSubscriptions`, `subscriptionIdFor`,
    `loadTasksJsonDocument`; storage `pruneOutbound` + the outbound contract
    methods on all adapters (migration v17: `outbound_subscriptions`,
    `outbound_events`, `outbound_deliveries`).
  - **Docs** — new [Outgoing webhooks](docs/content/docs/04.outbound-webhooks.md)
    page; updated webhooks, admin API, MCP, security, tasks and UI pages.

### Changed

- **`alerts` runs on the outgoing webhook layer** — durable preset subscriptions
  instead of the old 3-attempt delivery:
  - the root `alerts` block becomes the `alerts` preset subscription
    (`taskNames: null`); a task with its own `alerts.webhook` becomes a separate
    `alerts:<sha256(taskName)[:16]>` preset and is excluded from the root;
    preset subscriptions are file-managed (`409 file-managed`) and types are
    `run.failed`, `run.succeeded`, `run.cancelled`, `schedule.missed`,
    `sync.failed`;
  - retries are **10 attempts over up to 96 h** instead of 3 attempts / 35 s;
    every non-2xx except 410 retries (4xx other than 410 retried now);
  - delivery timeout defaults to **15000 ms** (`alerts.webhook.timeoutMs` is
    clamped to 1000..60000 with a warning);
  - payload keeps the flat alerts shape and adds `type`, `timestamp` and
    `scheduleId` fields;
  - the legacy `X-Sched-Signature-256: sha256=<hex HMAC-SHA256(secret, body)>`
    header is sent only when `alerts.webhook.secret` is configured (otherwise a
    `whsec_` secret is generated); reserved headers are silently dropped and
    `${ENV}` is not substituted, as before;
  - `createAlerts` in `@schedjs/core` stays as a deprecated export for embedded
    storage-less use; the daemon no longer calls it.
- **Migration v17** (SQLite/MySQL/PostgreSQL; MongoDB collections + indexes in
  `init`): `outbound_subscriptions`, `outbound_events`, `outbound_deliveries`
  with `tablePrefix`/`schema` support.
- **Lockstep bumps** — every dependant re-pinned to the wave versions: `@schedjs/core`
  0.65.0, storage adapters 0.10.0, `@schedjs/admin-api` 0.10.0, `@schedjs/mcp` 0.9.0,
  `@schedjs/ui` 1.3.0, `@schedjs/daemon` 0.17.1, `@schedjs/cli` 0.4.4;
  `@schedjs/ui-headless` 1.0.1 is unchanged (it has no `@schedjs` dependency to re-pin).
- **`@schedjs/daemon` 0.17.1** — the `@schedjs/mcp` dependency is now a lockstep
  workspace pin (`0.9.0` in the packed manifest) instead of `^0.8.0`, which for
  0.x ranges does not cover 0.9.0 (a fresh daemon 0.17.0 install pulled mcp
  0.8.2 with a nested core 0.64.0).

## [0.64.0] — 2026-12-28

core 0.64.0 · storage-mongo 0.9.2 · storage-mysql 0.9.2 · storage-postgres 0.9.3 · admin-api 0.9.2 · mcp 0.8.2 · ui-headless 1.0.1 · ui 1.2.1 · daemon 0.16.5 · cli 0.4.3

### Added

- **`maxParallelRuns` is enforced** — a source ceiling cap on in-flight
  (`running`/`queued`) runs of the source's tasks: when the cap is reached the
  next dispatch is a `failed` run with `error` starting `ceiling: … maxParallelRuns`
  (no retry, runner not invoked); a finished run frees the slot. Previously the
  field was validated and documented but never applied.
- **Per-source manifest limits** — `ceiling.manifest.maxBytes/maxTasks` on a
  source (must be a subset of the global limits, `409` otherwise). The effective
  limit on sync is the source limit when set, else the global one.
- **`validateSourceCeiling(input, sourceType?)`** now rejects `runners` keys
  outside the source type's runner matrix (`http` source → `http` only; `mcp`
  source → `mcp`, no `runner` key).

### Fixed

- **Review follow-ups (commit after 2741b1e)** — `maxParallelRuns` check-then-act
  race closed with a per-source in-process dispatch mutex around the whole
  pre-check → run-row creation section (a late competitor that arrives while a
  same-source run is already in the runner is rejected by the pre-check);
  in-flight runs are matched by the `<source-id>:` name prefix (no task-table
  scan); the overflow is decided before secrets are resolved (`prepareDispatch`),
  and the alert/advance bookkeeping (`completeScheduleRun`/`recordFinish`) runs
  after the dispatch slot is released (a slow alert endpoint no longer stalls
  the source's dispatches); the failure row of a ceiling/secret-rejected run is
  created terminal (`status: failed`, `finishedAt`, `error`) inside the slot so
  it never occupies a `maxParallelRuns` slot; the per-source chain map drops
  idle keys;
  `PATCH /api/sources/:id` validates the ceiling that ends up stored against the
  (possibly new) source type and the global ceiling even when the ceiling was not
  touched; `DELETE /api/sources/:id` and source edits take the shared
  per-(storage, source) lock that `syncSource` holds (taken before the policy
  lock, so a slow sync blocks only its own source), so a concurrent sync cannot
  overwrite an edit or revive an archived source; request bodies are read before
  taking the write lock; `effectiveManifestLimits` takes the tighter of source /
  global limits (fail closed on a bad source row).
- **Source ceiling is enforced at run start** — a task with `origin` `source:<id>`
  is checked against the global ceiling **and** its own source ceiling on every
  dispatch. Before this, only the global ceiling applied at run time, so
  narrowing a source ceiling after import did not stop runs. A violation is a
  `failed` run with `error` starting `ceiling:`, no retry, no source degradation
  (matches the runtime ceiling policy docs).
- **Source ceiling inside `data.ceiling` is validated** — `POST /api/sources` and
  `PATCH /api/sources/:id` now apply the `source ⊆ global` subset check to
  `data.ceiling` as well (previously only the top-level `ceiling` field was
  checked, so a ceiling outside the global one could be stored through `data`).
  Violation → `409 policy-conflict`, malformed shape → `400`.
- **Source `secretsAllowlist` now applies at run start** — the engine resolves the
  task's source ceiling from the source record (`source.data.ceiling`), the same
  place `/api/sources` writes it; before, the run-time secret check read a
  `policy` row keyed `source:<id>` that nothing ever wrote, so a real source's
  `secretsAllowlist` was only enforced on import. (The legacy policy row remains
  as a fallback.)
- **Policy/source writes are serialized** — `PUT /api/policy`, `POST /api/sources`
  and `PATCH /api/sources/:id` now run their `source ⊆ global` check-and-write
  under a per-storage write lock, so two concurrent writes cannot slip a source
  past the invariant (requirements:197 §17).
- **Orphan sweep no longer capped at 1000 tasks** — task scans in `syncSource`
  and source delete/purge page through `listTasks` instead of reading a single
  1000-row page, so source tasks past the first page become `orphaned` too.
- **Manifest limits are enforced** — `manifest.maxBytes` / `manifest.maxTasks`
  from the global policy are checked on every sync: an over-limit manifest is
  rejected with `state=invalid`, `reason=limits`; the previous good manifest
  stays in force and the transport failure counter does not grow.

### Changed

- Admin UI gate (`scripts/admin-gate.mjs`; new scripts `yarn admin:gate` /
  `yarn admin:gate:update`) now covers the Sources screen, runs the contrast
  sampler next to axe in every scenario, and is wired into CI as the `admin-ui`
  job; screenshot manifest regenerated (6 PNG incl. `sources-light.png`).
- **Lockstep patch bumps** — every dependant re-pinned to `@schedjs/core` 0.64.0
  (storage adapters, admin-api, mcp, ui/ui-headless, daemon, cli);
  `@schedjs/ui-headless` 1.0.1 carries no code change and is a maintenance
  republish that confirms the package's npm trusted-publisher link.

All notable changes to sched. The format follows [Keep a Changelog](https://keepachangelog.com/);
versioning is per-package (monorepo), so every release lists the versions it shipped.

## [0.63.2] — 2026-12-28

storage-postgres 0.9.2

### Fixed

- **`countRuns` honours `tablePrefix`** — the Postgres adapter's filtered run count
  query now goes through the table-name rewrite like `listRuns`; before it read
  `task_runs` directly and failed with `relation "task_runs" does not exist` on a
  prefixed database.

## [0.63.1] — 2026-12-27

core 0.63.1 · storage-mongo 0.9.1 · storage-mysql 0.9.1 · storage-postgres 0.9.1 · admin-api 0.9.1 · mcp 0.8.1 · daemon 0.16.4 · cli 0.4.2

### Added

- **Storage table naming for shared databases** — `tablePrefix` option on
  `createSqliteStorage` / `createPostgresStorage` / `createMysqlStorage` and `schema` option
  on `createPostgresStorage`: prepends a prefix to every sched table and index name (and,
  for Postgres, puts sched tables in a dedicated schema) so an embedding host's own
  `secrets` / `sessions` / `sources` tables no longer collide with sched's. Default is
  unchanged (no prefix, no schema); Mongo collections were already `sched_*`.
  `createTableNameRewriter` is exported from `@schedjs/core`.

## [0.63.0] — 2026-12-27

core 0.63.0 · storage-mongo 0.9.0 · storage-mysql 0.9.0 · storage-postgres 0.9.0 · admin-api 0.9.0 · daemon 0.16.3 · ui 1.2.0

### Added

- **`GET /runs` returns `total`** — the filtered row count (limit/offset ignored), backed by the new `Storage.countRuns(filter)` method in all adapters (sqlite/mysql/postgres/mongo). The admin UI runs pager now shows the real page count and row total (`Page 3 of 7 (64 rows)` instead of a growing offset guess).

### Changed

- **Admin UI ignores the legacy `localStorage` token** (`sched-token`, Lit-morda era) — a stale key no longer signs the browser in as `dev (no auth)`; sign-in is the login form (cookie session) or `?token=` on the URL (memory only).
- **Admin API source sync honours the injected clock** — `createSourceSyncService` wired by `createAdminApi` now receives the API's `now` clock, so schedule `nextRunAt` in embedded hosts follows the host clock instead of wall time (was: the e2e no-restart scenario imported schedules dated from real time).
- **Data-table pager rows-per-page select renders its chevron icon again** — the combobox built into the data-table item now carries the same up/down chevron as the standalone select item.


admin-api 0.8.2 · daemon 0.16.2

### Added

- **Email logins** — user logins may be an email address (`vitya.kuznetsov@gmail.com`, max 254 chars) in addition to the plain `[a-z0-9._-]{3,64}` form; same rule for `POST /users`, `sched users add` and the trusted-proxy subject header.
- **TLS-terminating proxy opt-in** — `auth.proxyTls: true` (daemon env `SCHED_ADMIN_PROXY_TLS=1`): `X-Forwarded-Proto: https` from the front proxy sets the `Secure` cookie flag and the CSRF expected origin `https://host`, so cookie login works behind traefik/nginx.

## [0.62.1] — 2026-12-26

admin-api 0.8.1 · cli 0.4.1 · daemon 0.16.1

### Changed

- **API keys use one prefix** — `sched_<32 bytes base64url>` for trigger and role keys alike; the old `sched_tk_`/`sched_ak_` distinction is gone (the type is `scope` in the record). Existing keys keep working: auth looks up the sha256 of the whole token.

## [0.62.0] — 2026-12-23

core 0.62.0 · storage-mongo 0.8.0 · storage-mysql 0.8.0 · storage-postgres 0.8.0 ·
admin-api 0.8.0 · mcp 0.8.0 · ui 1.1.0 · daemon 0.16.0 · cli 0.4.0

Task sources: task definitions can arrive from an external manifest
(`sched.manifest/v1`) next to `tasks.json`, managed at runtime without a restart.

### Added

- **Task sources (`sched.manifest/v1`)** — manifest validator (fail-fast on
  unknown fields/schema/runner matrix/refs, digest = sha256 of canonical JSON),
  mapping to tasks named `<source-id>:<id>` with `origin=source:<source-id>`.
- **Transports** — `http` (ETag/If-None-Match), `docker` (`/sched/manifest.json`
  inside the image), `process` (file/stdout), `ssh` (host-key pinned, env-ref
  auth), `mcp` (`tools/list`), `internal` (in-process provider of the
  embedding host); one `createManifestFetcher` for all of them.
- **Sync** — per-source serialized pull loop, manual refresh, push webhook
  authenticated by a source token; states `ok` / `degraded` (after N
  consecutive transport failures, default 3) / `invalid` (validation error, last
  good manifest holds) / `archived`; same digest = zero-write no-op.
- **Ownership** — `schedule.owner=manifest|operator`, per-task `meta.pinned`,
  `meta.orphaned`, `meta.lastAccepted`, drift accept/reject per digest, soft
  delete with explicit purge; operator edits/creates a source task's schedule
  via `POST/PATCH /schedules` → `owner=operator` (audit
  `source.task.schedule_operator`), so manifest sync never reverts it.
- **Runtime ceilings (policy)** — global ceiling (`runners`, `httpBlockPrivate`,
  `secrets`, `manifest`) and per-source ceiling (subset of global:
  `maxParallelRuns`, `timeoutMsCeiling`, `pullIntervalMs`, `degradedAfter`,
  `secretsAllowlist`); violating run fails with `ceiling:` and no retry; a
  narrowing global edit that breaks a source returns `409 policy-conflict`.
- **Secret store** — AES-256-GCM, write-only API (names/meta only), master key
  `SCHED_SECRET_KEY` + `SCHED_SECRET_KEY_PREVIOUS` rotation window; resolver
  seam for `secret:`/`env:` refs at run time, values never persisted/logged,
  audit by name only; missing or denied secret fails the run with `secret:`.
- **Surfaces** — Admin API `/api/sources` (CRUD, refresh, manifest, tasks,
  drift, accept/reject, pin/unpin, purge, tokens, push), `/api/secrets`,
  `/api/policy` (+ OpenAPI); MCP tools for sources/secrets/policy and
  `origin`/`orphaned` on `list_tasks`; UI **Sources** screen and task origin
  filter/orphaned/pinned marks; new docs page `16.sources.md`.
- **Storage** — `scope` column (`DEFAULT 'default'`, never part of a PK) on
  every scoped table + `sources`, `source_tokens`, `secrets`, `policy`,
  `audit`, `source_task_drift` in all four adapters (sqlite/mysql/postgres/mongo);
  OSS scope resolver always returns `default` (tenant seam only).

### Changed

- **A colon in a manual task name is reserved.** `tasks.json` / `POST /tasks`
  names containing `:` are rejected with a migration message (rename the task);
  imported names are `<source-id>:<id>`. Existing consumer names contain no
  colon.
- **`tasks.json`/`api` tasks are checked against the global ceiling at run
  start** — a task outside it fails with `ceiling:` (no retry). Source ceilings
  apply only to source tasks.
- **The `tasks.json` `runners` block is a first-run seed only.** Once the
  stored `policy` row exists it is the source of truth; a later file edit is not
  applied and appears as `policy-drift` (`GET /api/policy` `drift`, source
  views `policyDrift`).
- **Manifests may reference secrets only as `secret:<name>`** — `env:` refs in
  a manifest produce `state=invalid` (`reason=refs`) without growing the
  transport counter; `env:` stays valid in `tasks.json` tasks.
- **`PATCH /schedules/{id}` / `POST /schedules` on a source task** claims
  operator ownership (audit) — a manifest pull no longer overwrites the rule.
- **UI** — Sources screen (state, lastError, policy drift, refresh, tasks with
  orphaned/drift/pinned/owner, accept/reject/pin/unpin, purge, push tokens,
  ceiling, secret names); Tasks screen origin filter and orphaned/pinned marks.

### Migration

- **Databases** — automatic adapter migrations: old rows survive, read with
  `scope='default'`; new tables/columns are created on first open. No manual
  step on sqlite/mysql/postgres/mongo.
- **`tasks.json`** — remove `:` from any manual task name (none in the known
  consumers); the `runners` block keeps seeding the global policy on first start.
- **Consumers** — update `@schedjs/*` pins (core 0.62.0, admin-api 0.8.0,
  daemon 0.16.0, mcp 0.8.0, storage-* 0.8.0, cli 0.4.0, ui 1.1.0). Embedded
  hosts plug internal providers via `createManifestFetcher({ internal })` or
  `sourceFetcher`; the admin API service layer is the same.
- **Schedules of source tasks** — manifest-owned rules update silently on the
  first change; an operator edit via `POST/PATCH /schedules` switches the
  schedule to `owner=operator`.

## [1.0.0] — 2026-12-19

ui 1.0.0 · ui-headless 1.0.0 (core 0.61.2 · storage-mongo 0.7.1 · storage-mysql 0.7.2 · storage-postgres 0.7.1 ·
admin-api 0.7.2 · mcp 0.7.1 · daemon 0.15.2 · cli 0.3.4)

### Breaking

- **`@schedjs/ui@1.0.0` removes the Lit web components and the old HTML shell.**
  The `<sched-runs>`, `<sched-tasks>`, `<sched-schedules>`, `<sched-task-run>`,
  `<sched-status>`, `<sched-queue>`, `<sched-webhooks>`, `<sched-tokens>` custom
  elements, `defineSchedElements()` and the `sched-ui.bundle.js` / `morda` shell
  are gone; the `lit` dependency is removed (the package has no runtime deps).
- **`sched-ui serve` now ships a React admin app** composed from the UI registry
  items (`data-table`, `run-log`, `run-status`, `upcoming-runs`, `cron-field`)
  and an adapter to the Admin API: run history with status/task filters,
  expandable incremental run logs (`logFromOffset`), status badges, schedule
  cron previews with upcoming runs, and queue pause/resume in the header.
- **Admin shell rebuilt on registry primitives (wave 2).** The registry gains
  ten React+Vue items ported from the keyframery canon (MIT): `sidebar`, `card`,
  `badge`, `button`, `input`, `select`, `segmented-control`, `field`,
  `separator`, `tooltip`. `apps/admin` composes only registry items: sidebar +
  topbar, card sections, badge statuses, registry controls; the gate test
  forbids direct `@ui-sdk/*` / `@keyframery/*` imports in `apps/*/src`. Each
  new item ships docs page, live demo, screenshots, axe/contrast and parity
  checks.
- **The prebuilt app is bundled into the package** (`dist/admin`). The server
  still binds `127.0.0.1` by default, proxies `/api/*`, serves the whole bundle
  `Cache-Control: no-store`, `/api/*` `no-cache`, sends
  `Referrer-Policy: no-referrer` and strips `Referer` on the proxy hop.

### Migration

- **Standalone** — no change to the command: `npx @schedjs/ui serve --proxy
  http://127.0.0.1:8080 [--port 8081]`. `?api=` (same-origin path only),
  `?token=` (scrubbed from history) and `?refresh=` still work; `?api=` values
  that are not same-origin paths are ignored.
- **Components** — replace `import '@schedjs/ui'` + `<sched-*>` tags with
  registry items installed from the UI catalog (`/ui`) via the shadcn CLI
  (React and Vue bindings): `npx shadcn@latest add
  https://schedjs.github.io/schedjs/ui/r/<item>.json`. Styling uses shadcn-style
  tokens (see the UI tokens recipe); framework-free helpers stay in
  `@schedjs/ui-headless`.
- **Own UI** — `createAdminApi` from `@schedjs/admin-api` is unchanged.

### Docs

- `docs/11.ui.md` rewritten for the four modes: standalone, embedded at a path,
  registry components, custom UI on the Admin API.

## [0.61.4] — 2026-12-18

core 0.61.2 · storage-mongo 0.7.1 · storage-mysql 0.7.2 · storage-postgres 0.7.1 ·
admin-api 0.7.2 · mcp 0.7.1 · ui 0.5.3 · daemon 0.15.2 · cli 0.3.4

Follow-up fixes and documentation.

### Changed

- **`GET /deliveries` flags a clipped projection.** The `runIds` list is capped at
  10 000 runs per delivery; rows now carry `runIdsTruncated: true` when more runs
  exist instead of silently clipping. Additive field, also in `openapi.json`.
- **MySQL v11 migration widens `task_runs.schedule_id` online.** The column check
  runs first (skipped when already `VARCHAR(255)`), and the ALTER asks for
  `ALGORITHM=INPLACE, LOCK=NONE` (same 2-byte length prefix on utf8mb4), falling
  back to the plain copy only when the server refuses.
- **Ingress 413 drains for at most 5 s** (enough for the client to read the
  response); a client that keeps streaming forever has its socket destroyed.
- **UI delivery journal** shows run ids as copyable text (short id, full id in
  the title); the dead `#run=` anchor is gone because the standalone dashboard
  has no run-detail route.

### Docs

- MCP docs list all 29 tools and every `--readonly` mutation; package READMEs,
  security docs, admin API notes and example client notes describe the
  inbound-webhook surface; What's new covers waves 0.61.1–0.61.4 in one format;
  the OpenAPI `info.version` tracks `@schedjs/admin-api`.
- Docs parity is gated by the unit suite: MCP tools table ↔ registered tools,
  OpenAPI `info.version` ↔ package version, What's new ↔ newest CHANGELOG wave.

## [0.61.3] — 2026-12-18

mcp 0.7.1 (core 0.61.2 · storage-mongo 0.7.1 · storage-mysql 0.7.1 · storage-postgres 0.7.1 ·
admin-api 0.7.1 · mcp 0.7.1 · ui 0.5.2 · daemon 0.15.1 · cli 0.3.4)

### Fixed

- **`@schedjs/mcp@0.7.0` pinned the previous core.** Its packed manifest depends
  on `@schedjs/core@0.61.0`, so installs kept a nested copy of the old core and
  did not receive the 0.61.2 hardening fixes. 0.7.1 repacks against core 0.61.2;
  no code change.

## [0.61.2] — 2026-12-18

core 0.61.2 · storage-mongo 0.7.1 · storage-mysql 0.7.1 · storage-postgres 0.7.1 ·
admin-api 0.7.1 · mcp 0.7.0 · ui 0.5.2 · daemon 0.15.1 · cli 0.3.4

Hardening patch for the inbound-webhooks wave: four review rounds across nine
axes, no new surface.

### Fixed

- **Storage**: `updateWebhook` / `updateDelivery` are patch-only atomic updates
  (sqlite, postgres, mysql) and no longer resurrect a deleted webhook; mysql
  `createWebhook` uses the `uq_webhooks_dedup_key` constraint as arbiter and
  `filter`/`template`/`data` are `MEDIUMTEXT` in v11; mongo prune deletes
  re-assert their predicate.
- **tasks.json sync**: env is resolved before any mutation (a bad `${VAR}` fails
  naming the variable and leaves state untouched); empty `previousSecret` is
  rejected; an empty secret from a file fails naming the variable; cross-task
  `dedupKey` is validated; rotating a file secret moves the old value into
  `previousSecret` with a 24 h window that restarts on any change; removed
  operator-disabled webhooks are mirrored; unknown `providerConfig` keys are
  rejected.
- **Ingestion and engine**: storage failure returns 503; a CAS result drives
  dispatch and fail (a skipped delivery starts no run); finalize retries a lost
  CAS and reports exhaustion; an orphan derived slot (missing delivery) does not
  fire; the reaper isolates per-delivery errors; expire sweep re-reads before
  clearing; the unknown-id path always computes one HMAC over the raw body
  (timing baseline); both candidate secrets are evaluated before the verdict.
- **Admin API and auth**: PATCH on a file-managed webhook is 400; runtime PATCH
  of a secret rotates through `previousSecret` + 24 h; rotate is serialized per
  id; mirror happens before delete; dedup unique violations map to 400;
  deliveries `runId` projection is bounded; fixed-length digest compare and a
  case-insensitive `Bearer` scheme; empty `apiKey` rejected.
- **Ingress and daemon lifecycle**: 413 is checked before buffering a chunk and
  404 drains the body; ingress listens after tasks.json sync; `close()` marks
  closing and a pending listen rejects; daemon `stop()` is async and drains
  ingress before closing sqlite; `start()` failure cleanup awaits `stop()` and
  the entry shutdown waits for it.
- **UI**: sequence guards on list and journal
  loads; `payloadDigest` / `deliveryId` rendering; enable is hidden for
  file-managed rows; plaintext is cleared on revoke; rotate secret clears on
  disconnect; the journal refreshes when the webhooks fetch fails.
- **Release tooling**: the install-smoke core probe runs only when core is in
  the wave (a `--only=ui` run no longer fails on a healthy publish).

## [0.61.1] — 2026-12-18

ui 0.5.1 (core 0.61.0 · storage-mongo 0.7.0 · storage-mysql 0.7.0 · storage-postgres 0.7.0 ·
admin-api 0.7.0 · mcp 0.7.0 · ui 0.5.1 · daemon 0.15.0 · cli 0.3.4)

### Fixed

- **`sched-ui` bin did nothing on Linux.** The entry-point check compared
  `import.meta.url` to `pathToFileURL(process.argv[1])` literally; npm's POSIX
  `.bin` symlink keeps the link path in `argv[1]` while the ESM URL is the real
  path, so `main()` was skipped and `sched-ui --help` exited 0 with no output.
  The check now compares real paths (same as `schedd`). `@schedjs/ui@0.5.0` is
  the affected version; **0.5.1** is the fix. Wave 0.61.0 is otherwise unchanged.

## [0.61.0] — 2026-12-18

core 0.61.0 · storage-mongo 0.7.0 · storage-mysql 0.7.0 · storage-postgres 0.7.0 ·
admin-api 0.7.0 · mcp 0.7.0 · ui 0.5.0 · daemon 0.15.0 · cli 0.3.4

Inbound webhooks. External events (provider webhooks) now enter the scheduler
through a verified ingress listener, land in a delivery journal, and become
one-shot `wh:` slots that run the target task with the mapped payload.

### Added

- **Ingress listener** (`--ingress-port` / `--ingress-host`, off by default):
  a separate HTTP server, only `POST /hooks/:id` + `GET /health`. Per-IP
  token-bucket rate limit (429 + Retry-After before the body is read) and a
  1 MB body cap (413). The admin API has no `/hooks/:id` route.
- **Signature verifiers** — generic (`X-Sched-Signature-256`), GitHub
  (`X-Hub-Signature-256`), Stripe (`Stripe-Signature`, timestamp tolerance
  300 s), Telegram secret token. HMAC over the raw body, constant-time compare;
  `previousSecret` is accepted until it expires.
- **Delivery journal + pipeline**: unknown webhook and bad signature share the
  same 401; duplicate `deliveryId` → 200 `duplicate` (unique
  `(webhook_id, delivery_id)`); filter miss → 202 `filtered`; schema mismatch
  → 422 `rejected`; accepted → delivery `scheduled` + derived
  `wh:<webhookId>:<deliveryId>` slot, payload trimmed to 64 KB on terminal
  writes. Retention: deliveries 7 days by default (`deliveryRetentionMs`,
  `0` = off).
- **Webhook declarations in `tasks.json`** — `webhooks[]`: provider ∈
  generic|github|stripe|telegram, required globally unique `dedupKey`, id =
  `wh_<sha256>`, `fileManaged: true`; `${ENV}` in secret fields resolves on the
  file path only (unset → fail-fast naming the variable). `syncTasks` upserts
  declarative fields preserving runtime state, marks removed rules
  `disabledBy: 'sync'`, and mirrors pause/resume/disable/delete to scheduled
  deliveries.
- **Mapping**: `applyTemplate` (`$.` paths over the event body, JSON values,
  null = pass-through), `matchesFilter` (`equals|in|exists|prefix` over
  body/headers), template/filter validators.
- **Trigger tokens + auth gate** — async auth `{admin|token|anon}`; a token may
  only `POST /tasks/:name/run` its own task (`triggeredBy: 'token:<label>'`),
  CRUD at `/tokens`. Webhook secrets are write-only (`hasSecret`); rotation
  (`/webhooks/:id/rotate`, runtime only) keeps the previous secret for 24 h.
- **Surfaces**: admin API `/webhooks` CRUD + pause/resume/disable/enable/rotate
  + `/deliveries`; MCP 9 tools; UI webhooks + tokens pages; OpenAPI 30 paths
  with 3-level `securitySchemes`; docs for CLI, admin API, UI and tasks.

### Changed

- **Storage contract** (sqlite + mysql/pg migration v11 + mongo): webhook,
  delivery and trigger-token collections, `schedule_id` widened to 255, partial
  unique index for runtime webhooks (null `dedupKey`).
- **`@schedjs/daemon` depends on `@schedjs/mcp ^0.7.0`.**

## [0.60.0] — 2026-12-11

core 0.60.0 · storage-mongo 0.6.5 · storage-mysql 0.6.4 · storage-postgres 0.6.4 ·
admin-api 0.6.2 · mcp 0.6.5 · ui 0.4.2 · daemon 0.14.2 · cli 0.3.4

No silent dead task (issue:251). Three stalls on one prod tenant — a run hung
`running` for 7 days, the task stayed `paused`-then-resumed with `nextRunAt` in
the past, and nothing failed, ran or said so — shared a single shape: a run that
dies quietly holds the slot, and only a daemon restart broke the deadlock.

### Added

- **`Engine.runOrphanSweep()` + `orphanAfterMs`** — the watchdog now fails any
  `running`/`queued` run this process is not tracking, older than `orphanAfterMs`
  (default `lockTtlMs`), whose schedule lock is gone (the zombie reap clears it
  on the same pass) or has aged past `lockTtlMs`. Ownership is the lock: a live
  owner — this process or a peer replica, sync heartbeat or poll loop — keeps it
  fresh and is never swept. Each reaped run fires an `orphaned-run` engine event.
  A run with no schedule (manual trigger/retry) has no ownership signal and is
  never swept.

### Changed

- **An unset `timeoutMs` is no longer «forever».** The run ceiling is now one
  rule for sync and async runs: `> 0` = that deadline, `-1` = no ceiling
  (explicit opt-out), omitted = the engine's `pollTimeoutMs` (25 min by
  default). A wedged sync worker used to hang the whole tick loop; it now fails
  with `run timeout after Nms` (async keeps the `poll timeout` wording).
- **Resume re-plans overdue slots.** `resumeTask` / `resumeSchedule` (admin API,
  CLI) moved the flag back but left `nextRunAt` in the past, so the task read
  «active» and never fired. Both now share the engine's queue-resume rule: an
  overdue recurring slot moves to its next future window, `once` slots and
  pending retries stay due and play once, a locked slot is left to its owner,
  and the task row only ever moves forward.

## [0.59.1] — 2026-11-21

core 0.59.1 · storage-mongo 0.6.4 · storage-mysql 0.6.3 · storage-postgres 0.6.3 ·
admin-api 0.6.1 · mcp 0.6.4 · ui 0.4.2 · daemon 0.14.1 · cli 0.3.4

### Fixed

- **An async run's deadline no longer dies with its worker — or with the poll
  loop.** A run accepted by an http worker stayed `running` for 110 minutes when
  the worker container was recreated mid-run (a deploy): the new worker answered
  `404` on `statusUrl` and the task's `timeoutMs` (25 min) never fired. The
  ceiling used to be a check *inside* the async poll loop, so it died with
  whatever wedged that loop (a stuck poll request, a hung storage await) as
  surely as it died with the worker; only a manual cancel closed the run. The
  run now owns a deadline timer armed at acceptance, independent of the worker
  and of the poll loop; `timeoutMs: -1` still means «no ceiling». Three
  supporting fixes: the deadline check in the poll loop moved before the
  poll-interval gate (a worker-advertised `pollIntervalMs` can no longer
  postpone the verdict), a terminal write that throws releases the
  first-finisher claim and re-arms the deadline instead of wedging the run on
  `finishing` forever, and `cancelRun` shares one async-cancel path with the
  `cancel` overlap policy.

## [0.58.0] — 2026-11-19

core 0.58.0 · storage-mongo 0.6.2 · storage-mysql 0.6.1 · storage-postgres 0.6.1 ·
admin-api 0.5.1 · mcp 0.6.2 · ui 0.4.1 · daemon 0.13.5 · cli 0.3.2


### Added

- **Overlap policy `onOverlap`: `skip` | `queue` | `cancel`** (tasks.json, schedule
  entries, the admin API and `sched schedules`). One task must never run twice:
  schedule-fired runs are already serialized by the atomic schedule lock, but a
  *manual* run (API, dashboard, retry) takes no lock, so a due slot used to start a
  parallel copy. `skip` (default) drops the slot and reports one `overlap-skipped`
  event per series; `queue` plays it after the live run ends without a
  `missed-slot` alarm; `cancel` stops the live run first. Resolved like
  `retry`/`priority` — schedule entry, then task, then `skip`.
- **`startupGraceMs` / `--startup-grace SECONDS`** — a startup grace window: for
  the first N ms after the engine starts, due (catch-up) slots are held back
  instead of dispatched, and each one fires a `startup-deferred` engine event.
  The slot stays due — nothing is skipped — so the catch-up plays once when the
  window closes. Directly for hosts whose scheduler boots before the apps its
  http tasks call: a reboot no longer turns every overdue slot into a
  `run.failed` + `missed-slot` storm. Default `0` = off (historic behaviour).

### Changed

- **`Storage.refreshScheduleLock` returns `boolean`** — `true` = the lock was
  held and is extended, `false` = there was nothing to extend (never locked,
  already completed or reaped, unknown id). A custom storage adapter must return
  the boolean: the engine now reports `lock-refresh-missed` when an async run's
  lock disappears under a live run (previously indistinguishable from a healthy
  refresh). Returning nothing keeps working but never reports a lost lock.

### Fixed

- **A long async run no longer gets a parallel copy.** `timeoutMs: -1` disables
  the `pollTimeoutMs` ceiling, and nothing refreshed the schedule lock while a
  run sat in the poll queue — so the zombie watchdog reaped the lock every
  `lockTtlMs` and the next tick dispatched the same slot again (books
  2026-11-19: 11 overlapping `running` runs, `missed-slot` spam). The poll loop
  now refreshes the lock every `lockHeartbeatMs`, exactly like the sync
  heartbeat, so the watchdog only reaps genuinely dead processes.

## [0.57.0] — 2026-11-08

core 0.57.0 · storage-mongo 0.6.1 · storage-mysql 0.6.0 · storage-postgres 0.6.0 ·
admin-api 0.5.0 · mcp 0.6.1 · ui 0.4.1 · daemon 0.13.4 · cli 0.3.1

### Added

- **`disabledBy` — the reason a task or schedule is disabled.** `'sync'` means
  sync parked it because the rule left `tasks.json`; `'operator'` means someone
  stopped it by hand; `null` on rows created before this release (read as
  operator intent). Exposed by the admin API, the MCP schedule tools and the
  dashboard.
- **`effectiveStatus: 'disabled'`** — a disabled schedule, or a schedule whose
  task is disabled, is never reported as `active`. The dashboard shows ⛔ and
  `sched schedules` prints `disabled` in the PAUSED column.

### Changed

- **A rule that returns to `tasks.json` schedules again.** Sync disables a rule
  it finds missing from the file, and now clears that mark when the rule comes
  back — recomputing `nextRunAt` from now, with no catch-up burst. An operator
  stop is never cleared by sync. Previously a rule that briefly left the file
  stayed parked forever while the schedule list and the boot log still looked
  healthy.
- **Additive migrations only:** SQLite adds the column on open, MySQL and
  PostgreSQL run migration 9, MongoDB needs nothing. Rows parked by earlier
  releases carry no mark, so they are treated as operator intent and need one
  manual `enableTask`.

### Fixed

- Package build scripts call `yarn run -T tsc` instead of a bare `tsc`: on Linux
  the root `.bin` is not on `PATH`, so `yarn workspaces foreach … run build`
  failed with `command not found: tsc`.

## [0.56.0] — 2026-09-21

core 0.56.0 · storage-mongo 0.6.0 · storage-mysql 0.5.0 · storage-postgres 0.5.0 ·
admin-api 0.4.0 · mcp 0.6.0 · ui 0.4.0 · daemon 0.13.3 · cli 0.3.0

### Added

- **Pause the whole queue without stopping the daemon.** `engine.pause()` /
  `resume()` (`isPaused()`, `getPauseInfo()`) freeze claiming only: `tasks.json`
  sync, retention, the poll loop and alerts for runs already in flight keep
  working. Boot frozen with `createDaemon({ startPaused: true })` or
  `SCHED_START_PAUSED=1`. Resume is **skip, not catch-up** — a slot that came
  due during the pause moves to its next future slot, while overdue `once` and
  delayed runs play exactly once. Events `queue-paused` / `queue-resumed`
  (the latter carries `{ pausedMs, skippedSchedules, deferredRuns }`).
- **Queue control plane:** `GET /queue`, `POST /queue/pause|resume` (idempotent,
  never `409`), a `queue:` line in `sched status`, and `pause_queue` /
  `resume_queue` MCP tools.
- **Run filters:** `GET /runs?since=&until=&runner=` (ISO-8601 on the wire,
  relative forms such as `24h` in the CLI), `400` on an unparseable timestamp
  or unknown `status`, backed by `idx_runs_started` in every adapter.
- **Bulk operations:** `POST /runs/bulk/cancel|retry` return a partial result
  (`{ ok, failed: [{ id, reason }] }`) — never atomic, so one racing run cannot
  block the rest. `sched cancel <id...>` / `retry <id...>` exit `1` if any id
  failed.

### Changed

- Dashboard: run filters (task / since / until / runner, kept across paging),
  bulk cancel/retry with per-id reasons, and a queue widget in the header.

## [0.55.0] — 2026-09-20

core 0.55.0 · admin-api 0.3.3 · mcp 0.5.2 · daemon 0.13.2 · cli 0.2.0

### Added

- **Streak alerts (`AlertsConfig.onStreak`).** One `run.failed` per failure
  streak instead of one per failed run; a success emits `run.succeeded` with
  `previousFailures` (the "recovered" signal) and resets the streak. `onStreak:
  1` (default) keeps the old per-run behaviour. The streak lives in engine
  memory: a daemon restart forgets an open streak, so the next failure alerts
  again — an alert is never lost.
- `sched tasks` gained a FAILS column (per-task failure count, schedules
  included).

### Fixed

- `POST /tasks/:name/run` with invalid `data` answers `400` instead of `500`:
  admin-api and mcp no longer carry a duplicate copy of `@schedjs/core`, so
  `instanceof InputValidationError` works.

## [0.54.0] — 2026-09-19

core 0.54.0 · admin-api 0.3.2 · mcp 0.5.1 · storage-mongo 0.5.1 ·
storage-mysql 0.4.2 · storage-postgres 0.4.2 · ui 0.3.1 · daemon 0.13.1 ·
cli 0.1.2

First release published to the public npm registry.

- **MCP control plane:** the tool set grew from 9 to 18 — schedule CRUD
  (`get/create/update/pause/resume/delete_schedule`), run lifecycle
  (`cancel_run`, `retry_run`) and `delete_task`.
- **`inputSchema` in `TaskDefinition`:** declare the shape of run `data` as a
  JSON Schema subset (types, bounds, `enum`, `required`, `default`,
  `description`). The engine validates `data` on schedule create/update and
  `run_once` (400 with the offending paths), applies defaults, and the admin UI
  and MCP render forms from the schema.

> Earlier releases (`daemon@0.13.0`, `mcp@0.5.0`, `admin-api@0.3.1`,
> `storage-mysql@0.4.1`, `storage-postgres@0.4.1`) are broken on npm — their
> manifests leaked the `workspace:*` protocol and a fresh `npm i` fails on them.

## Earlier releases

- **Cancel-on-timeout (core 0.53.0).** A poll/run timeout no longer stops
  polling silently: when the worker advertised a `cancelUrl`, sched POSTs
  `{ runId }` to it before failing the timed-out run, so the worker halts at the
  next stage boundary instead of finishing destructive work after the failure
  was recorded. A failed cancel signal is appended to the run error. Workers
  without a `cancelUrl` keep the legacy semantics.
- **`sync.failed` alerts (core 0.52.0 / daemon 0.12.0).** tasks.json sync
  failures are reported over the alerts webhook (`onSyncFailed`, on by default):
  a dead storage pool means nothing schedules, so `run.failed` can never fire —
  sync health is the scheduler's own heartbeat. Fires once per failure streak,
  resets on heal.
- **Mongo reconnect ownership (storage-mongo 0.5.1).** The adapter, not the
  driver's SDAM, owns reconnection: every operation is wrapped, and a
  connection-class error forces a fresh topology (re-resolving DNS) with a
  bounded retry. Drivers can keep a closed connection for hours after the server
  is recreated — long enough to stop scheduling without any alert. Non-connection
  errors propagate unchanged.
- **`--retention-ttl 0` truly means "retention off"** — `0` reaches the engine as
  `retentionMs: 0` instead of being falsy-dropped and replaced by the default
  TTL, so old runs are no longer deleted with retention disabled.
- **`yarn publish:check`** — post-publish self-check (`npm view` plus
  `docker manifest inspect`) so artifacts that fail to reach a registry are
  caught automatically.

## 2026-08-23 — prod-cutover fixes (daemon 0.11.0 / core 0.50.x / storage-mongo 0.5.0)

First wave driven by production findings from a real deployment:

- **Crash resilience** — engine error boundary around dispatches; admin API
  catches handler errors; Mongo storage reconnects (`MONGO_RETRY_MS`).
- **Sort indexes** on `name` / `startedAt` for run listing.
- **`timeoutMs: -1`** = no timeout (per-task run deadline contract).
- **Log coercion** — run logs normalized to strings.
- **`--retention-ttl 0`** = retention off (the falsy-drop was fixed later — see the retention entry above).

## 2026-08-22 — dispatch view + daemon image from npm (daemon 0.10.x / core 0.49.0 / storage-* 0.4.0)

- **Dispatch view** — `triggerTask` / `retryRun` now apply per-run data/body
  overrides the same way scheduled dispatches do (previously manual/retry runs
  carried the raw task config).
- **`--storage` bridge** — the daemon selects its storage adapter from the CLI
  (`--storage mongo|mysql|postgres|<custom module>`); credentials come from env
  (`MONGO_URL` / `MYSQL_URL` / `PG_URL`), never from process arguments. BYO
  adapters via `createStorage(env)` helpers (`@sched/storage-*` 0.4.0).
- **Official Docker image built from npm** — `FROM @sched/daemon` composition,
  `docker-cli` included (Docker runner works inside the container).

## 2026-08-21 — cancellation that reaches the worker (core 0.47–0.48 / daemon 0.7–0.9)

- **`cancelUrl` channel** — async workers can opt into receiving a cancel
  signal: sched `POST`s `{runId}` to `cancelUrl` before finishing the run as
  cancelled. Without `cancelUrl`: legacy stop-polling (documented).
- **Cancel observability** — `[cancel]` log lines (`cancel-sent` / `cancel-ack`
  / `cancel-failed` / `cancel-no-channel`) for debugging.
- **Dispatcher fix** — the daemon now forwards cancel to the per-task runner
  (previously the cancel signal never left the daemon when the runner was
  wrapped by the dispatcher).

## 2026-08-20 — run deadlines + HTTP runner hardening (core 0.45–0.46 / daemon 0.6.0)

- **Per-task run deadline** (`timeoutMs`): `-1` = never auto-terminate
  (default when absent), `>0` = forced failure after N ms, `absent` = legacy.
  Storage schema migration to v6 (`timeout_ms`).
- **HTTP runner**:
  - Envelope responses from broken workers → run `failed` (not silent success).
  - Relative `statusUrl` resolves against `config.url`.
  - Transient poll errors (network / 5xx / 408 / 429) retried (2 × 500 ms).

## 2026-08-18 — control plane + CLI (admin-api 0.1.0 / cli 0.1.0 / daemon 0.3.x)

- Admin REST control plane extracted into `@sched/admin-api` (OpenAPI spec,
  typed client).
- Operator CLI `@sched/cli` (`sched status`), `schedd` entry junction-safe.
- Node engine floor raised to `>= 24` in the daemon wave (`>= 22.5` in core for
  `node:sqlite`).

## Earlier — foundations

- **Engine** (`@sched/core`): queue-based execution, retries with backoff,
  priority, run history, `onRunFinal` alerts, lock/heartbeat, live-sync
  recovery, internal/process runners.
- **Storages**: SQLite (default), MariaDB/MySQL, PostgreSQL, MongoDB — split
  into per-adapter packages with a shared contract suite.
- **Admin API** (`@sched/admin-api`): tasks/runs/schedules REST, Bearer auth,
  triggered-by forwarding.
- **MCP server** (`@sched/mcp`): 9 tools over the admin API, stdio + Streamable
  HTTP, `--readonly` guard.
- **Web UI** (`@sched/ui`): standalone `sched-ui serve`, embeddable web
  components.
- **Runner protocol**: request/response envelope, async runs via `statusUrl`
  polling, idempotency via `x-sched-run-id`, outbound auth (`x-sched-api-key`).
- **Docker / SSH / process runners**; `config.network` for Docker runner.
- **Docs**: Docus 5 site, `llms.txt` for AI agents, self-hosting + security guides.
