# Admin UI

> Four ways to consume the sched admin UI — standalone, embedded at a path, registry components, or your own on the admin api

The sched admin UI is a **React app composed from the UI registry items** plus a
small adapter to the [admin api](admin-api) (`createAdminApi` from
`@schedjs/admin-api`), which the daemon mounts at `/api/*` and embedded apps can
mount at any path. Status vocabulary, cron math and formatting come from
`@schedjs/ui-headless`.

The standalone shell ships in **@schedjs/ui** and exposes the `sched-ui` binary.
The browser shows the run history (status/task filters), expands a run to stream
its log, previews schedule cron rules with upcoming runs, and pauses/resumes the
queue from the header.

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
      host the built app under <code>
        /sched
      </code>
      
      , <code>
        ?api=/sched/api
      </code>
    </td>
    
    <td>
      mount the UI inside your own site
    </td>
  </tr>
  
  <tr>
    <td>
      3. <strong>
        Components
      </strong>
    </td>
    
    <td>
      install registry items from <a href="/ui">
        <code>
          /ui
        </code>
      </a>
      
       into your React/Vue app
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

Open **http://127.0.0.1:8081**. The server binds `127.0.0.1` by default and proxies
`/api/*` to the daemon on the same origin — no CORS setup, and the Bearer token
never leaves the browser→sched-ui hop.

Options: `--proxy <origin>` (default `http://127.0.0.1:8080`, env
`SCHED_UI_PROXY`), `--port <n>` (default `8081`), `--host <addr>` (default
`127.0.0.1`).

> **Cache control.** Every admin bundle file (index + assets) is served with
> `Cache-Control: no-store` and `/api/*` proxy responses with `no-cache` — a
> rebuilt UI or a fresh run snapshot is never served stale from the browser
> cache. The page is served with `Referrer-Policy: no-referrer` and the proxy
> strips `Referer` before forwarding to the daemon.

**Auth.** The daemon's mode decides how the UI authenticates
([Admin API](admin-api)):

- `keys` / `both` — pass `SCHED_ADMIN_KEY` (or a role key) as `?token=…` on the
URL (there is no token field in the toolbar anymore). A token from the query
string is scrubbed from browser history right away, kept in memory and sent
only as `Authorization: Bearer …` (in memory, scrubbed from the URL). The legacy `localStorage` key `sched-token` is **not** read anymore — a stale key must not silently sign the browser in; without `?token=` the login form (cookie session) shows.
- `users` — the browser uses the cookie session from `POST /auth/login`
(`sched_session`, HttpOnly, SameSite=Lax); no token is sent as a header.
- `both` — cookie session if available; `?token=…` still selects key-based
access. A provided key disables the login form completely.
- `trusted-proxy` — the embedding host authenticates the user and injects the
signed identity header; the browser carries no sched credential.
- `none` — explicit open API (warning in the log).

**Login form and role gating.** In `users`/`both` mode the shell starts with
`GET /me`: a `401` without a saved key shows the login form
(`POST /auth/login { login, password }`, same-origin cookies, `credentials: include`) and a `401` with a saved key keeps the Bearer-token path (no form).
After login the shell calls `GET /me` again and shows the subject (name, role,
initials) in the sidebar footer; the user menu there holds `sign out`
(`POST /auth/logout`, clears the cookie session and returns to the form) — no
api/daemon chrome. The role gates the navigation: `admin` sees the Admin group
(Users, Keys, Audit) and Tokens, `operator` and `viewer` do not — a deep link to
`/access/*` or `/tokens` renders an “Access denied” view. They still see
Overview and Webhooks, but Webhooks mutation controls stay disabled for
non-admins. The server still enforces the role
matrix on every route ([Admin API](admin-api)); a daemon without `GET /me` (or
an unknown role) falls back to the full navigation, as does embedded usage.

