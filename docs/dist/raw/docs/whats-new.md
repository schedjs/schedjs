# What's new

Version history for sched, newest first. Versioning is **per-package** (monorepo),
so each wave lists the version matrix it shipped. The full, commit-level history
lives in the repository [`CHANGELOG.md`](https://github.com/schedjs/schedjs/blob/main/CHANGELOG.md).

## 0.61.0 — inbound webhooks (2026-12-18) (core 0.61.0 / storage-mongo 0.7.0 / storage-mysql 0.7.0 / storage-postgres 0.7.0 / admin-api 0.7.0 / mcp 0.7.0 / ui 0.5.0 / daemon 0.15.0)

External events now drive tasks: a verified ingress listener turns a provider
webhook into a one-shot `wh:` run, with a delivery journal to see what happened.

- **Ingress listener** — `--ingress-port` / `--ingress-host` (off by default)
serves only `POST /hooks/:id` + `GET /health`; per-IP rate limit, 1 MB body
cap. Signatures: generic, GitHub, Stripe (timestamp tolerance), Telegram.
- **Delivery journal** — duplicate → 200, filter miss → 202, schema mismatch →
422, accepted → 202 + scheduled derived slot. Deliveries are kept 7 days by
default (`deliveryRetentionMs`).
- **tasks.json webhooks** — provider, required unique `dedupKey` (id is
derived), `${ENV}` secrets resolved on the file path only; `syncTasks`
reconciles and mirrors pause/resume/disable/delete to pending deliveries.
- **Mapping** — `applyTemplate` over the event body, `matchesFilter`
(`equals|in|exists|prefix`) over body or headers, validators.
- **Trigger tokens** — scoped to `POST /tasks/:name/run` of one task; webhook
secrets are write-only and rotate without downtime (24 h overlap window).
- **Surfaces** — admin API `/webhooks`, `/tokens`, `/deliveries`; MCP tools;
dashboard pages; OpenAPI 30 paths.

## 0.60.0 — no silent dead task (2026-12-11) (core 0.60.0 / storage-mongo 0.6.5 / storage-mysql 0.6.4 / storage-postgres 0.6.4 / admin-api 0.6.2 / mcp 0.6.5 / daemon 0.14.2)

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

## In development — inputSchema (core)

- **inputSchema in TaskDefinition** — declare the shape of run `data`
(tenant parameters) as a JSON Schema subset: types, `min`/`max`, `minLength`/
`maxLength`, `minItems`/`maxItems`, `enum`, `required`, `default` and
`description`. The engine validates `data` at `create_schedule` /
`update_schedule` / `run_once` (400 with detailed issues), applies defaults,
and the admin UI / MCP render forms from the schema (trigger.dev model).
`input_schema` is persisted on the task row (sqlite v0.9, mysql/pg v7; mongo
is schemaless).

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
