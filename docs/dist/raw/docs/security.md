# Security (allowedTools)

> The unified sandbox model — what a task may do, enforced before anything spawns

Every runner ships a **sandbox** on top of its transport: a deny-by-default-style
allowlist of *tools* a task may use, enforced **before anything spawns** — no
process, container, connection or tool call happens for a non-allowlisted tool.

The model is uniform across runners:

- **Per-task** — `config.allowedTools` declares what *this task* may do. Omitted
→ allow all (the runner ceiling still applies).
- **Runner ceiling** — `options.allowedTools` (daemon: the `runners` block in
tasks.json) is the *maximum* the runner may ever run. A task whose
`config.allowedTools` is not a subset of its runner's ceiling **fails at
load**, before any run.
- **Validation order** — policy first, mechanics second: `allowedTools` shape →
ceiling subset → runner-specific config (image/command presence, etc.).
Enforced at load (fail-fast) **and** at every run (a task upserted after
start is checked too).

## Tool spec format

Uniform pattern language: **exact match or trailing-* prefix** (`node`,
`python*`, `alpine:*`, `read_*`). Leading wildcards are not supported. What a
"tool" means is per runner:

<table>
<thead>
  <tr>
    <th>
      Runner
    </th>
    
    <th>
      Tool identity
    </th>
    
    <th>
      Example
    </th>
  </tr>
</thead>

<tbody>
  <tr>
    <td>
      <a href="runners/process">
        process
      </a>
    </td>
    
    <td>
      <code>
        argv[0]
      </code>
      
       (the executable)
    </td>
    
    <td>
      <code>
        ["node", "python*"]
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="runners/ssh">
        ssh
      </a>
    </td>
    
    <td>
      first token of <code>
        config.command
      </code>
    </td>
    
    <td>
      <code>
        ["backup.sh", "systemctl*"]
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="runners/docker">
        docker
      </a>
    </td>
    
    <td>
      <code>
        image@command
      </code>
      
       (both dimensions)
    </td>
    
    <td>
      <code>
        ["alpine@echo", "registry/*"]
      </code>
    </td>
  </tr>
  
  <tr>
    <td>
      <a href="runners/mcp">
        mcp
      </a>
    </td>
    
    <td>
      <code>
        server:tool
      </code>
    </td>
    
    <td>
      <code>
        ["node:read_*", "https://mcp.example.com:*"]
      </code>
    </td>
  </tr>
</tbody>
</table>

### Docker: `image@command`

Docker restricts **two** dimensions — image and explicit entrypoint — in one
spec, separated by `@` (image tags use `:`, so `image:cmd` would be ambiguous):

```json
{ "allowedTools": ["alpine@echo", "alpine", "*@echo"] }
```

- `alpine@echo` — image `alpine`, only when the explicit command is `echo`
- `alpine` (no `@`) — image `alpine`, any command (including the image default)
- `*@echo` — any image, only command `echo`

### MCP: `server:tool`

`server` is the server identity (the URL for http, `command[0]` for stdio), split
on the **last** colon (http servers with ports work:
`https://mcp.example.com:8443:read_data`). A stdio spec without a colon
(`["node"]`) means any tool on that server. Because http URLs carry `:`, a
server-only http spec must be written explicitly as `url:*`. A bare http spec
(`"https://mcp.example.com"` with no `:*`) fails at load with a clear error — it
would otherwise parse as server `https` and silently match nothing.

## Tasks.json

The runner ceiling lives in the top-level `runners` block — policy next to the
desired state:

```json
{
  "runners": {
    "process": { "allowedTools": ["node"] },
    "docker": { "allowedTools": ["alpine@echo"] },
    "ssh": { "allowedTools": ["backup.sh"] },
    "mcp": { "allowedTools": ["node:read_*"] }
  },
  "tasks": [
    {
      "name": "export-captions",
      "runner": "process",
      "schedules": [{ "cron": "0 9 * * *" }],
      "config": {
        "command": ["node", "/opt/scripts/captions.mjs"],
        "allowedTools": ["node"]
      }
    }
  ]
}
```

Embedded hosts set ceilings directly:
`createDockerRunner({ allowedTools: ['alpine@echo'] })`.

## Secrets (secret store + resolver seam)

