import { createElement, type ReactElement } from 'react';
import { CronField } from '../../packages/registry/items/cron-field/react/cron-field.js';
import { RunStatus } from '../../packages/registry/items/run-status/react/run-status.js';
import { QueueHealth } from '../../packages/registry/items/queue-health/react/queue-health.js';
import { RunsBlock } from '../../packages/registry/items/runs-block/react/runs-block.js';
import { ScheduleForm } from '../../packages/registry/items/schedule-form/react/schedule-form.js';
import { WebhookDeliveries } from '../../packages/registry/items/webhook-deliveries/react/webhook-deliveries.js';
import { OutboundSubscriptions } from '../../packages/registry/items/outbound-subscriptions/react/outbound-subscriptions.js';
import { OutboundDeliveries } from '../../packages/registry/items/outbound-deliveries/react/outbound-deliveries.js';
import { TokensList } from '../../packages/registry/items/tokens-list/react/tokens-list.js';
import { UpcomingRuns } from '../../packages/registry/items/upcoming-runs/react/upcoming-runs.js';
import { DataTable } from '../../packages/registry/items/data-table/react/data-table.js';
import { RunLog } from '../../packages/registry/items/run-log/react/run-log.js';
import { Badge } from '../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../packages/registry/items/button/react/button.js';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../../packages/registry/items/card/react/card.js';
import { Field, FieldControl, FieldDescription, FieldError, FieldLabel } from '../../packages/registry/items/field/react/field.js';
import { Input } from '../../packages/registry/items/input/react/input.js';
import { SegmentedControl, SegmentedControlItem } from '../../packages/registry/items/segmented-control/react/segmented-control.js';
import { Select, SelectContent, SelectItem, SelectItemText, SelectTrigger, SelectValue } from '../../packages/registry/items/select/react/select.js';
import { Separator, SeparatorLabel } from '../../packages/registry/items/separator/react/separator.js';
import {
  Sidebar,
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
} from '../../packages/registry/items/sidebar/react/sidebar.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../packages/registry/items/tooltip/react/tooltip.js';
import { DatePicker } from '../../packages/registry/items/date-picker/react/date-picker.js';
import { TimeInput } from '../../packages/registry/items/time-input/react/time-input.js';
import { Alert } from '../../packages/registry/items/alert/react/alert.js';
import { CreateDialog, DialogActions } from '../../packages/registry/items/create-dialog/react/create-dialog.js';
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

