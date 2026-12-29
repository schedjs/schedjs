# Webhooks — incoming and outgoing

> Incoming webhooks turn provider events into scheduled runs; outgoing webhooks push sched events to your endpoints — signatures, filters, mapping, delivery journals and rotation

sched has two webhook directions that share the delivery-journal vocabulary
but nothing else:

<table>
<thead>
  <tr>
    <th>
      Direction
    </th>
    
    <th>
      Who calls whom
    </th>
    
    <th>
      Page
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <strong>
        Incoming
      </strong>
    </td>
    
    <td>
      an external provider (GitHub, Stripe, Telegram, your service) POSTs to sched's ingress listener and fires a task
    </td>
    
    <td>
      this page
    </td>
  </tr>
  
  <tr>
    <td>
      <strong>
        Outgoing
      </strong>
    </td>
    
    <td>
      sched emits run/schedule/queue events and signed POSTs them to your HTTPS endpoint, with retries and a DLQ
    </td>
    
    <td>
      <a href="outbound-webhooks">
        Outgoing webhooks
      </a>
    </td>
  </tr>
</tbody>
</table>

Incoming webhooks let an external event (a GitHub push, a Stripe payment, a
Telegram update, or your own service) fire a sched task. Each accepted delivery
becomes a **one-shot run** of the target task — no polling, no glue service.

```text
provider ──POST /hooks/:id──▶ ingress listener ──▶ verify signature
                                     │
                                     ├─ filter miss ───────────▶ 202 filtered
                                     ├─ schema mismatch ────────▶ 422 rejected
                                     └─ accepted ──▶ delivery (scheduled)
                                                        + derived slot wh:<id>:<deliveryId>
                                                        └─▶ run of the task with mapped data
```

## Enable the ingress listener

The ingress listener is a **separate HTTP server**, off by default:

```bash
schedd --tasks tasks.json --ingress-port 8081 --ingress-host 0.0.0.0
```

<table>
<thead>
  <tr>
    <th>
      Flag
    </th>
    
    <th>
      Default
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
        --ingress-port
      </code>
    </td>
    
    <td>
      — (off)
    </td>
    
    <td>
      Serve <code>
        POST /hooks/:id
      </code>
      
       + <code>
        GET /health
      </code>
      
       on this port
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        --ingress-host
      </code>
    </td>
    
    <td>
      <code>
        127.0.0.1
      </code>
    </td>
    
    <td>
      Bind address (put a reverse proxy in front for TLS/public traffic)
    </td>
  </tr>
</tbody>
</table>

The listener serves **only** those two routes — the admin API has no
`/hooks/:id` route and answers `404` there. `GET /health` answers liveness and
is not rate-limited.

Limits: 1 MB body cap (`413` before buffering; the upload is drained for at
most 5 s so the client can read the response), per-IP token bucket (`429` +
`Retry-After`). The rate limiter keys on the socket address; `X-Forwarded-For`
is not trusted.

## Declare webhooks in `tasks.json`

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
        provider
      </code>
    </td>
    
    <td>
      <code>
        generic | github | stripe | telegram
      </code>
      
       (anything else fails load)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        dedupKey
      </code>
    </td>
    
    <td>
      required, globally unique across the file; webhook id is derived: <code>
        wh_<sha256(taskName NUL dedupKey)[:24]>
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        secret
      </code>
      
       / <code>
        previousSecret
      </code>
    </td>
    
    <td>
      write-only; <code>
        ${ENV_VAR}
      </code>
      
       is substituted <strong>
        only
      </strong>
      
       on the file-load path (an unset variable fails fast naming the variable)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        filter
      </code>
    </td>
    
    <td>
      AND-list of <code>
        { path, op, value? }
      </code>
      
       — ops <code>
        equals | in | exists | prefix
      </code>
      
      ; paths <code>
        $.headers.<name>
      </code>
      
       (case-insensitive) or <code>
        $.body.<a.b>
      </code>
      
      ; a missing path is <code>
        false
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        template
      </code>
    </td>
    
    <td>
      JSON value; strings starting with <code>
        $.
      </code>
      
       resolve against the event <strong>
        body
      </strong>
      
      , <code>
        null
      </code>
      
       passes the body through; result is validated against the task <code>
        inputSchema
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        providerConfig
      </code>
    </td>
    
    <td>
      <code>
        { toleranceSeconds? }
      </code>
      
       for Stripe (default 300)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        priority
      </code>
      
      , <code>
        retry
      </code>
    </td>
    
    <td>
      optional per-webhook overrides (inherit from the task when absent)
    </td>
  </tr>
</tbody>
</table>

Sync semantics: file webhooks are `fileManaged: true`; a webhook removed from
the file is disabled with `disabledBy: 'sync'` (its pending deliveries are
skipped as `webhook-disabled`), returning re-enables it, and operator-disabled
ones are never re-enabled by sync. Runtime webhooks created through the API are
not touched by sync.

## Providers and signatures

Signatures are verified over the **raw request body** before JSON parsing, with
constant-time comparison. An unknown webhook id and a bad signature answer the
same `401` in comparable time.

