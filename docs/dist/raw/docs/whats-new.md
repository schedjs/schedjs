# What's new

Version history for sched, newest first. Versioning is **per-package** (monorepo),
so each wave lists the version matrix it shipped. The full, commit-level history
lives in the repository [`CHANGELOG.md`](https://github.com/schedjs/schedjs/blob/main/CHANGELOG.md).

## 2026-12-30 — admin UI tabs and outbound deep links (ui 1.3.1 / no other packages)

- **Pill tabs** — the Webhooks `Incoming | Outgoing` and Outgoing `Subscriptions | Deliveries | Events` tabs now render as pill tabs, with a tight layout next to the content card.
- **Direct outbound links** — opening or refreshing `/outbound/subscriptions`, `/outbound/deliveries/:id` or `/outbound/events` loads the admin app instead of answering `not found`.

## 2026-12-29 — outgoing webhooks (core 0.65.0 / storage-mongo 0.10.0 / storage-mysql 0.10.0 / storage-postgres 0.10.0 / admin-api 0.10.0 / mcp 0.9.0 / ui-headless 1.0.1 / ui 1.3.0 / daemon 0.17.1 / cli 0.4.4)

sched now pushes signed events to your endpoints.

- **12 event types** — run, schedule, queue, sync and subscription events with one flat JSON envelope; pick types and task/external-id globs per subscription.
- **Signed and durable** — Standard Webhooks v1 signatures (old secret valid 24 h after rotation), 10 attempts over 96 h, per-attempt timeouts, delivery and attempt logs.
- **Dead-letter queue** — inspect failed deliveries, resubmit or discard; 410 and repeated dead deliveries disable a subscription; terminal records are pruned after 30 days.
- **Try it** — `POST /api/outbound/subscriptions`, declare `subscriptions[]` in `tasks.json`, or use the Webhooks → Outgoing screens and the 14 new MCP tools.
- **Alerts moved to the same layer** — durable delivery with retries up to 96 h, plus `type`, `timestamp` and `scheduleId` fields in the payload.

## 2026-12-28 — 0.64.0 source ceilings enforced at run, per-source manifest limits (core 0.64.0 / storage-mongo 0.9.2 / storage-mysql 0.9.2 / storage-postgres 0.9.3 / admin-api 0.9.2 / mcp 0.8.2 / ui-headless 1.0.1 / ui 1.2.1 / daemon 0.16.5 / cli 0.4.3)

Source ceilings now hold at dispatch time.

- **maxParallelRuns** — caps in-flight (`running`/`queued`) runs of a source's tasks; the next dispatch is a terminal `failed` run with `ceiling: … maxParallelRuns` (no retry, runner not called); a finished run frees the slot.
- **Manifest limits** — a source may set tighter `ceiling.manifest.maxBytes` / `maxTasks` (subset of the global limits, `409` otherwise); global limits are enforced on every sync (`state=invalid`, `reason=limits`).
- **Run-start checks** — global ceiling, source ceiling and the source's `secretsAllowlist` apply to every dispatch; runner keys must fit the source type's matrix.
- **Serialized writes** — policy and source writes validate and write under one lock; `data.ceiling` is validated too.
- **Other fixes** — orphan sweep pages past 1000 tasks; the Sources screen is covered by the admin UI checks.

## 2026-12-28 — 0.63.2 filtered run counts with a table prefix (storage-postgres 0.9.2)

- **Filtered run count** — with `tablePrefix` set, the Postgres adapter's `countRuns` now counts rows in the prefixed table; before it queried `task_runs` directly and failed.

## 2026-12-27 — 0.63.1 table names for shared databases (core 0.63.1 / storage-* 0.9.1 / admin-api 0.9.1 / mcp 0.8.1 / daemon 0.16.4 / cli 0.4.2)

Keep sched's tables out of your own database namespace.

- **tablePrefix** on `createSqliteStorage`, `createPostgresStorage` and `createMysqlStorage` — every sched table and index name gets the prefix (`sched_secrets`, `sched_scheduled_tasks`), so your own `secrets` or `sessions` table no longer collides.
- **schema** on `createPostgresStorage` — put all sched tables in a dedicated PostgreSQL schema.
- Defaults unchanged: without these options sched uses the same table names as before.

## 2026-12-27 — 0.63.0 real run totals and clean sign-in (core 0.63.0 / storage-* 0.9.0 / admin-api 0.9.0 / daemon 0.16.3 / ui 1.2.0)

Honest pagination for run history and a sign-in form that always asks.

- **Run history totals** — `GET /runs` returns `total` (filtered count); the runs pager shows the real page count and row total.
- **No hidden key** — the admin UI no longer reads the old browser-stored token; sign in with login and password.

## 2026-12-27 — 0.62.2 email logins and TLS-proxy sign-in (admin-api 0.8.2 / daemon 0.16.2)

Sign in to the admin UI with a login and password behind a TLS-terminating proxy.

- **Email logins** — a user login may be an email address, next to the plain short form.
- **Proxy TLS opt-in** — `SCHED_ADMIN_PROXY_TLS=1` trusts `X-Forwarded-Proto: https` from the front proxy for the Secure cookie and the same-origin check.

## 2026-12-26 — 0.62.1 one API key prefix (admin-api 0.8.1 / cli 0.4.1 / daemon 0.16.1)

API keys now use one prefix, `sched_`, for trigger and role keys alike.

- **One key format** — every key is `sched_` followed by 32 random bytes in base64url; the type moved to the `scope` field of the key record.
- **Old keys keep working** — authentication looks up the sha256 of the whole token, so existing `sched_tk_` and `sched_ak_` keys are accepted until rotated.

## 2026-12-23 — 0.62.0 task sources and manifest v1 (core 0.62.0 / storage-mongo 0.8.0 / storage-mysql 0.8.0 / storage-postgres 0.8.0 / admin-api 0.8.0 / mcp 0.8.0 / ui 1.1.0 / daemon 0.16.0 / cli 0.4.0)

Task definitions can now come from external sources as `sched.manifest/v1` documents, next to `tasks.json`.

- **Sources** — register http, docker, process, ssh, mcp or in-process (`internal`) sources; tasks sync by digest, with pull, manual refresh and push tokens.
- **Runtime** — add or edit sources, schedules, ceilings, secrets and tokens without a restart; `ok` / `degraded` / `invalid` / `archived` states.
- **Ownership** — `config` follows the manifest; schedules belong to the operator, with drift accept/reject and pinning; removed tasks become orphaned.
- **Ceilings and secrets** — global and per-source ceilings, policy stored at runtime, write-only AES-256-GCM secret store with `secret:` refs.
- **Surfaces** — Admin API `/api/sources`, `/api/secrets`, `/api/policy`; MCP source tools; the Sources screen and task origin filter in the UI.

## 2026-12-19 — 1.0.0 admin UI on the registry (ui 1.0.0)

- **Breaking:** `@schedjs/ui@1.0.0` removes the Lit web components (`<sched-*>`) and the old HTML shell. `sched-ui serve` now ships a React admin app built from the registry items: run history with filters, expandable run logs, statuses, schedule cron previews, and queue pause/resume.
- **Migration:** install the registry items you need from `/ui` with the shadcn CLI (React and Vue bindings), or keep using `sched-ui serve --proxy` unchanged.
- **Standalone** still binds localhost, proxies `/api/*`, serves the bundle with `Cache-Control: no-store`, and supports `?api=`, `?token=` and `?refresh=`.
- **Embedded at a path:** relative asset URLs keep the built app working under any mount prefix.
- **Docs:** the Admin UI page documents the four modes: standalone, embedded at a path, registry components, custom UI on the Admin API.

## 2026-12-18 — 0.61.4 follow-up fixes (core 0.61.2 / storage-mongo 0.7.1 / storage-mysql 0.7.2 / storage-postgres 0.7.1 / admin-api 0.7.2 / mcp 0.7.1 / ui 0.5.3 / daemon 0.15.2 / cli 0.3.4)

- **GET /deliveries says when its run list is clipped** — rows carry `runIdsTruncated: true` past the 10 000-run cap.
- **MySQL v11 migration runs online** — widening `task_runs.schedule_id` avoids a table copy where the server supports it.
- **Ingress 413** drains at most 5 seconds, then cuts off a client that keeps streaming.
- **Dashboard** shows delivery run ids as copyable text (no dead `#run=` link).

## 2026-12-18 — 0.61.3 mcp repack (mcp 0.7.1)

`@schedjs/mcp@0.7.1` repacks against `@schedjs/core@0.61.2` so installs share one core copy.

## 2026-12-18 — 0.61.2 webhook hardening (core 0.61.2 / storage-mongo 0.7.1 / storage-mysql 0.7.1 / storage-postgres 0.7.1 / admin-api 0.7.1 / mcp 0.7.0 / ui 0.5.2 / daemon 0.15.1 / cli 0.3.4)

- **Storage** — webhook and delivery updates are atomic patch-only writes and never resurrect deleted rows; MySQL index and column-type fixes.
- **tasks.json sync** — `webhooks[]` env is resolved before any change; secret rotation keeps the 24 h overlap; invalid config keys are rejected.
- **Delivery engine** — a skipped delivery starts no run; failed completion/expiry paths retry or report; storage errors answer `503`.
- **Admin API and auth** — `PATCH` on file-managed webhooks is `400`; secret rotation is serialized; unknown-id requests always compute one HMAC baseline; `Bearer` is case-insensitive.
- **Ingress and daemon** — `413` checked before buffering; shutdown closes ingress before the database.
- **Dashboard** — journal/list load guards; secret plaintext cleared on revoke.

## 2026-12-18 — 0.61.1 sched-ui bin fix (core 0.61.0 / storage-* 0.7.0 / admin-api 0.7.0 / mcp 0.7.0 / ui 0.5.1 / daemon 0.15.0 / cli 0.3.4)

`sched-ui` did nothing on Linux when started through the npm `.bin` symlink; the entry check now compares real paths. `@schedjs/ui@0.5.0` is affected, 0.5.1 is the fix.

## 2026-12-18 — 0.61.0 inbound webhooks (core 0.61.0 / storage-mongo 0.7.0 / storage-mysql 0.7.0 / storage-postgres 0.7.0 / admin-api 0.7.0 / mcp 0.7.0 / ui 0.5.0 / daemon 0.15.0)

External events now drive tasks: a verified ingress listener turns a provider
webhook into a one-shot `wh:` run, with a delivery journal.

- **Ingress listener** — `--ingress-port` / `--ingress-host` (off by default) serves only `POST /hooks/:id` + `GET /health`; per-IP rate limit, 1 MB cap; generic/GitHub/Stripe/Telegram signatures.
- **Delivery journal** — duplicate → 200, filter miss → 202, schema mismatch → 422, accepted → 202 + scheduled run; kept 7 days (`deliveryRetentionMs`).
- **tasks.json webhooks** — provider, unique `dedupKey`, `${ENV}` secrets on the file path only; sync reconciles and mirrors pause/resume/disable/delete.
- **Mapping** — `applyTemplate` over the event body, `matchesFilter` (`equals|in|exists|prefix`) over body or headers.
- **Trigger tokens** — scoped to `POST /tasks/:name/run` of one task; webhook secrets are write-only and rotate with a 24 h overlap.
- **Surfaces** — admin API `/webhooks`, `/tokens`, `/deliveries`; MCP tools; UI pages; OpenAPI.

## 2026-12-11 — 0.60.0 no silent dead task (core 0.60.0 / storage-mongo 0.6.5 / storage-mysql 0.6.4 / storage-postgres 0.6.4 / admin-api 0.6.2 / mcp 0.6.5 / daemon 0.14.2)

Three silent stalls on one prod tenant (7 days, Ozon postings never written) had
one shape: **nothing failed, nothing ran, nothing said so**.

- **Orphan sweep — no restart required.** The watchdog now fails any
`running`/`queued` run left by a dead worker that this engine is not tracking
and that is older than `orphanAfterMs` (default `lockTtlMs`), emitting an
`orphaned-run` event. Before, a ghost run was recovered only at daemon start;
a long-lived process kept the corpse and the task never fired again.
`engine.runOrphanSweep()` runs one pass on demand.
- **An unset timeoutMs is no longer «forever».** The run ceiling is now one
rule for sync and async: `> 0` = that value, `-1` = no ceiling (explicit
opt-out), omitted = the engine's `pollTimeoutMs` (25 min by default). A wedged
sync worker used to hang the tick loop indefinitely.
- **Resume re-plans overdue slots.** `POST /tasks/:name/resume` and
`POST /schedules/:id/resume` moved the flag back but left `nextRunAt` in the
past, so the task read «active» and never ran. A resume now skips a missed
recurring window to the next future slot (same rule as a queue resume);
`once` slots and pending retries still play once.

## 2026-11-21 — 0.59.1 async run deadline wave (core 0.59.1 / storage-mongo 0.6.4 / storage-mysql 0.6.3 / storage-postgres 0.6.3 / admin-api 0.6.1 / mcp 0.6.4 / ui 0.4.2 / daemon 0.14.1 / cli 0.3.4)

An async run's deadline is now armed at acceptance and owned by the run itself,
independent of the worker and of the poll loop: a worker container recreated
mid-run (404 on `statusUrl`) no longer leaves the run `running` past
`timeoutMs`. `timeoutMs: -1` still disables the ceiling.

## 2026-11-19 — overlap policy, boot grace, lock truth (core 0.59.0 / storage-mongo 0.6.3 / storage-mysql 0.6.2 / storage-postgres 0.6.2 / admin-api 0.6.0 / mcp 0.6.3 / ui 0.4.2 / daemon 0.14.0 / cli 0.3.3)

- **onOverlap — one task never runs twice.** Schedule-fired runs were already
serialized by the atomic schedule lock, but a *manual* run (API, dashboard, a
retry) takes no lock, so a due slot used to start a parallel copy. `onOverlap`
decides: `skip` (default — drop the slot, one `overlap-skipped` event per
series), `queue` (play it after the live run ends, no `missed-slot` alarm),
`cancel` (stop the live run first). Resolved like `retry`/`priority`.
- **startupGraceMs / --startup-grace SECONDS — a reboot is not a failure
storm.** For the first N ms of ticking, overdue catch-up slots are held back
(`startup-deferred`) instead of fired at once: a host whose scheduler boots
before its apps no longer turns every overdue slot into `run.failed` +
`missed-slot`. Slots stay due — nothing is skipped. Default `0` = off.
- **A long async run keeps its lock.** The poll loop now refreshes the schedule
lock every `lockHeartbeatMs`, the way the sync heartbeat does, so a run living
past `lockTtlMs` (with `timeoutMs: -1` disabling the poll ceiling) no longer
gets a parallel copy from the zombie watchdog.
- **Storage.refreshScheduleLock returns boolean** — `true` = extended,
`false` = nothing to extend. The engine reports `lock-refresh-missed` once per
run when the lock is gone under a live run. Custom adapters should return it.

## 2026-10-31 — disable reason, sync un-parks a returned rule (core 0.57.0 / storage-mongo 0.6.1 / storage-mysql 0.6.0 / storage-postgres 0.6.0 / admin-api 0.5.0 / mcp 0.6.1 / ui 0.4.1 / daemon 0.13.4 / cli 0.3.1)

- **disabled now says WHY.** New field `disabledBy: 'sync' | 'operator'`
(`disabled_by` column; `null` on legacy rows) on both tasks and schedules.
`syncTasks` marks a rule it parked because it left `tasks.json` with
`disabledBy: 'sync'`, and an operator stop (`disableTask` / a hand-written
`disabled: true`) with `'operator'`. Unmarked rows count as operator intent —
the safe default.
- **A rule that returns to tasks.json ticks again.** Sync clears *only its
own* `disabled` mark when the rule comes back, and recomputes `nextRunAt` from
now (no catch-up burst). An operator stop survives any number of
remove/re-add cycles. Before this, a rule that briefly left the file stayed
parked **forever** while the list and the boot log (`6 rule(s)`) looked
healthy — the failure that silently stopped a whole fleet for 23 hours.
- **effectiveStatus cannot lie any more.** It gained `'disabled'` (the
schedule or its task is disabled) and it beats the pause values: a parked row
is never reported as `'active'`. The dashboard renders ⛔ and `sched schedules`
prints `disabled` in the PAUSED column instead of a green-looking `no`. See
[tasks → Sync semantics](tasks#sync-semantics) and
[admin-api → GET /schedules](admin-api#get-schedules).
- **Additive migrations only:** sqlite adds the column on open, mysql/postgres
run migration 9, mongo is schemaless. Zombie rows parked by pre-0.57.0
releases carry no mark and need one manual `enableTask`.

## 2026-09-21 — queue control, run window, bulk runs (core 0.56.0 / storage-mongo 0.6.0 / storage-mysql 0.5.0 / storage-postgres 0.5.0 / admin-api 0.4.0 / mcp 0.6.0 / daemon 0.13.3 / cli 0.3.0)

- **Pause the whole queue without stopping the daemon.** `engine.pause()` /
`resume()` (`isPaused()` / `getPauseInfo()`) freezes claiming and nothing else:
`tasks.json` sync, retention/prune, the async poll loop and alerts for runs
already in flight keep going, so a pause is a queue brake, not `docker stop`.
Boot frozen with `createDaemon({ startPaused: true })` or
`SCHED_START_PAUSED=1` (there is deliberately no `--start-paused` flag — one
switch, and compose/Portainer can pass an env where a flag cannot be appended).
Release is **skip, not catch-up**: a recurring slot that came due during the
pause moves to its next future slot with no `missed-slot` alert, while overdue
`once`/delayed runs and pending retries play exactly once. Events
`queue-paused` (`{ pausedAt, startPaused }`) and `queue-resumed` — the latter
carries the answer to "what did I miss": `{ pausedMs, skippedSchedules, deferredRuns }` (see [Self-hosting](self-hosting#pausing-the-queue)).
- **Queue control plane.** `GET /queue` → `{ paused, pausedAt, startPaused }`,
`POST /queue/pause|resume` → `200` and **idempotent** (never `409` — "bring
the queue to this state", not a conditional write); `sched status` prints a
`queue:` line (`active` / `paused (since …, start-paused)`); MCP gains
`pause_queue` / `resume_queue` (mutations, off under `--readonly`). Queue state
stays out of the open `GET /health`: liveness answers liveness.
- **Run filters — RunFilter += since / until / runner.**`GET /runs?since=&until=&runner=` (ISO-8601 on the wire;
`sched runs --since 24h --until 2h --runner docker` resolves the relative form
client-side), plus a fail-fast **400** on an unparseable timestamp or an
unknown `status` — `?status=bogus` used to return an empty list, which reads as
"no failures" over curl/MCP. The window is on `startedAt`, both bounds
inclusive, because that is the column `listRuns` orders by and it never drops
`queued`/`running` rows; the stated price is that a long run started *before*`since` is not listed even when it failed inside the window. Backed by
`idx_runs_started` in every adapter — idempotent DDL on open in sqlite, a v8
migration in mysql/postgres, and mongo reuses its existing `{ startedAt: -1 }`
index (walked in reverse).
- **Bulk cancel / retry.** `POST /runs/bulk/cancel|retry` with
`{ ids: [...] }` returns a **partial** result `{ ok, failed: [{ id, reason }] }`
— never atomic, so one racing cancel cannot block the other 99 — with reasons
`not-found | already-terminal | not-cancellable`, a `400` on an empty/unknown
body and **422** past 100 ids (a 5000-run operation is `prune`). The CLI takes
the same batch: `sched cancel <id...>` / `retry <id...>` exits **1** whenever
any id failed. MCP stays deliberate: no bulk tools — an agent loops
`cancel_run` / `retry_run`.
- **The same operations in the browser (@schedjs/ui 0.4.0).** The runs table
grew a filter row (`task` / `since` / `until` / `runner`, window on
`started_at`) that survives pagination, per-row checkboxes with header
**cancel** / **retry** over `POST /runs/bulk/cancel|retry` — the result line is
partial and honest (ok count plus every failed id with its reason, failed ids
stay ticked) — and a queue widget in the header (`queue: active` /
`queue: paused (since …)`) with one pause/resume button. See
[Admin UI](ui#runs-filters).

## 2026-09-20 — streak alerts (core 0.55.0 / admin-api 0.3.3 / mcp 0.5.2 / daemon 0.13.2 / cli 0.2.0)

- **alerts.onStreak — one alert per incident, not one per run.** A task that
keeps failing sends a single `run.failed` when the streak reaches
`onStreak` consecutive failures (payload carries `consecutiveFailures`); the
failures inside the streak stay silent, a success breaks the streak, and the
next incident alerts again. The recovery signal ("it let go") is a
`run.succeeded` payload carrying `previousFailures` — how many failures the
success ended (send it by adding `'succeeded'` to `on`). Default
`onStreak: 1` = every terminal failure alerts, i.e. exactly the behaviour
before this option, so an existing deployment is not silently re-tuned.
- **FAILS column in sched tasks and in the admin UI.** How many failed
completions a task has, without a single reminder: `onStreak` suppresses the
repeats, the human views keep the count visible (zero prints as `—`). The
number is **cumulative** — every failure of the row's life, not "how many runs
in a row are red" — and it is the **effective** count: the task row **plus its
schedule rows**, so a schedule-driven task (whose runtime state lives on the
schedule and whose task row never moves) no longer reads `—` while it is red.
The CLI aggregates by sweeping `GET /schedules`; `<sched-tasks>` does the same
in the browser. `--json` and the REST payloads are unchanged (they pass the
raw task records through, `failCount` included).
- **tasks.json alert validation, root block included.** The top-level `alerts`
block is now validated by the same rules as the per-task blocks (it used to be
cast through unchecked): `onStreak` must be an integer ≥ 1, `onSyncFailed` a
boolean, `on`/`onMissed`/`webhook` as before — a typo fails at load instead of
silently changing what alerts.

## 2026-09-19 — 0.54.0 first public npm release (core 0.54.0 / admin-api 0.3.2 / mcp 0.5.1 / storage-mongo 0.5.1 / storage-mysql 0.4.2 / storage-postgres 0.4.2 / ui 0.3.1 / daemon 0.13.1 / cli 0.1.2)

First wave published to the public npm registry: MCP tool set grew to 18
(schedule CRUD, run cancel/retry, delete_task) and `TaskDefinition.inputSchema`
declares the shape of run `data` (validated, defaults applied, UI/MCP forms).
Older npm versions with a leaked `workspace:*` dependency are broken there.

## 2026-08-26 — cancel-on-poll-timeout wave (core 0.53.0 / daemon 0.12.1)

- **Cancel-on-timeout** — a poll/run timeout is no longer a silent stop-polling:
when the accepted envelope advertised a `cancelUrl`, sched POSTs `{ runId }`
to the worker **before** failing the timed-out run, so the worker halts at the
next stage boundary instead of finishing destructive work after the `failed`
verdict was recorded. A failed cancel signal is appended to the run error
(`cancel signal failed: <reason>`). Workers without a `cancelUrl` keep the
legacy stop-polling semantics.

## 2026-08-25 — sync health + release hardening (core 0.52.0 / daemon 0.12.0 / storage-mongo 0.5.1)

- **Sync-health alerts (sync.failed)** — the daemon reports tasks.json sync
failures over the alerts webhook (`onSyncFailed`, default on): a dead storage
pool means nothing schedules, so `run.failed` alerts can never fire — sync
health is the scheduler's own heartbeat. Fires once per failure streak
(dedupe), resets on heal. Prod lesson 2026-08-24.
- **Mongo reconnect ownership** — the adapter, not the driver's SDAM, owns
reconnection: connection-class errors force a fresh topology
(`client.close()` + `client.connect()`) and retry (bounded, 2×).
- **Release hardening** — `--retention-ttl 0` truly means "retention off"
(previously `0` was falsy-dropped and the default TTL applied); `yarn publish:check` verifies artifacts reached the registry after publish; public
docs cleanup (README quick start, LICENSE MIT, CONTRIBUTING).

## 2026-08-23 — prod-cutover fixes (daemon 0.11.0 / core 0.50.x / storage-mongo 0.5.0)

First wave driven by production findings from a real deployment:

- **Crash resilience** — engine error boundary around dispatches; admin API
catches handler errors; Mongo storage reconnects (`MONGO_RETRY_MS`).
- **Sort indexes** on `name` / `startedAt` for run listing.
- **timeoutMs: -1** = no timeout (per-task run deadline contract).
- **Log coercion** — run logs normalized to strings.
- **--retention-ttl 0** = retention off.

## 2026-08-22 — dispatch view + daemon image from npm (daemon 0.10.x / core 0.49.0 / storage-* 0.4.0)

- **Dispatch view** — `triggerTask` / `retryRun` apply per-run data/body
overrides the same way scheduled dispatches do.
- **--storage bridge** — the daemon selects its storage adapter from the CLI
(`--storage mongo|mysql|postgres|<custom module>`); credentials come from env,
never from process arguments. BYO adapters via `createStorage(env)` helpers.
- **Official Docker image built from npm** — `FROM @sched/daemon` composition,
`docker-cli` included (Docker runner works inside the container).

## 2026-08-21 — cancellation that reaches the worker (core 0.47–0.48 / daemon 0.7–0.9)

- **cancelUrl channel** — async workers can opt into receiving a cancel
signal: sched `POST`s `{runId}` to `cancelUrl` before finishing the run as
cancelled. Without `cancelUrl`: legacy stop-polling (documented).
- **Cancel observability** — `[cancel]` log lines (`cancel-sent` / `cancel-ack`
/ `cancel-failed` / `cancel-no-channel`).
- **Dispatcher fix** — the daemon forwards cancel to the per-task runner
(previously the signal never left the daemon when the runner was wrapped).

## 2026-08-20 — run deadlines + HTTP runner hardening (core 0.45–0.46 / daemon 0.6.0)

- **Per-task run deadline** (`timeoutMs`): `-1` = never auto-terminate (default
when absent), `>0` = forced failure after N ms, `absent` = legacy. Storage
schema migration to v6 (`timeout_ms`).
- **HTTP runner**: envelope responses from broken workers → run `failed` (not
silent success); relative `statusUrl` resolves against `config.url`; transient
poll errors (network / 5xx / 408 / 429) retried (2 × 500 ms).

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
