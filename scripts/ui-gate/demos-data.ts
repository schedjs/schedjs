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
