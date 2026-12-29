import { h, type VNode } from 'vue';
import CronField from '../../packages/registry/items/cron-field/vue/cron-field.vue';
import RunStatus from '../../packages/registry/items/run-status/vue/run-status.vue';
import QueueHealth from '../../packages/registry/items/queue-health/vue/queue-health.vue';
import RunsBlock from '../../packages/registry/items/runs-block/vue/runs-block.vue';
import ScheduleForm from '../../packages/registry/items/schedule-form/vue/schedule-form.vue';
import WebhookDeliveries from '../../packages/registry/items/webhook-deliveries/vue/webhook-deliveries.vue';
import OutboundSubscriptions from '../../packages/registry/items/outbound-subscriptions/vue/outbound-subscriptions.vue';
import OutboundDeliveries from '../../packages/registry/items/outbound-deliveries/vue/outbound-deliveries.vue';
import TokensList from '../../packages/registry/items/tokens-list/vue/tokens-list.vue';
import UpcomingRuns from '../../packages/registry/items/upcoming-runs/vue/upcoming-runs.vue';
import DataTable from '../../packages/registry/items/data-table/vue/data-table.vue';
import RunLog from '../../packages/registry/items/run-log/vue/run-log.vue';
import Badge from '../../packages/registry/items/badge/vue/badge.vue';
import Button from '../../packages/registry/items/button/vue/button.vue';
import Card, { CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../../packages/registry/items/card/vue/card.vue';
import Field, { FieldControl, FieldDescription, FieldError, FieldLabel } from '../../packages/registry/items/field/vue/field.vue';
import Input from '../../packages/registry/items/input/vue/input.vue';
import SegmentedControl, { SegmentedControlItem } from '../../packages/registry/items/segmented-control/vue/segmented-control.vue';
import Select, { SelectContent, SelectItem, SelectItemText, SelectTrigger, SelectValue } from '../../packages/registry/items/select/vue/select.vue';
import Separator, { SeparatorLabel } from '../../packages/registry/items/separator/vue/separator.vue';
import Sidebar, {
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
} from '../../packages/registry/items/sidebar/vue/sidebar.vue';
import Tooltip, { TooltipContent, TooltipTrigger } from '../../packages/registry/items/tooltip/vue/tooltip.vue';
import DatePicker from '../../packages/registry/items/date-picker/vue/date-picker.vue';
import TimeInput from '../../packages/registry/items/time-input/vue/time-input.vue';
import Alert from '../../packages/registry/items/alert/vue/alert.vue';
import CreateDialog, { DialogActions } from '../../packages/registry/items/create-dialog/vue/create-dialog.vue';
import {
  OUTBOUND_DELIVERY_DETAIL,
  OUTBOUND_DELIVERY_ROWS,
  OUTBOUND_SUBSCRIPTION_ROWS,
  OUTBOUND_SUBSCRIPTION_STATS,
  TABLE_COLUMNS,
  TABLE_ROWS,
  logLines,
  type DemoItem,
} from './demos-data.js';

export function vueDemo(item: DemoItem): { component: unknown; props: Record<string, unknown> } {
  switch (item) {
    case 'alert':
      return {
        component: {
          render: () =>
            h('div', { class: 'flex max-w-md flex-col gap-2' }, [
              h(Alert, null, () => 'queue: request failed — daemon unreachable'),
              h(Alert, null, () => 'keys: name is already taken'),
            ]),
        },
        props: {},
      };
    case 'create-dialog':
      return {
        component: {
          render: () =>
            h(CreateDialog, { id: 'demo', title: 'New schedule', description: 'Pick a task and a cron rule.' }, () => [
              h('input', { 'aria-label': 'Name', class: 'h-9 w-full rounded-[10px] border border-input bg-background px-3 text-sm' }),
              h(DialogActions, null, () => h('button', { type: 'button', class: 'h-9 rounded-[9px] border border-border px-3 text-sm' }, 'Cancel')),
            ]),
        },
        props: {},
      };
    case 'date-picker':
      return {
        component: {
          render: () =>
            h(Field, { name: 'expires', class: 'max-w-sm' }, () => [
              h(FieldLabel, null, () => 'Expires on'),
              h(DatePicker),
              h(FieldDescription, null, () => 'Empty = no expiry.'),
            ]),
        },
        props: {},
      };
    case 'time-input':
      return {
        component: {
          render: () =>
            h(Field, { name: 'time', class: 'max-w-sm' }, () => [
              h(FieldLabel, null, () => 'Run time'),
              h(TimeInput, { defaultValue: '09:00', hourCycle: 24 }),
              h(FieldDescription, null, () => '24-hour time.'),
            ]),
        },
        props: {},
      };
    case 'cron-field':
      return { component: CronField, props: { defaultValue: '0 9 * * *', timezone: 'UTC' } };
    case 'queue-health':
      return {
        component: QueueHealth,
        props: { queue: { active: 2, queued: 7, paused: false, concurrency: 4, progress: 55 } },
      };
    case 'runs-block':
      return {
        component: RunsBlock,
        props: {
          rows: TABLE_ROWS.map((r) => ({ id: r.id, taskName: r.name, runner: 'http', status: r.status })),
          page: 1,
          hasMore: true,
        },
      };
    case 'schedule-form':
      return {
        component: ScheduleForm,
        props: { defaultCron: '0 9 * * *', timezone: 'UTC', from: '2026-01-01T00:00:00.000Z' },
      };
    case 'webhook-deliveries':
      return {
        component: WebhookDeliveries,
        props: {
          deliveries: [
            { id: 'd1', status: 'failed', attempts: 3, at: '2026-01-01T00:00:00.000Z' },
            { id: 'd2', status: 'delivered', attempts: 1, at: '2026-01-01T00:01:00.000Z' },
          ],
          page: 1,
          hasMore: true,
        },
      };
    case 'outbound-subscriptions':
      return {
        component: OutboundSubscriptions,
        props: { subscriptions: OUTBOUND_SUBSCRIPTION_ROWS, stats: OUTBOUND_SUBSCRIPTION_STATS },
      };
    case 'outbound-deliveries':
      return {
        component: OutboundDeliveries,
        props: {
          deliveries: OUTBOUND_DELIVERY_ROWS,
          subscriptions: [
            { id: 'sub_alerts', url: 'https://alerts.example/hook' },
            { id: 'sub_slow', url: 'https://slow.example/hook' },
          ],
          detail: OUTBOUND_DELIVERY_DETAIL,
          hasMore: true,
        },
      };
    case 'tokens-list':
      return {
        component: TokensList,
        props: {
          tokens: [
            { id: 't1', label: 'ci', taskName: 'nightly', createdAt: '2026-01-01T00:00:00.000Z', revokedAt: null },
            { id: 't2', label: 'old', taskName: 'nightly', createdAt: '2025-01-01T00:00:00.000Z', revokedAt: '2026-01-01T00:00:00.000Z' },
          ],
        },
      };
    case 'run-status':
      return { component: RunStatus, props: { status: 'running', attempt: 2, progress: 0.6 } };
    case 'upcoming-runs':
      return {
        component: UpcomingRuns,
        props: { cron: '0 9 * * *', timezone: 'UTC', count: 4, from: '2026-01-01T00:00:00.000Z' },
      };
    case 'data-table':
      return {
        component: DataTable,
        props: { columns: TABLE_COLUMNS, rows: TABLE_ROWS, totalRows: 250, pageSize: 5 },
      };
    case 'run-log':
      return { component: RunLog, props: { entries: logLines(200), height: 240 } };
    case 'badge':
      return {
        component: {
          render: () =>
            h('div', { class: 'flex flex-wrap items-center gap-2' }, [
              h(Badge, { variant: 'success', dot: true }, () => 'succeeded'),
              h(Badge, { variant: 'destructive', dot: true }, () => 'failed'),
              h(Badge, { variant: 'secondary', count: 12, max: 99 }),
              h(Badge, { variant: 'outline' }, () => 'queued'),
              h(Badge, { variant: 'default', count: 128, max: 99 }),
            ]),
        },
        props: {},
      };
    case 'button':
      return {
        component: {
          render: () =>
            h('div', { class: 'flex flex-wrap items-center gap-2' }, [
              h(Button, { variant: 'primary' }, () => 'Run now'),
              h(Button, { variant: 'default' }, () => 'Pause'),
              h(Button, { variant: 'ghost' }, () => 'Cancel'),
              h(Button, { variant: 'destructive' }, () => 'Delete'),
              h(Button, { variant: 'default', size: 'sm', disabled: true }, () => 'Disabled'),
            ]),
        },
        props: {},
      };
    case 'card':
      return {
        component: {
          render: () =>
            h(Card, { interactive: true, class: 'max-w-md' }, () => [
              h(CardHeader, null, () => [
                h(CardTitle, null, () => 'Nightly backup'),
                h(CardDescription, null, () => 'Runs every day at 02:00 UTC.'),
              ]),
              h(CardContent, null, () => 'Last run succeeded in 4.2s.'),
              h(CardFooter, null, () => [h(Button, { size: 'sm' }, () => 'Open')]),
            ]),
        },
        props: {},
      };
    case 'field':
      return {
        component: {
          render: () =>
            h(Field, { name: 'task', class: 'max-w-sm' }, () => [
              h(FieldLabel, null, () => 'Task name'),
              h(FieldControl, { defaultValue: 'nightly-backup' }),
              h(FieldDescription, null, () => 'Used as the run title.'),
              h(FieldError, null, () => 'Enter a task name.'),
            ]),
        },
        props: {},
      };
    case 'input':
      return { component: Input, props: { placeholder: 'Filter by task…', defaultValue: 'nightly-backup', class: 'max-w-sm' } };
    case 'segmented-control':
      return {
        component: {
          render: () =>
            h(SegmentedControl, { defaultValue: 'all', 'aria-label': 'Status filter' }, () =>
              ['all', 'running', 'failed'].map((value) => h(SegmentedControlItem, { key: value, value }, () => value)),
            ),
        },
        props: {},
      };
    case 'select':
      return {
        component: {
          render: () =>
            h(Select, { defaultValue: 'beta', class: 'max-w-xs' }, () => [
              h(SelectTrigger, { 'aria-label': 'Task' }, () => [h(SelectValue, { placeholder: 'Pick task' })]),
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
      return {
        component: {
          render: () =>
            h('div', { class: 'flex max-w-sm flex-col gap-3' }, [
              h(Separator),
              h('div', { class: 'flex items-center' }, [h(Separator), h(SeparatorLabel, null, () => 'or'), h(Separator)]),
              h(Separator),
            ]),
        },
        props: {},
      };
    case 'sidebar':
      return {
        component: {
          render: () =>
            h(SidebarProvider, { class: 'h-72 overflow-hidden rounded-xl border border-border bg-background' }, () => [
              h(Sidebar, null, () => [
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
            h(Tooltip, { defaultOpen: true }, () => [
              h(TooltipTrigger, null, () => 'Hover me'),
              h(TooltipContent, null, () => 'Pause the queue'),
            ]),
        },
        props: {},
      };
  }
}

export function vnodeSnapshot(x: VNode | string): VNode | string {
  return x;
}
