# Task sources (sources)

> Connect task definitions from an external manifest — sched.manifest/v1, transports, sync states, ownership, ceilings and secrets, all without a restart

A **source** is a record of where task definitions come from. Instead of (or
next to) a local `tasks.json`, a source publishes a manifest document
(`sched.manifest/v1`) and sched imports its tasks. Adding, editing or deleting
a source, changing its schedule, ceiling, token or secret takes effect in the
running process — no restart, no re-deploy.

`tasks.json` keeps working: its tasks carry `origin: "tasks.json"`, imported
tasks carry `origin: "source:<source-id>"`, and the two coexist.

## Quick example

```json
{
  "schema": "sched.manifest/v1",
  "title": "billing workers",
  "tasks": [
    {
      "id": "invoice-sync",
      "config": { "url": "https://billing.example/run", "auth": { "apiKey": "secret:billing-key" } },
      "schedules": [{ "cron": "0 * * * *", "timezone": "UTC" }],
      "timeoutMs": 600000
    }
  ]
}
```

Register an `http` source pointing at the manifest, then sync it:

```bash
curl -X POST http://127.0.0.1:8080/api/sources \
  -H "Authorization: Bearer $SCHED_ADMIN_KEY" \
  -H "content-type: application/json" \
  -d '{"id":"billing","type":"http","data":{"url":"https://billing.example/sched/manifest.json"}}'

curl -X POST http://127.0.0.1:8080/api/sources/billing/refresh \
  -H "Authorization: Bearer $SCHED_ADMIN_KEY"
```

The task appears as `billing:invoice-sync` with `origin: "source:billing"`.

## Manifest v1

Top-level object — only these fields, unknown keys fail validation:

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
      Notes
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        schema
      </code>
    </td>
    
    <td>
      string
    </td>
    
    <td>
      exactly <code>
        "sched.manifest/v1"
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        title
      </code>
      
       / <code>
        description
      </code>
    </td>
    
    <td>
      string
    </td>
    
    <td>
      optional metadata
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        tasks
      </code>
    </td>
    
    <td>
      array
    </td>
    
    <td>
      required; each element is a task definition
    </td>
  </tr>
</tbody>
</table>

Task element fields: `id` (required, slug `[a-z0-9._-]+`, unique in the
manifest), `config` (required), `runner` (optional — only when it matches the
source type), `inputSchema`, `schedules`, `tz`, `priority`, `retry`,
`onOverlap`, `timeoutMs`, `label`, `title`, `description`.

- **Runner matrix**: `http→http`, `docker→docker`, `process→process`,
`ssh→ssh`, `internal→internal`; an `mcp` source always runs `mcp` and must
**not** declare a `runner` field.
- **Names**: imported task name is `<source-id>:<id>`. A colon in a manual
(`tasks.json` / API) task name is rejected with a message to rename it —
the colon is reserved for source tasks.
- **Secrets**: config values may reference `secret:<name>` only (`env:` is
rejected in manifests, `reason=refs`). Ref values are resolved at run time,
never stored in the manifest snapshot.
- **Unknown fields** (top level or in a task) are rejected fail-fast; a wrong
schema version is rejected the same way.
- **Digest**: `sha256` of the canonical JSON of the normalized manifest — the
idempotency key. The same digest is a zero-write no-op; a new digest is a
diff.

Validation reasons: `schema` | `field` | `runner` | `refs` | `duplicate-id` |
`validate-config` | `limits` (manifest over the global `manifest.maxBytes` /
`manifest.maxTasks` ceiling — measured on the manifest JSON / `tasks` length).

## Transports

One fetcher per source type (`createManifestFetcher` in `@schedjs/core`; the
daemon uses it by default and accepts a `sourceFetcher` override):

<table>
<thead>
  <tr>
    <th>
      Type
    </th>
    
    <th>
      Where the manifest comes from
    </th>
    
    <th>
      <code>
        data
      </code>
      
       fields
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        http
      </code>
    </td>
    
    <td>
      <code>
        GET
      </code>
      
       the manifest URL (ETag/If-None-Match; 304 reuses the cached manifest → no-op)
    </td>
    
    <td>
      <code>
        url
      </code>
      
       (or <code>
        manifestUrl
      </code>
      
      ), optional <code>
        headers
      </code>
      
      , <code>
        timeoutMs
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        docker
      </code>
    </td>
    
    <td>
      <code>
        /sched/manifest.json
      </code>
      
       inside the image via <code>
        docker run --rm <image> cat
      </code>
    </td>
    
    <td>
      <code>
        image
      </code>
      
      , optional <code>
        pull
      </code>
      
       (pull the tag first)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        process
      </code>
    </td>
    
    <td>
      a local file or the stdout of a command
    </td>
    
    <td>
      <code>
        file
      </code>
      
       or <code>
        command
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        ssh
      </code>
    </td>
    
    <td>
      <code>
        cat <file>
      </code>
      
       (or a command) on a remote host, host-key pinned
    </td>
    
    <td>
      <code>
        host
      </code>
      
      , <code>
        file
      </code>
      
      /<code>
        command
      </code>
      
      , auth via <code>
        keyFromEnv
      </code>
      
      /<code>
        passwordFromEnv
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        mcp
      </code>
    </td>
    
    <td>
      <code>
        tools/list
      </code>
      
       of an MCP server → one task per tool (<code>
        id
      </code>
      
       = tool name, <code>
        config = { server, tool }
      </code>
      
      , <code>
        inputSchema
      </code>
      
      )
    </td>
    
    <td>
      <code>
        server
      </code>
      
       config
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        internal
      </code>
    </td>
    
    <td>
      an in-process provider registered by the embedding host (no network)
    </td>
    
    <td>
      <code>
        provider
      </code>
      
       (provider name; defaults to the source id)
    </td>
  </tr>
