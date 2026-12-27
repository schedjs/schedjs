import { useEffect, useState, useContext } from 'react';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { Field, FieldDescription, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { Input } from '../../../../packages/registry/items/input/react/input.js';
import { SegmentedControl, SegmentedControlItem } from '../../../../packages/registry/items/segmented-control/react/segmented-control.js';
import { formatStamp } from '../format.js';
import type {
  DeliveryRow,
  DeliveryStatusWire,
  WebhookAction,
  WebhookInput,
  WebhookPatch,
  WebhookProvider,
  WebhookRow,
} from '../adapter.js';
import { Alert } from '../components/alert.js';
import { DetailScreen, EntityLink, Facts, ListScreen, NavContext, PagedTable } from '../components/screen.js';
import { CreateDialog, DialogActions } from '../components/dialog.js';
import { DEFAULT_PAGE_SIZE } from '../page-size.js';

const PROVIDERS: WebhookProvider[] = ['generic', 'github', 'stripe', 'telegram'];

const DELIVERY_STATUSES: DeliveryStatusWire[] = ['scheduled', 'dispatched', 'filtered', 'rejected', 'skipped', 'failed'];

const deliveryColumns: DataTableColumn<DeliveryRow & Record<string, unknown>>[] = [
  {
    id: 'deliveryId',
    header: 'Delivery',
    cell: (d) => <span className="text-sm text-foreground">{d.deliveryId}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    cell: (d) => (
      <Badge
        variant={
          d.status === 'failed' || d.status === 'rejected'
            ? 'destructive'
            : d.status === 'dispatched'
              ? 'success'
              : d.status === 'scheduled'
                ? 'info'
                : 'secondary'
        }
      >
        {d.status}
      </Badge>
    ),
  },
  {
    id: 'reason',
    header: 'Reason',
    cell: (d) => (
      <span className="flex flex-wrap items-center gap-1.5">
        {d.reasonCode ? <span className="text-sm text-muted-foreground">{d.reasonCode}</span> : null}
        {d.reason ? <span className="text-sm text-muted-foreground">{d.reason}</span> : null}
      </span>
    ),
  },
  {
    id: 'runs',
    header: 'Runs',
    cell: (d) => (
      <span className="text-sm text-muted-foreground" title={(d.runIds ?? []).join(', ') || 'no runs'}>
        {(d.runIds ?? []).length}
        {d.runIdsTruncated ? '+' : ''}
      </span>
    ),
  },
  {
    id: 'receivedAt',
    header: 'Received',
    cell: (d) => (
      <span className="text-sm text-muted-foreground">
        {formatStamp(d.receivedAt)}
        {typeof d.payloadSize === 'number' ? ` · ${d.payloadSize} B` : ''}
      </span>
    ),
  },
];

function isProvider(value: string | null): value is WebhookProvider {
  return value === 'generic' || value === 'github' || value === 'stripe' || value === 'telegram';
}

function isDeliveryStatus(value: string): value is DeliveryStatusWire {
  return (DELIVERY_STATUSES as string[]).includes(value);
}

function webhookState(w: WebhookRow) {
  return (
    <>
      {w.paused ? <Badge variant="secondary">paused</Badge> : null}
      {w.disabled ? <Badge variant="destructive">disabled{w.disabledBy ? ` (${w.disabledBy})` : ''}</Badge> : null}
      {w.fileManaged ? <span className="text-sm text-muted-foreground">file-managed</span> : null}
      {!w.paused && !w.disabled ? <Badge variant="success">active</Badge> : null}
    </>
  );
}

export interface WebhookDeliveryFilter {
  webhookId?: string;
  status?: DeliveryStatusWire;
  page: number;
  pageSize?: number;
}

export interface WebhooksViewProps {
  webhooks: WebhookRow[];
  loading: boolean;
  error: string;
  note: string;
  canMutate: boolean;
  onRefresh: () => void;
}

type WebhookTableRow = WebhookRow & Record<string, unknown>;

/** Access → Webhooks (task:5861): list = DataTable; CRUD/journal on /webhooks/:id. */
export function WebhooksView(props: WebhooksViewProps) {
  const { webhooks, loading, error, note, canMutate } = props;
  const nav = useContext(NavContext);

  const columns: DataTableColumn<WebhookTableRow>[] = [
    {
      id: 'taskName',
      header: 'Task',
      cell: (row) => <EntityLink route="webhooks" id={row.id}>{row.taskName}</EntityLink>,
    },
    { id: 'provider', header: 'Provider', cell: (row) => <span className="text-sm text-muted-foreground">{row.provider}</span> },
    {
      id: 'state',
      header: 'State',
      cell: (row) => <span className="flex flex-wrap items-center gap-1.5">{webhookState(row)}</span>,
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
    {
      id: 'dedupKey',
      header: 'Dedup',
      cell: (row) => (row.dedupKey ? <span className="text-sm text-muted-foreground">{row.dedupKey}</span> : null),
    },
    {
      id: 'priority',
      header: 'Priority',
      cell: (row) => <span className="text-sm text-muted-foreground">priority {row.priority ?? 0}</span>,
    },
    {
      id: 'createdAt',
      header: 'Created',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.createdAt)}</span>,
    },
  ];

  return (
    <ListScreen
      id="webhooks"
      title="Webhooks"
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
            onClick={() => nav.go('webhooks/new')}
          >
            New webhook
          </Button>
        </>
      }
      note={note ? <Alert data-testid="webhooks-note">{note}</Alert> : null}
    >
      <PagedTable
        columns={columns}
        rows={webhooks.map((w) => ({ ...w }) as WebhookTableRow)}
        loading={loading}
        error={error}
        emptyLabel="No webhooks."
        getRowId={(row) => row.id}
      />
    </ListScreen>
  );
}

