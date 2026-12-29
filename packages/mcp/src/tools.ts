import type { AdminApiClient, RunListFilter } from './client.js';
import type { RunStatus } from '@schedjs/core';

/** MCP tool definitions (JSON Schema inputs). Mirrors the admin API surface. */
export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const TOOL_DEFS: McpToolDef[] = [
  {
    name: 'list_tasks',
    description:
      'List all scheduled tasks: name, runner, schedule, tz, nextRunAt, lastRunAt, paused, disabled.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_task',
    description: 'Get one task by name, including its full config.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Task name' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_schedules',
    description:
      'List schedules: name, runner, schedule, tz, nextRunAt, lastRunAt, paused, disabled, ' +
      'disabledBy (sync = parked because the rule left tasks.json; operator = a hand-stop), effectiveStatus.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_schedule',
    description:
      'Get one schedule by id, including its effective status (active / paused-task / paused-schedule / disabled).',
    inputSchema: {
      type: 'object',
      properties: { scheduleId: { type: 'string', description: 'Schedule id' } },
      required: ['scheduleId'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_schedule',
    description:
      'Create (or upsert by dedupKey) a schedule for a task (mutation). ' +
      'schedule must be an object with exactly one of cron | interval | once, ' +
      'plus optional timezone/data/externalId/dedupKey/retry/priority. ' +
      'data is validated against the task inputSchema (see get_task).',
    inputSchema: {
      type: 'object',
      properties: {
        taskName: { type: 'string', description: 'Task name' },
        schedule: {
          type: 'object',
          description: '{ cron | interval | once, timezone?, data?, externalId?, dedupKey?, retry?, priority? }',
        },
        tz: { type: 'string', description: 'IANA timezone (default: the task tz)' },
      },
      required: ['taskName', 'schedule'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_schedule',
    description:
      'Edit a schedule in place (mutation, partial merge): only fields present change. ' +
      'schedule = { cron | interval | once, timezone?, data?, externalId?, dedupKey?, retry?, priority? } — ' +
      'inside the entry an explicit null clears (data/externalId/dedupKey/retry/priority); ' +
      'top-level schedule/tz must be present-or-absent (null → 400).',
    inputSchema: {
      type: 'object',
      properties: {
        scheduleId: { type: 'string', description: 'Schedule id' },
        schedule: {
          type: 'object',
          description: 'New rule/data/policy block (partial — absent fields keep current value)',
        },
        tz: { type: 'string', description: 'New timezone' },
      },
      required: ['scheduleId'],
      additionalProperties: false,
    },
  },
  {
    name: 'pause_schedule',
    description: 'Pause one schedule instance (mutation) — the task-level pause is a family stop.',
    inputSchema: {
      type: 'object',
      properties: { scheduleId: { type: 'string', description: 'Schedule id' } },
      required: ['scheduleId'],
      additionalProperties: false,
    },
  },
  {
    name: 'resume_schedule',
    description: 'Resume a paused schedule (mutation).',
    inputSchema: {
      type: 'object',
      properties: { scheduleId: { type: 'string', description: 'Schedule id' } },
      required: ['scheduleId'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_schedule',
    description: 'Delete a schedule (mutation); its runs keep their history.',
    inputSchema: {
      type: 'object',
      properties: { scheduleId: { type: 'string', description: 'Schedule id' } },
      required: ['scheduleId'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_task',
    description: 'Delete a task (mutation); its runs keep their history.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Task name' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_runs',
    description:
      'List runs, newest first. Optional filters: task (name), status (queued|running|succeeded|failed|cancelled), ' +
      'since/until (ISO-8601 start-time window, inclusive), runner (exact runner name), limit, offset.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Filter by task name' },
        status: {
          type: 'string',
          enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'],
          description: 'Filter by run status',
        },
        since: { type: 'string', description: 'Start of the started_at window, ISO-8601 (inclusive)' },
        until: { type: 'string', description: 'End of the started_at window, ISO-8601 (inclusive)' },
        runner: { type: 'string', description: "Exact runner match — 'docker', 'http', 'process'…" },
        limit: { type: 'integer', minimum: 1, description: 'Max runs to return (default: all)' },
        offset: { type: 'integer', minimum: 0, description: 'Pagination offset' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_run',
    description: 'Get one run by id: status, error, log, result, artifacts.',
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string', description: 'Run id' } },
      required: ['runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'trigger_task',
    description:
      'Trigger one run of a task immediately (mutation). Returns the created run. ' +
      'data (optional) — run parameters; validated against the task inputSchema (see get_task), ' +
      'which also renders the form: property types, defaults, descriptions.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Task name' },
        data: {
          description:
            'Run parameters (JSON object). Must match the task inputSchema — get_task returns the schema for form building.',
        },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'pause_task',
    description: 'Pause a task — stop scheduling new runs until resumed (mutation).',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Task name' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'resume_task',
    description: 'Resume a paused task (mutation).',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Task name' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'pause_queue',
    description:
      'Pause the whole queue (mutation) — stop claiming work until resumed: recurring schedules are skipped ' +
      '(not caught up), once/retry work is deferred and played out on resume. Idempotent.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'resume_queue',
    description: 'Resume a paused queue (mutation) — deferred once/retry runs play out once. Idempotent.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'delete_run',
    description: 'Delete a run record from history (mutation). No-op for unknown run.',
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string', description: 'Run id' } },
      required: ['runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'cancel_run',
    description: 'Cancel a running or queued run (mutation). A terminal run returns 409.',
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string', description: 'Run id' } },
      required: ['runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'retry_run',
    description: 'Retry a finished run manually (mutation) — re-executes with the original data.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Run id' },
        triggeredBy: { type: 'string', description: 'Caller identity (optional)' },
      },
      required: ['runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_webhooks',
    description: 'List incoming webhooks (secrets are never returned: hasSecret + previousSecretExpiresAt only).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_webhook',
    description: 'Get one incoming webhook by id (secret values are write-only).',
    inputSchema: {
      type: 'object',
      properties: { webhookId: { type: 'string', description: 'Webhook id' } },
      required: ['webhookId'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_webhook',
    description:
      'Create a runtime incoming webhook (mutation). provider: generic|github|stripe|telegram; secret is write-only. ' +
      'template/filter are validated (see mapping grammar); dedupKey must be unique when set.',
    inputSchema: {
      type: 'object',
      properties: {
        taskName: { type: 'string', description: 'Task to trigger' },
        provider: { type: 'string', enum: ['generic', 'github', 'stripe', 'telegram'] },
        secret: { type: 'string', description: 'HMAC/shared secret (write-only)' },
        providerConfig: { type: 'object', description: '{ toleranceSeconds? }' },
        filter: { description: 'Filter conditions array (AND)' },
        template: { description: 'Template: paths $.a.b + literals' },
        previousSecret: { type: 'string' },
        priority: { type: 'integer', minimum: 0 },
        retry: { type: 'object' },
        dedupKey: { type: 'string' },
      },
      required: ['taskName', 'provider', 'secret'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_webhook',
    description: 'Edit a webhook in place (mutation, partial merge); only fields present change.',
    inputSchema: {
      type: 'object',
      properties: {
        webhookId: { type: 'string', description: 'Webhook id' },
        taskName: { type: 'string' },
        provider: { type: 'string', enum: ['generic', 'github', 'stripe', 'telegram'] },
        secret: { type: 'string' },
        providerConfig: { type: 'object' },
        filter: { description: 'Filter conditions array or null' },
        template: { description: 'Template or null' },
        previousSecret: { type: ['string', 'null'] },
        previousSecretExpiresAt: { type: ['string', 'null'] },
        priority: { type: 'integer', minimum: 0 },
        retry: { type: ['object', 'null'] },
        dedupKey: { type: ['string', 'null'] },
      },
      required: ['webhookId'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_webhook',
    description: 'Delete a webhook (mutation) — its pending slots are retired as slot-deleted.',
    inputSchema: {
      type: 'object',
      properties: { webhookId: { type: 'string', description: 'Webhook id' } },
      required: ['webhookId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_tokens',
    description: 'List trigger tokens (metadata only — never the plaintext or hash).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_token',
    description: 'Create a trigger token for one task (mutation) — plaintext is returned exactly once.',
    inputSchema: {
      type: 'object',
      properties: {
        taskName: { type: 'string', description: 'Task the token may trigger' },
        label: { type: 'string', description: 'Human label' },
        expiresAt: { type: ['string', 'null'], description: 'ISO-8601 expiry or null' },
      },
      required: ['taskName', 'label'],
      additionalProperties: false,
    },
  },
  {
    name: 'revoke_token',
    description: 'Revoke a trigger token (mutation) — takes effect immediately.',
    inputSchema: {
      type: 'object',
      properties: { tokenId: { type: 'string', description: 'Token id' } },
      required: ['tokenId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_deliveries',
    description: 'List webhook deliveries, newest first, with runIds projection. Filters: webhookId, status, limit, offset.',
    inputSchema: {
      type: 'object',
      properties: {
        webhookId: { type: 'string', description: 'Filter by webhook id' },
        status: {
          type: 'string',
          enum: ['scheduled', 'dispatched', 'filtered', 'rejected', 'skipped', 'failed'],
        },
        limit: { type: 'integer', minimum: 1 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_sources',
    description: 'List task sources: id, type, state (ok|degraded|invalid|archived), lastError, policyDrift.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_source',
    description: 'Get one source by id (state, lastError, data, policyDrift). Never returns secret values.',
    inputSchema: {
      type: 'object',
      properties: { sourceId: { type: 'string', description: 'Source id' } },
      required: ['sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_source',
    description: 'Register a task source (mutation): id, type (http|docker|process|ssh|mcp|internal), transport data, optional ceiling.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Source id (slug [a-z0-9._-], no colon)' },
        type: { type: 'string', enum: ['http', 'docker', 'process', 'ssh', 'mcp', 'internal'] },
        data: { type: 'object', description: 'Transport config (url, image, file, server, …)' },
        ceiling: { type: 'object', description: 'Source ceiling (subset of the global policy)' },
      },
      required: ['id', 'type'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_source',
    description: 'Update a source (mutation): data (shallow merge), ceiling, type. Source id is immutable.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        type: { type: 'string', enum: ['http', 'docker', 'process', 'ssh', 'mcp', 'internal'] },
        data: { type: 'object' },
        ceiling: { type: ['object', 'null'] },
      },
      required: ['sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_source',
    description: 'Delete a source (mutation, soft): archived + its tasks orphaned. purgeTasks=true purges task rows explicitly.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        purgeTasks: { type: 'boolean', description: 'Also purge the task rows (default false)' },
      },
      required: ['sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'refresh_source',
    description: 'Sync a source manifest now (mutation): returns the sync result (outcome, state, applied, orphaned, drifted).',
    inputSchema: {
      type: 'object',
      properties: { sourceId: { type: 'string' } },
      required: ['sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_sources_tasks',
    description:
      'Tasks imported from one source: name, id, orphaned, drifted, pinned, owner (manifest|operator).',
    inputSchema: {
      type: 'object',
      properties: { sourceId: { type: 'string' } },
      required: ['sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'accept_drift',
    description: 'Accept the source recommendation for a task (mutation): applies held values, clears pin, keeps schedule.owner=operator.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string' },
        taskId: { type: 'string', description: 'Manifest task id (without <source>: prefix)' },
      },
      required: ['sourceId', 'taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'reject_drift',
    description: 'Reject the source recommendation for a task (mutation): hides drift until a new manifest digest.',
    inputSchema: {
      type: 'object',
      properties: { sourceId: { type: 'string' }, taskId: { type: 'string' } },
      required: ['sourceId', 'taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'pin_task',
    description: 'Pin a source task (mutation): sync holds config/inputSchema/timeoutMs and shows drift.',
    inputSchema: {
      type: 'object',
      properties: { sourceId: { type: 'string' }, taskId: { type: 'string' } },
      required: ['sourceId', 'taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'unpin_task',
    description: 'Unpin a source task (mutation).',
    inputSchema: {
      type: 'object',
      properties: { sourceId: { type: 'string' }, taskId: { type: 'string' } },
      required: ['sourceId', 'taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_secret',
    description: 'Set a secret value (mutation, write-only): the value is never returned or listed again.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Secret name ([A-Za-z0-9._-]+)' },
        value: { type: 'string', description: 'Secret value' },
      },
      required: ['name', 'value'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_secrets',
    description: 'List secret names and metadata only (never values or ciphertext).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_policy',
    description: 'Read the runtime global policy ceiling and the policy-drift flag.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_policy',
    description:
      'Replace the global policy ceiling (mutation). Narrowing that breaks a source fails with a policy-conflict listing the sources.',
    inputSchema: {
      type: 'object',
      properties: {
        policy: { type: 'object', description: 'Global ceiling document (runners, secrets, manifest, httpBlockPrivate)' },
      },
      required: ['policy'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_outbound_subscriptions',
    description:
      'List outbound webhook subscriptions (secrets are never returned: hasSecret + previousSecretExpiresAt only; headers are names).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_outbound_subscription',
    description: 'Get one outbound subscription by id (secret values are write-only).',
    inputSchema: {
      type: 'object',
      properties: { subscriptionId: { type: 'string', description: 'Subscription id' } },
      required: ['subscriptionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_outbound_subscription',
    description:
      'Create a runtime outbound webhook subscription (mutation). Returns {subscription, secret} — ' +
      'the plaintext signing secret is shown exactly once. types are the event types to receive.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'HTTPS receiver URL' },
        types: { type: 'array', items: { type: 'string' }, description: 'Event types to subscribe to' },
        taskNames: { type: ['array', 'null'], items: { type: 'string' }, description: 'Task name globs (null = all)' },
        externalIds: { type: ['array', 'null'], items: { type: 'string' }, description: 'External id globs (null = all)' },
        headers: { type: ['object', 'null'], description: 'Extra request headers {name: value}' },
        allowPrivate: { type: 'boolean', description: 'Allow private-network destinations (default false)' },
        timeoutMs: { type: ['integer', 'null'], description: 'Request timeout in ms (null = default)' },
        paused: { type: 'boolean', description: 'Create paused' },
        secret: { type: 'string', description: 'Optional whsec_ secret (generated when omitted; write-only)' },
      },
      required: ['url', 'types'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_outbound_subscription',
    description:
      'Edit an outbound subscription in place (mutation, partial merge); only fields present change. ' +
      'id/preset/fileManaged/dedupKey are immutable; file-managed rows → 409.',
    inputSchema: {
      type: 'object',
      properties: {
        subscriptionId: { type: 'string', description: 'Subscription id' },
        url: { type: 'string' },
        types: { type: 'array', items: { type: 'string' } },
        taskNames: { type: ['array', 'null'], items: { type: 'string' } },
        externalIds: { type: ['array', 'null'], items: { type: 'string' } },
        headers: { type: ['object', 'null'] },
        allowPrivate: { type: 'boolean' },
        timeoutMs: { type: ['integer', 'null'] },
        paused: { type: 'boolean' },
      },
      required: ['subscriptionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_outbound_subscription',
    description:
      'Delete an outbound subscription (mutation): pending deliveries are cancelled, delivery history is kept. Returns {deleted, cancelledDeliveries}.',
    inputSchema: {
      type: 'object',
      properties: { subscriptionId: { type: 'string', description: 'Subscription id' } },
      required: ['subscriptionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'outbound_subscription_action',
    description:
      'Subscription lifecycle (mutation): pause|resume|disable|enable → subscription; ' +
      'rotate → {id, secret, previousSecretExpiresAt} (new plaintext secret shown once, old stays valid 24h).',
    inputSchema: {
      type: 'object',
      properties: {
        subscriptionId: { type: 'string', description: 'Subscription id' },
        action: { type: 'string', enum: ['pause', 'resume', 'disable', 'enable', 'rotate'] },
      },
      required: ['subscriptionId', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_outbound_event_types',
    description: 'List the outbound event types with contract version and description.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_outbound_events',
    description:
      'List captured outbound events (keyset pagination: returns {events, nextCursor}). ' +
      'Filters: type, taskName, scheduleId, since/until (ISO-8601), limit (1..200), cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Event type (e.g. run.failed)' },
        taskName: { type: 'string' },
        scheduleId: { type: 'string' },
        since: { type: 'string', description: 'ISO-8601 lower bound (inclusive)' },
        until: { type: 'string', description: 'ISO-8601 upper bound (exclusive)' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        cursor: { type: 'string', description: 'nextCursor from the previous page' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_outbound_event',
    description: 'Get one captured outbound event by id (payload is the full envelope).',
    inputSchema: {
      type: 'object',
      properties: { eventId: { type: 'string', description: 'Event id' } },
      required: ['eventId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_outbound_deliveries',
    description:
      'List outbound deliveries without attemptLog/lease (keyset pagination: returns {deliveries, nextCursor}). ' +
      'Filters: subscriptionId, status, eventId, eventType, limit (1..200), cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        subscriptionId: { type: 'string' },
        status: {
          type: 'string',
          enum: ['pending', 'inflight', 'delivered', 'dead', 'cancelled', 'discarded'],
        },
        eventId: { type: 'string' },
        eventType: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        cursor: { type: 'string', description: 'nextCursor from the previous page' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_outbound_delivery',
    description: 'Get one outbound delivery: summary + attemptLog + event snapshot (event is null when pruned).',
    inputSchema: {
      type: 'object',
      properties: { deliveryId: { type: 'string', description: 'Delivery id' } },
      required: ['deliveryId'],
      additionalProperties: false,
    },
  },
  {
    name: 'outbound_stats',
    description:
      'Outbound delivery backlog snapshot: pending/inflight/dead counts, oldestPendingAt/oldestDeadAt, ' +
      'subscriptions, deadBySubscription.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'resubmit_outbound_delivery',
    description: 'Resubmit a dead outbound delivery (mutation): back to pending, resubmitCount+1.',
    inputSchema: {
      type: 'object',
      properties: { deliveryId: { type: 'string', description: 'Delivery id' } },
      required: ['deliveryId'],
      additionalProperties: false,
    },
  },
  {
    name: 'discard_outbound_delivery',
    description: 'Discard a dead outbound delivery (mutation, terminal discarded — no retry).',
    inputSchema: {
      type: 'object',
      properties: { deliveryId: { type: 'string', description: 'Delivery id' } },
      required: ['deliveryId'],
      additionalProperties: false,
    },
  },
];

/** Tools that change state — disabled in --readonly mode. */
export const MUTATIONS = new Set([
  'trigger_task',
  'pause_task',
  'resume_task',
  'pause_queue',
  'resume_queue',
  'delete_run',
  'create_schedule',
  'update_schedule',
  'pause_schedule',
  'resume_schedule',
  'delete_schedule',
  'delete_task',
  'cancel_run',
  'retry_run',
  'create_webhook',
  'update_webhook',
  'delete_webhook',
  'create_token',
  'revoke_token',
  'create_source',
  'update_source',
  'delete_source',
  'refresh_source',
  'accept_drift',
  'reject_drift',
  'pin_task',
  'unpin_task',
  'set_secret',
  'set_policy',
  'create_outbound_subscription',
  'update_outbound_subscription',
  'delete_outbound_subscription',
  'outbound_subscription_action',
  'resubmit_outbound_delivery',
  'discard_outbound_delivery',
]);

function requireStr(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string' || v.length === 0) {
    throw new Error(`missing required string argument '${key}'`);
  }
  return v;
}

function requireNum(
  args: Record<string, unknown>,
  key: string,
  opts: { min?: number; max?: number } = {},
): number | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw new Error(`argument '${key}' must be an integer`);
  }
  if (opts.min !== undefined && v < opts.min) {
    throw new Error(`argument '${key}' must be >= ${opts.min}`);
  }
  if (opts.max !== undefined && v > opts.max) {
    throw new Error(`argument '${key}' must be <= ${opts.max}`);
  }
  return v;
}

/** Fields accepted by create/update of an outbound subscription (task:6126). */
const OUTBOUND_FIELDS = [
  'url',
  'types',
  'taskNames',
  'externalIds',
  'headers',
  'allowPrivate',
  'timeoutMs',
  'paused',
  'secret',
] as const;

/** Local shape check for one outbound field (null = clear the nullable ones). */
function validateOutboundField(key: (typeof OUTBOUND_FIELDS)[number], value: unknown): void {
  const isStrArray = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((item) => typeof item === 'string');
  switch (key) {
    case 'url':
      if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`argument 'url' must be a non-empty string`);
      }
      return;
    case 'types':
      if (!isStrArray(value)) throw new Error(`argument 'types' must be an array of strings`);
      return;
    case 'taskNames':
    case 'externalIds':
      if (value !== null && !isStrArray(value)) {
        throw new Error(`argument '${key}' must be an array of strings or null`);
      }
      return;
    case 'headers': {
      if (value === null) return;
      if (typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`argument 'headers' must be an object or null`);
      }
      for (const v of Object.values(value as Record<string, unknown>)) {
        if (typeof v !== 'string') {
          throw new Error(`argument 'headers' must map header names to strings`);
        }
      }
      return;
    }
    case 'allowPrivate':
    case 'paused':
      if (typeof value !== 'boolean') throw new Error(`argument '${key}' must be a boolean`);
      return;
    case 'timeoutMs':
      if (value !== null && (typeof value !== 'number' || !Number.isInteger(value))) {
        throw new Error(`argument 'timeoutMs' must be an integer or null`);
      }
      return;
    case 'secret':
      if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`argument 'secret' must be a non-empty string`);
      }
      return;
  }
}

/** Write-only fields that must never leave the MCP layer (defense in depth, task:6126). */
const OUTBOUND_SECRET_KEYS = new Set(['secret', 'previousSecret', 'presetConfig']);

function stripOutboundSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripOutboundSecrets);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (OUTBOUND_SECRET_KEYS.has(key)) continue;
      out[key] = stripOutboundSecrets(v);
    }
    return out;
  }
  return value;
}

/** Strip secrets from a subscription payload; `keepSecret` preserves a one-time top-level `secret`. */
function outboundPayload(value: Record<string, unknown>, keepSecret = false): string {
  const stripped = stripOutboundSecrets(value) as Record<string, unknown>;
  if (keepSecret && typeof value.secret === 'string') stripped.secret = value.secret;
  return JSON.stringify(stripped);
}

/** Execute one tool against the admin API; returns JSON text for the MCP result. */
export async function runTool(
  client: AdminApiClient,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  switch (name) {
    case 'list_tasks': {
      const tasks = await client.listTasks();
      return JSON.stringify(
        tasks.map((t) => ({ ...t, origin: t.origin ?? null, orphaned: t.meta?.orphaned === true })),
      );
    }
    case 'get_task':
      return JSON.stringify(await client.getTask(requireStr(args, 'name')));
    case 'list_schedules':
      return JSON.stringify(await client.listSchedules());
    case 'get_schedule':
      return JSON.stringify(await client.getSchedule(requireStr(args, 'scheduleId')));
    case 'create_schedule': {
      const schedule = args.schedule;
      if (typeof schedule !== 'object' || schedule === null || Array.isArray(schedule)) {
        throw new Error(`argument 'schedule' must be an object: { cron | interval | once, data?, … }`);
      }
      const body: { taskName: string; schedule: Record<string, unknown>; tz?: string } = {
        taskName: requireStr(args, 'taskName'),
        schedule: schedule as Record<string, unknown>,
      };
      if (args.tz !== undefined) {
        if (typeof args.tz !== 'string') throw new Error(`argument 'tz' must be a string`);
        body.tz = args.tz;
      }
      return JSON.stringify(await client.createSchedule(body));
    }
    case 'update_schedule': {
      const patch: { schedule?: Record<string, unknown>; tz?: string } = {};
      if (args.schedule !== undefined) {
        if (typeof args.schedule !== 'object' || args.schedule === null || Array.isArray(args.schedule)) {
          throw new Error(`argument 'schedule' must be an object`);
        }
        patch.schedule = args.schedule as Record<string, unknown>;
      }
      if (args.tz !== undefined) {
        if (typeof args.tz !== 'string') throw new Error(`argument 'tz' must be a string`);
        patch.tz = args.tz;
      }
      return JSON.stringify(await client.updateSchedule(requireStr(args, 'scheduleId'), patch));
    }
    case 'pause_schedule':
      await client.pauseSchedule(requireStr(args, 'scheduleId'));
      return JSON.stringify({ ok: true });
    case 'resume_schedule':
      await client.resumeSchedule(requireStr(args, 'scheduleId'));
      return JSON.stringify({ ok: true });
    case 'delete_schedule':
      await client.deleteSchedule(requireStr(args, 'scheduleId'));
      return JSON.stringify({ ok: true });
    case 'delete_task':
      await client.deleteTask(requireStr(args, 'name'));
      return JSON.stringify({ ok: true });
    case 'cancel_run':
      return JSON.stringify(await client.cancelRun(requireStr(args, 'runId')));
    case 'retry_run': {
      const triggeredBy = args.triggeredBy;
      if (triggeredBy !== undefined && typeof triggeredBy !== 'string') {
        throw new Error(`argument 'triggeredBy' must be a string`);
      }
      return JSON.stringify(await client.retryRun(requireStr(args, 'runId'), triggeredBy));
    }
    case 'list_runs': {
      const filter: RunListFilter = {};
      if (args.task !== undefined) filter.task = requireStr(args, 'task');
      if (args.status !== undefined) filter.status = requireStr(args, 'status') as RunStatus;
      if (args.since !== undefined) filter.since = requireStr(args, 'since');
      if (args.until !== undefined) filter.until = requireStr(args, 'until');
      if (args.runner !== undefined) filter.runner = requireStr(args, 'runner');
      const limit = requireNum(args, 'limit', { min: 1 }); // schema promises minimum:1 — enforce it
      if (limit !== undefined) filter.limit = limit;
      const offset = requireNum(args, 'offset');
      if (offset !== undefined) filter.offset = offset;
      return JSON.stringify(await client.listRuns(filter));
    }
    case 'get_run':
      return JSON.stringify(await client.getRun(requireStr(args, 'runId')));
    case 'trigger_task':
      return JSON.stringify(await client.triggerTask(requireStr(args, 'name'), args.data));
    case 'pause_task':
      await client.pauseTask(requireStr(args, 'name'));
      return JSON.stringify({ ok: true });
    case 'resume_task':
      await client.resumeTask(requireStr(args, 'name'));
      return JSON.stringify({ ok: true });
    case 'pause_queue':
      return JSON.stringify(await client.setQueuePaused('pause'));
    case 'resume_queue':
      return JSON.stringify(await client.setQueuePaused('resume'));
    case 'delete_run':
      await client.deleteRun(requireStr(args, 'runId'));
      return JSON.stringify({ ok: true });
    case 'list_webhooks': {
      const filter: { limit?: number; offset?: number } = {};
      const limit = requireNum(args, 'limit', { min: 1 });
      if (limit !== undefined) filter.limit = limit;
      const offset = requireNum(args, 'offset');
      if (offset !== undefined) filter.offset = offset;
      return JSON.stringify(await client.listWebhooks(filter));
    }
    case 'get_webhook':
      return JSON.stringify(await client.getWebhook(requireStr(args, 'webhookId')));
    case 'create_webhook': {
      const payload: Record<string, unknown> = {
        taskName: requireStr(args, 'taskName'),
        provider: requireStr(args, 'provider'),
        secret: requireStr(args, 'secret'),
      };
      for (const key of ['providerConfig', 'filter', 'template', 'previousSecret', 'priority', 'retry', 'dedupKey']) {
        if (args[key] !== undefined) payload[key] = args[key];
      }
      return JSON.stringify(await client.createWebhook(payload));
    }
    case 'update_webhook': {
      const patch: Record<string, unknown> = {};
      for (const key of [
        'taskName',
        'provider',
        'secret',
        'providerConfig',
        'filter',
        'template',
        'previousSecret',
        'previousSecretExpiresAt',
        'priority',
        'retry',
        'dedupKey',
      ]) {
        if (args[key] !== undefined) patch[key] = args[key];
      }
      return JSON.stringify(await client.updateWebhook(requireStr(args, 'webhookId'), patch));
    }
    case 'delete_webhook':
      await client.deleteWebhook(requireStr(args, 'webhookId'));
      return JSON.stringify({ ok: true });
    case 'list_tokens': {
      const filter: { limit?: number; offset?: number } = {};
      const limit = requireNum(args, 'limit', { min: 1 });
      if (limit !== undefined) filter.limit = limit;
      const offset = requireNum(args, 'offset');
      if (offset !== undefined) filter.offset = offset;
      return JSON.stringify(await client.listTokens(filter));
    }
    case 'create_token': {
      const payload: { taskName: string; label: string; expiresAt?: string | null } = {
        taskName: requireStr(args, 'taskName'),
        label: requireStr(args, 'label'),
      };
      if (args.expiresAt !== undefined) {
        if (args.expiresAt !== null && typeof args.expiresAt !== 'string') {
          throw new Error(`argument 'expiresAt' must be a string or null`);
        }
        payload.expiresAt = args.expiresAt as string | null;
      }
      return JSON.stringify(await client.createToken(payload));
    }
    case 'revoke_token':
      await client.revokeToken(requireStr(args, 'tokenId'));
      return JSON.stringify({ ok: true });
    case 'list_deliveries': {
      const filter: { webhookId?: string; status?: string; limit?: number; offset?: number } = {};
      if (args.webhookId !== undefined) filter.webhookId = requireStr(args, 'webhookId');
      if (args.status !== undefined) filter.status = requireStr(args, 'status');
      const limit = requireNum(args, 'limit', { min: 1 });
      if (limit !== undefined) filter.limit = limit;
      const offset = requireNum(args, 'offset');
      if (offset !== undefined) filter.offset = offset;
      return JSON.stringify(await client.listDeliveries(filter));
    }
    case 'list_sources':
      return JSON.stringify(await client.listSources());
    case 'get_source':
      return JSON.stringify(await client.getSource(requireStr(args, 'sourceId')));
    case 'create_source': {
      const payload: { id: string; type: string; data?: Record<string, unknown>; ceiling?: Record<string, unknown> } = {
        id: requireStr(args, 'id'),
        type: requireStr(args, 'type'),
      };
      if (args.data !== undefined) {
        if (typeof args.data !== 'object' || args.data === null || Array.isArray(args.data)) {
          throw new Error(`argument 'data' must be an object`);
        }
        payload.data = args.data as Record<string, unknown>;
      }
      if (args.ceiling !== undefined) {
        if (typeof args.ceiling !== 'object' || args.ceiling === null || Array.isArray(args.ceiling)) {
          throw new Error(`argument 'ceiling' must be an object`);
        }
        payload.ceiling = args.ceiling as Record<string, unknown>;
      }
      return JSON.stringify(await client.createSource(payload));
    }
    case 'update_source': {
      const patch: { data?: Record<string, unknown>; ceiling?: Record<string, unknown> | null; type?: string } = {};
      if (args.type !== undefined) patch.type = requireStr(args, 'type');
      if (args.data !== undefined) {
        if (typeof args.data !== 'object' || args.data === null || Array.isArray(args.data)) {
          throw new Error(`argument 'data' must be an object`);
        }
        patch.data = args.data as Record<string, unknown>;
      }
      if (args.ceiling !== undefined) {
        if (args.ceiling !== null && (typeof args.ceiling !== 'object' || Array.isArray(args.ceiling))) {
          throw new Error(`argument 'ceiling' must be an object or null`);
        }
        patch.ceiling = args.ceiling as Record<string, unknown> | null;
      }
      return JSON.stringify(await client.updateSource(requireStr(args, 'sourceId'), patch));
    }
    case 'delete_source': {
      const purgeTasks = args.purgeTasks;
      if (purgeTasks !== undefined && typeof purgeTasks !== 'boolean') {
        throw new Error(`argument 'purgeTasks' must be a boolean`);
      }
      return JSON.stringify(await client.deleteSource(requireStr(args, 'sourceId'), purgeTasks === true));
    }
    case 'refresh_source':
      return JSON.stringify(await client.refreshSource(requireStr(args, 'sourceId')));
    case 'list_sources_tasks': {
      const sourceId = requireStr(args, 'sourceId');
      const tasks = await client.listSourceTasks(sourceId);
      const prefix = `${sourceId}:`;
      return JSON.stringify(
        tasks.map((t) => {
          const name = String(t.name ?? '');
          return {
            name,
            id: name.startsWith(prefix) ? name.slice(prefix.length) : name,
            orphaned: t.orphaned === true,
            drifted: t.drifted === true,
            pinned: t.pinned === true,
            owner: typeof t.owner === 'string' ? t.owner : 'manifest',
          };
        }),
      );
    }
    case 'accept_drift':
      return JSON.stringify(await client.acceptSourceDrift(requireStr(args, 'sourceId'), requireStr(args, 'taskId')));
    case 'reject_drift':
      return JSON.stringify(await client.rejectSourceDrift(requireStr(args, 'sourceId'), requireStr(args, 'taskId')));
    case 'pin_task':
      return JSON.stringify(await client.pinSourceTask(requireStr(args, 'sourceId'), requireStr(args, 'taskId')));
    case 'unpin_task':
      return JSON.stringify(await client.unpinSourceTask(requireStr(args, 'sourceId'), requireStr(args, 'taskId')));
    case 'set_secret': {
      const out = await client.setSecret(requireStr(args, 'name'), requireStr(args, 'value'));
      return JSON.stringify(out);
    }
    case 'list_secrets':
      return JSON.stringify(await client.listSecrets());
    case 'get_policy':
      return JSON.stringify(await client.getPolicy());
    case 'set_policy': {
      const policy = args.policy;
      if (typeof policy !== 'object' || policy === null || Array.isArray(policy)) {
        throw new Error(`argument 'policy' must be an object`);
      }
      return JSON.stringify(await client.setPolicy(policy as Record<string, unknown>));
    }
    case 'list_outbound_subscriptions':
      return outboundPayload(await client.listOutboundSubscriptions());
    case 'get_outbound_subscription':
      return outboundPayload(await client.getOutboundSubscription(requireStr(args, 'subscriptionId')));
    case 'create_outbound_subscription': {
      const types = args.types;
      validateOutboundField('types', types);
      const payload: Record<string, unknown> = {
        url: requireStr(args, 'url'),
        types: types as string[],
      };
      for (const key of ['taskNames', 'externalIds', 'headers', 'allowPrivate', 'timeoutMs', 'paused', 'secret'] as const) {
        if (args[key] !== undefined) {
          validateOutboundField(key, args[key]);
          payload[key] = args[key];
        }
      }
      return outboundPayload(await client.createOutboundSubscription(payload), true);
    }
    case 'update_outbound_subscription': {
      const patch: Record<string, unknown> = {};
      for (const key of OUTBOUND_FIELDS) {
        if (key === 'secret') continue;
        if (args[key] !== undefined) {
          validateOutboundField(key, args[key]);
          patch[key] = args[key];
        }
      }
      return outboundPayload(
        await client.updateOutboundSubscription(requireStr(args, 'subscriptionId'), patch),
      );
    }
    case 'delete_outbound_subscription':
      return outboundPayload(await client.deleteOutboundSubscription(requireStr(args, 'subscriptionId')));
    case 'outbound_subscription_action': {
      const action = requireStr(args, 'action');
      if (!['pause', 'resume', 'disable', 'enable', 'rotate'].includes(action)) {
        throw new Error(`argument 'action' must be pause|resume|disable|enable|rotate`);
      }
      const out = await client.outboundSubscriptionAction(requireStr(args, 'subscriptionId'), action);
      if (action === 'rotate') return outboundPayload(out, true);
      return outboundPayload((out.subscription ?? out) as Record<string, unknown>);
    }
    case 'list_outbound_event_types':
      return JSON.stringify(await client.listOutboundEventTypes());
    case 'list_outbound_events': {
      const filter: {
        type?: string;
        taskName?: string;
        scheduleId?: string;
        since?: string;
        until?: string;
        limit?: number;
        cursor?: string;
      } = {};
      if (args.type !== undefined) filter.type = requireStr(args, 'type');
      if (args.taskName !== undefined) filter.taskName = requireStr(args, 'taskName');
      if (args.scheduleId !== undefined) filter.scheduleId = requireStr(args, 'scheduleId');
      if (args.since !== undefined) filter.since = requireStr(args, 'since');
      if (args.until !== undefined) filter.until = requireStr(args, 'until');
      if (args.cursor !== undefined) filter.cursor = requireStr(args, 'cursor');
      const limit = requireNum(args, 'limit', { min: 1, max: 200 });
      if (limit !== undefined) filter.limit = limit;
      return JSON.stringify(await client.listOutboundEvents(filter));
    }
    case 'get_outbound_event':
      return JSON.stringify(await client.getOutboundEvent(requireStr(args, 'eventId')));
    case 'list_outbound_deliveries': {
      const filter: {
        subscriptionId?: string;
        status?: string;
        eventId?: string;
        eventType?: string;
        limit?: number;
        cursor?: string;
      } = {};
      if (args.subscriptionId !== undefined) filter.subscriptionId = requireStr(args, 'subscriptionId');
      if (args.status !== undefined) filter.status = requireStr(args, 'status');
      if (args.eventId !== undefined) filter.eventId = requireStr(args, 'eventId');
      if (args.eventType !== undefined) filter.eventType = requireStr(args, 'eventType');
      if (args.cursor !== undefined) filter.cursor = requireStr(args, 'cursor');
      const limit = requireNum(args, 'limit', { min: 1, max: 200 });
      if (limit !== undefined) filter.limit = limit;
      return JSON.stringify(await client.listOutboundDeliveries(filter));
    }
    case 'get_outbound_delivery':
      return JSON.stringify(await client.getOutboundDelivery(requireStr(args, 'deliveryId')));
    case 'outbound_stats':
      return JSON.stringify(await client.getOutboundStats());
    case 'resubmit_outbound_delivery':
      return JSON.stringify(await client.resubmitOutboundDelivery(requireStr(args, 'deliveryId')));
    case 'discard_outbound_delivery':
      return JSON.stringify(await client.discardOutboundDelivery(requireStr(args, 'deliveryId')));
    default:
      throw new Error(`unknown tool '${name}'`);
  }
}
