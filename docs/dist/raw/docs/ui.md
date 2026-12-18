# Admin UI

> Four ways to consume the sched admin UI — standalone, embedded at a path, components, or your own on the admin api

The admin UI ships as **@schedjs/ui** — Lit web components (framework-agnostic:
plain HTML, Vue, React, Svelte) plus a standalone shell. It talks to the
[admin api](admin-api) (`createAdminApi` from `@schedjs/admin-api`), which the daemon
mounts at `/api/*` and embedded apps can mount at any path. The shell page
footer shows the `@schedjs/ui` version, the daemon version (fetched from
`/health`), the admin-api mount and a GitHub link.

Run operations from the browser: filter the run history, cancel or retry a
batch of runs, and stop/start the queue from the header — see
[Runs: filters](#runs-filters) and [Queue pause](#queue-pause-header).

Four consumption modes:

<table>
<thead>
  <tr>
    <th>
      Mode
    </th>
    
    <th>
      How
    </th>
    
    <th>
      When
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      1. <strong>
        Standalone
      </strong>
    </td>
    
    <td>
      <code>
        sched-ui serve --proxy http://127.0.0.1:8080
      </code>
    </td>
    
    <td>
      a UI next to a daemon in one command
    </td>
  </tr>
  
  <tr>
    <td>
      2. <strong>
        Embedded at a path
      </strong>
    </td>
    
    <td>
      host <code>
        dist/
      </code>
      
       statically under <code>
        /sched
      </code>
      
      , <code>
        ?api=/sched/api
      </code>
    </td>
    
    <td>
      mount the UI inside your app
    </td>
  </tr>
  
  <tr>
    <td>
      3. <strong>
        Components
      </strong>
    </td>
    
    <td>
      <code>
        <sched-runs base="/api" token="…">
      </code>
      
       in your page
    </td>
    
    <td>
      build the UI into your own markup
    </td>
  </tr>
  
  <tr>
    <td>
      4. <strong>
        Custom UI
      </strong>
    </td>
    
    <td>
      <code>
        createAdminApi
      </code>
      
       from <code>
        @schedjs/admin-api
      </code>
    </td>
    
    <td>
      your own panel, CLI, or client
    </td>
  </tr>
</tbody>
</table>

## 1. Standalone

```bash
npm i -g @schedjs/ui        # or: npx @schedjs/ui
sched-ui serve --proxy http://127.0.0.1:8080 --port 8081
```

Open **http://127.0.0.1:8081**. `/api/*` is proxied to the daemon on the same
origin — no CORS setup, and the Bearer token never leaves the browser→sched-ui hop.

> **Cache control.** The bundle (`/sched-ui.bundle.js`) is served with
> `Cache-Control: no-store` and `/api/*` proxy responses with `no-cache` — a
> rebuilt UI or a fresh run snapshot is never served stale from the browser cache.

## 2. Embedded at a path

Host the built `dist/` of `@schedjs/ui` under any path (nginx, CDN, your app's static
folder) and point it at your admin api mount:

- `dist/index.html` is the shell — open `https://you.example/sched/`
- query overrides: `?api=…`, `?token=…`, `?refresh=…` (e.g. `?api=/sched/api`)

## 3. Components

```html
<script type="module" src="/sched-ui.bundle.js"></script>
<sched-runs base="/api" token="…" limit="50"></sched-runs>
<sched-tasks base="/api"></sched-tasks>
<sched-schedules base="/api"></sched-schedules>
<sched-webhooks base="/api"></sched-webhooks>
<sched-tokens base="/api"></sched-tokens>
<sched-queue base="/api"></sched-queue>
```

Components are Lit custom elements — they work in any framework. Theming is via CSS
custom properties (`--sched-bg`, `--sched-card`, `--sched-line`, `--sched-text`,
`--sched-muted`, `--sched-ok`, `--sched-bad`, `--sched-run`): override them in your
own stylesheet to match your brand.

Run deletion in `<sched-runs>` is two-step: the row's **del** button arms to **sure?**
and only a second click within 3s deletes (auto-disarms on timeout or refresh) — a
stray click can't wipe a run.

**Auto-refresh** — every list (`<sched-runs>`, `<sched-tasks>`, `<sched-schedules>`) and
`<sched-queue>` polls the admin api on the `refreshMs` interval (property, or the
`refresh-ms` attribute; default 5000 ms) so live fields — run status/progress,
next-run and last-run times, fail counts — stay current; set `refreshMs=0` to
disable polling. The shell sets this from the `?refresh=…` query override.

**Last status** — `<sched-schedules>` and `<sched-tasks>` show a `last status`
column (✔ succeeded / ✘ failed / ⊘ cancelled) so you can see how the most recent
run ended at a glance. The value comes from the server (`lastRunStatus` in
`GET /schedules` / `GET /tasks`), resolved in one pass — the browser does not
fetch the run per row.

**Fails** — the `<sched-tasks>` `fails` column is the task's **cumulative**
failed completions (zero prints as `—`): the task row (manual `trigger` /
`retry`) **plus its schedule rows**, because a schedule-fired run advances the
schedule, not the task — a cron task's own `failCount` stays 0 forever. The
component sweeps `GET /schedules` (paged, like `sched tasks`) and sums per task,
so the browser and the CLI show the same number — the price is ⌈N/1000⌉ extra
requests per refresh, and the total is a near-snapshot (a board mutating
mid-sweep can shift the offset window, exactly as in the CLI). It is **not** the
failure streak — that lives in the daemon process (see
[Logging → alerts](logging)). The REST payloads stay raw: `GET /tasks` and
`sched tasks --json` are untouched.

**Schedules are first-class** (schedule-as-entity) — `<sched-schedules>` lists each
schedule row: `task`, rule, `tz`, **data** (the per-tenant parameters), next run,
last run + status, and the **effective pause status**: 🔴 `paused (task)` when the
family stop holds the schedule, 🟡 `paused (schedule)` when only this instance is
paused, ▶ `active`. The two levels are shown separately, so "I resumed it and it is
still silent" never happens — `resume` on a schedule held by the task still shows 🔴
until `resume` is called on the task.

**Runtime rows** — a schedule whose task is runtime-only (`fileManaged=false`, e.g.
created via the API, not `tasks.json`) shows a `runtime` badge next to the task name.
File-managed rows (from `tasks.json`) have no badge.

**Manage schedules** — the `+ new` button opens a form (task picker from `GET /tasks`, kind cron/interval/once + value, tz, data JSON, externalId, dedupKey,
retry JSON, priority); it POSTs `/schedules` (a `dedupKey` makes the second save an
upsert, not a duplicate). Each row has **pause / resume**, **edit** (`PATCH /schedules/:id` — the rule/tz/data/policy change in place, `nextRunAt` recomputes
on a rule change) and **delete** with a confirm (runs are kept — the audit
survives).

**Pagination** — every list (`<sched-runs>`, `<sched-tasks>`, `<sched-schedules>`) has a
footer: `‹ prev` / page-size select (10/25/50/100) / row range / `next ›`. Lists are
fetched with `limit + 1` rows to detect whether a next page exists (the probe row is
trimmed), so **next** is disabled on the last page and **prev** on the first. Changing
the page size resets to the first page. Page size defaults to 50 (set the `limit`
attribute); the current page offset is the `offset` attribute — set both to start the
list elsewhere.

## Runs: filters

`<sched-runs>` has a filter row in the footer: **task** (exact name), **since** /
**until** (start-time window, inclusive) and **runner** (exact match — `docker`,
`http`, `process`…). They map 1:1 onto `GET /runs`'s `task`/`since`/`until`/`runner`
query params (the `datetime-local` inputs are converted to ISO in the browser) and
are component state, so they **survive pagination**: `next`/`prev` keep sending the
same filter set. Changing any filter drops back to the first page (an offset from
the unfiltered list is meaningless); `clear` resets all four.

The window is on **started_at**, not `finished_at` — a long run that started
yesterday and failed an hour ago is not in "last 24h". Widen `since` when auditing
long runners. See [Runs](runs) for why.

## Runs: bulk cancel / retry

Every row has a checkbox (the head checkbox ticks the whole page, unchecking
clears the selection). With at least one row ticked, the header's **cancel** /
**retry** buttons act on exactly those ids via `POST /runs/bulk/cancel|retry`
(`{ ids: [...] }`, max 100 — more is a mass operation, use `prune`). The single-run
`cancel`/`retry` routes are untouched.

Bulk is **partial by design** — it is not a transaction, so the UI reports it
honestly instead of one checkmark for the batch: the result line shows the ok
count **and** every failed id with its reason
(`not-found` / `already-terminal` / `not-cancellable`; `no-answer` is the
UI-side reason for an id the api answered for in neither array — the list is
reconciled client-side, so an unreported id cannot vanish silently). Failed ids
stay ticked —
that is exactly the work that did not happen, and the operator can retry them
(or re-tick the successors of a cancel). A whole-batch failure (400/422/network)
shows as an error and leaves the selection untouched.

Selection lives in the component, so it also survives pagination and refreshes;
a filter change clears the bulk result block.

## Queue pause (header)

`<sched-queue>` is the dashboard header widget: it reads `GET /queue` and shows
**queue: active** / **queue: paused (since …)** with a single **pause** /
**resume** button over `POST /queue/pause|resume` (idempotent on the server — the
button never races). The shell mounts it in the header next to the token box; the
standalone mode is where an operator stops the queue without touching the daemon.

A pause is *skip, not catch-up*: recurring schedules do not run for the paused
window (their next slot is computed forward), while one-off and retried runs that
were already due do play once on resume. Alerts, `tasks.json` sync and
retention/prune keep working. See [Admin API](admin-api) for the routes.

When the host has no queue accessor (an embedded `createAdminApi` without the
engine link), the routes answer **501** and the widget says **queue: n/a** with
the button disabled — never a fake "active", never a button that cannot work.

## Webhooks & tokens

`<sched-webhooks>` lists incoming webhooks with their state badges (`active` /
`paused` / `disabled`, `hasSecret`, `file` for tasks.json-managed rows,
`old until …` while a rotated secret is still accepted) and offers
pause/resume, disable/enable and secret rotation. The **rotate** button is
shown only for runtime webhooks — file-managed ones are rotated in tasks.json
(the API answers `400 file-managed`). The **deliveries journal** below the list
shows, per delivery: received time, delivery id, verdict (`scheduled` /
`dispatched` / `filtered` / `rejected` / `skipped` / `failed`), reason and
reason code, payload digest + size, and the run ids built from the delivery's
`runIds` projection (`listRuns({scheduleId})`, computed by the admin API — never
stored on the delivery). Run ids are shown as copyable text (short id, full id
in the title): the standalone dashboard has no run-detail route. Clicking a webhook id filters the journal to that
webhook; the status select narrows it by verdict.

`<sched-tokens>` lists trigger tokens with state (active / expired / revoked)
and lets you create one (task + label) and revoke it. The plaintext token is
shown **exactly once** in a banner right after creation — the list and the
API never return it again.

## 4. Custom UI

`createAdminApi` exposes the same REST surface the components use — health, runs,
tasks, schedules, plus trigger / pause / resume / delete. See [Admin API](admin-api).

## Footer & version

The shell page footer shows the `@schedjs/ui` version, the daemon version (fetched
from `/health`), the admin-api mount and a GitHub link. The header carries the queue
indicator (`<sched-queue>`) and the token field.

## Auth (SCHED_ADMIN_KEY)

With a key set on the daemon, the shell prompts for it in the header (saved to
localStorage) — or pass `?token=…` on the URL, or set `el.token` on components.

## Embedded apps (no daemon)

An embedded engine can mount the admin api itself and use any UI mode:

```ts
import { createEngine, createInternalRunner, createSqliteStorage } from '@schedjs/core';
import { createAdminApi } from '@schedjs/admin-api';

const engine = createEngine({ /* … */ });
const admin = createAdminApi({ engine, storage, auth: { apiKey: '…' } });

// in your http server, mount /sched/api → admin.handleRequest(req, res)
```

Then point the shell at it with `?api=/sched/api` (mode 2), or drop components into
your page (mode 3).
