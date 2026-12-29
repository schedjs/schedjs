# Outgoing webhooks

> Native outbound event layer — 12 event types, durable deliveries, Standard Webhooks signatures, retries, DLQ with resubmit/discard, SSRF guard, subscriptions[] in tasks.json and the alerts preset

Outgoing webhooks let sched push events (run finished, run failed, schedule
missed, queue paused, …) to your own HTTPS endpoints. Unlike [incoming
webhooks](webhooks), sched is the sender here: no files to watch, no polling.

```text
engine / daemon ──emit(type, fields)──▶ outbound_events (flat envelope)
                                              │
                                              ▼ fanout (subs matching type/glob or preset)
                                        outbound_deliveries (pending, one per subscription)
                                              │  1s tick + nudge, claim + lease
                                              ▼
                                   signed POST ──▶ your endpoint
                                              │
                 2xx delivered · 410 dead+disable(gone) · else retry (10 attempts / 96 h)
                                              ▼
                                         dead (DLQ) ──▶ resubmit / discard
```

## Quick start

Create a runtime subscription through the admin API (`viewer` to read,
`operator` to mutate — see [Admin API](admin-api#outbound-webhooks)):

```bash
curl -X POST http://127.0.0.1:8080/api/outbound/subscriptions \
  -H "Authorization: Bearer $SCHED_ADMIN_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "url": "https://hooks.example.com/sched",
    "types": ["run.failed", "run.succeeded"],
    "taskNames": ["nightly-*"]
  }'
```

The response carries the subscription and — exactly once — its signing
`secret`. If you lose the secret, rotate it (`POST /outbound/subscriptions/:id/rotate`) and read the new one from that response;
it is never returned again. Or declare the subscription in `tasks.json` as a
`subscriptions[]` entry (see
[Declarative subscriptions](#declarative-subscriptions-tasksjson)) so the file
stays the single source of truth.

Events are produced by the daemon's engine and delivery worker when the outbound
layer is enabled (default `true`): `outbound: { enabled: false }` on
`createDaemon` turns emit, fanout, reconciliation and the worker off.

## Event envelope

Every payload is one flat JSON document. `version` is the contract version
(`1`), `event` duplicates `type` for old receivers (deprecated at 1.0),
`timestamp` is the ISO-8601 occurrence time, and `externalId` appears only when
it is not `null`:

```json
{
  "version": 1,
  "event": "run.failed",
  "type": "run.failed",
  "timestamp": "2026-01-01T02:00:00.000Z",
  "externalId": "tenant-42",
  "task": { "name": "nightly-backup", "runner": "http" },
  "run": {
    "id": "run_abc",
    "status": "failed",
    "attempt": 2,
    "error": "http 503",
    "startedAt": "2026-01-01T01:59:00.000Z",
    "finishedAt": "2026-01-01T02:00:00.000Z",
    "scheduleId": "sched_1"
  },
  "consecutiveFailures": 3
}
```

`event.id` (`evt_<24 hex>`) is the stored event id: it travels as the
`webhook-id` header (not inside the payload). Reconcilable events derive it from
a canonical key (`evt_<sha256(key)[:24]>`) so a re-emit is idempotent; transient
events get a random id. Use it as your deduplication key. Nullable fields are
explicit `null`s; fields that do not apply to a type are absent (the 12 shapes
below are exact per type).

## Event types (12)

All types share `contractVersion: 1`; the effective reference list is
`GET /outbound/event-types`.

### `run.started`

A run was dispatched (`status=running`).

```json
{
  "version": 1, "event": "run.started", "type": "run.started", "timestamp": "2026-01-01T01:59:00.000Z",
  "task": { "name": "nightly-backup", "runner": "http" },
  "run": {
    "id": "run_abc", "status": "running", "attempt": 1, "trigger": "schedule",
    "scheduleId": "sched_1", "startedAt": "2026-01-01T01:59:00.000Z", "triggeredBy": "operator:vitya"
  }
}
```

### `run.succeeded`

A run finished successfully. `previousFailures` appears only when the run
recovered from a non-zero failure streak.

```json
{
  "version": 1, "event": "run.succeeded", "type": "run.succeeded", "timestamp": "2026-01-01T02:00:05.000Z",
  "task": { "name": "nightly-backup", "runner": "http" },
  "run": {
    "id": "run_abc", "status": "succeeded", "attempt": 1, "error": null,
    "startedAt": "2026-01-01T02:00:00.000Z", "finishedAt": "2026-01-01T02:00:05.000Z", "scheduleId": "sched_1"
  },
  "previousFailures": 2
}
```

### `run.failed`

A run failed terminally (retries exhausted or non-retryable).

```json
{
  "version": 1, "event": "run.failed", "type": "run.failed", "timestamp": "2026-01-01T02:00:00.000Z",
  "task": { "name": "nightly-backup", "runner": "http" },
  "run": {
    "id": "run_abc", "status": "failed", "attempt": 2, "error": "http 503",
    "startedAt": "2026-01-01T01:59:00.000Z", "finishedAt": "2026-01-01T02:00:00.000Z", "scheduleId": "sched_1"
  },
  "consecutiveFailures": 3
}
```

### `run.cancelled`

A run was cancelled.

```json
{
  "version": 1, "event": "run.cancelled", "type": "run.cancelled", "timestamp": "2026-01-01T02:00:00.000Z",
  "task": { "name": "nightly-backup", "runner": "http" },
  "run": {
    "id": "run_abc", "status": "cancelled", "attempt": 1, "error": null,
    "startedAt": "2026-01-01T01:59:00.000Z", "finishedAt": "2026-01-01T02:00:00.000Z", "scheduleId": "sched_1"
  }
}
```

### `run.orphaned`

A run was orphaned — no live worker holds it after the orphan sweep. `run.error`
is always `orphaned run — no live worker holds it`.

```json
{
  "version": 1, "event": "run.orphaned", "type": "run.orphaned", "timestamp": "2026-01-01T02:00:00.000Z",
  "task": { "name": "nightly-backup", "runner": "http" },
  "run": {
    "id": "run_abc", "status": "failed", "attempt": 1,
    "error": "orphaned run — no live worker holds it",
    "startedAt": "2026-01-01T01:59:00.000Z", "finishedAt": "2026-01-01T02:00:00.000Z", "scheduleId": "sched_1"
  }
}
```

### `run.retry.scheduled`

A failed attempt scheduled a retry (transient event, not reconciled).

```json
{
  "version": 1, "event": "run.retry.scheduled", "type": "run.retry.scheduled", "timestamp": "2026-01-01T02:00:00.000Z",
  "task": { "name": "nightly-backup", "runner": "http" },
  "run": { "id": "run_abc", "attempt": 1, "error": "http 503" },
  "nextRunAt": "2026-01-01T02:00:30.000Z",
  "backoffMs": 30000
}
```

### `schedule.missed`

A schedule slot was missed and skipped (transient). `delayMs` is how late the
slot was noticed at emit time (`now - scheduledAt`), so `delayMs: 90000` means
the event fired 90 s after the scheduled slot.

```json
{
  "version": 1, "event": "schedule.missed", "type": "schedule.missed", "timestamp": "2026-01-01T02:01:30.000Z",
  "task": { "name": "nightly-backup", "runner": "http" },
  "schedule": { "id": "sched_1", "scheduledAt": "2026-01-01T02:00:00.000Z", "delayMs": 90000 }
}
```

### `schedule.overlap-skipped`

A schedule slot was skipped by the overlap policy (transient).

```json
{
  "version": 1, "event": "schedule.overlap-skipped", "type": "schedule.overlap-skipped", "timestamp": "2026-01-01T02:00:00.000Z",
  "task": { "name": "nightly-backup", "runner": "http" },
  "schedule": { "id": "sched_1", "slotAt": "2026-01-01T02:00:00.000Z" },
  "run": { "id": "run_abc" }
}
```

### `sync.failed`

Tasks sync failed; `consecutiveFailures === 1` is the first failure of a streak
(transient). This event has no task, so its `taskName`/`scheduleId`/`runId`
index columns are `null` and the payload carries no `task` object.

```json
{
  "version": 1, "event": "sync.failed", "type": "sync.failed", "timestamp": "2026-01-01T02:00:00.000Z",
  "error": "tasks.json: 1 invalid task", "consecutiveFailures": 1
}
```

### `queue.paused`

The queue was paused (transient).

```json
{
  "version": 1, "event": "queue.paused", "type": "queue.paused", "timestamp": "2026-01-01T02:00:00.000Z",
  "pausedAt": "2026-01-01T02:00:00.000Z", "startPaused": false
}
```

### `queue.resumed`

The queue was resumed (transient). `pausedMs` is the time since the matching
`queue.paused`; `skippedSchedules`/`deferredRuns` count slots skipped and runs
deferred during the pause.

```json
{
  "version": 1, "event": "queue.resumed", "type": "queue.resumed", "timestamp": "2026-01-01T02:05:00.000Z",
  "pausedMs": 300000, "skippedSchedules": 2, "deferredRuns": 1
}
```

### `subscription.disabled`

A subscription was disabled automatically (`gone` on HTTP 410, `auto` after a
dead delivery). This event has no task: its `taskName`/`scheduleId`/`runId`
index columns are `null` and the payload carries no `task` object.

```json
{
  "version": 1, "event": "subscription.disabled", "type": "subscription.disabled", "timestamp": "2026-01-01T02:00:00.000Z",
  "subscription": { "id": "sub_1" }, "reason": "gone"
}
```

## Signature verification

Requests are signed with the **Standard Webhooks** scheme (v1). Headers:

<table>
<thead>
  <tr>
    <th>
      Header
    </th>
    
    <th>
      Value
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <code>
        webhook-id
      </code>
    </td>
    
    <td>
      event id (<code>
        evt_…
      </code>
      
      ) — deduplication key
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        webhook-timestamp
      </code>
    </td>
    
    <td>
      unix seconds at the attempt
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        webhook-signature
      </code>
    </td>
    
    <td>
      <code>
        v1,<base64(HMAC-SHA256(key, "<id>.<timestamp>.<body>"))>
      </code>
      
       — space separated when a previous secret is also valid
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        user-agent
      </code>
    </td>
    
    <td>
      <code>
        sched/<version>
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        content-type
      </code>
    </td>
    
    <td>
      <code>
        application/json
      </code>
    </td>
  </tr>
</tbody>
</table>

The signing key is derived from the subscription secret: `whsec_<base64>` keys
are base64-decoded to 32 bytes (`validateOutboundSecret` rejects anything else);
any other secret string is used as raw UTF-8 bytes.

Reference test vector (same as the Standard Webhooks spec):

```text
secret     whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw
webhook-id msg_p5jXN8AQM9LWM0D4loKWxJek
timestamp  1614265330
body       {"test": 2432232314}
signature  v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=
```

Verification example (Node.js, no dependencies):

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifySchedWebhook(secret, rawBody, headers, toleranceSec = 300) {
  const id = headers['webhook-id'];
  const ts = Number(headers['webhook-timestamp']);
  if (!id || !Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() / 1000 - ts) > toleranceSec) return false;
  let key;
  if (secret.startsWith('whsec_')) {
    key = Buffer.from(secret.slice('whsec_'.length), 'base64');
    // same check as validateOutboundSecret on the sched side
    if (key.length !== 32) return false;
  } else {
    key = Buffer.from(secret, 'utf8');
  }
  const expected = createHmac('sha256', key)
    .update(`${id}.${ts}.${rawBody}`)
    .digest('base64');
  const candidates = String(headers['webhook-signature'] ?? '')
    .split(' ')
    .filter((part) => part.startsWith('v1,'))
    .map((part) => Buffer.from(part.slice(3), 'base64'));
  return candidates.some(
    (cand) => cand.length === Buffer.from(expected, 'base64').length &&
      timingSafeEqual(cand, Buffer.from(expected, 'base64')),
  );
}
```

Verify over the **raw** request body (before JSON parsing), reject stale
timestamps, and treat `webhook-id` as the dedup key. The snippet is receiver-side
and mirrors `validateOutboundSecret`'s 32-byte `whsec_` check, and
short-circuits on the first matching candidate.

### Secret rotation

`POST /outbound/subscriptions/:id/rotate` (or the `rotate` action in MCP / UI)
replaces the secret and keeps the old one as `previousSecret` for **24 hours**.
During that window every request carries two signatures in `webhook-signature`:
`v1,<new> v1,<old>`. After expiry the old secret is dropped lazily at send time.
Rotating twice overwrites the previous secret. A concurrent rotation race is
resolved with one CAS retry, then `409 rotate-conflict`. Secrets are write-only:
responses expose only `hasSecret` and `previousSecretExpiresAt`.

## Delivery statuses

`outbound_deliveries` move through:

<table>
<thead>
  <tr>
    <th>
      Status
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
        pending
      </code>
    </td>
    
    <td>
      scheduled, waiting for <code>
        nextAttemptAt
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        inflight
      </code>
    </td>
    
    <td>
      claimed by a worker under a lease (<code>
        leaseToken
      </code>
      
      , <code>
        leaseUntil
      </code>
      
      ); a crashed worker's lease expires and the row is reclaimed
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        delivered
      </code>
    </td>
    
    <td>
      receiver answered 2xx — terminal (sets <code>
        lastDeliveredAt
      </code>
      
       on the subscription)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        dead
      </code>
    </td>
    
    <td>
      retries exhausted, 96 h lifetime exceeded, or receiver answered 410 — DLQ, terminal for the worker
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        cancelled
      </code>
    </td>
    
    <td>
      <code>
        reason
      </code>
      
      : <code>
        subscription-disabled
      </code>
      
       or <code>
        subscription-deleted
      </code>
      
       — closed without HTTP
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        discarded
      </code>
    </td>
    
    <td>
      an operator discarded a dead delivery — terminal, no retry
    </td>
  </tr>
</tbody>
</table>

`lastError` on a failed attempt is one of: `http-<status>` (any non-2xx except
410), `ssrf-blocked`, `connect-refused`, `timeout`, `network-error`.

`attemptLog` keeps the last **40** entries; each entry is
`{n, at, statusCode, durationMs, error, responseBody}`. `n` is a sequence across
resubmits. `responseBody` is the receiver response trimmed to **2048** UTF-8
bytes and kept only for the **3 newest** entries (older entries keep `null`).
The worker reads at most **8 KB** of a response body; the whole request times
out after the subscription timeout (default **15000 ms**, allowed
`1000..60000`).

## Retries, timeouts and the delivery ladder

A failed attempt schedules the next one with the canon ladder (after attempt
1, 2, …):

```text
5 s · 5 min · 30 min · 2 h · 5 h · 10 h · 14 h · 20 h · 24 h
```

- Jitter ±10 % on every step.
- `Retry-After` (seconds or HTTP date) raises the delay, clipped to the 24 h cap
and never below the jittered ladder value; ignored on 2xx, 410 and lease
reclaim, and ignored when invalid, zero or in the past.
- **10 attempts** maximum (`OUTBOUND_MAX_ATTEMPTS`).
- **96 h** delivery lifetime from `resubmittedAt ?? createdAt`; the cap is
applied to `nextAttemptAt`, so a delivery past its deadline becomes `dead` —
a receiver that keeps answering with a long `Retry-After` can therefore burn
the remaining lifetime and end the delivery as `dead`.
- 2xx → `delivered`. **410 → dead** + the subscription is disabled with
`disabledBy: 'gone'`, pending deliveries are cancelled (`subscription-disabled`)
and a `subscription.disabled` event is emitted.
- Every other answer (3xx, 4xx including 401/403/404, 5xx) and every transport
error (`ssrf-blocked`, `connect-refused`, `timeout`, `network-error`) is
retried.
- Claim lease per attempt: `max(30 s, timeout + 15 s)`.

### Automatic disable

When a delivery becomes `dead` (not on 410 — that is immediate), the
subscription is auto-disabled only if all hold: subscription age ≥ 24 h,
`enabledAt` ≥ 24 h ago, and no successful delivery in the last **7 days**
(`lastDeliveredAt` older than 7 days; a subscription that never delivered must
be at least 7 days old). The worker then sets
`disabled: true`, `disabledBy: 'auto'`, cancels pending deliveries and emits
`subscription.disabled` (`reason: 'auto'`). A manual `enable` resets `enabledAt`
and starts the cooldown over.

## DLQ: resubmit, discard and the dead procedure

A `dead` delivery stays in storage and in the admin UI / events journal.

- **Resubmit** (`POST /outbound/deliveries/:id/resubmit`) — only for `dead`
(`409 delivery-not-resubmittable`; discard only for `dead` — `409 not-dead`);
returns the delivery to `pending` with `attempts: 0`, `resubmittedAt: now`,
`resubmitCount + 1`; the `attemptLog` and its sequence are preserved; the 96 h
lifetime **and** the 10-attempt budget restart from `resubmittedAt` (the
budget is per resubmit, not per delivery lifetime). The subscription must
exist and be active (`409 subscription-inactive`, missing → `404 subscription-not-found`).
- **Discard** (`POST /outbound/deliveries/:id/discard`) — only for `dead`;
terminal `discarded`, never retried.

Dead-delivery procedure:

1. Inspect the delivery detail (`GET /outbound/deliveries/:id`): `attemptLog`
(status codes and response bodies), `lastError`, `event.payload`.
2. Fix the cause (endpoint up, URL, headers, secret) — a disabled subscription
stays disabled until you `enable` it.
3. `resubmit` (retry the same event) or `discard` (give up). A subscription
auto-disabled on `auto`/`gone` must be re-enabled separately; a dead `receiver`
answer `410` means the endpoint is gone — create a new subscription instead.

## SSRF guard and `allowPrivate`

Outbound destinations are validated at create/patch and again at send time:

- URL must be `http`/`https`, 1..2048 chars, no `userinfo` (`user:pass@`); a bad
URL → `422 invalid-url`. Headers must be `{name: value}` strings; the
reserved set (`content-type`, `content-length`, `host`, `transfer-encoding`,
`connection`, `user-agent`, `webhook-id`, `webhook-timestamp`,
`webhook-signature`, `x-sched-signature-256`) is rejected → `422 invalid-header`.
A `whsec_` secret must decode to 32 bytes → `422 invalid-secret`. Timeout must
be an integer in `1000..60000` → `422 invalid-timeout`.
- By default a subscription may not target `localhost` / `*.localhost` or a
private IP literal (`invalid-url`), and at send time the resolved address is
checked against the full block list → `ssrf-blocked`:
`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`,
`172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`,
`192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`,
`224.0.0.0/4`, `240.0.0.0/4`, `255.255.255.255/32`; for IPv6: `::/96`,
`::ffff:0:0/96` (embedded IPv4 classified recursively), `64:ff9b::/96`
(NAT64, recursive), `2002::/16` (6to4), `2001::/32` (Teredo), `2001:db8::/32`,
`100::/64`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`. Loose IPv4
literals (`127.1`, `2130706433`, `0x7f000001`, octal) are normalized first.
- DNS is resolved **inside the connect path** (one lookup per attempt, no cache)
and the socket connects to the verified IP while TLS keeps the original
hostname for SNI/certificate validation. Redirects are not followed.
- `allowPrivate: true` is an explicit trust grant: it permits localhost names
and private destinations (used for local receivers and by the alerts preset).

## Limits and retention

<table>
<thead>
  <tr>
    <th>
      Limit
    </th>
    
    <th>
      Value
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      Worker concurrency
    </td>
    
    <td>
      8 overall (<code>
        concurrency
      </code>
      
      ), 2 per subscription (<code>
        perSubscriptionConcurrency
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      Worker tick
    </td>
    
    <td>
      1 s (<code>
        tickIntervalMs
      </code>
      
      ), plus an in-process nudge after emit/fanout
    </td>
  </tr>
  
  <tr>
    <td>
      Max attempts
    </td>
    
    <td>
      10 (<code>
        OUTBOUND_MAX_ATTEMPTS
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      Delivery lifetime
    </td>
    
    <td>
      96 h from <code>
        resubmittedAt ?? createdAt
      </code>
      
       (<code>
        deliveryMaxLifetimeMs
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      Attempt log
    </td>
    
    <td>
      40 entries, response body 2048 bytes on the 3 newest
    </td>
  </tr>
  
  <tr>
    <td>
      Response read cap
    </td>
    
    <td>
      8 KB
    </td>
  </tr>
  
  <tr>
    <td>
      Subscription timeout
    </td>
    
    <td>
      default 15000 ms, range 1000..60000
    </td>
  </tr>
  
  <tr>
    <td>
      Fanout attempts
    </td>
    
    <td>
      up to 10 before the event is closed (<code>
        fanoutDone
      </code>
      
      , <code>
        OUTBOUND_FANOUT_MAX_ATTEMPTS
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      Reconciler
    </td>
    
    <td>
      every 60 s, over a 24 h window (<code>
        reconcileIntervalMs
      </code>
      
      /<code>
        reconcileWindowMs
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      Retention
    </td>
    
    <td>
      30 days: terminal deliveries (<code>
        delivered
      </code>
      
      /<code>
        cancelled
      </code>
      
      /<code>
        discarded
      </code>
      
      ) with <code>
        finishedAt
      </code>
      
       older than the cutoff, then events older than the cutoff that completed fanout and have no remaining deliveries. <code>
        dead
      </code>
      
      /<code>
        pending
      </code>
      
      /<code>
        inflight
      </code>
      
       rows and events with live deliveries stay.
    </td>
  </tr>
</tbody>
</table>

The same retention step runs with the engine's hourly retention pass
(`pruneOutbound({ eventsBefore, deliveriesBefore })`). Daemon option:

```ts
createDaemon({
  tasks,
  outbound: {
    enabled: true,                 // false turns emit/fanout/reconcile/worker off
    concurrency: 8,
    perSubscriptionConcurrency: 2,
    reconcileIntervalMs: 60_000,
    reconcileWindowMs: 24 * 60 * 60 * 1000,
    deliveryMaxLifetimeMs: 96 * 60 * 60 * 1000,
  },
});
```

## Declarative subscriptions (`tasks.json`)

A top-level `subscriptions[]` block declares file-managed subscriptions:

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
      
       are reserved → <code>
        reserved-dedup-key
      </code>
      
      ; the id is derived <code>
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
      required; the same C6 validation as the API (<code>
        invalid-url
      </code>
      
      /<code>
        invalid-secret
      </code>
      
      /<code>
        invalid-type
      </code>
      
      /<code>
        invalid-glob
      </code>
      
      /<code>
        invalid-header
      </code>
      
      /<code>
        invalid-timeout
      </code>
      
       and the other codes)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        secret
      </code>
    </td>
    
    <td>
      <code>
        ${ENV}
      </code>
      
       placeholders are resolved <strong>
        only
      </strong>
      
       in <code>
        secret
      </code>
      
       and header values on the file-load path; a missing variable fails fast with <code>
        outbound subscription <id>: missing env <NAME>
      </code>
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
      glob arrays (null/omitted = all); see <a href="#glob-filters">
        Glob filters
      </a>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        headers
      </code>
    </td>
    
    <td>
      extra request headers; reserved headers are rejected (<code>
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
      optional; booleans / integer
    </td>
  </tr>
</tbody>
</table>

Sync semantics:

- The whole `subscriptions[]` list is validated eagerly; any error fails the
file load (fail-fast).
- Upsert by id preserving `createdAt`, `previousSecret`, `lastDeliveredAt`;
rows are `fileManaged: true` (API mutations answer `409 file-managed`).
- An entry removed from the file is disabled with `disabledBy: 'sync'` and its
pending deliveries are cancelled (`subscription-disabled`). A returned entry
clears the sync disable and sets `enabledAt = now`.
- Operator-disabled rows stay disabled; an `auto`/`gone` disabled row is
re-enabled when `url` or `secret` changes.
- A `secret` change rotates the secret: `previousSecret` = old for 24 h; the
rotation CAS is retried once, then logged and skipped.
- Runtime subscriptions (created via API) are never touched by sync.

## Glob filters

`taskNames` / `externalIds` entries are globs matched against the event's
`taskName` / `externalId`:

- `*` matches any substring; everything else is a literal; the whole value must
match; matching is case-sensitive. `*` is the only wildcard — repeated `*`
are redundant (`a**b` matches the same as `a*b`).
- Allowed characters: `*` and `[A-Za-z0-9_.:-]`. Anything else is
`422 invalid-glob` (type it wrong once and the API tells you).
- A non-empty list never matches an event whose value is `null`; an empty or
absent list matches everything.

## Alerts → preset subscriptions

`alerts` (see [Tasks](tasks#per-task-alert-routing) and
[Self-hosting → Status alerts](self-hosting#status-alerts)) now runs on the same
outbound layer: the daemon no longer calls `createAlerts` (the export remains
for embedded, storage-less use).

- The root `alerts` block becomes a file-managed preset subscription `alerts`
(`taskNames: null`, `preset: 'alerts'`, `presetConfig` with `on`, `onMissed`,
`onStreak`, `onSyncFailed`, `tasks`, `excludeTasks`, `legacySignature`).
- A task with its own `alerts.webhook` gets a separate preset subscription
`alerts:<sha256(taskName)[:16]>` (`taskNames: [taskName]`) and is excluded from
the root preset, so an event lands in exactly one preset subscription.
- Preset types: `run.failed`, `run.succeeded`, `run.cancelled`,
`schedule.missed`, `sync.failed`. The predicate mirrors `createAlerts`:
`on` gates `succeeded`/`cancelled`, `onStreak` gates `run.failed` (default 1;
`< 1` is clamped to 1), `onMissed` gates `schedule.missed`, `onSyncFailed`
gates `sync.failed` on `consecutiveFailures === 1`, per-task overrides merge
field-wise (arrays replace).
- `alerts.webhook.timeoutMs` is clamped to `1000..60000` with a log warning;
reserved headers are silently dropped; `${ENV}` is **not** substituted (as
before).
- When `alerts.webhook.secret` is set, the preset also sends the legacy header
`X-Sched-Signature-256: sha256=<hex HMAC-SHA256(secret, body)>` (raw secret
bytes, GitHub-model). Without a configured secret a `whsec_` secret is
generated and the legacy header is absent. This header shares its name with
the incoming `generic` provider header but not its scheme: incoming verifies
`sha256=<hex HMAC-SHA256(webhook secret, raw request body)>` on requests to
sched; the outgoing legacy header is sent by sched with the subscription
secret as raw UTF-8 bytes (a `whsec_` secret is **not** base64-decoded here).
- Preset subscriptions set `allowPrivate: true` (legacy alerts accepted any URL).

Behaviour changes for existing `alerts` users:

- Durable delivery: 10 attempts over up to 96 h instead of 3 attempts / 35 s.
- 4xx answers other than 410 are now retried; every non-2xx except 410 retries.
- The delivery timeout defaults to 15000 ms (configurable via
`alerts.webhook.timeoutMs`, clamped to 1..60 s).
- The payload keeps the flat alerts shape and adds `type`, `timestamp` and
`scheduleId` fields (additive).
- There is a delivery journal, DLQ (`dead`), resubmit/discard, and an events
journal per subscription.

## Transient events (best-effort)

Six types are **transient**: `run.retry.scheduled`, `schedule.missed`,
`schedule.overlap-skipped`, `sync.failed`, `queue.paused`, `queue.resumed`.
They get a random id, are never re-emitted by the reconciler, and are emitted
best-effort: `emit()` never throws (an outbound problem is an observability
problem, never an engine failure). Append is retried 3 times (100 ms, 500 ms
backoff) in FIFO order; a failed append is logged and dropped.

The reconciler (every 60 s over a 24 h window) re-emits reconcilable events
(`run.*`, `subscription.disabled`) for runs and auto-disabled subscriptions it
missed, and repairs unfinished fanouts (up to 10 attempts per event). Canonical
keys: `run.started:<runId>:<attempt>`, `run.succeeded:<runId>:<attempt>`,
`run.failed:<runId>:<attempt>`, `run.cancelled:<runId>:<attempt>`,
`run.orphaned:<runId>`, `subscription.disabled:<subscriptionId>:<iso(disabledAt)>`
(taken from the stored `disabledAt` column, so a re-emit yields the same id).

## Runtime lifecycle

<table>
<thead>
  <tr>
    <th>
      Action
    </th>
    
    <th>
      Effect
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      create
    </td>
    
    <td>
      <code>
        id = sub_<uuid>
      </code>
      
       (runtime) or <code>
        sub_<sha256(dedupKey)[:24]>
      </code>
      
       (file); <code>
        secret
      </code>
      
       returned once
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        pause
      </code>
    </td>
    
    <td>
      new deliveries stop, pending rows freeze (<code>
        paused: true
      </code>
      
      )
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        resume
      </code>
    </td>
    
    <td>
      overdue pending rows are staggered <code>
        now + min(index, 60) * 1 s
      </code>
      
       ordered by <code>
        (createdAt, id)
      </code>
      
      ; future rows untouched
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        disable
      </code>
      
       (operator)
    </td>
    
    <td>
      disabled + pending cancelled (<code>
        subscription-disabled
      </code>
      
      ); no event emitted
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        enable
      </code>
    </td>
    
    <td>
      idempotent; sets <code>
        enabledAt = now
      </code>
      
       (restarts the auto-disable cooldown)
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        delete
      </code>
    </td>
    
    <td>
      pending deliveries cancelled (<code>
        subscription-deleted
      </code>
      
      ), row removed, delivery history kept; returns <code>
        { deleted: true, cancelledDeliveries }
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <code>
        rotate
      </code>
    </td>
    
    <td>
      new secret, <code>
        previousSecret
      </code>
      
       = old for 24 h; <code>
        409 rotate-conflict
      </code>
      
       on a lost race
    </td>
  </tr>
</tbody>
</table>

Admin API, MCP tools (`list_outbound_subscriptions`,
`get_outbound_subscription`, `create_outbound_subscription`,
`update_outbound_subscription`, `delete_outbound_subscription`,
`outbound_subscription_action`, `list_outbound_event_types`,
`list_outbound_events`, `get_outbound_event`, `list_outbound_deliveries`,
`get_outbound_delivery`, `outbound_stats`, `resubmit_outbound_delivery`,
`discard_outbound_delivery`) and the admin UI screens (Webhooks → Incoming |
Outgoing) all sit on this surface — see [Admin API](admin-api#outbound-webhooks)
and [MCP server](mcp).

## Library surface (`@schedjs/core`)

Embedders get the same layer:

- events: `OUTBOUND_EVENTS`, `OUTBOUND_EVENT_TYPES`, `OUTBOUND_CONTRACT_VERSION`,
`outboundEventId`, `ORPHANED_RUN_ERROR`
- emit: `createOutboundEmitter`
- fanout: `fanoutEvent`, `createOutboundReconciler`, `isFanoutCandidate`,
`selectFanoutSubscriptions`, `matchGlob`, `isValidGlob`, `validateGlob`,
`OutboundGlobError`, `OUTBOUND_GLOB_RE`, `OUTBOUND_FANOUT_MAX_ATTEMPTS`,
`OUTBOUND_RECONCILE_INTERVAL_MS`, `OUTBOUND_RECONCILE_WINDOW_MS`,
`OUTBOUND_HISTORY_SCAN_LIMIT`
- SSRF/validation: `OutboundError`, `RESERVED_HEADERS`, `createPinnedLookup`,
`formatIp`, `isLocalhostName`, `isPrivateIp`, `parseIpLiteral`, `postOutbound`,
`resolvePinnedAddress`, `validateOutboundSecret`,
`validateOutboundSubscription`, `validateOutboundUrl`
- worker: `createOutboundWorker`, `deriveWebhookKey`, `signWebhookV1`,
`buildWebhookSignatureHeader`, `truncateResponseBody`, `outboundLeaseMs`,
`parseRetryAfterMs`, `resubmitOutboundDelivery`, `discardOutboundDelivery`,
`OUTBOUND_DEFAULT_CONCURRENCY`, `OUTBOUND_DEFAULT_PER_SUBSCRIPTION_CONCURRENCY`,
`OUTBOUND_DEFAULT_TICK_INTERVAL_MS`,
`OUTBOUND_DEFAULT_DELIVERY_MAX_LIFETIME_MS`, `OUTBOUND_RETRY_LADDER_MS`,
`OUTBOUND_MAX_ATTEMPTS`, `OUTBOUND_ATTEMPT_LOG_MAX`,
`OUTBOUND_ATTEMPT_LOG_BODY_ENTRIES`, `OUTBOUND_RESPONSE_BODY_MAX_BYTES`
- lifecycle: `pauseOutboundSubscription`, `resumeOutboundSubscription`,
`disableOutboundSubscription`, `enableOutboundSubscription`,
`deleteOutboundSubscription`, `rotateOutboundSubscriptionSecret`
- alerts presets: `toAlertPresetSubscriptions`, `syncAlertPresetSubscriptions`,
`alertsPresetMatcher`, `alertPresetSubId`, `legacyAlertsSignatureHeader`,
`ALERTS_PRESET_TYPES`, `ALERTS_SIGNATURE_HEADER`
- tasks.json: `toOutboundSubscriptions`, `syncOutboundSubscriptions`,
`subscriptionIdFor`, `loadTasksJsonDocument`

## Security checklist

- Verify signatures over the raw body; reject timestamps outside your tolerance
(sched sends the attempt time); dedup on `webhook-id`.
- Keep secrets in `${ENV}` in `tasks.json`; rotate through the API — the old
secret stays valid no more than 24 h.
- Do not set `allowPrivate: true` for public destinations.
- See [Security](security#outgoing-webhooks) for the full posture.
