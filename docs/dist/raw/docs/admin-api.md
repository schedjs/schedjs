# Admin API

> REST reference — health, runs, tasks, schedules, queue, webhooks, trigger tokens and deliveries

The daemon serves a small JSON API under `--admin-port` (mount point `/api`). Bearer auth
is required when `SCHED_ADMIN_KEY` is set:

```text
Authorization: Bearer <SCHED_ADMIN_KEY>
```

Unauthenticated requests get `401 { "error": "unauthorized" }`. When no key is configured,
the API is open (bind to a private host in that case).

**Exception: GET /health is always open** — even with a key configured, the health
probe answers without credentials (compose healthchecks / LB probes carry none, and the
payload has no secrets). Every other route 401s without the key.

**Three access levels** (also declared as `securitySchemes` in the OpenAPI spec):

<table>
<thead>
  <tr>
    <th>
      Level
    </th>
    
    <th>
      Credential
    </th>
    
    <th>
      Access
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      admin (<code>
        adminKey
      </code>
      
      )
    </td>
    
    <td>
      <code>
        Authorization: Bearer <SCHED_ADMIN_KEY>
      </code>
    </td>
    
    <td>
      every route
    </td>
  </tr>
  
  <tr>
    <td>
      trigger token (<code>
        triggerToken
      </code>
      
      )
    </td>
    
    <td>
      <code>
        Authorization: Bearer <plaintext from POST /tokens>
      </code>
    </td>
    
    <td>
      only <code>
        POST /tasks/{name}/run
      </code>
      
       of its own task; 403 on any other path/task or a paused/disabled task, 404 when the task is missing, 401 for expired/revoked/unknown tokens
    </td>
  </tr>
  
  <tr>
    <td>
      anonymous (<code>
        devOpen
      </code>
      
      )
    </td>
    
    <td>
      none
    </td>
    
    <td>
      <code>
        GET /health
      </code>
      
      , plus the whole API when <code>
        SCHED_ADMIN_KEY
      </code>
      
       is unset (dev mode, warned in the log)
    </td>
  </tr>
</tbody>
</table>

> **Machine-readable contract.** An OpenAPI 3.1 spec ships with the server package:
> `@schedjs/admin-api/openapi.json` — generate a client in any language with
> `openapi-generator` / `kiota` / fern. The spec is route-parity-tested against the
> router (every documented path is exercised; a removed route fails the suite).
> 
> **Download without running anything:** the same file is served by this docs site at
> [/openapi.json](/openapi.json) (byte-identical to the package spec, guarded by
> `packages/admin-api/test/ts-client-guard.test.ts`).
> 
> **Verified flavors:** Python (`openapi-generator` 7.24.0, suite
> 24/24 + smoke 19/19 against a live daemon) and TypeScript (`typescript-axios`,
> compiles clean under `tsc --strict`; pinned spec copies are byte-identical to the
> package one, guarded by `packages/admin-api/test/ts-client-guard.test.ts`). Two
> generator families over one spec — the 3.1 nullable unions
> (`type: [..., "null"]`) map to `string | null` in both.
> 
> **Generator-compatible shapes:****
> 
> - Mutations return **wrapped** records — `{ task }`, `{ run }`, `{ schedule }` —
> singular GETs return the bare record; the spec declares exactly that.
> - `Schedule` is a **flat output schema** (kind + optional cron/timezone/ms/at) —
> one-shot rules normalize to `{ kind: "once", at }`, intervals to `{ kind: "interval", ms }`.
> - No `const: true` / no oneOf+discriminator — constructs that make `openapi-generator`
> emit broken models (string-enums for booleans, `actual_instance=None`).
> - `GET /runs/{id}?logFromOffset=N` declares the incremental-chunk shape
> (`logChunk` + `logTotalLength` alongside the run).
> - Unknown top-level body fields on `POST /schedules` / `PATCH /schedules/{id}`
> are rejected with 400 (fail-fast) — a silent-ignored `dedupKey` used to create
> a duplicate schedule.

> **Cache control.** Every JSON response is sent with `Cache-Control: no-store` (and the
> artifact proxy with `no-cache`), so the browser never serves a cached snapshot of a run.
> The standalone UI (`sched-ui serve`) additionally forces `no-cache` on its `/api/*` proxy
> responses. If a browser still shows a stale list, hard-refresh (Ctrl+F5) once.