In cookie modes every mutation must carry a same-origin `Origin` header (the UI
runs same-origin behind `sched-ui serve` or your own mount), otherwise the API
answers `403 { "error": "csrf" }`.

**Navigation (History API).** Screens are real views, not hash anchors: the shell
uses `history.pushState` / `popstate` with paths `/runs`, `/schedules`, `/tasks`,
`/sources`, `/overview`, `/webhooks`, `/outbound/subscriptions`,
`/outbound/deliveries`, `/outbound/events`, `/tokens`, `/access/users`,
`/access/keys`, `/access/audit` (detail pages add `/:id`) and a sidebar grouped
Monitor / Configure / Access / Admin. The
sidebar has the app name on top and the user menu at the bottom, and collapses
to an icon rail with the header trigger (state remembered in `localStorage`).
Only the active view renders. Legacy `#runs`-style links are rewritten to `/runs`.
`sched-ui serve` answers GET on a known History API route with `index.html`
(200, `no-store`), so deep links and refresh work; missing asset files and
unknown paths still return 404. Embedded
mounts must do the same fallback and set the SPA base via `?base=/sched` (or it is
derived from `?api=/sched/api`); the app injects `<base>` before loading assets so
`./assets/*` resolve on deep links.

**One screen contract: list = DataTable, entity = detail page (decision:129).**
Every collection screen renders through the same shell (`components/screen.tsx``ListScreen`): card header with title and description, one toolbar row (search,
`SegmentedControl` filter, primary “New …” action), then the `DataTable` item
with its shared pager. The first column is the entity name as a link to its
detail page `/<route>/:id`; a row carries at most two `sm` action buttons, the
rest lives on the detail. An entity that has children or more than two actions
gets a `DetailScreen` page: back link, title, state badges and actions in the
header, `Separator`, key-value facts, and its child collections rendered with
the same `DataTable`. Creation is never a form above the table: every “New …”
button opens a modal **create dialog** (`components/dialog.tsx``CreateDialog`, a native `<dialog>` opened with `showModal()`) on top of the
list — tasks, schedules, sources, webhooks, users, keys and tokens alike. The
list stays mounted behind the dialog; Esc, Close and a click on the backdrop
close it, and a successful create closes it back to the list (keys and tokens
switch the dialog to the one-time secret panel first). Deep links to
`/<route>/new` open the same dialog over the list. Loading, error and empty
states come from `DataTable` and the single `Alert` surface only.
`/overview` is a composite health page, not a list; `/runs` and `/tasks` are
the reference list screens.

Detail routes: `/schedules/:id`, `/sources/:id`, `/webhooks/:id`,
`/access/users/:id`. Create dialogs: `/schedules/new`, `/sources/new`,
`/tasks/new`, `/webhooks/new`, `/access/users/new`, `/access/keys/new`,
`/tokens/new`.

**Access screens (admin-only, standalone).** Users, Keys and Audit are real
screens at `/access/users`, `/access/keys`, `/access/audit` for the `admin`
role only — they are not registry items (decision:119).