<table>
<thead>
  <tr>
    <th>
      Provider
    </th>
    
    <th>
      Signature header
    </th>
    
    <th>
      Delivery id
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        generic
      </code>
    </td>
    
    <td>
      <code>
        X-Sched-Signature-256: sha256=<hex>
      </code>
      
       (HMAC-SHA256)
    </td>
    
    <td>
      <code>
        X-Sched-Delivery-Id
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        github
      </code>
    </td>
    
    <td>
      <code>
        X-Hub-Signature-256: sha256=<hex>
      </code>
      
       (HMAC-SHA256)
    </td>
    
    <td>
      <code>
        X-GitHub-Delivery
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        stripe
      </code>
    </td>
    
    <td>
      <code>
        Stripe-Signature: t=<unix>,v1=<hex>[,v1=…]
      </code>
      
       over <code>
        <t>.<raw body>
      </code>
      
      , timestamp tolerance <code>
        providerConfig.toleranceSeconds
      </code>
      
       (default 300 s)
    </td>
    
    <td>
      <code>
        event.id
      </code>
      
       (<code>
        body.id
      </code>
      
      , fallback <code>
        body.event.id
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        telegram
      </code>
    </td>
    
    <td>
      <code>
        X-Telegram-Bot-Api-Secret-Token
      </code>
      
       (constant-time shared secret)
    </td>
    
    <td>
      <code>
        update_id
      </code>
    </td>
  </tr>
</tbody>
</table>

A duplicate signature header is rejected. Delivery ids must be 1–128 chars of
`[A-Za-z0-9_.:-]` (otherwise `400`).

## Response codes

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
      accepted — delivery <code>
        scheduled
      </code>
      
       (derived slot created) or <code>
        filtered
      </code>
      
       (filter did not match)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        400
      </code>
    </td>
    
    <td>
      invalid JSON body, missing/malformed delivery id, bad hook id
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        401
      </code>
    </td>
    
    <td>
      unknown/disabled/deleted webhook or bad signature (same body and timing)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        413
      </code>
    </td>
    
    <td>
      body over 1 MB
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
      
       fails the task <code>
        inputSchema
      </code>
      
       — delivery stored <code>
        rejected
      </code>
      
       (<code>
        reasonCode: 'bad-schema'
      </code>
      
      )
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
      per-IP rate bucket exhausted (checked before lookup/body read)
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
      
      ; retries recover
    </td>
  </tr>
</tbody>
</table>

## Delivery journal

`GET /deliveries?webhookId=&status=&limit=&offset=` returns accepted deliveries,
newest first, each with the projected `runIds` of its derived slot (capped at
10 000; `runIdsTruncated: true` says the list was clipped) and the payload
digest/size.

Delivery statuses: `scheduled`, `dispatched`, `filtered`, `rejected`, `skipped`,
`failed`. Terminal deliveries keep at most 64 KB of payload and are pruned after
7 days by default (`deliveryRetentionMs`, `0` turns retention off). The
dashboard's **Webhooks** page shows the same journal next to each webhook.

## Manage at runtime

Admin API (details in [Admin API](admin-api)):

- `GET/POST /webhooks`, `GET/PATCH/DELETE /webhooks/:id` — runtime webhooks
(`id = randomUUID()`, `fileManaged: false`); secrets are write-only.
- `POST /webhooks/:id/pause|resume|disable|enable` — state transitions, mirrored
to pending derived slots.
- `POST /webhooks/:id/rotate` — runtime secret rotation: the old secret moves to
`previousSecret` and stays accepted for 24 h; file-managed webhooks answer
`400 file-managed` (change the `${ENV}` value instead).
- `POST /tokens`, `GET /tokens`, `POST /tokens/:id/revoke` — trigger tokens
scoped to `POST /tasks/{name}/run` of one task (`Authorization: Bearer …`).

Also available as MCP tools (`list_webhooks`, `get_webhook`, `create_webhook`,
`update_webhook`, `delete_webhook`, `list_tokens`, `create_token`,
`revoke_token`, `list_deliveries`) and through the Admin API (and the admin UI
surfaces built on it).

## What a delivery runs

- A delivery creates a one-shot slot `wh:<webhookId>:<deliveryId>` for the target
task; when it fires, the run's `data` is the mapped payload (or raw body when
`template` is `null`), validated against the task `inputSchema`.
- Pausing/disabling a webhook updates its pending slots; deleting a webhook
retires pending slots as `slot-deleted`. A skipped delivery never starts a run.
- `runIds` on the delivery are a projection of the runs created by that slot —
nothing extra is stored on the delivery.

## Security checklist

- Keep secrets in environment variables (`${ENV}`) and rotate through
`previousSecret` with the 24 h overlap; secrets are never returned by any API.
- Terminate TLS at a reverse proxy and forward to the ingress port over loopback
or a private network; rate limiting at the edge if you need per-client IPs.
- The ingress listener is separate from the admin API — do not expose the admin
port publicly to compensate.
- See [Security](security) for the full posture.

## Outgoing webhooks

Pushing sched events to your endpoints (12 event types, Standard Webhooks
signatures, retries, DLQ, `subscriptions[]` in `tasks.json`) is covered on the
[Outgoing webhooks](outbound-webhooks) page. The two layers are independent:
incoming needs `--ingress-port`, outgoing needs no listener — only the
destination URL.
