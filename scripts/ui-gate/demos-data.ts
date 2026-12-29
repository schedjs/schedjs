// Shared demo data for the UI wave gate harness (screenshots, axe, contrast, perf).
export const TABLE_COLUMNS = [
  { id: 'name', header: 'Name', sortable: true },
  { id: 'schedule', header: 'Schedule', sortable: true },
  { id: 'status', header: 'Status' },
  { id: 'nextRun', header: 'Next run' },
];

export const TABLE_ROWS = [
  { id: 'r1', name: 'Nightly backup', schedule: '0 2 * * *', status: 'ok', nextRun: '2026-01-01 02:00' },
  { id: 'r2', name: 'Billing report', schedule: '0 9 * * 1', status: 'failed', nextRun: '2026-01-05 09:00' },
  { id: 'r3', name: 'Cache warmup', schedule: '*/15 * * * *', status: 'queued', nextRun: '2026-01-01 00:15' },
  { id: 'r4', name: 'Log rotation', schedule: '0 3 1 * *', status: 'ok', nextRun: '2026-02-01 03:00' },
  { id: 'r5', name: 'Metrics export', schedule: '0 */6 * * *', status: 'running', nextRun: '2026-01-01 06:00' },
];

export function logLines(count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `2026-01-01T00:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z line ${i + 1}: worker processed job #${1000 + i}`,
  );
}

export const OUTBOUND_SUBSCRIPTION_ROWS = [
  {
    id: 'sub_alerts',
    url: 'https://alerts.example/hook',
    types: ['run.failed', 'run.succeeded'],
    paused: false,
    disabled: false,
    hasSecret: true,
    lastDeliveredAt: '2026-01-01T02:00:00.000Z',
  },
  {
    id: 'sub_slow',
    url: 'https://slow.example/hook',
    types: ['run.failed'],
    paused: true,
    disabled: false,
  },
  {
    id: 'sub_gone',
    url: 'https://gone.example/hook',
    types: ['run.failed'],
    paused: false,
    disabled: true,
    disabledBy: 'gone',
    previousSecretExpiresAt: '2026-01-02T00:00:00.000Z',
  },
  {
    id: 'sub_file',
    url: 'https://file.example/hook',
    types: ['run.failed'],
    paused: false,
    disabled: false,
    fileManaged: true,
  },
];

export const OUTBOUND_SUBSCRIPTION_STATS = { deadBySubscription: { sub_alerts: 2 } };

export const OUTBOUND_DELIVERY_ROWS = [
  {
    id: 'dlv_3f8a',
    eventId: 'evt_1',
    subscriptionId: 'sub_alerts',
    status: 'dead',
    attempts: 10,
    lastStatusCode: 500,
    lastError: 'server error',
    nextAttemptAt: '2026-01-01T03:00:00.000Z',
  },
  {
    id: 'dlv_7c21',
    eventId: 'evt_2',
    subscriptionId: 'sub_slow',
    status: 'delivered',
    attempts: 1,
    lastStatusCode: 200,
  },
];

export const OUTBOUND_DELIVERY_DETAIL = {
  ...OUTBOUND_DELIVERY_ROWS[0]!,
  attemptLog: [
    { n: 1, at: '2026-01-01T01:00:00.000Z', statusCode: 500, durationMs: 120, error: 'server error', responseBody: 'oops' },
    { n: 2, at: '2026-01-01T01:05:00.000Z', statusCode: null, durationMs: null, error: 'timeout', responseBody: null },
  ],
  event: {
    id: 'evt_1',
    type: 'run.failed',
    occurredAt: '2026-01-01T01:00:00.000Z',
    payload: { version: 1, event: 'run.failed', type: 'run.failed', taskName: 'nightly' },
  },
};

export const DEMO_ITEMS = [
  'cron-field',
  'run-status',
  'upcoming-runs',
  'data-table',
  'run-log',
  'badge',
  'button',
  'card',
  'field',
  'input',
  'segmented-control',
  'select',
  'separator',
  'sidebar',
  'tooltip',
  'queue-health',
  'runs-block',
  'schedule-form',
  'webhook-deliveries',
  'outbound-subscriptions',
  'outbound-deliveries',
  'tokens-list',
  'date-picker',
  'time-input',
  'alert',
  'create-dialog',
] as const;
export type DemoItem = (typeof DEMO_ITEMS)[number];

export function query() {
  const params = new URLSearchParams(window.location.search);
  const item = (params.get('item') ?? 'cron-field') as DemoItem;
  const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
  return { item, theme, mode: params.get('mode') ?? 'preview' };
}

export function applyTheme(theme: string) {
  document.documentElement.classList.toggle('dark', theme === 'dark');
}
