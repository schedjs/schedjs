---
title: "Overview"
description: "Admin UI Overview screen — health, queue control, running and queued runs, last-24h failures, source drift and outgoing-webhook DLQ counters."
navigation:
  order: 1
---

The **Overview** screen is the “is sched alive?” page of the admin UI at
`/overview` (sidebar group **Monitor**). Unlike the collection screens it is a
composite health view, not a list, and it is not a registry item — it ships in
the standalone admin app (`@schedjs/ui`).

## What it shows

| Block | Source | Behaviour |
|---|---|---|
| Health badge | `GET /health` | `healthy · v<version>` or `unreachable`; shows the error under the row when the call fails |
| Queue state + Pause / Resume | `GET /queue`, `POST /queue/pause\|resume` | `queue: active` or `queue: paused (since …)`; buttons are enabled for `operator`+ only and disabled for viewers; pausing freezes claiming, not the daemon |
| Running now | `GET /runs?status=running` | `DataTable` of the runs in flight (task, runner, status, started), capped at the first 100 (badge renders `100+`) |
| Queued | `GET /runs?status=queued` | Count of runs waiting in the queue (capped at `100+`) |
| Failures · last 24h | `GET /runs?status=failed&since=<now-24h>` | `DataTable` of failures started in the window, same 100 cap |
| Source drift | `GET /sources` + `GET /policy` | `DataTable` of sources with `policyDrift`, plus a `policy drift` badge when the global policy has drifted; each row links to `/sources/:id` |
| Outgoing webhook backlog | `GET /outbound/stats` | DLQ counters (`dead`, `oldestDeadAt`, `oldestPendingAt`) and per-subscription dead counts |

The queue counts are derived from runs — the admin API's `/queue` carries only
the pause flag. A failed refresh clears the counts instead of showing stale
numbers, and load errors render through the single `Alert` surface.

## Refresh and links

- Live screens poll every **5000 ms** by default; override with `?refresh=<ms>`
  (`?refresh=0` disables polling).
- Overview links into `/runs`, `/sources/:id` and the outgoing webhook screens
  (`/outbound/subscriptions`, `/outbound/deliveries`, `/outbound/events`).
- The same screen is documented together with the other Admin UI views in
  [Admin UI](/docs/ui).