- **Users** — `DataTable` of local accounts (login → `/access/users/:id`, role,
active/disabled, created, last login); row actions are revoke sessions and
disable/enable. The create dialog `/access/users/new` posts `POST /users` with
login `^[a-z0-9._-]{3,64}$` or an email address (max 254 chars) and password ≥ 12
characters (validated client-side too). The detail page changes role (`PUT /users/{id} { role }`) and
resets the password (`POST /users/{id}/password`); disable/enable is
`PUT /users/{id} { disabled }`, revoke sessions
`POST /users/{id}/sessions/revoke`. Passwords are write-only: the list
carries no password or hash material, and reset values are never echoed.
Server conflicts map to readable messages (`login-exists`, `last-admin`,
`bad-request`).
- **Keys** — `DataTable` of key metadata (`label`, masked key
`sched_<8-char prefix>*****`, `scope`,
`taskName`, state active/expired/revoked, `createdAt`, `expiresAt`) — never a
hash or secret; scope/task/subject filters go to `GET /keys` and apply
automatically — a scope segment on click, the text fields while typing
(debounced, with a clear button in the field); revoke
(`POST /keys/{id}/revoke`) is two-step (Revoke → Confirm revoke). The create dialog `/access/keys/new` issues role keys (`scope` =
`viewer` / `operator` / `admin`, default TTL 90 days; empty expiry = default
TTL) and trigger keys (`scope=trigger`, `taskName` required). A new key's
expiry is a **date picker** (the `date-picker` registry item), not a free-text
ISO field; the plaintext is shown exactly once in a reveal panel — a read-only
field with an icon **Copy to clipboard** button inside it (it switches to a
check mark);
closing the panel or leaving the screen drops it for good.
- **Audit** — read-only `DataTable` over `GET /audit?actor=&action=&from=&to=&limit=`
(`from`/`to` are date pickers, sent as the start/end of that UTC day):
each row shows `at`, actor, action and target (`taskName` / `sourceId`); the
JSON `detail` (never secret values) is revealed by expanding the row. Filters
go to the query params and apply automatically while typing (debounced); `Reset`
clears them; the admin API has no prune route — prune older rows
locally with `sched audit prune --before <ISO-8601>`.

**Monitor and Access screens.** Overview, Webhooks and Tokens are real screens
at `/overview`, `/webhooks`, `/tokens` (standalone pages, not registry items).

