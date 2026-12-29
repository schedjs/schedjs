import { useContext, useEffect, useState } from 'react';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { Field, FieldDescription, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { Input } from '../../../../packages/registry/items/input/react/input.js';
import { SegmentedControl, SegmentedControlItem } from '../../../../packages/registry/items/segmented-control/react/segmented-control.js';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { formatStamp } from '../format.js';
import type {
  OutboundAction,
  OutboundDeliveryDetail,
  OutboundDeliverySummary,
  OutboundEventRow,
  OutboundEventType,
  OutboundStats,
  OutboundSubscriptionInput,
  OutboundSubscriptionPatch,
  OutboundSubscriptionRow,
} from '../adapter.js';
import { Alert } from '../components/alert.js';
import { useDebounced } from '../components/use-debounced.js';
import { AppLink, DetailScreen, EntityLink, Facts, ListScreen, NavContext, PagedTable } from '../components/screen.js';
import { CreateDialog, DialogActions } from '../components/dialog.js';
import { IssuedSecret } from '../components/issued-secret.js';

const DELIVERY_STATUSES = ['pending', 'inflight', 'delivered', 'dead', 'cancelled', 'discarded'];

/** Webhooks section tabs: Incoming (existing surface) | Outgoing (outbound webhooks). */
export function WebhookTabs({ active }: { active: 'incoming' | 'outgoing' }) {
  return (
    <nav data-testid="webhook-tabs" aria-label="Webhooks sections" className="mb-4 flex flex-wrap items-center gap-3">
      <AppLink target="webhooks">
        <span className={active === 'incoming' ? 'underline' : ''}>Incoming</span>
      </AppLink>
      <AppLink target="outbound/subscriptions">
        <span className={active === 'outgoing' ? 'underline' : ''}>Outgoing</span>
      </AppLink>
    </nav>
  );
}

/** Outgoing sub-navigation: Subscriptions | Deliveries | Events. */
export function OutboundSubTabs({ active }: { active: 'subscriptions' | 'deliveries' | 'events' }) {
  return (
    <nav data-testid="outbound-tabs" aria-label="Outbound sections" className="mb-4 flex flex-wrap items-center gap-3">
      <AppLink target="outbound/subscriptions">
        <span className={active === 'subscriptions' ? 'underline' : ''}>Subscriptions</span>
      </AppLink>
      <AppLink target="outbound/deliveries">
        <span className={active === 'deliveries' ? 'underline' : ''}>Deliveries</span>
      </AppLink>
      <AppLink target="outbound/events">
        <span className={active === 'events' ? 'underline' : ''}>Events</span>
      </AppLink>
    </nav>
  );
}

function parseCsv(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseHeaders(value: string): { ok: true; headers: Record<string, string> } | { ok: false } {
  const headers: Record<string, string> = {};
  // Newline always separates; a comma separates only when it starts a new
  // `Name:` pair — a comma inside a header value (e.g. Accept) stays intact.
  for (const raw of value.split(/\r?\n|,(?=\s*[!#$%&'*+.^_`|~0-9A-Za-z-]+\s*:)/)) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) return { ok: false };
    const name = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (name.length === 0) return { ok: false };
    headers[name] = val;
  }
  return { ok: true, headers };
}

/** Order-insensitive equality for event-type lists (the API treats types as a set). */
function sameTypes(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sorted = [...a].sort();
  const other = [...b].sort();
  return sorted.every((value, i) => value === other[i]);
}

function subState(s: OutboundSubscriptionRow) {
  return (
    <>
      {s.paused ? <Badge variant="secondary">paused</Badge> : null}
      {s.disabled ? <Badge variant="destructive">disabled{s.disabledBy ? ` (${s.disabledBy})` : ''}</Badge> : null}
      {s.fileManaged ? <span className="text-sm text-muted-foreground">file-managed</span> : null}
      {!s.paused && !s.disabled ? <Badge variant="success">active</Badge> : null}
    </>
  );
}

export interface OutboundSubscriptionsViewProps {
  subscriptions: OutboundSubscriptionRow[];
  stats: OutboundStats | null;
  loading: boolean;
  error: string;
  note: string;
  canMutate: boolean;
  onRefresh: () => void;
}

type SubTableRow = OutboundSubscriptionRow & Record<string, unknown>;

export function OutboundSubscriptionsView(props: OutboundSubscriptionsViewProps) {
  const { subscriptions, stats, loading, error, note, canMutate } = props;
  const nav = useContext(NavContext);
  const deadCounts = Object.entries(stats?.deadBySubscription ?? {});

  const columns: DataTableColumn<SubTableRow>[] = [
    {
      id: 'url',
      header: 'URL / subscription',
      cell: (row) => <EntityLink route="outbound/subscriptions" id={row.id}>{row.url}</EntityLink>,
    },
    {
      id: 'types',
      header: 'Types',
      cell: (row) => <span className="text-sm text-muted-foreground">{row.types.join(', ')}</span>,
    },
    {
      id: 'state',
      header: 'State',
      cell: (row) => <span className="flex flex-wrap items-center gap-1.5">{subState(row)}</span>,
    },
    {
      id: 'dead',
      header: 'Dead',
      cell: (row) => (
        <span className="text-sm text-muted-foreground" data-testid={`outbound-dead-${row.id}`}>
          {stats?.deadBySubscription[row.id] ?? 0}
        </span>
      ),
    },
    {
      id: 'lastDeliveredAt',
      header: 'Last delivered',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.lastDeliveredAt)}</span>,
    },
    {
      id: 'secret',
      header: 'Secret',
      cell: (row) => (
        <span className="flex flex-wrap items-center gap-1.5">
          {row.hasSecret ? <span className="text-sm text-muted-foreground">secret set</span> : null}
          {row.previousSecretExpiresAt ? (
            <span className="text-sm text-muted-foreground">
              previous secret until {formatStamp(row.previousSecretExpiresAt)}
            </span>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <ListScreen
      id="outbound-subscriptions"
      title="Outbound webhooks"
      actions={
        <>
          <Button type="button" variant="default" size="md" disabled={loading} onClick={props.onRefresh}>
            Refresh
          </Button>
          <Button
            type="button"
            variant="primary"
            size="md"
            disabled={!canMutate}
            onClick={() => nav.go('outbound/subscriptions/new')}
          >
            New subscription
          </Button>
        </>
      }
      note={note ? <Alert data-testid="outbound-note">{note}</Alert> : null}
    >
      {deadCounts.length > 0 ? (
        <div data-testid="outbound-dead-counts" className="text-sm text-muted-foreground">
          Dead by subscription:{' '}
          {deadCounts
            .map(([id, count]) => {
              const known = subscriptions.find((s) => s.id === id);
              const label = known ? known.url : `${id} (deleted)`;
              return `${label}: ${count}`;
            })
            .join(' · ')}
        </div>
      ) : null}
      <PagedTable
        columns={columns}
        rows={subscriptions.map((s) => ({ ...s }) as SubTableRow)}
        loading={loading}
        error={error}
        emptyLabel="No outbound subscriptions."
        getRowId={(row) => row.id}
      />
    </ListScreen>
  );
}

export interface OutboundSubscriptionNewViewProps {
  eventTypes: OutboundEventType[];
  note: string;
  busy: boolean;
  canMutate: boolean;
  onCreate: (input: OutboundSubscriptionInput) => void;
}

/** /outbound/subscriptions/new — create form of an outgoing webhook. */
export function OutboundSubscriptionNewView(props: OutboundSubscriptionNewViewProps) {
  const { eventTypes, note, busy, canMutate } = props;
  const nav = useContext(NavContext);
  const cancel = () => nav.go('outbound/subscriptions');
  const [url, setUrl] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [taskNames, setTaskNames] = useState('');
  const [externalIds, setExternalIds] = useState('');
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState('');
  const [headers, setHeaders] = useState('');
  const [formError, setFormError] = useState('');

  function toggleType(type: string) {
    setTypes((prev) => (prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]));
  }

  function submitCreate() {
    if (url.trim().length === 0) {
      setFormError('url must be a non-empty string');
      return;
    }
    if (types.length === 0) {
      setFormError('select at least one event type');
      return;
    }
    let timeoutValue: number | null | undefined;
    if (timeoutMs.trim().length > 0) {
      const parsed = Number(timeoutMs.trim());
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setFormError('timeoutMs must be a positive integer');
        return;
      }
      timeoutValue = parsed;
    }
    const parsedHeaders = parseHeaders(headers);
    if (!parsedHeaders.ok) {
      setFormError('headers must be "Name: value" pairs');
      return;
    }
    setFormError('');
    const input: OutboundSubscriptionInput = {
      url: url.trim(),
      types,
      allowPrivate,
    };
    const taskList = parseCsv(taskNames);
    if (taskList.length > 0) input.taskNames = taskList;
    const extList = parseCsv(externalIds);
    if (extList.length > 0) input.externalIds = extList;
    if (timeoutValue !== undefined) input.timeoutMs = timeoutValue;
    if (Object.keys(parsedHeaders.headers).length > 0) input.headers = parsedHeaders.headers;
    props.onCreate(input);
  }

  return (
    <CreateDialog
      id="outbound-subscription-new"
      title="Create outbound subscription"
      description="sched signs and POSTs every matching event to your HTTPS endpoint."
      note={note ? <Alert data-testid="outbound-note">{note}</Alert> : null}
      onClose={cancel}
    >
      <form
        id="outbound-subscription-create"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && canMutate) submitCreate();
        }}
      >
        <Field name="outbound-url">
          <FieldLabel htmlFor="outbound-url">Endpoint URL</FieldLabel>
          <Input
            id="outbound-url"
            autoComplete="off"
            placeholder="https://alerts.example/hook"
            value={url}
            onValueChange={(value: string) => setUrl(value)}
          />
        </Field>
        <Field name="outbound-types">
          <FieldLabel>Event types</FieldLabel>
          <div className="flex flex-wrap gap-3">
            {eventTypes.map((t) => (
              <label key={t.type} className="inline-flex items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  id={`outbound-type-${t.type}`}
                  checked={types.includes(t.type)}
                  onChange={() => toggleType(t.type)}
                />
                {t.type}
              </label>
            ))}
          </div>
          {eventTypes.length === 0 ? <FieldDescription>Loading event types…</FieldDescription> : null}
        </Field>
        <Field name="outbound-task-names">
          <FieldLabel htmlFor="outbound-task-names">Task names (optional)</FieldLabel>
          <Input
            id="outbound-task-names"
            autoComplete="off"
            placeholder="task-*, other-*"
            value={taskNames}
            onValueChange={(value: string) => setTaskNames(value)}
          />
          <FieldDescription>Comma-separated globs; empty = all tasks.</FieldDescription>
        </Field>
        <Field name="outbound-external-ids">
          <FieldLabel htmlFor="outbound-external-ids">External ids (optional)</FieldLabel>
          <Input
            id="outbound-external-ids"
            autoComplete="off"
            placeholder="ext-1, ext-2"
            value={externalIds}
            onValueChange={(value: string) => setExternalIds(value)}
          />
        </Field>
        <Field name="outbound-allow-private">
          <label className="inline-flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              id="outbound-allow-private"
              checked={allowPrivate}
              onChange={(e) => setAllowPrivate(e.currentTarget.checked)}
            />
            Allow private-network destinations
          </label>
        </Field>
        <Field name="outbound-timeout">
          <FieldLabel htmlFor="outbound-timeout">Timeout, ms (optional)</FieldLabel>
          <Input
            id="outbound-timeout"
            autoComplete="off"
            placeholder="5000"
            value={timeoutMs}
            onValueChange={(value: string) => setTimeoutMs(value)}
          />
        </Field>
        <Field name="outbound-headers">
          <FieldLabel htmlFor="outbound-headers">Extra headers (optional)</FieldLabel>
          <Input
            id="outbound-headers"
            autoComplete="off"
            placeholder="X-Custom: value, X-Other: value"
            value={headers}
            onValueChange={(value: string) => setHeaders(value)}
          />
          <FieldDescription>Write-only: names are shown on the subscription, values are never returned.</FieldDescription>
        </Field>
        {formError ? <Alert data-testid="outbound-create-error">{formError}</Alert> : null}
        <DialogActions>
          <Button type="button" variant="default" size="md" onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={busy || !canMutate}>
            Create subscription
          </Button>
        </DialogActions>
      </form>
    </CreateDialog>
  );
}

export interface OutboundSubscriptionDetailViewProps {
  subscriptionId: string;
  subscriptions: OutboundSubscriptionRow[];
  eventTypes: OutboundEventType[];
  loading: boolean;
  note: string;
  busy: boolean;
  canMutate: boolean;
  onUpdate: (id: string, patch: OutboundSubscriptionPatch) => void;
  onDelete: (id: string) => void;
  onAction: (id: string, action: OutboundAction) => void;
  onRotate: (id: string) => void;
}

/** /outbound/subscriptions/:id — edit, lifecycle actions, rotate and delete. */
export function OutboundSubscriptionDetailView(props: OutboundSubscriptionDetailViewProps) {
  const { subscriptionId, subscriptions, eventTypes, note, busy, canMutate } = props;
  const sub = subscriptions.find((s) => s.id === subscriptionId) ?? null;

  const [editUrl, setEditUrl] = useState('');
  const [editTypes, setEditTypes] = useState<string[]>([]);
  const [editTaskNames, setEditTaskNames] = useState('');
  const [editExternalIds, setEditExternalIds] = useState('');
  const [editAllowPrivate, setEditAllowPrivate] = useState(false);
  const [editTimeout, setEditTimeout] = useState('');
  const [editHeaders, setEditHeaders] = useState('');
  const [editError, setEditError] = useState('');
  const [armedDelete, setArmedDelete] = useState(false);

  useEffect(() => {
    if (!sub) return;
    setEditUrl(sub.url);
    setEditTypes([...sub.types]);
    setEditTaskNames((sub.taskNames ?? []).join(', '));
    setEditExternalIds((sub.externalIds ?? []).join(', '));
    setEditAllowPrivate(sub.allowPrivate);
    setEditTimeout(sub.timeoutMs === null ? '' : String(sub.timeoutMs));
    setEditHeaders('');
    setEditError('');
    setArmedDelete(false);
  }, [sub?.id, sub?.url, [...(sub?.types ?? [])].sort().join(','), sub?.taskNames?.join(','), sub?.externalIds?.join(','), sub?.allowPrivate, sub?.timeoutMs]);

  if (!sub) {
    return (
      <DetailScreen id="outbound-subscription-detail" backTarget="outbound/subscriptions" backLabel="Outbound webhooks" title={subscriptionId}>
        <Alert>{props.loading ? 'Loading…' : 'Subscription not found.'}</Alert>
      </DetailScreen>
    );
  }

  const locked = busy || !canMutate || sub.fileManaged === true;

  function toggleEditType(type: string) {
    setEditTypes((prev) => (prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]));
  }

  function submitEdit() {
    if (!sub) return;
    if (editUrl.trim().length === 0) {
      setEditError('url must be a non-empty string');
      return;
    }
    if (editTypes.length === 0) {
      setEditError('select at least one event type');
      return;
    }
    let timeoutValue: number | null | undefined;
    if (editTimeout.trim().length === 0) {
      if (sub.timeoutMs !== null) timeoutValue = null;
    } else {
      const parsed = Number(editTimeout.trim());
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setEditError('timeoutMs must be a positive integer');
        return;
      }
      if (parsed !== sub.timeoutMs) timeoutValue = parsed;
    }
    const parsedHeaders = parseHeaders(editHeaders);
    if (!parsedHeaders.ok) {
      setEditError('headers must be "Name: value" pairs');
      return;
    }
    const patch: OutboundSubscriptionPatch = {};
    if (editUrl.trim() !== sub.url) patch.url = editUrl.trim();
    if (!sameTypes(editTypes, sub.types)) patch.types = editTypes;
    const nextTasks = parseCsv(editTaskNames);
    const curTasks = sub.taskNames ?? [];
    if (nextTasks.join(',') !== curTasks.join(',')) patch.taskNames = nextTasks.length > 0 ? nextTasks : null;
    const nextExt = parseCsv(editExternalIds);
    const curExt = sub.externalIds ?? [];
    if (nextExt.join(',') !== curExt.join(',')) patch.externalIds = nextExt.length > 0 ? nextExt : null;
    if (editAllowPrivate !== sub.allowPrivate) patch.allowPrivate = editAllowPrivate;
    if (timeoutValue !== undefined) patch.timeoutMs = timeoutValue;
    if (Object.keys(parsedHeaders.headers).length > 0) patch.headers = parsedHeaders.headers;
    if (Object.keys(patch).length === 0) return;
    setEditError('');
    props.onUpdate(sub.id, patch);
  }

  return (
    <DetailScreen
      id="outbound-subscription-detail"
      backTarget="outbound/subscriptions"
      backLabel="Outbound webhooks"
      title={sub.url}
      badges={subState(sub)}
      actions={
        sub.fileManaged ? null : (
          <span className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={locked}
              onClick={() => props.onAction(sub.id, sub.paused ? 'resume' : 'pause')}
            >
              {sub.paused ? 'Resume' : 'Pause'}
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={locked}
              onClick={() => props.onAction(sub.id, sub.disabled ? 'enable' : 'disable')}
            >
              {sub.disabled ? 'Enable' : 'Disable'}
            </Button>
            <Button type="button" variant="default" size="sm" disabled={locked} onClick={() => props.onRotate(sub.id)}>
              Rotate secret
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={locked}
              onClick={() => {
                if (armedDelete) props.onDelete(sub.id);
                else setArmedDelete(true);
              }}
            >
              {armedDelete ? 'Confirm delete' : 'Delete'}
            </Button>
          </span>
        )
      }
      note={note ? <Alert data-testid="outbound-note">{note}</Alert> : null}
    >
      <Facts
        items={[
          { label: 'Id', value: sub.id },
          { label: 'Types', value: sub.types.join(', ') },
          { label: 'Task names', value: sub.taskNames && sub.taskNames.length > 0 ? sub.taskNames.join(', ') : 'all' },
          { label: 'External ids', value: sub.externalIds && sub.externalIds.length > 0 ? sub.externalIds.join(', ') : 'all' },
          { label: 'Headers (names)', value: sub.headers.length > 0 ? sub.headers.join(', ') : '—' },
          { label: 'Allow private', value: sub.allowPrivate ? 'yes' : 'no' },
          { label: 'Timeout', value: sub.timeoutMs === null ? 'default' : `${sub.timeoutMs} ms` },
          { label: 'Created', value: formatStamp(sub.createdAt) },
          { label: 'Updated', value: formatStamp(sub.updatedAt) },
          { label: 'Last delivered', value: formatStamp(sub.lastDeliveredAt) },
          {
            label: 'Previous secret',
            value: sub.previousSecretExpiresAt ? `previous secret until ${formatStamp(sub.previousSecretExpiresAt)}` : '—',
          },
        ]}
      />

      {sub.fileManaged ? (
        <Alert>file-managed subscription — declared in tasks.json, edit the file instead</Alert>
      ) : (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium text-muted-foreground">Edit</span>
          <form
            data-testid="outbound-edit"
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!locked) submitEdit();
            }}
          >
            <Field name="outbound-edit-url">
              <FieldLabel htmlFor="outbound-edit-url">Endpoint URL</FieldLabel>
              <Input id="outbound-edit-url" autoComplete="off" value={editUrl} onValueChange={(value: string) => setEditUrl(value)} />
            </Field>
            <Field name="outbound-edit-timeout" className="w-32">
              <FieldLabel htmlFor="outbound-edit-timeout">Timeout ms</FieldLabel>
              <Input id="outbound-edit-timeout" autoComplete="off" value={editTimeout} onValueChange={(value: string) => setEditTimeout(value)} />
            </Field>
            <Field name="outbound-edit-task-names">
              <FieldLabel htmlFor="outbound-edit-task-names">Task names</FieldLabel>
              <Input
                id="outbound-edit-task-names"
                autoComplete="off"
                value={editTaskNames}
                onValueChange={(value: string) => setEditTaskNames(value)}
              />
            </Field>
            <Field name="outbound-edit-external-ids">
              <FieldLabel htmlFor="outbound-edit-external-ids">External ids</FieldLabel>
              <Input
                id="outbound-edit-external-ids"
                autoComplete="off"
                value={editExternalIds}
                onValueChange={(value: string) => setEditExternalIds(value)}
              />
            </Field>
            <Field name="outbound-edit-headers">
              <FieldLabel htmlFor="outbound-edit-headers">Replace headers</FieldLabel>
              <Input
                id="outbound-edit-headers"
                autoComplete="off"
                placeholder="empty = keep; Name: value"
                value={editHeaders}
                onValueChange={(value: string) => setEditHeaders(value)}
              />
            </Field>
            <label className="inline-flex items-center gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                id="outbound-edit-allow-private"
                checked={editAllowPrivate}
                onChange={(e) => setEditAllowPrivate(e.currentTarget.checked)}
              />
              Allow private
            </label>
            <div className="flex flex-wrap gap-2">
              {eventTypes.map((t) => (
                <label key={t.type} className="inline-flex items-center gap-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    id={`outbound-edit-type-${t.type}`}
                    checked={editTypes.includes(t.type)}
                    onChange={() => toggleEditType(t.type)}
                  />
                  {t.type}
                </label>
              ))}
            </div>
            <Button type="submit" variant="primary" size="md" disabled={locked}>
              Save
            </Button>
          </form>
          {editError ? <Alert data-testid="outbound-edit-error">{editError}</Alert> : null}
        </div>
      )}
    </DetailScreen>
  );
}

