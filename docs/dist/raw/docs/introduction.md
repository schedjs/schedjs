# Introduction

> What sched is and how it works

**sched** is a self-hosted, queue-based cron scheduler for Node.js: cron with
timezones and DST-safe next runs, reliable delivery, run history, task sources,
secrets, incoming and outgoing webhooks, an admin REST API and React admin UI,
a CLI and an MCP server.

## Why sched

"Fire and forget" is not enough for a scheduler. sched's promise — **the scheduler knows
everything about every run**:

- **Input** — with what parameters the task was invoked (`data`), validated against
the task's `inputSchema`
- **Progress** — 0–100 progress and captured stdout/stderr log
- **Outcome** — JSON result, error, artifacts (S3 keys, email receipts, URLs)
- **Lifecycle** — `queued → running → succeeded | failed | cancelled`, timestamps, duration

Runs survive restarts, stale locks are reaped, and every run is recorded in the
storage — SQLite by default, or MySQL/MariaDB, Postgres or Mongo when history must
live in an existing database (each is a separate adapter package, see
[Storage](storage)).

## Key features

- **Cron and schedules** — cron with timezone support (`tz`) and DST-safe
next-run calculation, human-readable rules (interval / once / cron), many
schedules per task, `dedupKey` upserts, `inputSchema` validation and defaults
- **Run history** (`RunRecord`): `data`, `result`, `error`, `progress`, `log`,
`artifacts`; filters by task/status/runner and `since`/`until` window
- **Pluggable storage** — SQLite first (in `@schedjs/core`), MySQL/MariaDB,
Postgres and Mongo as separate adapter packages, all with a contract
test-suite; `tablePrefix` (SQLite/MySQL/Postgres) and `schema` (Postgres) for
shared databases, plus a custom-adapter contract
- **Polyglot runners** — HTTP (sync or async with `statusUrl` polling), Docker,
process, SSH, MCP, in-process (`internal`), or a custom runner
- **Embedded mode** — schedule in-process functions with the internal runner; no
daemon, no Docker (see [quick start](quick-start#1-embedded-schedule-functions-in-process))
- **Reliability** — retries with backoff (`retry: { maxAttempts, backoffMs, multiplier }`), per-run deadline (`timeoutMs`, engine ceiling by default,
`-1` opts out), `cancelUrl` cancellation that reaches the worker,
`onOverlap: skip|queue|cancel`, `startupGraceMs` boot grace, orphan sweep,
whole-queue pause/resume (`SCHED_START_PAUSED`), idempotent dispatch via
`x-sched-run-id`, async runs via `202 accepted` + polling
- **Task sources** — import task definitions from external `sched.manifest/v1`
manifests (HTTP, Docker, process, SSH, MCP, internal) next to `tasks.json`;
sync by digest, drift accept/reject, pinning, runtime ceilings and an
AES-256-GCM secret store with write-only API and `secret:` / `env:` refs
(see [Task sources](sources), [Security](security))
- **Incoming webhooks** — opt-in ingress listener (`--ingress-port`) verifies
provider signatures (generic, GitHub, Stripe, Telegram) and turns each accepted
event into a scheduled run, with filter/template mapping, a delivery journal,
trigger tokens and secret rotation (see [Webhooks](webhooks))
- **Outgoing webhooks** — 12 event types (run, schedule, queue, sync,
subscription) signed with Standard Webhooks v1, durable deliveries with retries
(10 attempts / 96 h), a dead-letter queue with resubmit/discard, SSRF guard,
`subscriptions[]` in `tasks.json`, and the `alerts` block on the same layer
(see [Outgoing webhooks](outbound-webhooks))
- **Operations** — admin REST API with OpenAPI spec (`@schedjs/admin-api`),
React admin UI with Overview, Runs, Schedules, Tasks, Sources, Webhooks,
Tokens and Access screens (see [Admin UI](ui), [Admin API](admin-api)), operator
CLI (`sched`) + `schedd` daemon, and an MCP server with 58 tools (see
[MCP server](mcp))
- **Access control** — auth modes `users` (cookie login), `keys` (API keys),
`both`, `trusted-proxy` and explicit `none`; roles `viewer` / `operator` /
`admin`; audit log; write-only secrets and webhook keys

## Three ways to run

Pick by scale — the engine underneath is the same, so run history, retries and alerts
work on every path:

1. **Embedded** — schedule functions in-process, zero infra (SQLite file + handlers).
2. **Standalone daemon** — own process (`schedd`) with HTTP/Docker/process/SSH/MCP
workers, admin API, admin UI, alerts and outbound webhooks.
3. **Docker** — the daemon in a container, compose-friendly, self-hosting.

See [Quick start](quick-start) to run your first task on any of them.

sched is not the right tool for every scheduling problem. [Comparison](comparison) puts it
next to BullMQ (and BullMQ-Pro), Bull, Kue, Bee, pg-boss and Agenda and says where
it wins, where it loses, and what to use instead.

## Architecture

```text
tasks.json + task sources (sched.manifest/v1) — desired state
                    │ sync
                    ▼
   ┌────────────┐   tick/watchdog/poll    ┌───────────────────────────────┐
   │   Engine   │ ──────────────────────▶ │      Runners (execution)      │
   │ (scheduler)│   claim → run → record  │ http · docker · process · ssh │
   │            │                         │ mcp · internal · custom       │
   └─────┬──────┘                         └───────────────────────────────┘
         │ storage seam
         ▼
   ┌───────────────────────┐    ┌──────────────────────────────────────┐
   │        Storage        │    │  Daemon (schedd + Admin API + UI)    │
   │ sqlite/mysql/pg/mongo │    │ --admin-port · SCHED_ADMIN_KEY       │
   └───────────────────────┘    └──────────────────────────────────────┘
            ▲                              │
   incoming webhooks ──▶ one-shot runs      └─▶ outbound events → signed
   (ingress listener)                          webhooks (retries + DLQ)
```

- **Engine** — deterministic tick loop + zombie watchdog over the storage seam. Claims due
tasks, dispatches to the runner, records outcomes, reaps stale locks.
- **Runners** — own *how* a task runs: HTTP (request/response, sync or `accepted` +
poll), Docker, process, SSH, MCP, in-process function, or a custom runner.
- **Task sources** — pull `sched.manifest/v1` manifests (HTTP, Docker, process, SSH,
MCP, internal) into the same task store as `tasks.json`, with ceilings, drift
handling and secret refs.
- **Storage** — the `Storage` contract: tasks, runs, schedules, sources, secrets,
webhooks, outbound deliveries, users/keys/audit, locking. SQLite, MySQL/MariaDB,
Postgres and Mongo implement it.
- **Daemon** — loads `tasks.json` (desired state), syncs it, runs the engine, serves the
admin API, the web UI on top of it, and the optional ingress listener for
incoming webhooks.

## Where to go next

- [Comparison](comparison) — sched next to BullMQ, Agenda, pg-boss and friends
- [Quick start](quick-start) — run your first scheduled task in 3 minutes
- [Tasks](tasks) — the `tasks.json` format and scheduling
- [Runs](runs) — the run lifecycle and `RunRecord`
- [Runners](runners/http) — HTTP / Docker / process / SSH / MCP / internal / custom
- [Task sources](sources) — external manifests, ceilings and secrets
- [Webhooks](webhooks) — incoming webhooks and outgoing webhooks
- [Protocol](protocol) — the wire contract between sched and workers
- [Admin UI](ui) — standalone, embedded, registry components, custom UI
- [Admin API](admin-api) — REST contract and OpenAPI
- [CLI & daemon](cli) — `sched` and `schedd`
- [MCP server](mcp) — AI control plane with 58 tools