- **Overview** (`Monitor`) — the composition “is sched alive” page: health badge
(`GET /health`, version or `unreachable`), queue state (`GET /queue`) with
pause/resume for `operator`+ (disabled for viewers), what runs right now
(`GET /runs?status=running`), how many runs wait (`status=queued`), failures started
in the last 24 hours (`status=failed&since=<now-24h>`), and source drift
(`policyDrift` sources + the global `GET /policy` drift flag). The queue
counts come from runs — the admin API's `/queue` carries only the pause flag;
lists cap at the first 100 (counts render `100+`). A failed refresh clears the
counts instead of showing stale numbers.
Running now, failures and source drift are `DataTable`s like every other
list; the drift table links each source to `/sources/:id`.
The screen refreshes every `?refresh=<ms>` interval while it is open.
- **Webhooks** (`Access`) — two tabs, **Incoming | Outgoing** (`/webhooks` =
incoming, `/outbound/subscriptions`, `/outbound/deliveries`, `/outbound/events`
for outgoing). Incoming is a `DataTable` of incoming webhooks (`GET /webhooks`:
`taskName` → `/webhooks/:id`, `provider`, paused/disabled/file-managed
badges, `hasSecret`, priority, `dedupKey`, `previousSecretExpiresAt`,
created). The detail page holds the mutations: pause/resume and
disable/enable (`POST /webhooks/{id}/(pause|resume|disable|enable)`), edit
(`PATCH /webhooks/{id}` — sends only changed fields, new secret optional),
secret rotation (`POST /webhooks/{id}/rotate { secret }` — the old secret stays
valid until `previousSecretExpiresAt`), two-step delete
(`DELETE /webhooks/{id}`) and the read-only delivery journal of that webhook
(`GET /deliveries?webhookId=&status=&limit=&offset=`, paged by 10) with
`deliveryId`, status, reason/reason-code, payload size, produced runs and
`receivedAt`, plus a status filter. Secrets are write-only and never rendered
back. Webhook mutations are `admin`-only: `viewer`/`operator` see the list
and journal with mutation controls disabled. File-managed webhooks (declared
in `tasks.json`) are read-only here. The create dialog `/webhooks/new` posts
`POST /webhooks` (taskName, provider, write-only secret, optional
priority/dedupKey).
- **Outgoing webhooks** (`Webhooks → Outgoing`): **Subscriptions**
(`/outbound/subscriptions`) lists subscriptions with URL, types, state badges,
the dead counter from `/outbound/stats` (`deadBySubscription`, unknown ids
read `(deleted)`), last delivered time and secret state; the detail screen
edits and runs pause/resume, disable/enable, rotate (secret modal shown once)
and a two-step delete — `fileManaged` rows have no mutation controls. The
create form lists the types from `/outbound/event-types`, task-name and
external-id globs, `allowPrivate`, `timeoutMs` and write-only extra headers
(names shown, values replaceable). **Deliveries**
(`/outbound/deliveries`) filters by subscription, status and event type,
polls every 5 s, and the detail screen renders the event payload and
`attemptLog` as text (never HTML) with Resubmit/Discard for `dead` rows. The
**Events** journal lists captured events. **Overview** shows the DLQ counters
(`dead`, `oldestDeadAt`, `oldestPendingAt`) from `/outbound/stats`. Outgoing
screens refetch after every mutation.
- **Tokens** (`Access`) — trigger tokens through the `/tokens` alias
(`scope=trigger`, admin-only): `DataTable` of task, label, created, expires
and state with a two-step revoke (`POST /tokens/{id}/revoke`). The create
dialog `/tokens/new` posts `POST /tokens { taskName, label, expiresAt? }`
(expiry optional and validated in the future) and the plaintext is shown once
in the same reveal panel with the icon **Copy to clipboard** button — closing it
or leaving the screen drops the plaintext for good. Non-admins do not see the Tokens nav item and a deep link
renders “Access denied”. Source push-tokens live on the Sources detail page.
- **Schedules** (`Configure`) — `DataTable` of task, rule, timezone, next run
and last-run status; the detail page `/schedules/:id` shows the facts, the
`CronField` preview with upcoming firing times and manages the rule: pause /
resume (`POST /schedules/{id}/(pause|resume)`), edit (`PATCH /schedules/{id}`
with `{ schedule, tz }` — cron / interval / once in human syntax; a `once`
rule is picked with the `date-picker` and `time-input` items as a wall-clock
`YYYY-MM-DD HH:MM` in the schedule's timezone, prefilled from `at` when the
detail page loads), two-step
delete (`DELETE /schedules/{id}`). The create dialog `/schedules/new` creates an imperative
schedule on an existing task (`POST /schedules`: taskName, one of
cron/interval/once, tz). Mutations are `operator`+ (viewers see them disabled).
- **Tasks** (`Configure`) — `DataTable` of task (name → `/tasks/:name`), runner,
origin and state (orphaned / pinned / paused / disabled / active). The detail
page has Run now (`POST /tasks/{name}/run`, then jumps to Runs), pause/resume
(`POST /tasks/{name}/(pause|resume)`) and two-step delete
(`DELETE /tasks/{name}`); the create dialog `/tasks/new` registers a runtime task
(`POST /tasks`) with runner-specific fields instead of raw JSON: http —
URL + method; docker — image; process — argv command + optional cwd; ssh —
host, username, keyFromEnv, command; mcp — transport (stdio/http), tool,
server command or URL; internal — handler; optional tz. The page states where
the task's code lives for the chosen runner (sched never hosts code).
- **Sources** (`Configure`) — `DataTable` of source, type, state, policy drift
and last sync error with a refresh row action; the detail page
`/sources/:id` holds the imported tasks (`DataTable`, accept/reject drift,
pin/unpin), push tokens (`DataTable`, issue/revoke), ceiling & policy JSON,
secret names and purge. The create dialog `/sources/new` declares a source (`POST /sources`:
id, type and type-specific fields — http: manifest URL; docker: image;
process: manifest file path; ssh: host, file, keyFromEnv; internal: provider;
mcp: server config JSON), with a one-line hint of where each type reads its
`sched.manifest/v1` manifest.