> The same API is available to embedded apps: `createAdminApi` from `@schedjs/admin-api`
> returns an `AdminApi` whose `handleRequest(req, res)` you can mount at any path
> (see [Admin UI](ui) § Embedded apps).

## Health

```text
GET /api/health   → { "ok": true, "uptimeMs": 1234, "version": "0.16.0" }
```

`version` is the daemon's own package version (falls back to `@schedjs/admin-api` for
embedded hosts — pass `version` to `createAdminApi` to override).

```json
{ "ok": true, "uptimeMs": 123456 }
```

## Queue (pause / resume)

```text
GET  /api/queue          → { "paused": false, "pausedAt": null, "startPaused": false }
POST /api/queue/pause    → { "ok": true, "paused": true,  "pausedAt": "2026-09-20T09:30:00.000Z" }
POST /api/queue/resume   → { "ok": true, "paused": false, "pausedAt": null }
```

Pausing stops the queue from claiming new work. It is a runtime kill-switch
owned by the engine, **not** persisted state — a restart without `startPaused`
is active again. While paused, `tasks.json` sync, retention/prune and alerts on
already-running work keep going. On resume, recurring schedules **skip** the
missed window (their `nextRunAt` moves to the next future slot — no catch-up
storm, no `missed-slot` alert); `once`/delayed runs and pending retries still
run, each exactly once.

- Both mutations are **idempotent**: `POST /queue/pause` on an already-paused
queue returns `200` with the **same** `pausedAt` (never `409`), and
`POST /queue/resume` on an active queue returns `200` with `paused: false`.
Think "bring the queue to this state", not a conditional write.
- `pausedAt` — ISO-8601 timestamp of when the freeze started (`null` when
active). With `SCHED_START_PAUSED=1` it is the process start time and
`startPaused` is `true` ("frozen since boot", not an operator command).
- Queue state is deliberately **not** part of the open `GET /health` payload —
`/health` answers liveness for compose/LB probes, not control-plane state.
- Embedded hosts that use `createAdminApi` without a queue accessor get `501`
(`queue control not configured`) — the routes never invent a fake state.

## Runs

```text
GET /runs?task=greet&status=failed&since=2026-09-19T00:00:00Z&until=2026-09-20T00:00:00Z&runner=docker&limit=20&offset=0
```

<table>
<thead>
  <tr>
    <th>
      Query
    </th>
    
    <th>
      Description
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        task
      </code>
    </td>
    
    <td>
      filter by task name
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        status
      </code>
    </td>
    
    <td>
      filter by status (<code>
        queued
      </code>
      
       / <code>
        running
      </code>
      
       / <code>
        succeeded
      </code>
      
       / <code>
        failed
      </code>
      
       / <code>
        cancelled
      </code>
      
      ); any other value → <strong>
        400
      </strong>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        since
      </code>
      
      , <code>
        until
      </code>
    </td>
    
    <td>
      start-time window on <code>
        startedAt
      </code>
      
      , <strong>
        ISO-8601, both bounds inclusive
      </strong>
      
      ; an unparseable timestamp → <strong>
        400
      </strong>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        runner
      </code>
    </td>
    
    <td>
      exact runner match (<code>
        docker
      </code>
      
      , <code>
        http
      </code>
      
      , <code>
        process
      </code>
      
      …)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        limit
      </code>
      
      , <code>
        offset
      </code>
    </td>
    
    <td>
      pagination
    </td>
  </tr>
</tbody>
</table>