export function reactDemo(item: DemoItem): ReactElement {
  switch (item) {
    case 'alert':
      return createElement('div', { className: 'flex max-w-md flex-col gap-2' }, [
        createElement(Alert, { key: 'a' }, 'queue: request failed — daemon unreachable'),
        createElement(Alert, { key: 'b' }, 'keys: name is already taken'),
      ]);
    case 'create-dialog':
      return createElement(CreateDialog, { id: 'demo', title: 'New schedule', description: 'Pick a task and a cron rule.', onClose: () => {} }, [
        createElement('input', { key: 'f', 'aria-label': 'Name', className: 'h-9 w-full rounded-[10px] border border-input bg-background px-3 text-sm' }),
        createElement(DialogActions, { key: 'a' }, createElement('button', { key: 'c', type: 'button', className: 'h-9 rounded-[9px] border border-border px-3 text-sm' }, 'Cancel')),
      ]);
    case 'date-picker':
      return createElement(Field as never, { name: 'expires', className: 'max-w-sm' }, [
        createElement(FieldLabel, { key: 'l' }, 'Expires on'),
        createElement(DatePicker as never, { key: 'd' } as never),
        createElement(FieldDescription, { key: 'h' }, 'Empty = no expiry.'),
      ]);
    case 'time-input':
      return createElement(Field as never, { name: 'time', className: 'max-w-sm' }, [
        createElement(FieldLabel, { key: 'l' }, 'Run time'),
        createElement(TimeInput as never, { key: 't', defaultValue: '09:00', hourCycle: 24 } as never),
        createElement(FieldDescription, { key: 'h' }, '24-hour time.'),
      ]);
    case 'cron-field':
      return createElement(CronField as never, { defaultValue: '0 9 * * *', timezone: 'UTC' } as never);
    case 'queue-health':
      return createElement(QueueHealth as never, {
        queue: { active: 2, queued: 7, paused: false, concurrency: 4, progress: 55 },
      } as never);
    case 'runs-block':
      return createElement(RunsBlock as never, {
        rows: TABLE_ROWS.map((r) => ({ id: r.id, taskName: r.name, runner: 'http', status: r.status })),
        page: 1,
        hasMore: true,
      } as never);
    case 'schedule-form':
      return createElement(ScheduleForm as never, {
        defaultCron: '0 9 * * *',
        timezone: 'UTC',
        from: '2026-01-01T00:00:00.000Z',
      } as never);
    case 'webhook-deliveries':
      return createElement(WebhookDeliveries as never, {
        deliveries: [
          { id: 'd1', status: 'failed', attempts: 3, at: '2026-01-01T00:00:00.000Z' },
          { id: 'd2', status: 'delivered', attempts: 1, at: '2026-01-01T00:01:00.000Z' },
        ],
        page: 1,
        hasMore: true,
      } as never);
    case 'outbound-subscriptions':
      return createElement(OutboundSubscriptions as never, {
        subscriptions: OUTBOUND_SUBSCRIPTION_ROWS,
        stats: OUTBOUND_SUBSCRIPTION_STATS,
      } as never);
    case 'outbound-deliveries':
      return createElement(OutboundDeliveries as never, {
        deliveries: OUTBOUND_DELIVERY_ROWS,
        subscriptions: [
          { id: 'sub_alerts', url: 'https://alerts.example/hook' },
          { id: 'sub_slow', url: 'https://slow.example/hook' },
        ],
        detail: OUTBOUND_DELIVERY_DETAIL,
        hasMore: true,
      } as never);
    case 'tokens-list':
      return createElement(TokensList as never, {
        tokens: [
          { id: 't1', label: 'ci', taskName: 'nightly', createdAt: '2026-01-01T00:00:00.000Z', revokedAt: null },
          { id: 't2', label: 'old', taskName: 'nightly', createdAt: '2025-01-01T00:00:00.000Z', revokedAt: '2026-01-01T00:00:00.000Z' },
        ],
      } as never);
    case 'run-status':
      return createElement(RunStatus as never, { status: 'running', attempt: 2, progress: 0.6 } as never);
    case 'upcoming-runs':
      return createElement(UpcomingRuns as never, {
        cron: '0 9 * * *',
        timezone: 'UTC',
        count: 4,
        from: '2026-01-01T00:00:00.000Z',
      } as never);
    case 'data-table':
      return createElement(DataTable as never, {
        columns: TABLE_COLUMNS,
        rows: TABLE_ROWS,
        totalRows: 250,
        pageSize: 5,
      } as never);
    case 'run-log':
      return createElement(RunLog as never, { entries: logLines(200), height: 240 } as never);
    case 'badge':
      return createElement('div', { className: 'flex flex-wrap items-center gap-2' }, [
        createElement(Badge, { key: 'a', variant: 'success', dot: true }, 'succeeded'),
        createElement(Badge, { key: 'b', variant: 'destructive', dot: true }, 'failed'),
        createElement(Badge, { key: 'c', variant: 'secondary', count: 12, max: 99 }),
        createElement(Badge, { key: 'd', variant: 'outline' }, 'queued'),
        createElement(Badge, { key: 'e', variant: 'default', count: 128, max: 99 }),
      ]);
    case 'button':
      return createElement('div', { className: 'flex flex-wrap items-center gap-2' }, [
        createElement(Button, { key: 'a', variant: 'primary' }, 'Run now'),
        createElement(Button, { key: 'b', variant: 'default' }, 'Pause'),
        createElement(Button, { key: 'c', variant: 'ghost' }, 'Cancel'),
        createElement(Button, { key: 'd', variant: 'destructive' }, 'Delete'),
        createElement(Button, { key: 'e', variant: 'default', size: 'sm', disabled: true }, 'Disabled'),
      ]);
    case 'card':
      return createElement(Card as never, { interactive: true, className: 'max-w-md' }, [
        createElement(CardHeader, { key: 'h' }, [
          createElement(CardTitle, { key: 't' }, 'Nightly backup'),
          createElement(CardDescription, { key: 'd' }, 'Runs every day at 02:00 UTC.'),
        ]),
        createElement(CardContent, { key: 'c' }, 'Last run succeeded in 4.2s.'),
        createElement(CardFooter, { key: 'f' }, [createElement(Button, { key: 'b', size: 'sm' }, 'Open')]),
      ]);
    case 'field':
      return createElement(Field as never, { name: 'task', className: 'max-w-sm' }, [
        createElement(FieldLabel, { key: 'l' }, 'Task name'),
        createElement(FieldControl, { key: 'c', defaultValue: 'nightly-backup' }),
        createElement(FieldDescription, { key: 'd' }, 'Used as the run title.'),
        createElement(FieldError, { key: 'e' }, 'Enter a task name.'),
      ]);
    case 'input':
      return createElement(Input as never, { placeholder: 'Filter by task…', defaultValue: 'nightly-backup', className: 'max-w-sm' } as never);
    case 'segmented-control':
      return createElement(
        SegmentedControl as never,
        { defaultValue: 'all', 'aria-label': 'Status filter' } as never,
        ['all', 'running', 'failed'].map((value) =>
          createElement(SegmentedControlItem, { key: value, value }, value),
        ),
      );
    case 'select':
      return createElement(
        Select as never,
        { defaultValue: 'beta', className: 'max-w-xs' } as never,
        [
          createElement(SelectTrigger, { key: 't', 'aria-label': 'Task' }, createElement(SelectValue, { placeholder: 'Pick task' })),
          createElement(SelectContent, { key: 'c' }, [
            createElement(SelectItem, { key: 'a', value: 'alpha' }, createElement(SelectItemText, null, 'Alpha')),
            createElement(SelectItem, { key: 'b', value: 'beta' }, createElement(SelectItemText, null, 'Beta')),
            createElement(SelectItem, { key: 'g', value: 'gamma' }, createElement(SelectItemText, null, 'Gamma')),
          ]),
        ],
      );
    case 'separator':
      return createElement('div', { className: 'flex max-w-sm flex-col gap-3' }, [
        createElement(Separator, { key: 'a' }),
        createElement('div', { key: 'b', className: 'flex items-center' }, [
          createElement(Separator, { key: 's1' }),
          createElement(SeparatorLabel, { key: 'l' }, 'or'),
          createElement(Separator, { key: 's2' }),
        ]),
        createElement(Separator, { key: 'c' }),
      ]);
    case 'sidebar':
      return createElement(
        SidebarProvider as never,
        { className: 'h-72 overflow-hidden rounded-xl border border-border bg-background' } as never,
        [
          createElement(Sidebar, { key: 's' }, [
            createElement(SidebarHeader, { key: 'h' }, 'sched admin'),
            createElement(SidebarContent, { key: 'c' }, [
              createElement(SidebarGroup, { key: 'g' }, [
                createElement(SidebarGroupLabel, null, 'Overview'),
                createElement(SidebarGroupContent, null, [
                  createElement(SidebarMenu, null, [
                    createElement(SidebarMenuItem, { key: 'i1' }, [
                      createElement(SidebarMenuButton, { isActive: true }, [createElement(SidebarLabel, { key: 'l' }, 'Runs')]),
                    ]),
                    createElement(SidebarMenuItem, { key: 'i2' }, [
                      createElement(SidebarMenuButton, null, [createElement(SidebarLabel, { key: 'l' }, 'Schedules')]),
                      createElement(SidebarMenuBadge, null, '3'),
                    ]),
                  ]),
                ]),
              ]),
            ]),
          ]),
          createElement(SidebarInset, { key: 'm', className: 'p-4 text-sm text-muted-foreground' }, 'Runs table'),
        ],
      );
    case 'tooltip':
      return createElement(Tooltip as never, { defaultOpen: true } as never, [
        createElement(TooltipTrigger, { key: 't' }, 'Hover me'),
        createElement(TooltipContent, { key: 'c' }, 'Pause the queue'),
      ]);
  }
}