**Design patterns (shared).** The admin app keeps one set of layout rules in
`packages/registry/src/app.css`: 16px base text (`text-xs` 14px, `text-sm` 16px,
run-status pills badge-sized), one control height `--control-h: 2.25rem` for
inputs/segmented controls and `md` buttons (forms align on one bottom
baseline, `sm` = 32px for row actions), one pager row under every table owned
by the `DataTable` item (Previous / page info / Next, rows-per-page combobox
right-aligned; the screen passes `showToolbar={false}` because it draws its own
toolbar), one screen
shell for lists and details
(`components/screen.tsx`: `ListScreen`, `DetailScreen`, `Facts`, `EntityLink`
over the shared `NavContext`), one table/pager via the `DataTable` item (every
list and every child collection, including the delivery journal),
`SegmentedControl` for filters — every table filter is automatic: a segment
applies on click, a text filter applies while typing (`components/use-debounced.ts`,
250–300 ms), there is no Apply button; text inputs are `InputGroup` + `Input` +
`InputClear` so the clear button sits in the field — three button roles only
(`primary` / `default` / `destructive`, no `ghost` in views), one create dialog
(`components/dialog.tsx`: a native modal `<dialog>` over the list, opened by
every “New …” button — title and description top-left, a corner X, fields
stacked in one column with `FieldDescription` hints, and `DialogActions`
(Cancel + primary) right-aligned at the foot), one one-time-secret panel
(`components/issued-secret.tsx`: `InputGroup` + read-only `Input` with an icon
Copy to clipboard button inside the field) and one error surface: `components/alert.tsx`
plus `[role="alert"].text-destructive` styling so app and registry-item errors
look identical. Typography: bold only links (and table/section headers) —
data values are regular weight; monospace only for cron expressions, JSON,
logs, secrets and identifiers — timestamps are UTC `YYYY-MM-DD HH:MM:SSZ`
in regular text; badges carry state semantics only (metadata such as runner,
role, scope is plain text). Screens have a title, no description line under
it. The sidebar has the brand on top, the footer user menu (sign out) and
collapses to an icon rail from the header.

**Refresh.** Live screens poll every 5000 ms. Override with `?refresh=<ms>`
(`?refresh=0` disables polling; invalid or negative values fall back to 5000).

## 2. Embedded at a path