export interface OutboundDeliveriesViewProps {
  deliveries: OutboundDeliverySummary[];
  subscriptions: OutboundSubscriptionRow[];
  loading: boolean;
  error: string;
  note: string;
  filter: { subscriptionId?: string; status?: string; eventType?: string };
  onFilter: (next: { subscriptionId?: string; status?: string; eventType?: string }) => void;
  onRefresh: () => void;
}

type DeliveryTableRow = OutboundDeliverySummary & Record<string, unknown>;

/** Outgoing → Deliveries list with subscription/status/type filters. */
export function OutboundDeliveriesView(props: OutboundDeliveriesViewProps) {
  const { deliveries, subscriptions, loading, error, note, filter } = props;
  const [eventTypeDraft, setEventTypeDraft] = useState(filter.eventType ?? '');

  function setFilter(next: { subscriptionId?: string; status?: string; eventType?: string }) {
    const out: { subscriptionId?: string; status?: string; eventType?: string } = {};
    if (next.subscriptionId) out.subscriptionId = next.subscriptionId;
    if (next.status) out.status = next.status;
    if (next.eventType && next.eventType.trim().length > 0) out.eventType = next.eventType.trim();
    props.onFilter(out);
  }

  // event type applies automatically after typing stops — no refetch per keystroke
  useDebounced(eventTypeDraft, 250, () => setFilter({ ...filter, eventType: eventTypeDraft }));

  const columns: DataTableColumn<DeliveryTableRow>[] = [
    {
      id: 'id',
      header: 'Delivery',
      cell: (row) => <EntityLink route="outbound/deliveries" id={row.id}>{row.id}</EntityLink>,
    },
    {
      id: 'subscription',
      header: 'Subscription',
      cell: (row) => {
        const sub = subscriptions.find((s) => s.id === row.subscriptionId);
        return <span className="text-sm text-muted-foreground">{sub ? sub.url : row.subscriptionId}</span>;
      },
    },
    {
      id: 'status',
      header: 'Status',
      cell: (row) => (
        <Badge variant={row.status === 'dead' ? 'destructive' : row.status === 'delivered' ? 'success' : 'secondary'}>
          {row.status}
        </Badge>
      ),
    },
    {
      id: 'attempts',
      header: 'Attempts',
      cell: (row) => <span className="text-sm text-muted-foreground">{row.attempts}</span>,
    },
    {
      id: 'last',
      header: 'Last',
      cell: (row) => (
        <span className="text-sm text-muted-foreground">
          {row.lastStatusCode !== null && row.lastStatusCode !== undefined ? `${row.lastStatusCode}` : '—'}
          {row.lastError ? ` · ${row.lastError}` : ''}
        </span>
      ),
    },
    {
      id: 'nextAttemptAt',
      header: 'Next attempt',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.nextAttemptAt)}</span>,
    },
    {
      id: 'createdAt',
      header: 'Created',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.createdAt)}</span>,
    },
  ];

  return (
    <ListScreen
      id="outbound-deliveries"
      title="Outbound deliveries"
      actions={
        <Button type="button" variant="default" size="md" disabled={loading} onClick={props.onRefresh}>
          Refresh
        </Button>
      }
      note={note ? <Alert data-testid="outbound-note">{note}</Alert> : null}
    >
      <div data-testid="outbound-delivery-filters" className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          aria-label="Subscription filter"
          value={filter.subscriptionId ?? 'all'}
          onValueChange={(value: string | null) => {
            const next: { subscriptionId?: string; status?: string; eventType?: string } = {};
            if (value && value !== 'all') next.subscriptionId = value;
            if (filter.status) next.status = filter.status;
            if (eventTypeDraft.trim()) next.eventType = eventTypeDraft;
            props.onFilter(next);
          }}
        >
          <SegmentedControlItem value="all">all subs</SegmentedControlItem>
          {subscriptions.map((s) => (
            <SegmentedControlItem key={s.id} value={s.id}>
              <span className="max-w-[18rem] truncate" title={s.url}>
                {s.url}
              </span>
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <SegmentedControl
          aria-label="Delivery status filter"
          value={filter.status ?? 'all'}
          onValueChange={(value: string | null) => {
            const next: { subscriptionId?: string; status?: string; eventType?: string } = {};
            if (filter.subscriptionId) next.subscriptionId = filter.subscriptionId;
            if (value && value !== 'all') next.status = value;
            if (eventTypeDraft.trim()) next.eventType = eventTypeDraft;
            props.onFilter(next);
          }}
        >
          {(['all', ...DELIVERY_STATUSES] as const).map((status) => (
            <SegmentedControlItem key={status} value={status}>
              {status}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <Field name="outbound-filter-event-type">
          <FieldLabel htmlFor="outbound-filter-event-type">Event type</FieldLabel>
          <Input
            id="outbound-filter-event-type"
            autoComplete="off"
            placeholder="run.failed"
            value={eventTypeDraft}
            onValueChange={(value: string) => setEventTypeDraft(value)}
          />
        </Field>
      </div>
      <div data-testid="outbound-deliveries-table">
        <PagedTable
          columns={columns}
          rows={deliveries.map((d) => ({ ...d }) as DeliveryTableRow)}
          loading={loading}
          error={error}
          emptyLabel="No outbound deliveries."
          getRowId={(row) => row.id}
        />
      </div>
    </ListScreen>
  );
}

export interface OutboundDeliveryDetailViewProps {
  deliveryId: string;
  delivery: OutboundDeliveryDetail | null;
  loading: boolean;
  error: string;
  note: string;
  busy: boolean;
  canMutate: boolean;
  onResubmit: (id: string) => void;
  onDiscard: (id: string) => void;
  onRefresh: () => void;
}

/** /outbound/deliveries/:id — payload + attemptLog as text, Resubmit/Discard. */
export function OutboundDeliveryDetailView(props: OutboundDeliveryDetailViewProps) {
  const { deliveryId, delivery, loading, error, note, busy, canMutate } = props;

  if (!delivery) {
    return (
      <DetailScreen id="outbound-delivery-detail" backTarget="outbound/deliveries" backLabel="Outbound deliveries" title={deliveryId}>
        {error ? <Alert data-testid="outbound-detail-error">{error}</Alert> : <Alert>{loading ? 'Loading…' : 'Delivery not found.'}</Alert>}
      </DetailScreen>
    );
  }

  const locked = busy || !canMutate;
  const canResubmit = !locked && delivery.status === 'dead';

  return (
    <DetailScreen
      id="outbound-delivery-detail"
      backTarget="outbound/deliveries"
      backLabel="Outbound deliveries"
      title={deliveryId}
      badges={
        <Badge variant={delivery.status === 'dead' ? 'destructive' : delivery.status === 'delivered' ? 'success' : 'secondary'}>
          {delivery.status}
        </Badge>
      }
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="default" size="sm" disabled={loading} onClick={props.onRefresh}>
            Refresh
          </Button>
          {canResubmit ? (
            <>
              <Button type="button" variant="primary" size="sm" disabled={locked} onClick={() => props.onResubmit(delivery.id)}>
                Resubmit
              </Button>
              <Button type="button" variant="destructive" size="sm" disabled={locked} onClick={() => props.onDiscard(delivery.id)}>
                Discard
              </Button>
            </>
          ) : null}
        </span>
      }
      note={note ? <Alert data-testid="outbound-note">{note}</Alert> : null}
    >
      <Facts
        items={[
          { label: 'Status', value: delivery.status },
          { label: 'Subscription', value: delivery.subscriptionId },
          { label: 'Event', value: delivery.eventId },
          { label: 'Attempts', value: String(delivery.attempts) },
          { label: 'Next attempt', value: formatStamp(delivery.nextAttemptAt) },
          {
            label: 'Last response',
            value: `${delivery.lastStatusCode ?? '—'}${delivery.lastError ? ` · ${delivery.lastError}` : ''}`,
          },
          { label: 'Created', value: formatStamp(delivery.createdAt) },
          { label: 'Resubmitted', value: formatStamp(delivery.resubmittedAt) },
          { label: 'Finished', value: formatStamp(delivery.finishedAt) },
        ]}
      />

      <section className="flex flex-col gap-2" aria-label="Event payload">
        <h2 className="text-sm font-medium text-foreground">Event payload</h2>
        {delivery.event ? (
          <>
            <p className="text-sm text-muted-foreground">
              {delivery.event.type} · {formatStamp(delivery.event.occurredAt)} · {delivery.event.id}
            </p>
            <pre
              data-testid="outbound-delivery-payload"
              className="overflow-x-auto whitespace-pre-wrap break-words rounded-[12px] border border-border bg-muted p-3 text-sm text-foreground"
            >
              {JSON.stringify(delivery.event.payload, null, 2)}
            </pre>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Event payload was pruned.</p>
        )}
      </section>

      <section className="flex flex-col gap-2" aria-label="Attempt log">
        <h2 className="text-sm font-medium text-foreground">Attempt log</h2>
        <pre
          data-testid="outbound-delivery-attempts"
          className="overflow-x-auto whitespace-pre-wrap break-words rounded-[12px] border border-border bg-muted p-3 text-sm text-foreground"
        >
          {delivery.attemptLog.length === 0
            ? 'No attempts yet.'
            : delivery.attemptLog
                .map(
                  (a) =>
                    `#${a.n} ${formatStamp(a.at)} status=${a.statusCode ?? '—'} duration=${a.durationMs ?? '—'}ms error=${a.error ?? '—'}` +
                    (a.responseBody ? `\n  body: ${a.responseBody}` : ''),
                )
                .join('\n')}
        </pre>
      </section>
    </DetailScreen>
  );
}

export interface OutboundEventsViewProps {
  events: OutboundEventRow[];
  loading: boolean;
  error: string;
  note: string;
  filter: { type?: string; taskName?: string };
  onFilter: (next: { type?: string; taskName?: string }) => void;
  onRefresh: () => void;
}

type EventTableRow = OutboundEventRow & Record<string, unknown>;

/** Outgoing → Events journal: captured outbound events in keyset order. */
export function OutboundEventsView(props: OutboundEventsViewProps) {
  const { events, loading, error, note, filter } = props;

  const columns: DataTableColumn<EventTableRow>[] = [
    {
      id: 'id',
      header: 'Event',
      cell: (row) => <span className="text-sm text-foreground">{row.id}</span>,
    },
    {
      id: 'type',
      header: 'Type',
      cell: (row) => <span className="text-sm text-foreground">{row.type}</span>,
    },
    {
      id: 'task',
      header: 'Task / run',
      cell: (row) => (
        <span className="text-sm text-muted-foreground">
          {row.taskName ?? '—'}
          {row.runId ? ` · ${row.runId}` : ''}
        </span>
      ),
    },
    {
      id: 'fanout',
      header: 'Fanout',
      cell: (row) => (
        <span className="text-sm text-muted-foreground">
          {row.fanoutDone ? (row.fanoutAttempts >= 10 ? 'done (truncated)' : 'done') : 'pending'}
        </span>
      ),
    },
    {
      id: 'occurredAt',
      header: 'Occurred',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.occurredAt)}</span>,
    },
    {
      id: 'createdAt',
      header: 'Created',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.createdAt)}</span>,
    },
  ];

  return (
    <ListScreen
      id="outbound-events"
      title="Outbound events"
      actions={
        <Button type="button" variant="default" size="md" disabled={loading} onClick={props.onRefresh}>
          Refresh
        </Button>
      }
      note={note ? <Alert data-testid="outbound-note">{note}</Alert> : null}
    >
      <div className="flex flex-wrap items-end gap-2">
        <Field name="outbound-events-type">
          <FieldLabel htmlFor="outbound-events-type">Type</FieldLabel>
          <Input
            id="outbound-events-type"
            autoComplete="off"
            placeholder="run.failed"
            value={filter.type ?? ''}
            onValueChange={(value: string) => props.onFilter({ ...filter, type: value })}
          />
        </Field>
        <Field name="outbound-events-task">
          <FieldLabel htmlFor="outbound-events-task">Task name</FieldLabel>
          <Input
            id="outbound-events-task"
            autoComplete="off"
            placeholder="nightly-backup"
            value={filter.taskName ?? ''}
            onValueChange={(value: string) => props.onFilter({ ...filter, taskName: value })}
          />
        </Field>
      </div>
      <PagedTable
        columns={columns}
        rows={events.map((e) => ({ ...e }) as EventTableRow)}
        loading={loading}
        error={error}
        emptyLabel="No outbound events."
        getRowId={(row) => row.id}
      />
    </ListScreen>
  );
}

/** One-time modal for the outbound signing secret (create / rotate). */
export function OutboundSecretDialog({
  title,
  plaintext,
  onClose,
}: {
  title: string;
  plaintext: string;
  onClose: () => void;
}) {
  return (
    <CreateDialog id="outbound-secret" title="Outbound signing secret" onClose={onClose}>
      <IssuedSecret title={title} plaintext={plaintext} onClose={onClose} />
    </CreateDialog>
  );
}
