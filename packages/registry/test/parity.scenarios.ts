/**
 * Shared agent scenarios for the React/Vue parity gate (task:5625).
 *
 * One scenario per registry item: props + the ordered `agent.act()` steps.
 * The same scenario runs against both bindings; canonized snapshots must match
 * with diff 0 (see parity.ts / parity.test.ts).
 */

export type ParityAction = { ref: string; action: string; args?: unknown[] };

export type ParityStep = {
  /** Snapshot name shown in diffs. */
  name: string;
  /** Steps to run before this snapshot (none = initial snapshot). */
  steps?: ParityAction[];
};

export type ParityScenario = {
  name: string;
  props: Record<string, unknown>;
  steps: ParityStep[];
};

const TABLE_COLUMNS = [
  { id: 'name', header: 'Name', sortable: true },
  { id: 'status', header: 'Status' },
];
const TABLE_ROWS = [
  { id: 'r1', name: 'Alpha', status: 'ok' },
  { id: 'r2', name: 'Beta', status: 'failed' },
];
function logLines(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `line ${i + 1}`);
}

export const PARITY_SCENARIOS: ParityScenario[] = [
  {
    name: 'cron-field',
    props: {},
    steps: [
      { name: 'initial' },
      { name: 'valid-set', steps: [{ ref: 'Cron expression', action: 'setValue', args: ['0 9 * * *'] }] },
      { name: 'invalid-set', steps: [{ ref: 'Cron expression', action: 'setValue', args: ['bad cron'] }] },
      { name: 'cleared', steps: [{ ref: 'Cron expression', action: 'clear' }] },
    ],
  },
  {
    name: 'queue-health',
    props: { queue: { active: 2, queued: 5, paused: false, concurrency: 4, progress: 40 } },
    steps: [
      { name: 'initial' },
      { name: 'paused', steps: [{ ref: 'Queue health', action: 'pause' }] },
      { name: 'resumed', steps: [{ ref: 'Queue health', action: 'resume' }] },
    ],
  },
  {
    name: 'run-status',
    props: { status: 'failed', attempt: 2, retryOf: 'run-1', progress: 0.5 },
    steps: [{ name: 'initial' }],
  },
  {
    name: 'upcoming-runs',
    props: { cron: '0 9 * * *', timezone: 'UTC', count: 3, from: '2026-01-01T00:00:00.000Z' },
    steps: [{ name: 'initial' }],
  },
  {
    name: 'data-table',
    props: { columns: TABLE_COLUMNS, rows: TABLE_ROWS, totalRows: 250, filterColumn: 'name' },
    steps: [
      { name: 'initial' },
      { name: 'page-2', steps: [{ ref: 'Data table', action: 'setPage', args: [2] }] },
      { name: 'sorted', steps: [{ ref: 'Data table', action: 'setSort', args: ['name', 'desc'] }] },
      { name: 'expanded', steps: [{ ref: 'Data table', action: 'toggleExpand', args: ['r1'] }] },
      { name: 'selected', steps: [{ ref: 'Data table', action: 'selectRow', args: ['r2', true] }] },
      { name: 'filtered', steps: [{ ref: 'Data table', action: 'setFilter', args: ['alp'] }] },
    ],
  },
  {
    name: 'run-log',
    props: { entries: logLines(120), follow: false, height: 240 },
    steps: [
      { name: 'initial' },
      { name: 'follow-on', steps: [{ ref: 'Run log', action: 'toggleFollow' }] },
      { name: 'load-more', steps: [{ ref: 'Run log', action: 'loadMore' }] },
    ],
  },
  {
    name: 'runs-block',
    props: { rows: TABLE_ROWS.map((r) => ({ id: r.id, taskName: r.name, runner: 'http', status: r.status })), page: 1, hasMore: true },
    steps: [
      { name: 'initial' },
      { name: 'refreshed', steps: [{ ref: 'Runs block', action: 'refresh' }] },
      { name: 'cancelled', steps: [{ ref: 'Runs block', action: 'bulkCancel' }] },
    ],
  },
  {
    name: 'schedule-form',
    props: { defaultCron: 'bad cron', timezone: 'UTC', from: '2026-01-01T00:00:00.000Z' },
    steps: [
      { name: 'initial' },
      { name: 'valid-set', steps: [{ ref: 'Schedule form', action: 'setCron', args: ['0 9 * * *'] }] },
      { name: 'submitted', steps: [{ ref: 'Schedule form', action: 'submit' }] },
    ],
  },
  {
    name: 'webhook-deliveries',
    props: {
      deliveries: [
        { id: 'd1', status: 'failed', attempts: 3, at: '2026-01-01T00:00:00.000Z' },
        { id: 'd2', status: 'delivered', attempts: 1, at: '2026-01-01T00:01:00.000Z' },
      ],
      page: 1,
      hasMore: true,
    },
    steps: [
      { name: 'initial' },
      { name: 'failed-only', steps: [{ ref: 'Webhook deliveries', action: 'setStatus', args: ['failed'] }] },
      { name: 'next-page', steps: [{ ref: 'Webhook deliveries', action: 'nextPage' }] },
    ],
  },
  {
    name: 'tokens-list',
    props: {
      tokens: [
        { id: 't1', label: 'ci', taskName: 'nightly', createdAt: '2026-01-01T00:00:00.000Z', revokedAt: null },
        { id: 't2', label: 'old', taskName: 'nightly', createdAt: '2025-01-01T00:00:00.000Z', revokedAt: '2026-01-01T00:00:00.000Z' },
      ],
    },
    steps: [
      { name: 'initial' },
      { name: 'revoked', steps: [{ ref: 'Tokens list', action: 'revoke', args: ['t1'] }] },
    ],
  },
  {
    name: 'outbound-subscriptions',
    props: {
      subscriptions: [
        {
          id: 's1',
          url: 'https://alerts.example/hook',
          types: ['run.failed', 'run.succeeded'],
          paused: false,
          disabled: false,
          hasSecret: true,
          lastDeliveredAt: '2026-01-01T00:00:00.000Z',
        },
        { id: 's2', url: 'https://slow.example/hook', types: ['run.failed'], paused: true, disabled: false },
        { id: 's3', url: 'https://gone.example/hook', types: ['run.failed'], paused: false, disabled: true, disabledBy: 'gone' },
        { id: 's4', url: 'https://file.example/hook', types: ['run.failed'], paused: false, disabled: false, fileManaged: true },
      ],
      stats: { deadBySubscription: { s1: 2 } },
    },
    steps: [
      { name: 'initial' },
      { name: 'paused', steps: [{ ref: 'Outbound subscriptions', action: 'setAction', args: ['s1', 'pause'] }] },
      { name: 'rotated', steps: [{ ref: 'Outbound subscriptions', action: 'rotate', args: ['s1'] }] },
      { name: 'removed', steps: [{ ref: 'Outbound subscriptions', action: 'remove', args: ['s2'] }] },
    ],
  },
  {
    name: 'outbound-deliveries',
    props: {
      deliveries: [
        {
          id: 'dlv_1',
          eventId: 'evt_1',
          subscriptionId: 's1',
          status: 'dead',
          attempts: 10,
          lastStatusCode: 500,
          lastError: 'server error',
          nextAttemptAt: '2026-01-01T01:00:00.000Z',
        },
        { id: 'dlv_2', eventId: 'evt_2', subscriptionId: 's2', status: 'delivered', attempts: 1, lastStatusCode: 200 },
      ],
      subscriptions: [
        { id: 's1', url: 'https://alerts.example/hook' },
        { id: 's2', url: 'https://slow.example/hook' },
      ],
      filter: { status: 'dead' },
      detail: {
        id: 'dlv_1',
        eventId: 'evt_1',
        subscriptionId: 's1',
        status: 'dead',
        attempts: 10,
        attemptLog: [
          { n: 1, at: '2026-01-01T00:00:00.000Z', statusCode: 500, durationMs: 120, error: 'server error', responseBody: 'oops' },
        ],
        event: {
          id: 'evt_1',
          type: 'run.failed',
          occurredAt: '2026-01-01T00:00:00.000Z',
          payload: { type: 'run.failed', taskName: 'nightly' },
        },
      },
    },
    steps: [
      { name: 'initial' },
      { name: 'delivered-status', steps: [{ ref: 'Outbound deliveries', action: 'setStatus', args: ['delivered'] }] },
      { name: 'subscription-set', steps: [{ ref: 'Outbound deliveries', action: 'setSubscription', args: ['s1'] }] },
      { name: 'selected', steps: [{ ref: 'Outbound deliveries', action: 'select', args: ['dlv_1'] }] },
      { name: 'resubmitted', steps: [{ ref: 'Outbound deliveries', action: 'resubmit', args: ['dlv_1'] }] },
    ],
  },
  {
    name: 'badge',
    props: { variant: 'success', dot: true, count: 12, max: 10, text: '10+' },
    steps: [{ name: 'initial' }],
  },
  {
    name: 'button',
    props: { variant: 'primary', size: 'sm', disabled: false },
    steps: [{ name: 'initial' }],
  },
  {
    name: 'input',
    props: { defaultValue: 'hello', placeholder: 'Filter' },
    steps: [{ name: 'initial' }],
  },
  {
    name: 'segmented-control',
    props: { defaultValue: 'runs', 'aria-label': 'Section' },
    steps: [{ name: 'initial' }],
  },
  {
    name: 'separator',
    props: { orientation: 'vertical' },
    steps: [{ name: 'initial' }],
  },
];