The window is on `startedAt`, matching the fixed `startedAt DESC` order — a long
run that started before `since` is not in the window even if it failed inside it
(see [Runs → Filtering run history](runs#filtering-run-history)).

```json
{ "runs": [ { "id": "...", "taskName": "greet", "status": "failed", ... } ] }
```

```text
GET /runs/:id          → the RunRecord, or 404
GET /runs/:id?logFromOffset=N → { run, logChunk, logTotalLength } (incremental log read)
DELETE /runs/:id       → delete a finished run (404 unknown, 409 while active — cancel first)
POST /runs/:id/retry   → re-run a run (404 if unknown, 409 if its task is gone)
POST /runs/:id/cancel  → cancel an active run (404 unknown, 409 if already finished)
```

`GET /runs/:id?logFromOffset=N` reads the log **incrementally**:
instead of the full `log` snapshot, the response carries `logChunk` (the tail
starting at offset `N`) and `logTotalLength` (the current total), so a UI can
poll for growth while a run is still writing:

```text
GET /runs/ab12cd34?logFromOffset=64
→ { "id": "ab12cd34", ..., "log": null,
     "logChunk": "line2\nline3", "logTotalLength": 21 }
```

- Offset `0` → the whole log as a chunk (same content as the full `log`).
- Offset `≥ logTotalLength` → empty `logChunk` (the UI keeps polling).
- Without the parameter the response is unchanged (full `log` included).

### Manual retry

`POST /runs/:id/retry` executes the run again through its runner (like the task
actions below, it does not touch the schedule). The new run: `data` = the
original run's snapshot, `retryOf` = the original id, `trigger = 'manual'`,
`temporary` inherited from the original, `triggeredBy` fresh — who retries now
(null when the body omits it). The original run is left untouched for audit.
Chains are allowed — a retry can itself be retried.

Accepts an optional JSON body to name the retry actor:

```text
POST /runs/ab12cd34/retry
Content-Type: application/json
{ "triggeredBy": "boss@books" }
```

- `triggeredBy` — caller-supplied audit identity (string or null; absent/null =
anonymous). sched does not verify it — caller-declared, audit-grade not
auth-grade. Malformed / non-object body → `400`.

```text
POST /runs/ab12cd34/retry   → 200 { "run": { "id": "ef56…", "retryOf": "ab12cd34", "trigger": "manual", ... } }
```

### Cancel

`POST /runs/:id/cancel` stops an active run — the worker is
really stopped, not just re-labelled:

```text
POST /runs/ab12cd34/cancel   → 200 { "run": { "id": "ab12cd34", "status": "cancelled", ... } }
POST /runs/ab12cd34/cancel   → 409 (already succeeded/failed/cancelled)
POST /runs/nope/cancel       → 404
```

- `queued` (async, being polled) → the worker is told to stop first (when the
accepted envelope advertised a `cancelUrl`, sched POSTs `{ runId }` there — see
[Runner protocol → Cancel](protocol#cancel)); then dropped from the poll queue,
finished `cancelled`, schedule advanced, task lock released. A failed cancel
signal is recorded in the run's error (`cancel signal failed: <reason>`) — the
worker may still be running.
- `running` (sync, in flight) → the runner is aborted via `hooks.signal`
(see [Custom runners → hooks.signal](runners/custom#hookssignal-user-cancel));
the response is sent after the worker actually stopped.
- A terminal run cannot be cancelled (`409`).

`DELETE /runs/:id` refuses an **active** run (`409` — cancel it first); finished
runs delete normally.

### Bulk cancel / retry

```text
POST /runs/bulk/cancel   → { "ok": ["a1", "b2"], "failed": [ { "id": "c3", "reason": "already-terminal" } ] }
POST /runs/bulk/retry    → { "ok": ["a1"],       "failed": [ { "id": "zz", "reason": "not-found" } ] }
```

Body: `{ "ids": ["a1", "b2", "c3"] }` — explicit run ids only (no selectors in
v1; an unknown top-level field is a `400`).

- The result is **partial, never atomic**: every id is applied independently
through exactly the same logic as `POST /runs/:id/cancel|retry`, so a run that
raced with another cancel does not block the rest of the batch.
- `failed[].reason` ∈ `not-found` (unknown run id — or, for retry, the target's
task is gone) · `already-terminal` (cancel on a run that already
succeeded/failed/cancelled) · `not-cancellable` (the engine declined — the run
was not in flight — or the cancel signal left the run non-terminal).
- A missing or non-array `ids`, an empty `ids` array, or a non-string/empty
element inside it → `400`.
- More than **100** ids → `422` with the count: a 5000-run operation is
`prune`, not a bulk call. Split the batch.
- Route order matters: `/runs/bulk/cancel` is a distinct route — it is never
interpreted as the id literally named `bulk`.

## Tasks

```text
GET /tasks?limit=&offset=   → { "tasks": [...] } (name ASC, limit capped at 1000)
GET /tasks/:name            → one task, or 404
POST /tasks                 → create/upsert a task, returns { task } (201 created / 200 updated)
```

### Runtime registration — POST /tasks

Creates a task, or **upserts** an existing one (same semantics as `tasks.json` sync —
the body is a full `TaskDefinition`, validated eagerly with the same fail-fast rules):

```text
POST /tasks
Content-Type: application/json

{
  "name": "generate-thumbnail",
  "runner": "http",
  "schedules": [{ "cron": "0 9 * * *" }],
  "config": { "url": "http://worker/thumbnails", "method": "POST" }
}

→ 201

{ "task": { "name": "generate-thumbnail", ..., "nextRunAt": "..." } }
```

- No daemon restart needed — the task is live immediately (a second POST with the same
name updates it in place; schedule change recomputes `nextRunAt` from now).
- Runtime state is preserved on upsert: `paused`, `failCount`, `retryCount`, `disabled`
and `nextRunAt` (unless the schedule changed) are never reset.
- Validation failures → `400` with the same messages `tasks.json` uses (fail-fast — a
typo must not become silent failed runs). Malformed / non-object body → `400`.
- `tasks.json` remains the source of truth for *declared* tasks; a task **removed**
from the file gets **disabled** by the next sync (see
[Tasks → Sync semantics](tasks#sync-semantics)). Runtime-registered tasks
(`fileManaged: false`) are **never** disabled by sync — they live until removed
via `DELETE /tasks/:name`.
- Embedded callers can register without HTTP: `upsertTaskDefinition(storage, def, now)`
(exported from `@schedjs/core`).

Actions (ad-hoc, do not touch the schedule):

```text
POST /tasks/:name/run      → trigger the task now (engine.triggerTask), returns { run }
DELETE /tasks/:name        → remove a task (204), unknown → 404 (runtime tasks live until deleted)
POST /tasks/:name/pause    → pause the task
POST /tasks/:name/resume   → resume the task
```

`resume` re-plans the overdue slots of that task's schedules the way a queue
resume does: a recurring slot that came due while the task was paused moves to
the next **future** one (no catch-up storm), while a `once` slot or a pending
retry stays due and plays once (a schedule with `nextRunAt: null` — one-shot
already fired — stays as is). Without this a resume left `nextRunAt` in the
past and the task never fired again (issue:251).

`triggerTask` executes immediately through the runner and records run history — it works
for paused/disabled tasks too (explicit manual trigger). A manual run updates the task's
`lastRunId`/`lastRunAt` but never touches the schedule (`nextRunAt` stays put).

> The call **blocks until the run finishes** for sync runners — the response is the
> terminal run. For long sync runs use a scheduled interval (or an async runner)
> if you need the HTTP call to return promptly.

`POST /tasks/:name/run` accepts an optional JSON body to pick the run's retention class,
name the caller, and override its parameters (otherwise the run is `temporary: false`,
`triggeredBy: null` with the task's default `config.data`):

```text
POST /tasks/:name/run
Content-Type: application/json
{ "temporary": true, "triggeredBy": "boss@books", "data": { "videoId": "v-42" } }
```

- `temporary: true` → short retention class (24h TTL, see [Runs → Retention](runs#retention)).
- `data` → merged over the task's default `config.data` (`{ ...config.data, ...data }`).
The worker is dispatched with the merged payload — the override reaches the
run's execution, not just the audit record.
- `triggeredBy` → caller-supplied audit identity (string or null; absent/null =
anonymous). sched is identity-agnostic — it does not verify the value
(caller-declared, audit-grade not auth-grade); embedded callers pass it to
`triggerTask(name, { triggeredBy })` directly.
- Malformed / non-object body → `400`.

> `POST /tasks/:name/schedule` is **removed**: it answers `404` pointing at
> `POST /schedules` below. Imperative schedules are created there — one schedule
> per rule, each with its own data/policy.

## Schedules (schedule-as-entity)

```text
POST   /schedules                → create/upsert, { schedule } — 201 created / 200 updated
GET    /schedules?limit=&offset= → { schedules } (id ASC, limit capped at 1000)
GET    /schedules/:id            → ScheduleRecord | 404
DELETE /schedules/:id            → 204 | 404 (remove a schedule; runs keep their history)
POST   /schedules/:id/pause      → { ok } | 404
POST   /schedules/:id/resume     → { ok } | 404
```

A **schedule** is one firing rule of a task with its own `data`/policy — the
entity that replaced the task's single `schedule` field (one task, one
schedule per channel).

### POST /schedules

```text
POST /schedules
Content-Type: application/json

{
  "taskName": "sync-channel-stats",
  "schedule": {
    "cron": "0 9 * * *",
    "data": { "channelId": "UC-ada" },
    "externalId": "ada",
    "dedupKey": "channel-ada"
  }
}

→ 201

{
  "schedule": {
    "id": "...uuid...",
    "taskName": "sync-channel-stats",
    "schedule": { "cron": "0 9 * * *" },
    "tz": "UTC",
    "data": { "channelId": "UC-ada" },
    "nextRunAt": "...",
    "fileManaged": false,
    ...
  }
}
```

- Body: `{ taskName, schedule: { cron | interval | once, timezone?, data?, externalId?, dedupKey?, retry?, priority? }, tz? }` — the `schedule` object is the same shape as a
`tasks.json` schedules element. `tz` defaults to the **task's** timezone; an inner
`timezone` on cron overrides it.
- **dedupKey is the idempotent upsert handle**: a second POST with the same key updates
the existing schedule in place (its id is preserved) and answers `200`; a fresh schedule
answers `201`. Without a `dedupKey` every POST creates a new schedule.
- Validation is identical to `tasks.json` (fail-fast): unknown task → `404`; a malformed
schedule, bad tz, invalid policy → `400`.
- Created schedules are **runtime-owned** (`fileManaged: false`) — sync never disables
them; remove one with `DELETE /schedules/:id`.

### GET /schedules

Returns every schedule as a first-class row: `id/taskName/schedule/tz/data/externalId/ dedupKey/nextRunAt/lastRunAt/lastRunId/failCount/retryCount/priority/retry/paused/disabled/disabledBy`
plus two resolved fields (no N+1 — three reads total). `disabledBy` records **why** a
row is disabled: `'sync'` (parked because the rule left `tasks.json` — sync clears it
when the rule returns) or `'operator'` (an explicit hand-stop — sync never clears it);
`null` = no reason recorded (legacy rows, enabled rows).

- `lastRunStatus` — how the schedule's most recent run ended (`null` when it has no run,
or its last run fell out of the recent window; listRuns is recent-first, capped at 1000).
- `effectiveStatus` — the **AND-semantics made visible**: `'disabled'` (the schedule or
its task is disabled — a parked rule is never reported as `active`),
`'paused-task'` (the family stop holds), `'paused-schedule'` (only this instance), or
`'active'`. The UI renders 🔴 for paused-task, 🟡 for paused-schedule and ⛔ for
disabled, so "I resumed it and it is still silent" never happens.

```json
{
  "schedules": [
    { "id": "channel-ada", "taskName": "sync-channel-stats", "schedule": { "cron": "0 9 * * *" },
      "tz": "UTC", "data": { "channelId": "UC-ada" }, "nextRunAt": "...", "lastRunAt": null,
      "lastRunId": null, "lastRunStatus": null, "failCount": 0, "retryCount": 0,
      "priority": 0, "retry": null, "paused": false, "disabled": false,
      "disabledBy": null, "effectiveStatus": "active" }
  ]
}
```

`GET /schedules/:id` returns the same shape for one schedule (with `effectiveStatus`);
`PATCH /schedules/:id` edits a schedule **in place** (partial merge — only the
fields present in the body change; an explicit `null` clears, an absent field
keeps its current value). `nextRunAt` recomputes from now when the rule or the
effective tz changed; runtime state (lock, fail count, retry count, last run) is
preserved. Body: `{ schedule: { cron | interval | once, timezone?, data?, externalId?, dedupKey?, retry?, priority? }, tz? }` — same entry shape as
`POST /schedules`, so a rule-only patch like `{ "schedule": { "cron": "0 9 * * *" } }`
updates the rule and leaves `data`/`dedupKey`/`retry` untouched. 404 on unknown
id, 400 on a bad rule/tz.

`DELETE /schedules/:id` removes the schedule but **keeps its runs** — the audit trail
survives. `POST /schedules/:id/pause|resume` toggles only the schedule-level flag
(`pauseTask` remains the family stop). Like the task-level resume, a schedule
`resume` re-plans that schedule's overdue slot to the next future one (a
schedule with `nextRunAt: null` stays as is).

## Webhooks

Incoming webhooks declared in `tasks.json` (`webhooks[]`) or created at runtime
via the admin API. Secret values are **write-only**: every response goes through
the sanitizer and carries `hasSecret` + `previousSecretExpiresAt` instead of
`secret`/`previousSecret`.

<table>
<thead>
  <tr>
    <th>
      Route
    </th>
    
    <th>
      Description
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        GET /webhooks?limit=&offset=
      </code>
    </td>
    
    <td>
      list webhooks, ordered by id (secrets stripped)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        POST /webhooks
      </code>
    </td>
    
    <td>
      create a runtime webhook — <code>
        id = randomUUID()
      </code>
      
      ; body <code>
        { taskName, provider, secret, providerConfig?, filter?, template?, previousSecret?, priority?, retry?, dedupKey? }
      </code>
      
      ; <code>
        provider
      </code>
      
       ∈ `generic
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        GET /webhooks/:id
      </code>
    </td>
    
    <td>
      one webhook (sanitized)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        PATCH /webhooks/:id
      </code>
    </td>
    
    <td>
      partial merge of the declarative fields (same validation as create; <code>
        secret
      </code>
      
      /<code>
        previousSecret
      </code>
      
       write-only; unknown fields → 400)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        DELETE /webhooks/:id
      </code>
    </td>
    
    <td>
      delete — pending slots are retired (<code>
        skipped
      </code>
      
       + <code>
        reasonCode: 'slot-deleted'
      </code>
      
      ) and deleted; 204
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        POST /webhooks/:id/rotate
      </code>
    </td>
    
    <td>
      runtime only: <code>
        secret ← new
      </code>
      
      , <code>
        previousSecret ← old
      </code>
      
      , <code>
        previousSecretExpiresAt = now + 24h
      </code>
      
       in one write; file-managed → <code>
        400 { error: 'file-managed' }
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        POST /webhooks/:id/pause|resume|disable|enable
      </code>
    </td>
    
    <td>
      state transitions mirrored to the derived slots via <code>
        mirrorWebhookState
      </code>
      
      : pause → slots wait, resume → fire; disable → CAS <code>
        scheduled → skipped('webhook-disabled')
      </code>
      
       + slots deleted; enable never resurrects deleted slots
    </td>
  </tr>
</tbody>
</table>

Derived slots live in the schedule table as `wh:<webhookId>:<deliveryId>`, are
`fileManaged: false` (sync never disables them) and are retired only on terminal
completion / skip branches / webhook delete (at-least-once on crash).

## Trigger tokens

<table>
<thead>
  <tr>
    <th>
      Route
    </th>
    
    <th>
      Description
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        POST /tokens
      </code>
    </td>
    
    <td>
      create — body <code>
        { taskName, label, expiresAt? }
      </code>
      
       → 201 <code>
        { token, plaintext }
      </code>
      
      ; plaintext is returned <strong>
        once
      </strong>
      
      , storage keeps sha256 only
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        GET /tokens?limit=&offset=
      </code>
    </td>
    
    <td>
      metadata only (no plaintext, no hash)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        POST /tokens/:id/revoke
      </code>
    </td>
    
    <td>
      revoke immediately (→ 401 on the next call)
    </td>
  </tr>
</tbody>
</table>

A token may only call `POST /tasks/{name}/run` for its own task (name decoded
from the path): other path/task → 403, paused/disabled own task → 403, missing
task → 404, bad/expired/revoked token → 401. `triggeredBy` becomes
`token:<label>` (a body `triggeredBy` is ignored) and `lastUsedAt` is touched
best-effort.

## Deliveries

`GET /deliveries?webhookId=&status=&limit=&offset=` — read-only journal of
accepted webhooks, newest first. `status` ∈ `scheduled|dispatched|filtered|rejected|skipped|failed`
(bad value → 400). Each row is a `DeliveryRecord` plus `runIds` — the projection
`listRuns({ scheduleId })` computed on read (never stored) — and
`runIdsTruncated`: `true` when the projection hit its 10 000-run cap and more
runs exist for that derived slot. Typical verdicts:
`filtered` (filter not matched, 202), `rejected` (`bad-schema` inputSchema
mismatch, 422), `skipped` (`webhook-disabled` / `slot-deleted`), `failed`
(`task-missing` / `task-disabled`), `scheduled` → `dispatched`. Terminal
deliveries keep at most 64 KB of payload (64 KB cap applied in the same CAS
patch); retention prunes terminal deliveries without a slot after 7 days
(`deliveryRetentionMs`).

## Ingress listener (incoming webhooks)

Enabled only with `--ingress-port` (and `--ingress-host`, default `127.0.0.1`) —
it is a **separate HTTP listener**, not part of the admin API (the admin API has
no `/hooks/:id` route and answers 404 there). It serves exactly:

- `POST /hooks/:id` — incoming provider webhook
- `GET /health` — liveness; answered before the rate limiter (probes are never
throttled)

The rate limiter keys on the socket's `remoteAddress`; `X-Forwarded-For` is
deliberately **not** trusted (put a reverse proxy in front and rate-limit /
forward at the edge if you need client-IP buckets). A `413` answers and drains the
upload for at most 5 seconds (enough for the client to read the response; a
client that keeps streaming forever is cut off).

Request handling order and codes:

<table>
<thead>
  <tr>
    <th>
      Code
    </th>
    
    <th>
      When
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        413
      </code>
    </td>
    
    <td>
      body > 1 MB — checked from <code>
        Content-Length
      </code>
      
       before reading and enforced on the stream (<code>
        --ingress-port
      </code>
      
       limit is per request)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        429
      </code>
      
       + <code>
        Retry-After
      </code>
    </td>
    
    <td>
      per-IP token bucket exhausted — checked <strong>
        before
      </strong>
      
       webhook lookup/body read (unknown ids cost a bucket slot, no storage read, no record)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        401
      </code>
    </td>
    
    <td>
      unknown/disabled/deleted webhook id OR bad signature — identical body and timing (dummy-secret HMAC for unknown ids), nothing recorded
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        400
      </code>
    </td>
    
    <td>
      invalid JSON body, or missing/malformed delivery id
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        200
      </code>
    </td>
    
    <td>
      duplicate delivery id (already accepted)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        202
      </code>
    </td>
    
    <td>
      accepted: <code>
        scheduled
      </code>
      
       (slot created) or <code>
        filtered
      </code>
      
       (filter did not match, no slot)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        422
      </code>
    </td>
    
    <td>
      mapped <code>
        data
      </code>
      
       fails the task's <code>
        inputSchema
      </code>
      
       — delivery stored <code>
        rejected
      </code>
      
       with <code>
        reasonCode: 'bad-schema'
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        503
      </code>
    </td>
    
    <td>
      storage failure creating the derived slot — delivery stays <code>
        scheduled
      </code>
      
       with <code>
        reasonCode: 'storage-error'
      </code>
      
      ; retries/reaper recover
    </td>
  </tr>
</tbody>
</table>

Signature verification runs over the **raw body** (before JSON.parse):
`generic` → `X-Sched-Signature-256: sha256=<hex>`; `github` →
`X-Hub-Signature-256: sha256=<hex>`; `stripe` → `Stripe-Signature: t=<unix>,v1=<hex>[,v1=…]` over `<t>.<rawBody>` with a replay tolerance
(`providerConfig.toleranceSeconds`, default 300 s); `telegram` → constant-time
`X-Telegram-Bot-Api-Secret-Token`. A duplicate signature header is rejected.
Delivery ids: `generic` — `X-Sched-Delivery-Id`, `github` — `X-GitHub-Delivery`,
`stripe` — `event.id`, `telegram` — `update_id` (empty / >128 chars / outside
`[A-Za-z0-9_.:-]` → 400). After rotation the previous secret is accepted only
until `previousSecretExpiresAt`.

## Errors

- `404` — unknown resource
- `405` — method not allowed on a route
- `500` — internal error with the message in `{ "error": "..." }`
