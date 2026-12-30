# Overview

> Admin UI Overview screen — health, queue control, running and queued runs, last-24h failures, source drift and outgoing-webhook DLQ counters.

The **Overview** screen is the “is sched alive?” page of the admin UI at
`/overview` (sidebar group **Monitor**). Unlike the collection screens it is a
composite health view, not a list, and it is not a registry item — it ships in
the standalone admin app (`@schedjs/ui`).

## What it shows

<table>
<thead>
  <tr>
    <th>
      Block
    </th>
    
    <th>
      Source
    </th>
    
    <th>
      Behaviour
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      Health badge
    </td>
    
    <td>
      <code>
        GET /health
      </code>
    </td>
    
    <td>
      <code>
        healthy · v<version>
      </code>
      
       or <code>
        unreachable
      </code>
      
      ; shows the error under the row when the call fails
    </td>
  </tr>
  
  <tr>
    <td>
      Queue state + Pause / Resume
    </td>
    
    <td>
      <code>
        GET /queue
      </code>
      
      , <code>
        POST /queue/pause|resume
      </code>
    </td>
    
    <td>
      <code>
        queue: active
      </code>
      
       or <code>
        queue: paused (since …)
      </code>
      
      ; buttons are enabled for <code>
        operator
      </code>
      
      + only and disabled for viewers; pausing freezes claiming, not the daemon
    </td>
  </tr>
  
  <tr>
    <td>
      Running now
    </td>
    
    <td>
      <code>
        GET /runs?status=running
      </code>
    </td>
    
    <td>
      <code>
        DataTable
      </code>
      
       of the runs in flight (task, runner, status, started), capped at the first 100 (badge renders <code>
        100+
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      Queued
    </td>
    
    <td>
      <code>
        GET /runs?status=queued
      </code>
    </td>
    
    <td>
      Count of runs waiting in the queue (capped at <code>
        100+
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      Failures · last 24h
    </td>
    
    <td>
      <code>
        GET /runs?status=failed&since=<now-24h>
      </code>
    </td>
    
    <td>
      <code>
        DataTable
      </code>
      
       of failures started in the window, same 100 cap
    </td>
  </tr>
  
  <tr>
    <td>
      Source drift
    </td>
    
    <td>
      <code>
        GET /sources
      </code>
      
       + <code>
        GET /policy
      </code>
    </td>
    
    <td>
      <code>
        DataTable
      </code>
      
       of sources with <code>
        policyDrift
      </code>
      
      , plus a <code>
        policy drift
      </code>
      
       badge when the global policy has drifted; each row links to <code>
        /sources/:id
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      Outgoing webhook backlog
    </td>
    
    <td>
      <code>
        GET /outbound/stats
      </code>
    </td>
    
    <td>
      DLQ counters (<code>
        dead
      </code>
      
      , <code>
        oldestDeadAt
      </code>
      
      , <code>
        oldestPendingAt
      </code>
      
      ) and per-subscription dead counts
    </td>
  </tr>
</tbody>
</table>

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