Task sources add a per-source ceiling (a subset of the global one, enforced on
import and at run start) and a source `secretsAllowlist` intersected with the
global `secrets.pattern`/`deny` — see [Task sources](sources#ceilings-and-secrets).

Task configs never carry plaintext secrets. A config string value that **wholly**
matches `secret:<name>` or `env:<name>` (grammar `^(secret|env):[A-Za-z0-9._-]+$`)
is a **ref**; refs are discovered recursively across every string value of
`config` at any depth (headers, args, nested objects/arrays).

- **Storage** — the `secrets` table keeps only AES-256-GCM ciphertext plus meta
(name, key version, who/when). The master key comes from `SCHED_SECRET_KEY`
(or an embedding option). **No key → the store is disabled** and a
`secret:`-ref fails the run explicitly (`failed`, error starts with `secret:`);
sync and other tasks keep working.
- **Write-only API** — reads expose names/meta only; a secret **value is never
returned** by the admin API or the MCP surface, and never appears in storage
dumps, run logs, run results or the audit journal.
- **Rotation** — two keys (`SCHED_SECRET_KEY` current + `SCHED_SECRET_KEY_PREVIOUS`,
or the embedded equivalent): existing rows still decrypt during the window,
and rotation re-encrypts every row under the new key (`keyVersion` bumps).
- **Resolution at run time** — the engine resolves refs through the resolver
seam and hands runners a runtime copy of the config; the run snapshot keeps
the refs **as is**. Missing value or policy denial → `failed` with an error
starting with `secret:` (no retry).
- **Policy** — `secrets.pattern` (regex of permitted names), `secrets.deny`
(exact or trailing `*`, always wins) in the global policy, and the source
ceiling `secretsAllowlist` (intersection). Checked at import time (by ref
names) and again at run start.
- **Audit** — `secret.set` / `secret.delete` / `secret.rotate` plus
`secret.use` per run (run id + name only, never a value).
- **env: refs** — resolved from the daemon environment through the same
resolver, audited, and subject to the same deny/pattern policy. In manifests
only `secret:` is allowed; `env:` stays for `tasks.json` compatibility.
- **Runners** — ssh (`keyFromEnv` / `passwordFromEnv`), mcp (`${NAME}` header
refs and whole-string refs) and http (`config.auth.apiKey`) never read
`process.env` directly: every credential goes through the same resolver seam
(and is audited by name).

## Access control (admin API)

Explicit auth, default-deny (requirements:209–212; `createAdminApi` without `auth`
throws — see [Admin API](admin-api)).

- **Roles** — `admin` (everything, incl. users/keys/secrets/audit), `operator`
(run/schedule/task/source operations, no access management), `viewer` (read-only).
A route without an explicit matrix row is unreachable (404); a role below the
minimum gets 403.
- **Credentials by mode** — `users` (server-side cookie sessions, scrypt passwords),
`keys` (Bearer API keys + `SCHED_ADMIN_KEY`), `both`, `trusted-proxy` (signed
header from an allowlisted source), `none` (explicit open, warning). Bearer
wins over cookie; an invalid Bearer always fails closed (401) even with a valid
cookie.
- **Logins** — `^[a-z0-9._-]{3,64}$` or an email address (max 254 chars).
- **Passwords** — scrypt N=2^15, r=8, p=1, per-user 16-byte salt, stored as
`params$salt$hash`; ≥ 12 chars; unknown logins pay the same scrypt cost. Login
rate-limit: 5 misses per (login, ip) / 60 s → 429 + `Retry-After` (backoff up
to 15 min; in-process).
- **Sessions** — random token, sha256 in Storage, cookie `sched_session`
(HttpOnly, SameSite=Lax, `Path=<apiPrefix>`, `Secure` on https, or with
`X-Forwarded-Proto: https` from a trusted proxy or when `proxyTls` /
`SCHED_ADMIN_PROXY_TLS=1` declares a TLS-terminating front proxy). Idle 24 h, absolute 7 days;
role/disabled state re-read on every request; disable/role change/password
reset revoke all user sessions.
- **API keys** — `sched_…` (32 random bytes base64url; trigger vs role is `scope` in storage, not a token prefix);
only a sha256 hash is stored, the plaintext is shown once at creation; role
keys default to a 90-day TTL; revocation is instant on the next request.
- **SCHED_ADMIN_KEY** — plaintext env compare (constant-time), role admin
`kind='system'`, never stored; acts in `keys`/`both` only (ignored + 401 in
`users`). Rotate by changing the env + restart.
- **CSRF** — cookie-auth mutations (`POST`/`PUT`/`PATCH`/`DELETE`) require
`Origin` equal to the request `scheme://host`; `https` counts only for a
TLS socket, a trusted proxy, or `proxyTls`/`SCHED_ADMIN_PROXY_TLS=1` +
`X-Forwarded-Proto: https`; missing/`null`/foreign → 403 `csrf`. Bearer
requests are exempt; GET never mutates.
- **Trusted-proxy** — source CIDR allowlist + HMAC-SHA256 over the canonical
payload + ±60 s timestamp + one-shot nonce (in-memory LRU, 120 s TTL, cap
10 000, overflow fails closed); single-instance only.
- **Audit** — `source_audit` journal (`auth.login.ok/fail`, `auth.logout`,
`user.*`, `key.issue/revoke/used_after_revoke`, `session.revoke`, `secret.*`,
`policy.update`, `webhook.rotate`); 90-day retention, pruned by the daemon and
by `sched audit prune`. Secrets, passwords and key plaintexts never enter it.
- **Bootstrap / break-glass** — `sched users add`, `sched keys create|list|revoke`,
`sched audit prune` open the SQLite file directly (no daemon); the password is
read from stdin/hidden prompt, never argv.

## Security posture

- Omit = allow all (opt-in). A task that declares nothing keeps today's
behaviour; the ceiling, when set, still applies at run time.
- A non-allowlisted tool never spawns — `failed` with a clear error, not a
silent skip.
- The allowlist protects the daemon host / remote boxes / tool surface from a
task whose config came from an untrusted source (agents authoring tasks).

## Incoming webhooks

- **Off by default** — the ingress listener exists only with `--ingress-port`
(default host `127.0.0.1`), serves only `POST /hooks/:id` + `GET /health`, and
the admin API has no `/hooks/:id` route.
- **Raw-body HMAC** — signatures (`generic`, `github`, `stripe`, `telegram`) are
verified over the exact received bytes with constant-time comparison; an
unknown or bad-signature webhook answers the same `401` in comparable time
(one HMAC always computed for unknown ids). Stripe timestamps outside the
tolerance window (`providerConfig.toleranceSeconds`, default 300 s) are
rejected; duplicate signature headers are rejected.
- **Write-only secrets** — webhook secrets never appear in any response
(`hasSecret` + `previousSecretExpiresAt` only), are stored only in storage,
and rotate with a 24 h overlap (`previousSecret` accepted until it expires).
`tasks.json` secrets use `${ENV}` placeholders resolved on the file path only;
an unset variable fails fast naming the variable, never the value.
- **Abuse limits** — 1 MB body cap enforced before buffering, per-IP token
bucket (429 + `Retry-After`) checked before lookup/body read, delivery
journal capped and pruned (terminal deliveries 7 days by default) with the
journal payload trimmed to 64 KB on terminal writes.
- **Trigger tokens** — scoped to `POST /tasks/{name}/run` of their own task;
only a sha256 hash is stored and the plaintext is shown once at creation.
- `X-Forwarded-For` is not trusted for rate-limit keys — the socket address is
used; `/health` is intentionally outside the limiter.

## Outgoing webhooks

- **Signed requests** — every delivery is signed with Standard Webhooks v1
(`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256(key, "id.ts.body")>`); `whsec_` secrets are
base64-decoded to 32 bytes and validated (`422 invalid-secret`). Receivers
should verify over the raw body, enforce a timestamp tolerance and dedup on
`webhook-id`.
- **Write-only secrets** — the plaintext secret appears only in the create and
rotate responses; responses expose `hasSecret` and `previousSecretExpiresAt`
only, and subscription `headers` are returned as names. Rotation keeps the old
secret valid for 24 h with a dual `webhook-signature` header; the old value is
dropped lazily at send time. A rotate race → `409 rotate-conflict`.
- **SSRF guard** — destinations must be `http`/`https`, 1..2048 chars, without
`userinfo`; `localhost` / `*.localhost` and private IP literals (loose IPv4
forms normalized) are rejected at create/patch and at send time. DNS is
resolved in the connect path (one lookup per attempt, no cache) and the socket
connects to the verified IP while TLS keeps the hostname for SNI and
certificate validation; redirects are not followed. The full block list covers
loopback, RFC1918, link-local, CGNAT, documentation, benchmark, multicast and
reserved ranges plus IPv6 `::/96`, `::ffff:0:0/96`, `64:ff9b::/96`
(recursively), 6to4, Teredo, ULA, link/site-local and multicast.
- **allowPrivate is an explicit trust grant** — `allowPrivate: true` permits
localhost names and private-network destinations for that subscription only
(used by local receivers and by the `alerts` preset, which kept legacy
behaviour). Do not set it for public destinations.
- **Owned headers** — a subscription cannot set reserved headers
(`content-type`, `content-length`, `host`, `transfer-encoding`, `connection`,
`user-agent`, `webhook-id`, `webhook-timestamp`, `webhook-signature`,
`x-sched-signature-256`) → `422 invalid-header`; duplicates and non-string
values are rejected too.
- **Bounded work** — per-attempt timeout 1..60 s (default 15 s), response read
cap 8 KB, response bodies in `attemptLog` trimmed to 2048 bytes on the 3
newest entries (at most 40 entries), 10 attempts / 96 h lifetime, global and
per-subscription concurrency caps, retention 30 days for terminal deliveries
and their events (dead rows stay for inspection).
- **tasks.json secrets** — `${ENV}` placeholders resolve only in `secret` and
header values on the file-load path; a missing variable fails fast naming the
variable, never the value.
- **Bounded emit** — emitting an event never throws; append retries 3 times and
is dropped with a log line on failure, so outbound trouble cannot fail a run.