export interface WebhookNewViewProps {
  note: string;
  busy: boolean;
  canMutate: boolean;
  onCreate: (input: WebhookInput) => void;
}

/** /webhooks/new — create form of an incoming webhook. */
export function WebhookNewView(props: WebhookNewViewProps) {
  const { note, busy, canMutate } = props;
  const nav = useContext(NavContext);
  const [taskName, setTaskName] = useState('');
  const [provider, setProvider] = useState<WebhookProvider>('generic');
  const [secret, setSecret] = useState('');
  const [priority, setPriority] = useState('');
  const [dedupKey, setDedupKey] = useState('');
  const [formError, setFormError] = useState('');
  const [pendingCreate, setPendingCreate] = useState(false);

  useEffect(() => {
    if (!pendingCreate || busy) return;
    setPendingCreate(false);
    if (note === '' && !formError) {
      // only a successful create clears the write-only secret
      setTaskName('');
      setSecret('');
      setPriority('');
      setDedupKey('');
      nav.go('webhooks');
    }
  }, [busy, pendingCreate, note, formError, nav]);

  function submitCreate() {
    if (taskName.trim().length === 0) {
      setFormError('taskName must be a non-empty string');
      return;
    }
    if (secret.length === 0) {
      setFormError('secret must be a non-empty string');
      return;
    }
    let priorityValue: number | undefined;
    if (priority.trim().length > 0) {
      const parsed = Number(priority.trim());
      if (!Number.isInteger(parsed) || parsed < 0) {
        setFormError('priority must be a non-negative integer');
        return;
      }
      priorityValue = parsed;
    }
    setFormError('');
    const input: WebhookInput = { taskName: taskName.trim(), provider, secret };
    if (priorityValue !== undefined) input.priority = priorityValue;
    if (dedupKey.trim().length > 0) input.dedupKey = dedupKey.trim();
    setPendingCreate(true);
    props.onCreate(input);
  }

  return (
    <CreateDialog
      id="webhooks-new"
      title="Create webhook"
      description="An incoming endpoint that starts a task run when a provider calls it."
      note={note ? <Alert data-testid="webhooks-note">{note}</Alert> : null}
      onClose={() => nav.go('webhooks')}
    >
      <form
        id="webhooks-create"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && canMutate) submitCreate();
        }}
      >
        <Field name="webhook-task">
          <FieldLabel htmlFor="webhook-task">Task name</FieldLabel>
          <Input
            id="webhook-task"
            autoComplete="off"
            placeholder="nightly-backup"
            value={taskName}
            onValueChange={(value: string) => setTaskName(value)}
          />
        </Field>
        <Field name="webhook-provider">
          <FieldLabel>Provider</FieldLabel>
          <SegmentedControl
            name="webhook-provider"
            value={provider}
            onValueChange={(value: string | null) => {
              if (isProvider(value)) setProvider(value);
            }}
          >
            {PROVIDERS.map((p) => (
              <SegmentedControlItem key={p} value={p}>
                {p}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </Field>
        <Field name="webhook-secret">
          <FieldLabel htmlFor="webhook-secret">Secret (write-only)</FieldLabel>
          <Input
            id="webhook-secret"
            type="password"
            autoComplete="off"
            placeholder="shared secret"
            value={secret}
            onValueChange={(value: string) => setSecret(value)}
          />
          <FieldDescription>Used to verify the provider signature. It is never shown again.</FieldDescription>
        </Field>
        <Field name="webhook-priority">
          <FieldLabel htmlFor="webhook-priority">Priority</FieldLabel>
          <Input
            id="webhook-priority"
            autoComplete="off"
            placeholder="0"
            value={priority}
            onValueChange={(value: string) => setPriority(value)}
          />
        </Field>
        <Field name="webhook-dedup">
          <FieldLabel htmlFor="webhook-dedup">Dedup key (optional)</FieldLabel>
          <Input
            id="webhook-dedup"
            autoComplete="off"
            placeholder="empty = none"
            value={dedupKey}
            onValueChange={(value: string) => setDedupKey(value)}
          />
          <FieldDescription>Optional. Duplicate deliveries with the same key are ignored.</FieldDescription>
        </Field>
        {formError ? <Alert data-testid="webhooks-create-error">{formError}</Alert> : null}
        <DialogActions>
          <Button type="button" variant="default" size="md" onClick={() => nav.go('webhooks')}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={busy || !canMutate}>
            Create webhook
          </Button>
        </DialogActions>
      </form>
    </CreateDialog>
  );
}

export interface WebhookDetailViewProps {
  webhookId: string;
  webhooks: WebhookRow[];
  loading: boolean;
  note: string;
  busy: boolean;
  canMutate: boolean;
  deliveries: DeliveryRow[];
  deliveriesLoading: boolean;
  deliveriesError: string;
  deliveryFilter: WebhookDeliveryFilter;
  deliveriesHasMore: boolean;
  onDeliveryFilter: (next: WebhookDeliveryFilter) => void;
  onRefreshDeliveries: () => void;
  onUpdate: (id: string, patch: WebhookPatch) => void;
  onDelete: (id: string) => void;
  onAction: (id: string, action: WebhookAction) => void;
  onRotate: (id: string, secret: string) => void;
}

/** /webhooks/:id — actions, edit, secret rotation and the delivery journal of one webhook. */
export function WebhookDetailView(props: WebhookDetailViewProps) {
  const {
    webhookId,
    webhooks,
    note,
    busy,
    canMutate,
    deliveries,
    deliveriesLoading,
    deliveriesError,
    deliveryFilter,
    deliveriesHasMore,
  } = props;
  const nav = useContext(NavContext);
  const webhook = webhooks.find((w) => w.id === webhookId) ?? null;

  const [armedDelete, setArmedDelete] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [pendingEdit, setPendingEdit] = useState(false);
  const [rotateSecret, setRotateSecret] = useState('');
  const [rotateError, setRotateError] = useState('');
  const [editTask, setEditTask] = useState(webhook?.taskName ?? '');
  const [editPriority, setEditPriority] = useState(String(webhook?.priority ?? 0));
  const [editDedup, setEditDedup] = useState(webhook?.dedupKey ?? '');
  const [editSecret, setEditSecret] = useState('');
  const [editError, setEditError] = useState('');

  // Reload the form fields when the entity changes (or arrives from the API).
  useEffect(() => {
    if (!webhook) return;
    setEditTask(webhook.taskName);
    setEditPriority(String(webhook.priority ?? 0));
    setEditDedup(webhook.dedupKey ?? '');
    setEditSecret('');
    setArmedDelete(false);
    setPendingDelete(false);
    setRotateSecret('');
    setRotateError('');
    setEditError('');
  }, [webhook?.id, webhook?.taskName, webhook?.priority, webhook?.dedupKey]);

  // delete navigates back only after the server accepted it
  useEffect(() => {
    if (!pendingDelete || busy) return;
    setPendingDelete(false);
    if (note === '') nav.go('webhooks');
  }, [pendingDelete, busy, note, nav]);

  // the typed secret is dropped only after the server accepted the patch
  useEffect(() => {
    if (!pendingEdit || busy) return;
    setPendingEdit(false);
    if (note === '') setEditSecret('');
  }, [pendingEdit, busy, note]);

  if (!webhook) {
    return (
      <DetailScreen id="webhooks-detail" backTarget="webhooks" backLabel="Webhooks" title={webhookId}>
        <Alert>{props.loading ? 'Loading…' : 'Webhook not found.'}</Alert>
      </DetailScreen>
    );
  }

  const locked = busy || !canMutate || webhook.fileManaged === true;
  const deliveryPageSize = deliveryFilter.pageSize ?? DEFAULT_PAGE_SIZE;

  function submitEdit() {
    if (!webhook) return;
    const nextTask = editTask.trim();
    if (nextTask.length === 0) {
      setEditError('taskName must be a non-empty string');
      return;
    }
    const parsedPriority = Number(editPriority.trim() === '' ? '0' : editPriority.trim());
    if (!Number.isInteger(parsedPriority) || parsedPriority < 0) {
      setEditError('priority must be a non-negative integer');
      return;
    }
    const patch: WebhookPatch = {};
    if (nextTask !== webhook.taskName) patch.taskName = nextTask;
    if (parsedPriority !== (webhook.priority ?? 0)) patch.priority = parsedPriority;
    const nextDedup = editDedup.trim();
    if (nextDedup !== (webhook.dedupKey ?? '')) patch.dedupKey = nextDedup.length > 0 ? nextDedup : null;
    if (editSecret.length > 0) patch.secret = editSecret;
    if (Object.keys(patch).length === 0) return;
    setEditError('');
    setPendingEdit(true);
    props.onUpdate(webhook.id, patch);
  }

  function submitRotate(e: { preventDefault: () => void }) {
    e.preventDefault();
    if (!webhook || locked) return;
    if (rotateSecret.length === 0) {
      setRotateError('secret must be a non-empty string');
      return;
    }
    setRotateError('');
    props.onRotate(webhook.id, rotateSecret);
    setRotateSecret('');
  }

  function changeStatus(value: string) {
    const next: WebhookDeliveryFilter = { page: 1, webhookId: webhookId, pageSize: deliveryPageSize };
    if (isDeliveryStatus(value)) next.status = value;
    props.onDeliveryFilter(next);
  }

  return (
    <DetailScreen
      id="webhooks-detail"
      backTarget="webhooks"
      backLabel="Webhooks"
      title={webhook.taskName}
      badges={
        <>
          <span className="text-sm text-muted-foreground">{webhook.provider}</span>
          {webhookState(webhook)}
          {webhook.hasSecret ? <span className="text-sm text-muted-foreground">secret set</span> : null}
        </>
      }
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={locked}
            onClick={() => props.onAction(webhook.id, webhook.paused ? 'resume' : 'pause')}
          >
            {webhook.paused ? 'Resume' : 'Pause'}
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={locked}
            onClick={() => props.onAction(webhook.id, webhook.disabled ? 'enable' : 'disable')}
          >
            {webhook.disabled ? 'Enable' : 'Disable'}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={locked}
            onClick={() => {
              if (armedDelete) {
                setPendingDelete(true);
                props.onDelete(webhook.id);
              } else {
                setArmedDelete(true);
              }
            }}
          >
            {armedDelete ? 'Confirm delete' : 'Delete'}
          </Button>
        </span>
      }
      note={note ? <Alert data-testid="webhooks-note">{note}</Alert> : null}
    >
      <Facts
        items={[
          { label: 'Id', value: webhook.id },
          { label: 'Provider', value: webhook.provider },
          { label: 'Dedup key', value: webhook.dedupKey ?? '—' },
          { label: 'Priority', value: String(webhook.priority ?? 0) },
          { label: 'Created', value: formatStamp(webhook.createdAt) },
          { label: 'Updated', value: formatStamp(webhook.updatedAt) },
          {
            label: 'Previous secret',
            value: webhook.previousSecretExpiresAt
              ? `previous secret until ${formatStamp(webhook.previousSecretExpiresAt)}`
              : '—',
          },
        ]}
      />

      {webhook.fileManaged ? (
        <Alert>file-managed webhook — declared in tasks.json, edit the file instead</Alert>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-muted-foreground">Edit</span>
            <form
              data-testid="webhook-edit"
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!locked) submitEdit();
              }}
            >
              <Field name="edit-task">
                <FieldLabel htmlFor="webhook-edit-task">Task name</FieldLabel>
                <Input
                  id="webhook-edit-task"
                  autoComplete="off"
                  value={editTask}
                  onValueChange={(value: string) => setEditTask(value)}
                />
              </Field>
              <Field name="edit-priority" className="w-24">
                <FieldLabel htmlFor="webhook-edit-priority">Priority</FieldLabel>
                <Input
                  id="webhook-edit-priority"
                  autoComplete="off"
                  value={editPriority}
                  onValueChange={(value: string) => setEditPriority(value)}
                />
              </Field>
              <Field name="edit-dedup">
                <FieldLabel htmlFor="webhook-edit-dedup">Dedup key</FieldLabel>
                <Input
                  id="webhook-edit-dedup"
                  autoComplete="off"
                  placeholder="empty = none"
                  value={editDedup}
                  onValueChange={(value: string) => setEditDedup(value)}
                />
              </Field>
              <Field name="edit-secret">
                <FieldLabel htmlFor="webhook-edit-secret">New secret (optional)</FieldLabel>
                <Input
                  id="webhook-edit-secret"
                  type="password"
                  autoComplete="off"
                  placeholder="empty = keep current"
                  value={editSecret}
                  onValueChange={(value: string) => setEditSecret(value)}
                />
              </Field>
              <Button type="submit" variant="primary" size="md" disabled={locked}>
                Save
              </Button>
            </form>
            {editError ? <Alert data-testid="webhook-edit-error">{editError}</Alert> : null}
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-muted-foreground">Rotate secret</span>
            <form
              data-testid="webhook-rotate"
              className="flex flex-wrap items-end gap-2"
              onSubmit={submitRotate}
            >
              <Field name="rotate-secret">
                <FieldLabel htmlFor="webhook-rotate-secret">New secret (write-only)</FieldLabel>
                <Input
                  id="webhook-rotate-secret"
                  type="password"
                  autoComplete="off"
                  placeholder="new shared secret"
                  value={rotateSecret}
                  onValueChange={(value: string) => setRotateSecret(value)}
                />
              </Field>
              <Button type="submit" variant="primary" size="md" disabled={locked}>
                Confirm rotate
              </Button>
            </form>
            {rotateError ? <Alert data-testid="webhook-rotate-error">{rotateError}</Alert> : null}
          </div>
        </>
      )}

      <section data-testid="webhook-deliveries" aria-labelledby="webhook-deliveries-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="webhook-deliveries-heading" className="text-sm font-medium text-foreground">
            Delivery journal
          </h2>
          <Badge variant="secondary" count={deliveries.length} />
          <span className="flex-1" />
          <SegmentedControl
            aria-label="Delivery status filter"
            value={deliveryFilter.status ?? 'all'}
            onValueChange={(value: string | null) => changeStatus(value ?? 'all')}
          >
            {(['all', ...DELIVERY_STATUSES] as const).map((status) => (
              <SegmentedControlItem key={status} value={status}>
                {status}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          <Button type="button" variant="default" size="md" disabled={deliveriesLoading} onClick={props.onRefreshDeliveries}>
            Refresh
          </Button>
        </div>

        <DataTable
          columns={deliveryColumns}
          rows={deliveries as (DeliveryRow & Record<string, unknown>)[]}
          totalRows={(deliveryFilter.page - 1) * deliveryPageSize + deliveries.length + (deliveriesHasMore ? 1 : 0)}
          page={deliveryFilter.page}
          pageSize={deliveryPageSize}
          loading={deliveriesLoading}
          {...(deliveriesError ? { error: deliveriesError } : {})}
          emptyLabel="No deliveries."
          getRowId={(d) => d.id}
          showToolbar={false}
          onPageChange={(page) => {
            const next: WebhookDeliveryFilter = { page, webhookId: webhookId, pageSize: deliveryPageSize };
            if (deliveryFilter.status) next.status = deliveryFilter.status;
            props.onDeliveryFilter(next);
          }}
          onPageSizeChange={(nextSize: number) => {
            const next: WebhookDeliveryFilter = { page: 1, webhookId: webhookId, pageSize: nextSize };
            if (deliveryFilter.status) next.status = deliveryFilter.status;
            props.onDeliveryFilter(next);
          }}
        />
      </section>
    </DetailScreen>
  );
}