</tbody>
</table>

Any transport failure rejects the fetch and is classified as a **transport**
error (see below), never as an invalid manifest.

## Sync: pull, refresh, push

The daemon runs a per-source pull loop (`sourcePullTickMs`, default 60 s tick;
the per-source interval is the source ceiling `pullIntervalMs`, default 5 min).
You can also sync immediately:

- `POST /api/sources/{id}/refresh` — manual refresh (admin API / MCP
`refresh_source`).
- `POST /api/sources/{id}/push` — authenticated by the source's own push token
(`Authorization: Bearer <token>`), not the admin key. Create a token with
`POST /api/sources/{id}/tokens` (plaintext returned once), revoke it with
`DELETE /api/sources/{id}/tokens?tokenId=…`.

Only one sync per source runs at a time; syncs are serialized per source.

### States

<table>
<thead>
  <tr>
    <th>
      State
    </th>
    
    <th>
      Meaning
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        ok
      </code>
    </td>
    
    <td>
      last sync succeeded; counter zero, <code>
        lastError
      </code>
      
       cleared
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        invalid
      </code>
    </td>
    
    <td>
      manifest failed validation: <code>
        lastError
      </code>
      
       carries the reason, <strong>
        the previous good manifest stays in force
      </strong>
      
      , the transport counter does not grow, no degraded alert
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        degraded
      </code>
    </td>
    
    <td>
      after N consecutive transport failures (source ceiling <code>
        degradedAfter
      </code>
      
      , default 3): <code>
        lastError
      </code>
      
       + alert event + <code>
        WARN
      </code>
      
      ; imported tasks keep working
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        archived
      </code>
    </td>
    
    <td>
      source was soft-deleted (<code>
        DELETE /api/sources/{id}
      </code>
      
      )
    </td>
  </tr>
</tbody>
</table>

Any successful valid sync returns the source to `ok` and resets the counter.
Registering the same source id again revives an archived source and picks its
tasks up again.

## Ownership and drift

- The **manifest owns** `config`, `inputSchema`, `timeoutMs`; sync applies
them silently and audits the change.
- The **operator owns** schedules, `paused`/`disabled`, and pinning.

  - `schedule.owner=manifest` (default): a changed recommendation updates the
  firing rule silently (audited).
  - `schedule.owner=operator`: sync never writes the rule — it reports the
  recommendation as drift. Editing a source task's schedule through
  `POST /api/schedules` or `PATCH /api/schedules/{id}` claims ownership
  (`owner=operator`, audit `source.task.schedule_operator`).
  - `accept` applies the recommendation (and keeps `owner=operator`);
  `reject` hides the drift until a new manifest digest.
- `meta.pinned`: sync holds `config`/`inputSchema`/`timeoutMs`; accepting
applies them and clears the pin, rejecting hides the drift per digest.
- **Orphaned**: a task missing from the manifest keeps its row and run history
but is flagged `meta.orphaned`; its schedules are not enabled for new runs
(a running run finishes, a queued slot does not start). Returning to the
manifest clears the flag without auto-enabling anything the operator
disabled or paused.
- `DELETE /api/sources/{id}` is a soft delete: source archived, tasks
orphaned. `?purgeTasks=true` (or `DELETE /api/sources/{id}/purge`) removes
the task rows explicitly; run history stays per retention.

## Ceilings and secrets

Ceilings are runtime policy in storage, edited without a restart through
`/api/policy` (global) and `/api/sources` (`ceiling` per source):