Host the built static bundle (`dist/admin/` from the package; `apps/admin/dist/`
in the repo) under any path (nginx, CDN, your app's static folder) — asset URLs
are relative (`./assets/...`), so the same build works at `/`, `/sched/`, or any
prefix. Serve only `dist/admin/` as browser content — `dist/serve.js` is the Node
server and must not be exposed statically. Point the app at your admin api mount
with query overrides:

- `?api=/sched/api` — admin api mount; must be a same-origin path (default `/api`;
a cross-origin value is ignored so the Bearer token cannot leave the origin)
- `?token=…` — Bearer token (scrubbed from history, sent only as `Authorization`)
- `?refresh=<ms>` — polling interval; `0` disables auto-refresh

Serve the directory with `Cache-Control: no-store` and keep the `no-referrer`
policy (also present as a `<meta name="referrer" content="no-referrer">` tag in
`index.html`).

## 3. Components via the registry

The UI catalog at [`/ui`](/ui) lists every registry item with install commands,
tokens and frames. Items are installed into your project as source files with the
shadcn CLI (React and Vue bindings):

```bash
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/run-log.json
npx shadcn@latest add https://schedjs.github.io/schedjs/ui/r/vue/run-log.json   # Vue binding
```

Wave 1 items (blocks and components):

<table>
<thead>
  <tr>
    <th>
      Item
    </th>
    
    <th>
      What it does
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <a href="/docs/ui/data-table">
        <code>
          data-table
        </code>
      </a>
    </td>
    
    <td>
      Server-mode table (paging/sorting/filtering/selection/expansion)
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/run-log">
        <code>
          run-log
        </code>
      </a>
    </td>
    
    <td>
      Virtualized run log viewer (10k lines, follow toggle, load more)
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/run-status">
        <code>
          run-status
        </code>
      </a>
    </td>
    
    <td>
      Run status badge (attempt/retry/progress)
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/upcoming-runs">
        <code>
          upcoming-runs
        </code>
      </a>
    </td>
    
    <td>
      Next run times for a cron rule + timezone
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/cron-field">
        <code>
          cron-field
        </code>
      </a>
    </td>
    
    <td>
      Cron input with validation, description and preview
    </td>
  </tr>
</tbody>
</table>

Wave 2 items — shell primitives ported from the keyframery canon (MIT, React + Vue):

<table>
<thead>
  <tr>
    <th>
      Item
    </th>
    
    <th>
      What it does
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <a href="/docs/ui/sidebar">
        <code>
          sidebar
        </code>
      </a>
    </td>
    
    <td>
      App sidebar shell: provider, sidebar, trigger, groups, menu buttons, badges, inset
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/card">
        <code>
          card
        </code>
      </a>
    </td>
    
    <td>
      Card surface with header, title, description, action, content and footer
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/badge">
        <code>
          badge
        </code>
      </a>
    </td>
    
    <td>
      Status badge with dot, count and variants
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/button">
        <code>
          button
        </code>
      </a>
    </td>
    
    <td>
      Button with variants, sizes and pending state
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/input">
        <code>
          input
        </code>
      </a>
    </td>
    
    <td>
      Text input and input group with clear button
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/select">
        <code>
          select
        </code>
      </a>
    </td>
    
    <td>
      Select field and popup list with items, groups and indicators
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/segmented-control">
        <code>
          segmented-control
        </code>
      </a>
    </td>
    
    <td>
      One-of-N segmented control with a sliding indicator
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/field">
        <code>
          field
        </code>
      </a>
    </td>
    
    <td>
      Field parts: label, control, description, error, field set/group
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/separator">
        <code>
          separator
        </code>
      </a>
    </td>
    
    <td>
      Hairline between groups, with optional label
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/tooltip">
        <code>
          tooltip
        </code>
      </a>
    </td>
    
    <td>
      Short hint on hover or keyboard focus, with arrow and shortcut
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/date-picker">
        <code>
          date-picker
        </code>
      </a>
    </td>
    
    <td>
      Date field: typed date, calendar popup, clear and presets
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/time-input">
        <code>
          time-input
        </code>
      </a>
    </td>
    
    <td>
      Time field: hour and minute segments, 12/24-hour clock, min/max
    </td>
  </tr>
</tbody>
</table>

Wave 2 blocks (data screens, React + Vue):

<table>
<thead>
  <tr>
    <th>
      Item
    </th>
    
    <th>
      What it does
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <a href="/docs/ui/queue-health">
        <code>
          queue-health
        </code>
      </a>
    </td>
    
    <td>
      Queue panel: active/queued/concurrency, paused badge, progress, pause/resume callbacks
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/runs-block">
        <code>
          runs-block
        </code>
      </a>
    </td>
    
    <td>
      Runs screen: status/task/runner/time filters, paging, bulk cancel/retry (≤100), two-step delete, auto-refresh
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/schedule-form">
        <code>
          schedule-form
        </code>
      </a>
    </td>
    
    <td>
      Cron form: validation, description, upcoming runs preview, submit
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/webhook-deliveries">
        <code>
          webhook-deliveries
        </code>
      </a>
    </td>
    
    <td>
      Delivery log: rows, status filter, paging, loading/empty/error states
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/outbound-subscriptions">
        <code>
          outbound-subscriptions
        </code>
      </a>
    </td>
    
    <td>
      Outgoing webhook subscriptions: URL/types/state, dead counter, secret status, lifecycle actions, file-managed rows
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/outbound-deliveries">
        <code>
          outbound-deliveries
        </code>
      </a>
    </td>
    
    <td>
      Outgoing delivery log: subscription/status/event-type filters, detail with payload + attempt log, resubmit/discard
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="/docs/ui/tokens-list">
        <code>
          tokens-list
        </code>
      </a>
    </td>
    
    <td>
      Trigger tokens: list, two-step revoke confirm, states
    </td>
  </tr>
</tbody>
</table>

The admin app (`apps/admin`) is composed only from these registry items — it
never imports `@ui-sdk/*` or `@keyframery/*` directly (gate test).

Theming uses shadcn-style CSS tokens (`--background`, `--foreground`,
`--muted`, …) mapped with Tailwind `@theme inline`; the token bridge recipe is in
[UI tokens](ui-tokens). Shared framework-free helpers (status vocabulary, cron
next-runs/validation) live in `@schedjs/ui-headless`.

## 4. Custom UI

`createAdminApi` exposes the same REST surface the shell and the registry items
use — health, runs (list/detail/cancel/retry/bulk), queue (get/pause/resume),
tasks, schedules, webhooks, tokens and deliveries. See
[Admin API](admin-api).

### Embedded apps (no daemon)

An embedded engine can mount the admin api itself and use any UI mode. Auth is
**required and explicit** (`createAdminApi` throws without `auth`) — pick the
mode that matches how your host identifies its users:

```ts
import { createEngine, createInternalRunner, createSqliteStorage } from '@schedjs/core';
import { createAdminApi } from '@schedjs/admin-api';

const engine = createEngine({ /* … */ });

// keys/both: service key (the UI sends Authorization: Bearer …)
const admin = createAdminApi({
  engine,
  storage,
  apiPrefix: '/sched/api', // cookie Path + same-origin origin
  auth: { mode: 'both', apiKey: '…' },
});

// users: cookie login form (POST /sched/api/auth/login); bootstrap with
// `sched users add alice --role admin --db <file>`
const usersAdmin = createAdminApi({ engine, storage, apiPrefix: '/sched/api', auth: { mode: 'users' } });

// trusted-proxy: the host signs the user header (cidrs + HMAC + nonce)
const proxyAdmin = createAdminApi({
  engine,
  storage,
  apiPrefix: '/sched/api',
  auth: {
    mode: 'trusted-proxy',
    trustedProxy: { header: 'x-sched-proxy', secret: process.env.PROXY_SECRET!, cidrs: ['10.0.0.0/8'] },
  },
});

// in your http server, mount /sched/api → admin.handleRequest(req, res)
```

Then point the app at it with `?api=/sched/api` (mode 2), or drop registry items
into your own page (mode 3). Mode 1 (standalone) needs no code — just
`sched-ui serve --proxy …`.

<table>
<thead>
  <tr>
    <th>
      Mode
    </th>
    
    <th>
      Auth in the four UI modes
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      1. Standalone
    </td>
    
    <td>
      <code>
        sched-ui serve
      </code>
      
       proxies <code>
        /api/*
      </code>
      
       to the daemon; <code>
        keys
      </code>
      
      /<code>
        both
      </code>
      
       take <code>
        ?token=…
      </code>
      
      , <code>
        users
      </code>
      
       uses the login cookie, <code>
        trusted-proxy
      </code>
      
       relies on the daemon being behind your proxy
    </td>
  </tr>
  
  <tr>
    <td>
      2. Embedded at a path
    </td>
    
    <td>
      serve the bundle under the same origin as the api mount; pass <code>
        apiPrefix
      </code>
      
       matching that mount so the cookie <code>
        Path
      </code>
      
       and <code>
        Origin
      </code>
      
       CSRF check line up
    </td>
  </tr>
  
  <tr>
    <td>
      3. Components
    </td>
    
    <td>
      same as mode 2 — components talk to the admin api mount you configure
    </td>
  </tr>
  
  <tr>
    <td>
      4. Custom UI
    </td>
    
    <td>
      <code>
        createAdminApi({ auth })
      </code>
      
       — the role matrix is enforced server-side regardless of the client
    </td>
  </tr>
</tbody>
</table>
