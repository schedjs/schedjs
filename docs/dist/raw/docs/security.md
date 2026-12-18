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
