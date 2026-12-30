# sched

[![CI](https://github.com/schedjs/schedjs/actions/workflows/ci.yml/badge.svg)](https://github.com/schedjs/schedjs/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-schedjs.github.io%2Fschedjs-blue)](https://schedjs.github.io/schedjs)

A queue-based, self-hosted cron scheduler for Node.js — polyglot-ready and
built to be operated as a service. Schedule functions in-process, or run a
standalone daemon that dispatches HTTP, Docker, process, SSH or MCP workers
with run history, retries, priority, cancellation, alerts and signed outgoing
webhooks. Task definitions come from `tasks.json` or from external task
sources (`sched.manifest/v1`), and secrets stay out of configs via `secret:`
refs.

- **Queue-based, not naive-cron** — runs, retries with backoff, priority,
  idempotency via `runId`, timezone-aware DST-safe cron, human-readable
  schedules, cancellation that reaches the worker (`cancelUrl`), run deadlines,
  `onOverlap` policies and whole-queue pause/resume.
- **Polyglot runners** — HTTP endpoints (sync or async), Docker containers,
  process and SSH commands, MCP tools, in-process functions, or a custom runner.
- **Task sources** — import `sched.manifest/v1` manifests over HTTP, Docker,
  process, SSH, MCP or in-process transports; sync by digest with drift
  accept/reject, pinning, per-source ceilings and an AES-256-GCM secret store.
- **Self-hosted** — SQLite by default; MariaDB/MySQL, PostgreSQL and MongoDB
  adapters, plus `tablePrefix` / `schema` for shared databases and a custom
  adapter contract. Every adapter runs the same contract test-suite.
- **Operable** — admin REST API with OpenAPI spec, React admin UI (`sched-ui
  serve` or registry components), operator CLI, MCP server with 58 tools for AI
  tooling, role-based access (users, API keys, viewer/operator/admin roles,
  audit log), queue control and status alerts.
- **Inbound webhooks** — opt-in ingress listener (`--ingress-port`) verifies
  provider signatures (generic, GitHub, Stripe, Telegram) and turns each event
  into a scheduled run with filter/template mapping, a delivery journal, trigger
  tokens and secret rotation.
- **Outbound webhooks** — 12 event types signed with Standard Webhooks,
  durable deliveries with retries (10 attempts / 96 h) and a dead-letter queue
  with resubmit/discard, an SSRF-guarded transport, `subscriptions[]` in
  `tasks.json`, and the `alerts` block running on the same layer.

Full documentation: [sched docs](https://schedjs.github.io/schedjs/docs/introduction) —
[quick start](https://schedjs.github.io/schedjs/docs/quick-start),
[comparison with BullMQ, Agenda, pg-boss and friends](https://schedjs.github.io/schedjs/docs/comparison),
task format, runner protocol, storage, self-hosting, security.

## Quick start (5 minutes)

Requires Node.js **>= 22.5** for the library (the daemon requires **>= 24**).
Install and schedule a function in-process:

```bash
npm install @schedjs/core
```

```js
// embed.mjs — sched as a library (the package is ESM-only)
import { DatabaseSync } from 'node:sqlite'
import { createEngine, createInternalRunner, createSqliteStorage, syncTasks } from '@schedjs/core'

const storage = createSqliteStorage(new DatabaseSync('sched.db'))

const engine = createEngine({
  storage,
  runner: createInternalRunner({
    handlers: {
      generateThumbnail: async (data, ctx) => {
        ctx.log('rendering thumbnail')
        return { thumb: `thumb-${data.videoId}.png` }
      },
    },
  }),
  maxConcurrent: 4,
})

await syncTasks(storage, [
  {
    name: 'generate-thumbnail',
    runner: 'internal',
    schedules: [{ cron: '0 9 * * *' }],
    config: { handler: 'generateThumbnail', data: { videoId: 'v-42' } },
  },
], new Date())

engine.start() // fires daily at 09:00
```

Run history, retries with backoff, priority and alerts — all included; the
daemon (`schedd --tasks tasks.json`) is just the standalone form for
HTTP/Docker/SSH/MCP workers. The operator CLI is `sched` (from `@schedjs/cli`).

Want HTTP workers, the admin UI, or webhook alerts? See the
[quick start in the docs](https://schedjs.github.io/schedjs/docs/quick-start)
for the daemon and Docker paths.

## Packages

| Package | What it is |
|---|---|
| `@schedjs/core` | Engine, storages, runners, sources, secrets — the library |
| `@schedjs/daemon` | Standalone daemon, binary `schedd` |
| `@schedjs/admin-api` | Admin REST surface over the engine (OpenAPI spec included) |
| `@schedjs/cli` | Operator CLI, binary `sched` |
| `@schedjs/mcp` | MCP server (stdio / Streamable HTTP), 58 tools |
| `@schedjs/ui` | Standalone React admin UI — `sched-ui serve` + registry components |
| `@schedjs/ui-headless` | Framework-free UI domain layer (run statuses, cron math, formatting) |
| `@schedjs/storage-mongo` / `-mysql` / `-postgres` | Storage adapters |

## License

MIT — see [LICENSE](LICENSE). Contributions require a CLA
([details](CONTRIBUTING.md)); the `sched` name and logo are trademarks and are
not granted under the license.
