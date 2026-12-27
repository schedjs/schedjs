# @schedjs/ui

[![npm](https://img.shields.io/npm/v/@schedjs/ui)](https://www.npmjs.com/package/@schedjs/ui)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Standalone admin web UI for the [`@schedjs/core`](https://www.npmjs.com/package/@schedjs/core)
cron scheduler. `sched-ui serve` ships a prebuilt React admin app (composed from
the sched UI registry items) and proxies `/api/*` to the admin API on the same
origin — the Bearer token never leaves the browser→sched-ui hop.

## Features

- Run history table with status/task filters and expandable virtualized run logs.
- Run status badges, schedule cron previews with upcoming runs.
- Queue pause/resume from the header.
- Served at 127.0.0.1 only; bundle `Cache-Control: no-store`, `/api/*` `no-cache`.

## Install

```bash
npm install -g @schedjs/ui
```

## Usage

```bash
sched-ui serve --proxy http://127.0.0.1:8080 --port 8081
```

Open http://127.0.0.1:8081. Query overrides: `?api=` (same-origin mount),
`?token=` (Bearer, scrubbed from history), `?refresh=` (poll ms, `0` = off).

The same built app can be hosted statically under any path (`?api=/sched/api`).
To build your own UI, install the registry items from the [UI catalog](https://schedjs.github.io/schedjs/ui)
or use `createAdminApi` from [`@schedjs/admin-api`](https://www.npmjs.com/package/@schedjs/admin-api).

## Docs

- [Admin UI](https://schedjs.github.io/schedjs/docs/ui)

## License

MIT — [sched](https://github.com/schedjs/schedjs).