<table>
<thead>
  <tr>
    <th>
      Ceiling
    </th>
    
    <th>
      Scope
    </th>
    
    <th>
      What it bounds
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
      global + source
    </td>
    
    <td>
      allowedTools patterns (http URL, docker <code>
        image@command
      </code>
      
      , process/ssh command head, mcp <code>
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
      global
    </td>
    
    <td>
      reject private/loopback http targets (SSRF guard)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        secrets
      </code>
    </td>
    
    <td>
      global
    </td>
    
    <td>
      <code>
        { pattern?, deny? }
      </code>
      
       — permitted / always-denied secret names
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        manifest
      </code>
    </td>
    
    <td>
      global + source
    </td>
    
    <td>
      <code>
        { maxBytes?, maxTasks? }
      </code>
      
       — the global limit applies to every source; a source may set a tighter limit (must be a subset, <code>
        409
      </code>
      
       otherwise)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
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
    </td>
    
    <td>
      source
    </td>
    
    <td>
      per-source runtime limits (enforced on import and at run start)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        maxParallelRuns
      </code>
    </td>
    
    <td>
      source
    </td>
    
    <td>
      cap on in-flight (<code>
        running
      </code>
      
      /<code>
        queued
      </code>
      
      ) runs of the source's tasks, checked at run start (excess dispatch = <code>
        failed
      </code>
      
       run with <code>
        ceiling: … maxParallelRuns
      </code>
      
      ); serialized in-process per storage object (another process — daemon + embedded host — on the same DB is not fenced)
    </td>
  </tr>
</tbody>
</table>

- `source ⊆ global`: creating or updating a source with a ceiling outside the
global one fails with `409 policy-conflict`; narrowing the global ceiling
that breaks an existing source fails with `409` listing the conflicting
source ids. `runners` keys must be runners of the source type's matrix
(`http` source → `http` only). Policy and source writes are serialized inside
the admin API (check + write is one unit), so two concurrent writes cannot
slip a source past the invariant.
- Note: while a previous apply left skipped tasks (ceiling/conflict errors in
the sync report), a repeat sync with the same digest is **not** a no-op — it
re-applies so a widened ceiling can pick the skipped tasks up.
- Checks run on **import** (a violating task is skipped and reported in the
sync result) and at **run start** (a run outside the ceiling fails with
`error` starting with `ceiling:`, no retry, no source degradation).
- `tasks.json`/API tasks are checked against the global ceiling only.
- The `runners` block in `tasks.json` seeds the global policy on first start
only; later file edits are not applied and surface as `policy-drift`
(`GET /api/policy` → `drift`; every source view carries `policyDrift`).

Secrets live in a write-only store (AES-256-GCM, master key `SCHED_SECRET_KEY`
or an embedding option; rotation with `SCHED_SECRET_KEY_PREVIOUS`):

- `GET /api/secrets` lists names/meta only — values are never returned; `PUT /api/secrets/{name}` sets, `DELETE /api/secrets/{name}` removes.
- A missing secret or a name outside the policy fails the run explicitly
(`error` starting with `secret:`), never silently.
- Values never reach storage dumps, logs, run snapshots or the audit journal;
the audit records names only.
- See [Security → Secrets](security#secrets-secret-store--resolver-seam) and
[Admin API → Sources, secrets, policy](admin-api#sources-secrets-policy).

## Embedding hosts (no-restart in-process sources)

Embedded hosts (an internal catalog, CRM or planner service) use the same
service layer as the admin API and plug an in-process manifest provider:

```ts
import { createAdminApi } from '@schedjs/admin-api';
import { createManifestFetcher } from '@schedjs/core';

const sourceFetcher = createManifestFetcher({
  internal: {
    providers: {
      // provider name = source.data.provider (or the source id)
      catalog: () => buildManifestFromCatalog(), // sched.manifest/v1 object
    },
  },
});

const api = createAdminApi({ engine, storage, sourceFetcher });
// register + sync the internal source through the same admin API (or MCP):
//   POST /sources  {"id":"catalog","type":"internal","data":{"provider":"catalog"}}
//   POST /sources/catalog/refresh
```

The daemon accepts the same seam via `createDaemon({ sourceFetcher })`; its
built-in default handles all network transports. Internal providers never
touch the network and are called in-process on each sync.

## Surfaces

- **Admin API**: `/api/sources` CRUD, refresh/manifest/tasks/drift, accept,
reject, pin/unpin, purge, tokens, push; `/api/secrets`; `/api/policy` — full
route table in [Admin API](admin-api#sources-secrets-policy).
- **MCP**: `list_sources`, `get_source`, `create_source`, `update_source`,
`delete_source`, `refresh_source`, `list_sources_tasks`, `accept_drift`,
`reject_drift`, `pin_task`, `unpin_task`, `set_secret`, `list_secrets`,
`get_policy`, `set_policy` — see [MCP server](mcp).
- **UI**: the **Sources** screen lists sources with state/lastError/policy
drift, refresh, details (tasks with orphaned/drift/pinned/owner flags),
accept/reject/pin/unpin, purge, push tokens, ceiling and secret names. The
**Tasks** screen filters by origin and marks orphaned/pinned tasks.
- **Core**: `validateManifest`, `canonicalJson`, `createSource`,
`syncSource`, `createSourceSyncService`, `createManifestFetcher`,
`acceptSourceTaskDrift` / `rejectSourceTaskDrift`,
`pinSourceTask` / `unpinSourceTask`, `deleteSource`, `purgeSourceTask`,
`createSecretStore`, `resolveConfigRefs`, `readPolicyStatus` (see the
package typings).
