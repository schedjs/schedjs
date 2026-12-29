# Tasks

> The tasks.json format — schedules, runners, config

Tasks are defined in a `tasks.json` file — the **desired-state contract**. The daemon
syncs it into storage on start: tasks that exist in the file are created/updated, removed
tasks are disabled.

## Structure

```json
{
  "tasks": [
    {
      "name": "publish-video",
      "runner": "http",
      "label": "Publish video",
      "description": "Publishes the rendered video to the platform",
      "schedules": [{ "cron": "0 9 * * *", "timezone": "Europe/Berlin" }],
      "config": {
        "url": "https://studio.example.com/api/publish",
        "method": "POST",
        "auth": { "apiKey": "secret" }
      }
    }
  ],
  "alerts": {
    "on": ["failed"],
    "onMissed": true,
    "onStreak": 1,
    "webhook": {
      "url": "https://hooks.example.com/ops",
      "secret": "whsec_…"
    }
  }
}
```

The file has the top-level blocks `tasks` (the definitions), optional `runners`
(sandbox ceilings — the **first-run seed** of the runtime ceiling policy, see
[Runtime ceiling policy](#runtime-ceiling-policy)), optional `alerts`
(platform-level status webhooks — see [Self-hosting → Status alerts](self-hosting#status-alerts))
and optional `subscriptions` (file-managed outgoing webhook subscriptions — see
[Outgoing subscriptions](#outgoing-subscriptions-subscriptions)).
A programmatic `createDaemon({ alerts })` option overrides the file's `alerts` block.

### Per-task alert routing

The root `alerts` block is the **channel + defaults** for the whole daemon. A task can
**override its routing** with its own `alerts` block — field-wise merge over the root,
**the task wins, arrays replace** (they are never concatenated):

```json
{
  "tasks": [
    {
      "name": "publish-video",
      "runner": "http",
      "alerts": { "on": ["failed"] }
    },
    {
      "name": "generate-thumbnail",
      "runner": "internal",
      "alerts": { "on": [] },
      "schedules": [{ "cron": "0 2 * * *" }]
    }
  ],
  "alerts": {
    "on": ["failed"],
    "onMissed": true,
    "webhook": { "url": "https://hooks.example.com/ops", "secret": "whsec_…" }
  }
}
```

- `generate-thumbnail` has `alerts.on: []` — a failing cosmetic run stays silent,
while `publish-video` (no override) keeps the root default `on: ["failed"]`.
- `alerts.onMissed: false` opts a task out of [missed-slot](self-hosting#status-alerts)
alerts; `alerts.webhook` routes that task to a **different channel** (e.g. a critical
task pages PagerDuty while the rest go to Slack). `alerts.onStreak: N` alerts once per
N-failure streak instead of once per failure (default `1` = every terminal failure) —
see [Self-hosting → Status alerts](self-hosting#status-alerts) for the recovery
("it let go") signal.
- A task without an `alerts` block uses the root defaults — no behavior change.
- Malformed `alerts` (bad status, non-boolean `onMissed`/`onSyncFailed`, `onStreak`
that is not an integer ≥ 1, webhook without a string `url`) fails at load, not on
runs — in the root block and in a per-task block alike.
- **Delivery** — alerts are durable outgoing webhook preset subscriptions
(`preset: 'alerts'`): the root `alerts` block becomes the `alerts` preset, a task
with its own `alerts.webhook` becomes `alerts:<sha256(taskName)[:16]>`. They are
file-managed (`409 file-managed` for API mutations), retry 10 times over up to
96 h, keep a delivery journal/DLQ with resubmit/discard, and send the legacy
`X-Sched-Signature-256` header when `alerts.webhook.secret` is configured. See
[Outgoing webhooks → Alerts preset](outbound-webhooks#alerts-preset-subscriptions).

## Priority, retry and the run deadline

Three engine-level fields control *how* a task runs — they work with every runner.

### Run deadline (`timeoutMs`)

Force-termination contract: after how long may sched give up on a run that isn't
finishing on its own.

| Value | Meaning |
|---|---|---|
| *(omitted)* | **The engine ceiling applies** — `pollTimeoutMs` (25 min by default) caps the run for both sync and async runners. This is the guard against a worker that goes silent (issue:251: an unset `timeoutMs` used to mean «forever», and one wedged worker froze its task for days) |
| `-1` | **Never auto-terminate** — an explicit opt-out from every ceiling. The run lives until it finishes or is manually cancelled (`POST /runs/:id/cancel`). For long pipelines that may go silent for hours |
| `> 0` | Force-fail the run this many **milliseconds** after it starts (sync: abort via the runner's signal; async: the engine's own deadline timer, which does not depend on the worker or the poll loop) |

```json
{ "name": "ozon-seller-pipeline", "timeoutMs": -1, "config": { "url": "http://worker/run" } }
```

`timeoutMs` **defaults to the engine ceiling** when omitted (`pollTimeoutMs`, 25
min): a run that hangs silently is failed and its slot goes back to the queue
instead of blocking it. Write an explicit `-1` when a run is allowed to stay
silent for hours (hour-scale pipelines), or a positive value when the deadline
belongs to one task in particular.

### Trigger-only tasks (no schedule)

`schedules` is **optional**. A task without it is a **trigger-only** task: it never
fires on a tick (`nextRunAt` stays `null`), stays visible in task lists, and runs
only when triggered manually — `POST /tasks/:name/run` (admin api) or
`triggerTask` (embedded). Use it for on-demand operations that have no cron
(e.g. re-encoding a video when the source changed):

```json
{ "name": "re-encode-video", "config": { "url": "http://worker/tasks/re-encode" } }
```

### Multiple schedules per task (schedule-as-entity)

A task declares **one or more** schedules via `schedules: [...]` — each element is one
firing rule with its own `data`, `externalId`/`dedupKey`, and policy overrides. One
task + one schedule **per channel**, each carrying its own `{ "channelId": "UC-…" }`
run parameters:

```json
{
  "name": "sync-channel-stats",
  "config": { "url": "http://worker/tasks/sync-stats" },
  "schedules": [
    {
      "cron": "0 9 * * *",
      "data": { "channelId": "UC-ada" },
      "externalId": "ada",
      "dedupKey": "channel-ada"
    },
    {
      "cron": "0 9 * * *",
      "data": { "channelId": "UC-sam" },
      "externalId": "sam",
      "dedupKey": "channel-sam"
    }
  ]
}
```

- A schedule-fired run dispatches with the **schedule's data** (manual `POST /tasks/:name/run` keeps the task's defaults).
- `externalId` is the tenant key (userId/orgId) — multi-tenancy from the first line.
- `dedupKey` is the **idempotent upsert key**: creating a schedule with a key that
already exists updates that schedule instead of duplicating it. Must be unique across
the file (duplicates fail at load).
- `retry`/`priority` at the schedule level override the task's (`schedule ?? task`
resolution — never a partial merge). Effective policy is materialized onto the
schedule row at sync (entry ?? task default) and at API create (`POST /schedules`), so a single-schedule task carries its task-level policy onto its
row. An entry that doesn't set `priority`/`retry` inherits the task default;
an explicit `0` priority is honored as-is (not treated as «unset»).
- **Runtime state lives on the schedule row**: `nextRunAt`/`lastRunAt`/
`failCount`/`retryCount`/lock advance there — a schedule-fired run takes its
`data` from the schedule (falling back to the task's defaults when unset), and
its `RunRecord.scheduleId` names the schedule that fired it.
- **Per-task ceiling 1**: a task's schedules are serialized — while one schedule
of a task is locked (in flight), its siblings are neither due nor claimable.
The contract «a task never runs twice» is preserved.

### `priority`

Non-negative integer (default `0`). Among due tasks, higher priority runs first
(ties break by due time). With `maxConcurrent > 1`, priority determines claim order.
A scheduled publish must beat a background transcode batch in the queue:

```json
{
  "name": "publish-video",
  "priority": 10,
  "schedules": [{ "cron": "0 9 * * *" }],
  "config": { "url": "..." }
}
```

A schedule that doesn't set `priority` inherits the task's — the effective value
is materialized onto the schedule row at sync and at `POST /schedules`. An
explicit `priority: 0` on the entry wins over a task-level default.

### `retry`

Pulling analytics from an API that rate-limits: retry with backoff instead of
failing the run.

```json
{
  "name": "sync-channel-stats",
  "schedules": [{ "cron": "*/15 * * * *" }],
  "config": { "url": "..." },
  "retry": { "maxAttempts": 3, "backoffMs": 60_000, "multiplier": 2 }
}
```

- `maxAttempts` — **total** attempts budget (1 = no retries, the failure is final).
- `backoffMs` — delay before the first retry; each consumed retry multiplies it by
`multiplier` (default `1` = fixed backoff). **Required** in the `retry` object
(write `0` when you don't retry, e.g. `{ "maxAttempts": 1, "backoffMs": 0 }`).
- On a failed run with retries left, the engine schedules another attempt at
`now + backoff` instead of advancing the schedule. The failed run is still
recorded (with its `attempt` number); `failCount` is **not** bumped yet.
- A **persistent failure** is one where retries ran out — only then is the run
counted (`failCount++`) and only then do alerts / `onRunFinal` fire. This is the
contract the AI-operator trigger builds on: N persistent fails in a window, not
N failed attempts.
- A manual `triggerTask` never auto-retries — an explicit human trigger is a
one-shot, its result alerts immediately.

### `onOverlap`

A slot can come due while a run of the same task is **still alive**. Schedule-fired
runs cannot overlap (the schedule lock is atomic), but a manual run — `POST /tasks/:name/run`, the dashboard, a retry, a worker — takes no schedule lock, so
without a rule the scheduler would start a second copy beside it:

```json
{
  "name": "products-index-sync",
  "schedules": [{ "cron": "*/30 * * * *" }],
  "config": { "url": "..." },
  "onOverlap": "skip"
}
```

- `skip` (**default**) — the slot is dropped and `nextRunAt` moves to the next one,
as if the run had happened. One `overlap-skipped` event per skipped series
(not one per tick), so an hour-long run does not flood the log.
- `queue` — the slot stays due and fires as soon as the live run finishes. The wait
is intentional, so its late dispatch is **not** reported as `missed-slot`.
- `cancel` — the live run is cancelled (`cancelled`, the reason names the policy)
and the slot starts a fresh run. The engine waits for the old run to actually
stop before dispatching, so `cancel` trades latency for a clean handover. The
live run is never a *schedule-fired* run of the same schedule (a locked schedule
is not due), so the cancellation cannot swallow the slot being started.

Resolved like `retry`/`priority`: the schedule entry wins, then the task, then
`skip`. Manual runs are never deferred by this policy — it only governs whether a
*scheduled slot* may start beside a live run.

## Fields

<table>
<thead>
  <tr>
    <th>
      Field
    </th>
    
    <th>
      Type
    </th>
    
    <th>
      Default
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
        name
      </code>
    </td>
    
    <td>
      string
    </td>
    
    <td>
      —
    </td>
    
    <td>
      Unique task name. Runs are recorded against it
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        runner
      </code>
    </td>
    
    <td>
      string
    </td>
    
    <td>
      <code>
        "http"
      </code>
    </td>
    
    <td>
      Which runner executes the task (http / docker / internal / custom)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        schedules
      </code>
    </td>
    
    <td>
      array
    </td>
    
    <td>
      —
    </td>
    
    <td>
      Optional. One or more firing rules, each with its own <code>
        data
      </code>
      
      /policy. Omit → <strong>
        trigger-only
      </strong>
      
       task (never due, launched manually / from the API)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        tz
      </code>
    </td>
    
    <td>
      string
    </td>
    
    <td>
      <code>
        "UTC"
      </code>
    </td>
    
    <td>
      IANA timezone for cron wall-clock semantics (applies to schedules that don't set their own)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        config
      </code>
    </td>
    
    <td>
      object
    </td>
    
    <td>
      —
    </td>
    
    <td>
      Runner-specific config, validated per runner at load (fail-fast)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        priority
      </code>
    </td>
    
    <td>
      number
    </td>
    
    <td>
      <code>
        0
      </code>
    </td>
    
    <td>
      Task-level scheduling priority — the default for schedules that don't override it (engine feature)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        retry
      </code>
    </td>
    
    <td>
      object
    </td>
    
    <td>
      —
    </td>
    
    <td>
      Task-level retry policy: <code>
        { maxAttempts, backoffMs, multiplier? }
      </code>
      
       — the default for schedules that don't override it (engine feature)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        onOverlap
      </code>
    </td>
    
    <td>
      string
    </td>
    
    <td>
      <code>
        "skip"
      </code>
    </td>
    
    <td>
      What a due slot does while a run of the same task is still alive: <code>
        skip
      </code>
      
       (drop it, one <code>
        overlap-skipped
      </code>
      
       event) / <code>
        queue
      </code>
      
       (fire after the live run ends, no <code>
        missed-slot
      </code>
      
      ) / <code>
        cancel
      </code>
      
       (stop the live run first). See <a href="#onoverlap">
        <code>
          onOverlap
        </code>
      </a>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        timeoutMs
      </code>
    </td>
    
    <td>
      number
    </td>
    
    <td>
      <em>
        (engine ceiling)
      </em>
    </td>
    
    <td>
      Run-deadline contract: omitted = the engine's <code>
        pollTimeoutMs
      </code>
      
       ceiling (25 min default), <code>
        -1
      </code>
      
       = never auto-terminate (manual cancel only), <code>
        > 0
      </code>
      
       = force-fail after N ms (see <a href="#run-deadline-timeoutms">
        Run deadline
      </a>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        inputSchema
      </code>
    </td>
    
    <td>
      object
    </td>
    
    <td>
      —
    </td>
    
    <td>
      JSON Schema for run <code>
        data
      </code>
      
       (types, bounds, defaults, descriptions). Data is validated at schedule create/update and run_once; defaults are applied (see <a href="#inputschema">
        inputSchema
      </a>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        label
      </code>
    </td>
    
    <td>
      string
    </td>
    
    <td>
      —
    </td>
    
    <td>
      Human-readable label (admin UI); the engine ignores it
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        description
      </code>
    </td>
    
    <td>
      string
    </td>
    
    <td>
      —
    </td>
    
    <td>
      Longer description (admin UI); the engine ignores it
    </td>
  </tr>
</tbody>
</table>

## `inputSchema`

Declare the shape of the run's `data` (tenant parameters) as a JSON Schema
object. The schema is **self-describing** — the admin UI renders a form from it
and MCP/API consumers get the schema back with the task, so parameter editors
never hard-code the fields (trigger.dev model).

```json
{
  "name": "sync-seller",
  "inputSchema": {
    "type": "object",
    "description": "Seller sync parameters",
    "properties": {
      "idSeller": { "type": "integer", "minimum": 1, "description": "Ozon seller id" },
      "mode": { "type": "string", "enum": ["auto", "manual"], "default": "auto" },
      "tags": { "type": "array", "items": { "type": "string" }, "maxItems": 10 }
    },
    "required": ["idSeller"],
    "additionalProperties": false
  },
  "config": { "url": "http://worker/sync" }
}
```

**Supported keywords** — the documented subset (unknown keywords are ignored,
per JSON Schema semantics):

<table>
<thead>
  <tr>
    <th>
      Keyword
    </th>
    
    <th>
      Applies to
    </th>
    
    <th>
      Effect
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        type
      </code>
    </td>
    
    <td>
      any
    </td>
    
    <td>
      <code>
        string
      </code>
      
       | <code>
        number
      </code>
      
       | <code>
        integer
      </code>
      
       | <code>
        boolean
      </code>
      
       | <code>
        object
      </code>
      
       | <code>
        array
      </code>
      
       | <code>
        null
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        enum
      </code>
    </td>
    
    <td>
      any
    </td>
    
    <td>
      Value must be one of the listed literals
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        minimum
      </code>
      
       / <code>
        maximum
      </code>
    </td>
    
    <td>
      number, integer
    </td>
    
    <td>
      Inclusive numeric bounds
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        minLength
      </code>
      
       / <code>
        maxLength
      </code>
    </td>
    
    <td>
      string
    </td>
    
    <td>
      Length bounds
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        minItems
      </code>
      
       / <code>
        maxItems
      </code>
    </td>
    
    <td>
      array
    </td>
    
    <td>
      Item-count bounds
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        items
      </code>
    </td>
    
    <td>
      array
    </td>
    
    <td>
      Single schema applied to every item
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        properties
      </code>
      
       / <code>
        required
      </code>
    </td>
    
    <td>
      object
    </td>
    
    <td>
      Per-key subschemas + required keys
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        additionalProperties
      </code>
    </td>
    
    <td>
      object
    </td>
    
    <td>
      <code>
        false
      </code>
      
       rejects undeclared keys (typo guard)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        default
      </code>
    </td>
    
    <td>
      any
    </td>
    
    <td>
      Filled in when the property is absent (never overwrites a present value)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        description
      </code>
    </td>
    
    <td>
      any
    </td>
    
    <td>
      Metadata for UI/MCP forms — ignored by validation
    </td>
  </tr>
</tbody>
</table>

A node **without type** validates as *any* (no checks at that node).

**Where it is enforced** (all return 400 with detailed issues, e.g.
`input data does not match the task's inputSchema: idSeller: must be >= 1`):

- `tasks.json` load — the schema is shape-checked and every declared
schedule's `data` is validated eagerly (a typo fails the *file*, not the
first run); defaults are materialized into the stored data.
- `POST /schedules` and `PATCH /schedules/:id` — schedule `data` is validated
and defaults applied before the row is written.
- `POST /tasks/:name/run` and `triggerTask` — the merged run `data` is
validated; defaults applied; the run records the effective data.

A task **without** `inputSchema` accepts any `data` (legacy behavior).

## Schedule kinds

Exactly one schedule key per `schedules` element — anything else fails at load:

```json
{ "cron": "0 9 * * *" }          // cron expression, wall-clock in the schedule's tz
{ "interval": "every 5 minutes" } // human interval (also: "every 1 hour", "every day at 09:00")
{ "once": "tomorrow at noon" }    // one-shot: fires once, then unschedules
```

- `timezone` may sit inside the cron element (`{ "cron": "...", "timezone": "..." }`); it is
hoisted to that schedule's `tz`.
- One-shot (`once`) schedules fire once; `nextRunAt` becomes `null` after firing.
- Every element may also carry `data`, `externalId`, `dedupKey`, `retry`, `priority`
(see [Multiple schedules per task](#multiple-schedules-per-task-schedule-as-entity)).

## Runner config

Config is opaque to the engine and validated per runner at load time — a malformed
config (e.g. docker `config.image` missing, or `config.allowedTools` not an array)
aborts the daemon with a clear error instead of failing at runtime. Runners opt in via
the optional `validateConfig` hook (see [Custom runners](runners/custom)). Ceiling
(allowlist) violations are runtime policy, not a load-time abort: the run fails at
start with `error` starting `ceiling:` — see [Runtime ceiling policy](#runtime-ceiling-policy).

- **http** — `url`, `method`, `headers`, `body`, `envelope`, `data`, `auth` — see
[HTTP runner](runners/http)
- **docker** — `image`, `tag`, `command`, `args`, `env`, `data`, `timeoutMs`, `maxLogKb` —
see [Docker runner](runners/docker). Note the runner-level `config.timeoutMs`
also accepts `-1` = no container timeout (since daemon 0.11.0), mirroring the
task-level run-deadline `-1`
- **custom** — whatever your runner's config shape is — see [Custom runners](runners/custom)

## Runtime ceiling policy

Ceilings are a runtime policy stored in the `policy` table (id `global`), not a
startup snapshot: editing the policy takes effect on the next dispatch, with no
restart. The `runners` block in `tasks.json` is only the **first-run seed** —
when no `policy` row exists the daemon seeds `{ runners: { <name>: allowedTools } }`
from it; from then on storage is the source of truth and a later file change is
**not applied**. Embedded hosts that pass an explicit `runners` override do not seed from
the file — they keep whatever policy is in storage. A divergence between the
file block and the stored policy is
logged as `WARN policy-drift: …` and surfaced as the `policy-drift` flag
(`@schedjs/core` → `readPolicyStatus(storage, fileRunners)`), never silently merged.

<table>
<thead>
  <tr>
    <th>
      Ceiling
    </th>
    
    <th>
      Shape
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        runners.<name>
      </code>
    </td>
    
    <td>
      allowedTools patterns (exact or trailing-<code>
        *
      </code>
      
      ) — same matcher as before, per runner (<code>
        http
      </code>
      
       matches <code>
        config.url
      </code>
      
      , <code>
        docker
      </code>
      
       image<code>
        @
      </code>
      
      command, <code>
        process
      </code>
      
      /<code>
        ssh
      </code>
      
       command head, <code>
        mcp
      </code>
      
       <code>
        server:tool
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        httpBlockPrivate
      </code>
    </td>
    
    <td>
      <code>
        true
      </code>
      
       → reject loopback/private/link-local http targets (SSRF guard, opt-in; default <code>
        false
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        secrets
      </code>
    </td>
    
    <td>
      <code>
        { pattern?: regex-source, deny?: string[] }
      </code>
      
       — permitted secret names / always-denied names
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        manifest
      </code>
    </td>
    
    <td>
      <code>
        { maxBytes?, maxTasks? }
      </code>
      
       — manifest limits, enforced on every source sync (over-limit → <code>
        state=invalid
      </code>
      
      , <code>
        reason=limits
      </code>
      
      , previous good manifest stays); a source ceiling may set tighter limits (subset of global)
    </td>
  </tr>
  
  <tr>
    <td>
      source ceiling
    </td>
    
    <td>
      subset of global + <code>
        maxParallelRuns
      </code>
      
       (cap on in-flight runs of the source's tasks), <code>
        manifest
      </code>
      
       (tighter <code>
        maxBytes
      </code>
      
      /<code>
        maxTasks
      </code>
      
      ), <code>
        timeoutMsCeiling
      </code>
      
      , <code>
        pullIntervalMs
      </code>
      
      , <code>
        degradedAfter
      </code>
      
      , <code>
        secretsAllowlist
      </code>
      
      ; <code>
        runners
      </code>
      
       keys must belong to the source type's matrix
    </td>
  </tr>
</tbody>
</table>

Enforcement happens at **run start**: a run whose task breaks the ceiling is
recorded `failed` with `error` starting with `ceiling:` — the runner is never
invoked, no retry is planned, and it does not count as a source transport error.
A malformed stored ceiling document fails closed (`ceiling: … malformed`).
`timeoutMsCeiling` bounds an **explicit** task `timeoutMs` (an omitted value keeps
the engine default and is not treated as a violation).
Legacy `tasks.json`/API tasks are checked against the global ceiling only. A
source ceiling must be a subset of global (`sourceCeilingViolations` /
`globalChangeConflicts` — a narrowing global edit returns the conflicting source
ids) and is enforced on import and on run once sources land.

```ts
const status = await readPolicyStatus(storage, readTasksJsonRunnersSync('tasks.json'));
// status.global — stored ceiling (null if not initialized), status.drift — file ≠ storage
```

## Incoming webhooks (`webhooks[]`)

A task may declare incoming webhooks — each one fires that task (a derived
one-shot slot `wh:<webhookId>:<deliveryId>`) when an HTTP delivery with a valid
provider signature arrives on the ingress listener (`--ingress-port`):

```json
{
  "name": "deploy",
  "schedules": [{ "interval": "every 5 minutes" }],
  "config": { "url": "http://worker:3000/deploy" },
  "webhooks": [
    {
      "provider": "github",
      "dedupKey": "repo-push",
      "secret": "${GITHUB_WEBHOOK_SECRET}",
      "filter": [{ "path": "$.headers.x-github-event", "op": "equals", "value": "push" }],
      "template": { "repo": "$.repository.name", "event": "push" },
      "priority": 0
    }
  ]
}
```

- `provider` — one of `generic | github | stripe | telegram` (anything else fails the load).
- `dedupKey` — **required**, globally unique across the whole file; the webhook id is
deterministic: `wh_<sha256(taskName NUL dedupKey)[:24]>`. File webhooks are
`fileManaged: true`; runtime webhooks (`POST /webhooks`) use a random UUID and
`dedupKey: null`.
- `secret` / `previousSecret` — `${ENV_VAR}` placeholders are substituted **only** on
the file-load path; an unset variable fails fast naming the variable (never the
value). `POST /tasks` / `PATCH /webhooks` never substitute placeholders.
- `filter` — AND-list of `{ path, op, value? }`; paths address `$.headers.<name>`
(header names case-insensitive) or `$.body.<a.b>`; ops: `equals`, `in`, `exists`,
`prefix`; a missing path evaluates to `false`.
- `template` — JSON value where strings starting with `$.` resolve against the event
**body** (paths `$.a.b`), other strings are literals; `null` passes the body through.
The mapped result is validated against the task's `inputSchema` (mismatch → delivery
`rejected` `bad-schema`, 422).
- optional: `providerConfig` (`{ toleranceSeconds? }` for stripe, default 300),
`priority` (default 0), `retry` (default `null` = inherit the task).

Sync semantics: webhooks upsert by id; removed from the file → `disabled: true`,
`disabledBy: 'sync'` (pending slots skipped `webhook-disabled` + deleted); returned →
sync clears its own flag while an operator disable stays; runtime webhooks are never
touched. Order on sync: removed webhooks are marked first, then `${ENV}` is resolved
for the present ones only — a removed webhook whose env var is gone never breaks sync.

## Outgoing subscriptions (`subscriptions[]`)

A top-level `subscriptions[]` block declares **file-managed outgoing webhook
subscriptions** — sched signs and POSTs matching events to `url`:

```json
{
  "tasks": [{ "name": "nightly-backup", "runner": "http", "config": { "url": "http://worker:3000/backup" } }],
  "subscriptions": [
    {
      "dedupKey": "ops-events",
      "url": "https://hooks.example.com/sched",
      "secret": "${SCHED_OUTBOUND_SECRET}",
      "types": ["run.failed", "run.succeeded"],
      "taskNames": ["nightly-*"],
      "externalIds": null,
      "headers": { "X-Team": "${TEAM_TOKEN}" },
      "allowPrivate": false,
      "timeoutMs": 5000,
      "paused": false
    }
  ]
}
```

<table>
<thead>
  <tr>
    <th>
      Field
    </th>
    
    <th>
      Notes
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        dedupKey
      </code>
    </td>
    
    <td>
      required, trimmed, unique in the file; <code>
        alerts
      </code>
      
       and <code>
        alerts:*
      </code>
      
       are reserved (<code>
        reserved-dedup-key
      </code>
      
      ); id derived: <code>
        sub_<sha256(dedupKey)[:24]>
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        url
      </code>
      
      , <code>
        secret
      </code>
      
      , <code>
        types
      </code>
    </td>
    
    <td>
      required; <code>
        types
      </code>
      
       is a non-empty list of the 12 event types; validation codes as in the admin API
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        taskNames
      </code>
      
      , <code>
        externalIds
      </code>
    </td>
    
    <td>
      optional glob arrays (<code>
        *
      </code>
      
      , case-sensitive, <code>
        [A-Za-z0-9_.:-]
      </code>
      
      ); null/omitted = all
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        headers
      </code>
    </td>
    
    <td>
      optional <code>
        { name: value }
      </code>
      
      ; reserved headers rejected (<code>
        invalid-header
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        allowPrivate
      </code>
      
      , <code>
        timeoutMs
      </code>
      
      , <code>
        paused
      </code>
    </td>
    
    <td>
      optional; <code>
        timeoutMs
      </code>
      
       integer in <code>
        1000..60000
      </code>
    </td>
  </tr>
</tbody>
</table>

The whole list is validated eagerly — any error fails the file load (`outbound subscription <id>: …`). `${ENV}` placeholders are substituted **only** in
`secret` and header values on the file-load path; a missing variable fails fast
with `outbound subscription <id>: missing env <NAME>`.

Sync semantics: entries upsert by id (preserving `createdAt`, `previousSecret`,
`lastDeliveredAt`) and are `fileManaged: true` (API mutations → `409 file-managed`). A removed entry is disabled with `disabledBy: 'sync'` and its
pending deliveries are cancelled; a returned entry clears the sync disable and
sets `enabledAt = now`. Operator-disabled rows stay disabled; an `auto`/`gone`
disabled row is re-enabled when `url` or `secret` changes. A `secret` change
rotates the secret (old valid 24 h; one CAS retry, then logged and skipped).
Runtime subscriptions are never touched. Full delivery semantics:
[Outgoing webhooks](outbound-webhooks).

## Pause — two levels (AND semantics)

Pause exists on **both** the task and the schedule. A schedule-fired run fires iff
`!task.paused && !schedule.paused`:

- `task.paused` — the **family stop** (repair window): stops every schedule of
the task at once. `resumeTask` clears only this level.
- `schedule.paused` — **one instance** (pause a single channel): stops just that
schedule. `resumeSchedule` clears only its level.

`resume(task)` does not unpause schedules and vice versa — the UI shows the
**effective** status (🔴 task-paused / 🟡 schedule-paused), so "I resumed it and it
is still silent" never happens. A pending retry is a due run of the schedule — pausing
gates it too; unpausing re-arms it.

## Sync semantics

`tasks.json` is the source of truth on start:

- new task → created (scheduled from its first `nextRunAt`)
- changed task → updated in place
- removed task → **disabled** (kept in history, never ticks again) and marked
`disabledBy: 'sync'` — the removal reason, so the file can undo exactly its
own parking
- removed task **returned** to the file → sync clears its own `disabled`
again (rule ticks, `nextRunAt` recomputed from *now*, so the return does not
fire a burst of catch-ups). A task disabled by an operator (`taskOps.disableTask`
/ `disabledBy: 'operator'`) is **never** re-enabled by sync; a legacy row with
no recorded reason counts as operator intent (the safe default). Without this
split a rule that briefly left the file stayed parked forever — the failure
that silently stopped a whole fleet for 23 h

The daemon **re-syncs on a live interval** (default 60 s, `syncIntervalMs`): an
edit to `tasks.json` is picked up without a restart — same create / update /
disable-on-remove semantics, runtime state preserved unless the schedule changed.
A **broken file at runtime is ignored with a log** (last good state stays, the
daemon keeps running); fail-fast applies only to the startup load. Force a
re-sync on demand with `daemon.runSyncOnce()`.

The engine does **not** back-fill missed slots: a task whose `nextRunAt` is in the past
fires once on the next tick, then reschedules from *completion time*.

**Long tasks and the lock TTL.** A sync run longer than `lockTtlMs` (default 30 min)
keeps its lock via the engine's heartbeat (`lockHeartbeatMs`, default `lockTtlMs / 3` =
10 min) — it is never reaped mid-flight by the zombie watchdog. The watchdog only
reaps locks whose heartbeat died (daemon down). The hung-run ceiling is the runner's
own `timeoutMs` (process / docker / http / ssh), not the lock TTL. See
[Runs → Long runs and the lock heartbeat](runs#long-runs-and-the-lock-heartbeat).

**Runtime registration.** Tasks can also be created / updated / rescheduled at runtime
via the admin API — `POST /tasks` (full definition, `schedules: [...]` supported) and
`POST /schedules` (one firing rule at a time, same validation as `tasks.json`, no
restart). Runtime-registered tasks are **not** file-managed: sync never disables them
(they survive live re-syncs and restarts) — remove one with `DELETE /tasks/:name`. See
[Admin API → Runtime registration](admin-api#runtime-registration-post-tasks).

## Source manifests (`sched.manifest/v1`)

Tasks can also arrive from a **source** manifest instead of `tasks.json`. The
full guide (transports, sync states, ownership, ceilings, secrets, embedded
hosts) is on the [Task sources](sources) page. The
manifest is a JSON document `{ schema: "sched.manifest/v1", title?, description?, tasks: [...] }`;
`validateManifest()` in `@schedjs/core` accepts only that schema, fails fast on
unknown fields and returns typed reasons (`schema` | `field` | `runner` |
`refs` | `duplicate-id` | `validate-config`).

- **Task ids** are slugs (`[a-z0-9._-]+`), unique in the manifest; imported task
names are `<source-id>:<task-id>` (a colon is reserved for source tasks).
- **Runner matrix** per source type: `http→http`, `docker→docker`,
`process→process`, `ssh→ssh`, `internal→internal`; an `mcp` source always runs
`mcp` and must not declare a `runner` field.
- **Secrets**: config strings may reference `secret:<name>` only — `env:` refs
and malformed ref-looking values are rejected (`reason=refs`). Runner
`validateConfig` runs on shape-neutral placeholders, never on secret values.
- **Digest**: `sha256` of the canonical JSON of the normalized manifest (keys
sorted recursively, no whitespace) — the idempotency key for sync (the same
digest is a no-op; a changed one is a diff).
- **Sync states** (`syncSource` / `createSourceSyncService`): a validation error
puts the source in `invalid` with `lastError` (the transport counter and the
last good manifest stay untouched, no degraded alert); a transport error bumps
the consecutive counter and after N (source ceiling `degradedAfter`, default 3)
turns the source `degraded` with an alert + WARN; any successful valid sync
returns it to `ok`, clears the counter/`lastError`. A repeated digest while
healthy is a zero-write no-op. Tasks are imported as `<source-id>:<id>` with
`origin=source:<source-id>` (ceiling violations are skipped and reported; a
name clash with a foreign origin is never overwritten), and `tasks.json`/API
names with `:` are rejected. The daemon runs the per-source pull loop when
given a `sourceFetcher` (`sourcePullTickMs`, default 60 s tick, per-source
interval from the source ceiling, default 5 min).
- **Ownership** (`task.meta`, `schedule.owner`; task:5789): the manifest owns
`config`/`inputSchema`/`timeoutMs` — sync applies them silently (audit). A
task `meta.pinned` holds those three fields and reports drift; accepting the
recommendation applies them and clears the pin, rejecting records
`drift_rejected[digest]` (`source_task_drift`) so drift stays hidden until a
new manifest digest. `schedule.owner=manifest` updates the firing rule
silently; `owner=operator` holds it and shows the recommendation (accept
applies and keeps `owner=operator`, reject hides per digest). An operator
edit (or a new imperative schedule) via `POST`/`PATCH /schedules` on a source
task sets `owner=operator` (audit `source.task.schedule_operator`), so the
next pull never reverts the host's schedule change. Drift is
compared against the per-task last accepted definition
(`meta.lastAccepted`, including `schedules[]`). A task missing from the
manifest becomes `meta.orphaned` — schedules keep `enabled`/`paused`/`owner`
exactly as the operator left them, the engine starts no new runs (a running
run finishes, a queued slot does not start); returning to the manifest clears
`orphaned` without auto-enabling. `deleteSource` is soft (`archived` +
orphaned tasks) with explicit `purgeTasks`/`purgeSourceTask`; re-registering
the same source id revives it and picks its tasks up again.
- **Manifest transports** (`createManifestFetcher`, `src/manifest-transports/`;
task:5790): one fetcher per source type — `http` GETs `data.url` with
ETag/If-None-Match (304 reuses the cached manifest → no-op); `docker` reads
`/sched/manifest.json` via `docker run --rm <image> cat` (`data.pull` pulls
the tag first); `process` reads `data.file` or the stdout of `data.command`;
`ssh` runs `cat <data.file>` (or `data.command`) with env-ref auth
(`keyFromEnv`/`passwordFromEnv`) and host-key pins; `mcp` maps `tools/list`
to tasks (`id` = tool name, `config = { server, tool }`, `inputSchema`,
no `runner` field); `internal` calls the host's in-process provider
(`data.provider` or source id). The daemon uses `createManifestFetcher()` by
default (override `sourceFetcher` to plug internal providers). Any transport
failure rejects the fetch → `syncSource` counts it as transport (never
`invalid`).
