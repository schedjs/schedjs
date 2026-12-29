<script setup lang="ts">
// Live Vue demo for item docs pages, driven by presets from the generated
// markdown (see renderItemMarkdown in packages/registry/src/bundle.ts).
import { computed, h } from 'vue';
import UiCronField from './ui/cron-field.vue';
import UiRunStatus from './ui/run-status.vue';
import UiQueueHealth from './ui/queue-health.vue';
import UiRunsBlock from './ui/runs-block.vue';
import UiScheduleForm from './ui/schedule-form.vue';
import UiWebhookDeliveries from './ui/webhook-deliveries.vue';
import UiOutboundSubscriptions from './ui/outbound-subscriptions.vue';
import UiOutboundDeliveries from './ui/outbound-deliveries.vue';
import UiTokensList from './ui/tokens-list.vue';
import UiUpcomingRuns from './ui/upcoming-runs.vue';
import UiDataTable from './ui/data-table.vue';
import UiRunLog from './ui/run-log.vue';
import UiBadge from './ui/badge.vue';
import UiButton from './ui/button.vue';
import UiCard, { CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from './ui/card.vue';
import UiField, { FieldControl, FieldDescription, FieldError, FieldLabel } from './ui/field.vue';
import UiInput, { InputClear, InputGroup } from './ui/input.vue';
import UiSegmentedControl, { SegmentedControlItem } from './ui/segmented-control.vue';
import UiSelect, { SelectContent, SelectItem, SelectItemText, SelectTrigger, SelectValue } from './ui/select.vue';
import UiSeparator, { SeparatorLabel } from './ui/separator.vue';
import UiSidebar, {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from './ui/sidebar.vue';
import UiTooltip, { TooltipContent, TooltipTrigger } from './ui/tooltip.vue';
import UiDatePicker from './ui/date-picker.vue';
import UiTimeInput from './ui/time-input.vue';

const props = withDefaults(defineProps<{ name: string; preset?: string }>(), { preset: 'default' });

const TABLE_COLUMNS = [
  { id: 'name', header: 'Name', sortable: true },
  { id: 'schedule', header: 'Schedule', sortable: true },
  { id: 'status', header: 'Status' },
  { id: 'nextRun', header: 'Next run' },
];
const TABLE_ROWS = [
  { id: 'r1', name: 'Nightly backup', schedule: '0 2 * * *', status: 'ok', nextRun: '2026-01-01 02:00' },
  { id: 'r2', name: 'Billing report', schedule: '0 9 * * 1', status: 'failed', nextRun: '2026-01-05 09:00' },
  { id: 'r3', name: 'Cache warmup', schedule: '*/15 * * * *', status: 'queued', nextRun: '2026-01-01 00:15' },
];
const LOG_LINES = Array.from(
  { length: 24 },
  (_, i) => `2026-01-01T00:${String(i).padStart(2, '0')}:00Z line ${i + 1}: worker processed job #${1000 + i}`,
);

const view = computed<{ component: unknown; props: Record<string, unknown>; slot?: () => unknown }>(() => {
  const preset = props.preset;
  switch (props.name) {
    case 'date-picker':
      return { component: UiDatePicker, props: {} };
    case 'time-input':
      return {
        component: {
          render: () =>
            h(UiField, { name: 'time', class: 'max-w-sm' }, () => [
              h(FieldLabel, null, () => 'Run time'),
              h(UiTimeInput, { defaultValue: '09:00', hourCycle: 24 }),
              h(FieldDescription, null, () => '24-hour time.'),
            ]),
        },
        props: {},
      };
    case 'cron-field':
      return {
        component: UiCronField,
        props:
          preset === 'invalid'
            ? { defaultValue: 'bad cron', timezone: 'UTC' }
            : preset === 'empty'
              ? { defaultValue: '', timezone: 'UTC' }
              : { defaultValue: '0 9 * * *', timezone: 'UTC' },
      };
    case 'queue-health':
      return {
        component: UiQueueHealth,
        props: {
          queue:
            preset === 'paused'
              ? { active: 0, queued: 4, paused: true, concurrency: 4, progress: 0 }
              : preset === 'empty'
                ? { active: 0, queued: 0, paused: false, concurrency: 4, progress: 0 }
                : { active: 2, queued: 7, paused: false, concurrency: 4, progress: 55 },
        },
      };
    case 'runs-block':
      return {
        component: UiRunsBlock,
        props: {
          rows: TABLE_ROWS.map((r) => ({ id: r.id, taskName: r.name, runner: 'http', status: r.status })),
          page: 1,
          hasMore: true,
        },
      };
    case 'schedule-form':
      return {
        component: UiScheduleForm,
        props: { defaultCron: preset === 'invalid' ? 'bad cron' : '0 9 * * *', timezone: 'UTC', from: '2026-01-01T00:00:00.000Z' },
      };
    case 'webhook-deliveries':
      return {
        component: UiWebhookDeliveries,
        props: {
          deliveries:
            preset === 'empty'
              ? []
              : [
                  { id: 'd1', status: 'failed', attempts: 3, at: '2026-01-01T00:00:00.000Z' },
                  { id: 'd2', status: 'delivered', attempts: 1, at: '2026-01-01T00:01:00.000Z' },
                ],
          page: 1,
          hasMore: preset !== 'empty',
        },
      };
    case 'outbound-subscriptions':
      return {
        component: UiOutboundSubscriptions,
        props:
          preset === 'empty'
            ? { subscriptions: [] }
            : preset === 'error'
              ? { subscriptions: [], error: 'Subscriptions unavailable' }
              : {
                  subscriptions: [
                    {
                      id: 'sub_alerts',
                      url: 'https://alerts.example/hook',
                      types: ['run.failed', 'run.succeeded'],
                      paused: false,
                      disabled: false,
                      hasSecret: true,
                      lastDeliveredAt: '2026-01-01T02:00:00.000Z',
                    },
                    { id: 'sub_slow', url: 'https://slow.example/hook', types: ['run.failed'], paused: true, disabled: false },
                    {
                      id: 'sub_gone',
                      url: 'https://gone.example/hook',
                      types: ['run.failed'],
                      paused: false,
                      disabled: true,
                      disabledBy: 'gone',
                    },
                    { id: 'sub_file', url: 'https://file.example/hook', types: ['run.failed'], paused: false, disabled: false, fileManaged: true },
                  ],
                  stats: { deadBySubscription: { sub_alerts: 2 } },
                },
      };
    case 'outbound-deliveries': {
      const rows = [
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
        { id: 'dlv_7c21', eventId: 'evt_2', subscriptionId: 'sub_slow', status: 'delivered', attempts: 1, lastStatusCode: 200 },
      ];
      const subscriptions = [
        { id: 'sub_alerts', url: 'https://alerts.example/hook' },
        { id: 'sub_slow', url: 'https://slow.example/hook' },
      ];
      if (preset === 'empty') return { component: UiOutboundDeliveries, props: { deliveries: [], subscriptions } };
      if (preset === 'detail') {
        return {
          component: UiOutboundDeliveries,
          props: {
            deliveries: rows,
            subscriptions,
            detail: {
              ...rows[0],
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
            },
          },
        };
      }
      return { component: UiOutboundDeliveries, props: { deliveries: rows, subscriptions } };
    }
    case 'tokens-list':
      return {
        component: UiTokensList,
        props: {
          tokens:
            preset === 'empty'
              ? []
              : [
                  { id: 't1', label: 'ci', taskName: 'nightly', createdAt: '2026-01-01T00:00:00.000Z', revokedAt: null },
                  { id: 't2', label: 'old', taskName: 'nightly', createdAt: '2025-01-01T00:00:00.000Z', revokedAt: '2026-01-01T00:00:00.000Z' },
                ],
        },
      };
    case 'run-status':
      return {
        component: UiRunStatus,
        props:
          preset === 'running'
            ? { status: 'running', attempt: 2, progress: 0.6 }
            : preset === 'failed'
              ? { status: 'failed', attempt: 2 }
              : { status: preset },
      };
    case 'upcoming-runs':
      return {
        component: UiUpcomingRuns,
        props:
          preset === 'empty'
            ? { cron: '' }
            : preset === 'error'
              ? { cron: 'bad cron' }
              : { cron: '0 9 * * *', timezone: 'UTC', count: 4, from: '2026-01-01T00:00:00.000Z' },
      };
    case 'data-table':
      return {
        component: UiDataTable,
        props:
          preset === 'empty'
            ? { columns: TABLE_COLUMNS, rows: [], totalRows: 0 }
            : preset === 'error'
              ? { columns: TABLE_COLUMNS, rows: [], error: 'Rows unavailable' }
              : { columns: TABLE_COLUMNS, rows: TABLE_ROWS, totalRows: 250, pageSize: 5 },
      };
    case 'run-log':
      return {
        component: UiRunLog,
        props:
          preset === 'empty'
            ? { entries: [] }
            : preset === 'error'
              ? { entries: [], error: 'Log unavailable' }
              : { entries: LOG_LINES, height: 200 },
      };
    case 'badge':
      if (preset === 'count') {
        return {
          component: { render: () => h(UiBadge, { variant: 'secondary', count: 12, max: 99 }) },
          props: {},
        };
      }
      if (preset === 'variants') {
        return {
          component: {
            render: () =>
              h('div', { class: 'flex flex-wrap items-center gap-2' }, [
                h(UiBadge, { variant: 'default' }, () => 'default'),
                h(UiBadge, { variant: 'secondary' }, () => 'secondary'),
                h(UiBadge, { variant: 'outline' }, () => 'outline'),
                h(UiBadge, { variant: 'destructive' }, () => 'destructive'),
                h(UiBadge, { variant: 'success' }, () => 'success'),
              ]),
          },
          props: {},
        };
      }
      return {
        component: { render: () => h(UiBadge, { variant: 'success', dot: true }, () => 'succeeded') },
        props: {},
      };
    case 'button':
      if (preset === 'sizes') {
        return {
          component: {
            render: () =>
              h('div', { class: 'flex flex-wrap items-center gap-2' }, [
                h(UiButton, { size: 'sm' }, () => 'Small'),
                h(UiButton, { size: 'md' }, () => 'Medium'),
                h(UiButton, { size: 'lg' }, () => 'Large'),
              ]),
          },
          props: {},
        };
      }
      return {
        component: {
          render: () =>
            h('div', { class: 'flex flex-wrap items-center gap-2' }, [
              h(UiButton, { variant: 'primary' }, () => 'Run now'),
              h(UiButton, { variant: 'default' }, () => 'Pause'),
              h(UiButton, { variant: 'ghost' }, () => 'Cancel'),
              h(UiButton, { variant: 'destructive' }, () => 'Delete'),
            ]),
        },
        props: {},
      };
    case 'card':
      return {
        component: {
          render: () =>
            h(UiCard, { interactive: preset === 'interactive', class: 'max-w-md' }, () => [
              h(CardHeader, null, () => [
                h(CardTitle, null, () => 'Nightly backup'),
                h(CardDescription, null, () => 'Runs every day at 02:00 UTC.'),
              ]),
              h(CardContent, null, () => 'Last run succeeded in 4.2s.'),
              h(CardFooter, null, () => [h(UiButton, { size: 'sm' }, () => 'Open')]),
            ]),
        },
        props: {},
      };
    case 'field':
      return {
        component: {
          render: () =>
            h(UiField, { name: 'task', invalid: preset === 'error', class: 'max-w-sm' }, () => [
              h(FieldLabel, null, () => 'Task name'),
              h(FieldControl, { defaultValue: 'nightly-backup' }),
              h(FieldDescription, null, () => 'Used as the run title.'),
              ...(preset === 'error' ? [h(FieldError, null, () => 'Enter a task name.')] : []),
            ]),
        },
        props: {},
      };
    case 'input':
      if (preset === 'group') {
        return {
          component: {
            render: () =>
              h(InputGroup, { class: 'max-w-sm' }, () => [
                h(UiInput, { defaultValue: 'nightly-backup' }),
                h(InputClear),
              ]),
          },
          props: {},
        };
      }
      return { component: UiInput, props: { placeholder: 'Filter by task…', class: 'max-w-sm' } };
    case 'segmented-control':
      return {
        component: {
          render: () =>
            h(
              UiSegmentedControl,
              { defaultValue: 'all', orientation: preset === 'vertical' ? 'vertical' : 'horizontal', 'aria-label': 'Status filter' },
              () => ['all', 'running', 'failed'].map((value) => h(SegmentedControlItem, { key: value, value }, () => value)),
            ),
        },
        props: {},
      };
    case 'select':
      return {
        component: {
          render: () =>
            h(UiSelect, { defaultValue: 'beta' }, () => [
              h(SelectTrigger, { 'aria-label': 'Task', class: 'max-w-xs' }, () => [h(SelectValue, { placeholder: 'Pick task' })]),
              h(SelectContent, null, () => [
                h(SelectItem, { value: 'alpha' }, () => [h(SelectItemText, null, () => 'Alpha')]),
                h(SelectItem, { value: 'beta' }, () => [h(SelectItemText, null, () => 'Beta')]),
                h(SelectItem, { value: 'gamma' }, () => [h(SelectItemText, null, () => 'Gamma')]),
              ]),
            ]),
        },
        props: {},
      };
    case 'separator':
      if (preset === 'label') {
        return {
          component: {
            render: () =>
              h('div', { class: 'flex max-w-sm items-center' }, [
                h(UiSeparator),
                h(SeparatorLabel, null, () => 'or'),
                h(UiSeparator),
              ]),
          },
          props: {},
        };
      }
      return { component: UiSeparator, props: {} };
    case 'sidebar':
      return {
        component: {
          render: () =>
            h(SidebarProvider, { class: 'h-64 overflow-hidden rounded-xl border border-border bg-background' }, () => [
              h(UiSidebar, null, () => [
                h(SidebarHeader, null, () => 'sched admin'),
                h(SidebarContent, null, () => [
                  h(SidebarGroup, null, () => [
                    h(SidebarGroupLabel, null, () => 'Overview'),
                    h(SidebarGroupContent, null, () => [
                      h(SidebarMenu, null, () => [
                        h(SidebarMenuItem, null, () => [
                          h(SidebarMenuButton, { isActive: true }, () => [h(SidebarLabel, null, () => 'Runs')]),
                        ]),
                        h(SidebarMenuItem, null, () => [
                          h(SidebarMenuButton, null, () => [h(SidebarLabel, null, () => 'Schedules')]),
                          h(SidebarMenuBadge, null, () => '3'),
                        ]),
                      ]),
                    ]),
                  ]),
                ]),
              ]),
              h(SidebarInset, { class: 'p-4 text-sm text-muted-foreground' }, () => 'Runs table'),
            ]),
        },
        props: {},
      };
    case 'tooltip':
      return {
        component: {
          render: () =>
            h(UiTooltip, { defaultOpen: true }, () => [
              h(TooltipTrigger, null, () => 'Hover me'),
              h(TooltipContent, null, () => 'Pause the queue'),
            ]),
        },
        props: {},
      };
    default:
      return { component: null, props: {} };
  }
});
</script>

<template>
  <div class="not-prose my-4 rounded-lg border border-border bg-card p-4 text-card-foreground">
    <component :is="view.component" v-if="view.component" v-bind="view.props" />
    <p v-else class="text-sm text-muted-foreground">Неизвестный item: {{ name }}</p>
  </div>
</template>
