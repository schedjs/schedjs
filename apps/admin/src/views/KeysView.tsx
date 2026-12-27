import { useState, useContext } from 'react';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { Field, FieldDescription, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { DatePicker } from '../../../../packages/registry/items/date-picker/react/date-picker.js';
import { Input, InputClear, InputGroup } from '../../../../packages/registry/items/input/react/input.js';
import { SegmentedControl, SegmentedControlItem } from '../../../../packages/registry/items/segmented-control/react/segmented-control.js';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { formatStamp } from '../format.js';
import type { ApiKeyFilter, ApiKeyRow, ApiKeyScope, IssueApiKeyInput } from '../adapter.js';
import { Alert } from '../components/alert.js';
import { ListScreen, NavContext, PagedTable } from '../components/screen.js';
import { CreateDialog, DialogActions } from '../components/dialog.js';
import { useDebounced } from '../components/use-debounced.js';
import { IssuedSecret } from '../components/issued-secret.js';

const SCOPES: ApiKeyScope[] = ['trigger', 'viewer', 'operator', 'admin'];

function isScope(value: string | null): value is ApiKeyScope {
  return value === 'trigger' || value === 'viewer' || value === 'operator' || value === 'admin';
}

/** Masked key for the list: scheme + stored 8-char prefix + stars (the rest is never stored). */
function maskedKey(row: ApiKeyRow): string {
  return `sched_${row.prefix ?? '—'}*****`;
}

export interface IssuedKey {
  plaintext: string;
  label: string;
  scope: ApiKeyScope;
}

export interface KeysViewProps {
  keys: ApiKeyRow[];
  loading: boolean;
  error: string;
  note: string;
  busy: boolean;
  filter: ApiKeyFilter;
  onFilter: (filter: ApiKeyFilter) => void;
  onRevoke: (id: string) => void;
}

type KeyTableRow = ApiKeyRow & Record<string, unknown>;

function keyState(k: ApiKeyRow): { label: string; variant: 'secondary' | 'success' | 'destructive' | 'outline' } {
  if (k.revokedAt) return { label: 'revoked', variant: 'secondary' };
  if (k.expiresAt && new Date(k.expiresAt).getTime() <= Date.now()) return { label: 'expired', variant: 'destructive' };
  return { label: 'active', variant: 'success' };
}

/** Admin-only Keys screen (task:5854, decision:119): role keys + trigger keys (scope=trigger). */
export function KeysView(props: KeysViewProps) {
  const { keys, loading, error, note, busy, filter } = props;
  const nav = useContext(NavContext);
  const [filterScope, setFilterScope] = useState<string>(filter.scope ?? 'all');
  const [filterTask, setFilterTask] = useState(filter.taskName ?? '');
  const [filterSubject, setFilterSubject] = useState(filter.subjectUserId ?? '');
  const [armedId, setArmedId] = useState<string | null>(null);

  function applyFilter(scopeOverride?: string) {
    const scope = scopeOverride ?? filterScope;
    const next: ApiKeyFilter = {};
    if (scope !== 'all') next.scope = scope as ApiKeyScope;
    if (filterTask.trim()) next.taskName = filterTask.trim();
    if (filterSubject.trim()) next.subjectUserId = filterSubject.trim();
    props.onFilter(next);
  }

  // filters apply automatically while typing — no Apply button
  useDebounced(`${filterTask}|${filterSubject}`, 250, () => applyFilter());

  const columns: DataTableColumn<KeyTableRow>[] = [
    {
      id: 'label',
      header: 'Label',
      cell: (row) => <span>{row.label}</span>,
    },
    {
      id: 'key',
      header: 'Key',
      cell: (row) => (
        <span className="text-sm text-muted-foreground" title="Only the first 8 chars of the secret are ever stored">
          {maskedKey(row)}
        </span>
      ),
    },
    { id: 'scope', header: 'Scope', cell: (row) => <span className="text-sm text-muted-foreground">{row.scope}</span> },
    {
      id: 'taskName',
      header: 'Task',
      cell: (row) => (row.taskName ? <span className="text-sm text-muted-foreground">{row.taskName}</span> : null),
    },
    {
      id: 'state',
      header: 'State',
      cell: (row) => {
        const state = keyState(row);
        return <Badge variant={state.variant}>{state.label}</Badge>;
      },
    },
    {
      id: 'createdAt',
      header: 'Created',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.createdAt)}</span>,
    },
    {
      id: 'expiresAt',
      header: 'Expires',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.expiresAt)}</span>,
    },
    {
      id: 'actions',
      header: '',
      cell: (row) =>
        row.revokedAt ? null : (
          <span className="flex justify-end">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={busy}
            aria-label={`Revoke key ${row.label}`}
            onClick={() => {
              if (armedId === row.id) {
                setArmedId(null);
                props.onRevoke(row.id);
              } else {
                setArmedId(row.id);
              }
            }}
          >
            {armedId === row.id ? 'Confirm revoke' : 'Revoke'}
          </Button>
          </span>
        ),
    },
  ];

  return (
    <ListScreen
      id="keys"
      title="Keys"
      actions={
        <Button type="button" variant="primary" size="md" onClick={() => nav.go('access/keys/new')}>
          New key
        </Button>
      }
      toolbar={
        <>
          <form
            id="keys-filter"
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
            }}
          >
            <Field name="filter-scope">
              <FieldLabel>Scope filter</FieldLabel>
              <SegmentedControl
                name="keys-filter-scope"
                value={filterScope}
                onValueChange={(value: string | null) => {
                  const next = value ?? 'all';
                  setFilterScope(next);
                  applyFilter(next);
                }}
              >
                {['all', ...SCOPES].map((s) => (
                  <SegmentedControlItem key={s} value={s}>
                    {s}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </Field>
            <Field name="filter-task" className="min-w-40 flex-1">
              <FieldLabel htmlFor="keys-filter-task">Task name</FieldLabel>
              <InputGroup>
                <Input
                  id="keys-filter-task"
                  autoComplete="off"
                  placeholder="any"
                  value={filterTask}
                  onValueChange={(value: string) => setFilterTask(value)}
                />
                <InputClear aria-label="Clear task name" />
              </InputGroup>
            </Field>
            <Field name="filter-subject" className="min-w-40 flex-1">
              <FieldLabel htmlFor="keys-filter-subject">Subject user id</FieldLabel>
              <InputGroup>
                <Input
                  id="keys-filter-subject"
                  autoComplete="off"
                  placeholder="any"
                  value={filterSubject}
                  onValueChange={(value: string) => setFilterSubject(value)}
                />
                <InputClear aria-label="Clear subject user id" />
              </InputGroup>
            </Field>
          </form>
        </>
      }
      note={note ? <Alert data-testid="keys-note">{note}</Alert> : null}
    >
      <PagedTable
        columns={columns}
        rows={keys.map((k) => ({ ...k }) as KeyTableRow)}
        loading={loading}
        error={error}
        emptyLabel="No keys."
        getRowId={(row) => row.id}
      />
    </ListScreen>
  );
}

export interface KeyNewViewProps {
  issued: IssuedKey | null;
  note: string;
  busy: boolean;
  onIssue: (input: IssueApiKeyInput) => void;
  onCloseIssued: () => void;
}

/** /access/keys/new — issue form of an API key. */
export function KeyNewView(props: KeyNewViewProps) {
  const { issued, note, busy } = props;
  const nav = useContext(NavContext);
  const [label, setLabel] = useState('');
  const [scope, setScope] = useState<ApiKeyScope>('viewer');
  const [taskName, setTaskName] = useState('');
  const [expiresOn, setExpiresOn] = useState<string | null>(null);
  const [formError, setFormError] = useState('');

  function submitCreate() {
    if (label.trim().length === 0) {
      setFormError('label must be a non-empty string');
      return;
    }
    if (scope === 'trigger' && taskName.trim().length === 0) {
      setFormError('taskName is required for scope=trigger');
      return;
    }
    setFormError('');
    const input: IssueApiKeyInput = { label: label.trim(), scope };
    if (scope === 'trigger') input.taskName = taskName.trim();
    if (expiresOn) input.expiresAt = `${expiresOn}T23:59:59.000Z`;
    props.onIssue(input);
    setLabel('');
    setTaskName('');
    setExpiresOn(null);
  }

  const close = () => nav.go('access/keys');

  if (issued) {
    return (
      <CreateDialog id="keys-new" title="API key issued" onClose={close}>
        {note ? <Alert data-testid="keys-note">{note}</Alert> : null}
        <IssuedSecret
          title={`Save this key now: scope ${issued.scope} · ${issued.label}.`}
          plaintext={issued.plaintext}
          onClose={() => {
            props.onCloseIssued();
            close();
          }}
        />
      </CreateDialog>
    );
  }

  return (
    <CreateDialog
      id="keys-new"
      title="Create API key"
      description="Role keys grant viewer, operator or admin access; trigger keys can run one task."
      note={note ? <Alert data-testid="keys-note">{note}</Alert> : null}
      onClose={close}
    >
      <form
        id="keys-create"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) submitCreate();
        }}
      >
        <Field name="key-label">
          <FieldLabel htmlFor="key-label">Label</FieldLabel>
          <Input
            id="key-label"
            autoComplete="off"
            placeholder="ci-runner"
            value={label}
            onValueChange={(value: string) => setLabel(value)}
          />
          <FieldDescription>Pick a descriptive name so you can tell keys apart later.</FieldDescription>
        </Field>
        <Field name="key-scope">
          <FieldLabel>Scope</FieldLabel>
          <SegmentedControl
            name="key-scope"
            value={scope}
            onValueChange={(value: string | null) => {
              if (isScope(value)) setScope(value);
            }}
          >
            {SCOPES.map((s) => (
              <SegmentedControlItem key={s} value={s}>
                {s}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          <FieldDescription>Role key: access level. trigger: runs one task through the admin api.</FieldDescription>
        </Field>
        {scope === 'trigger' ? (
          <Field name="key-task">
            <FieldLabel htmlFor="key-task">Task name</FieldLabel>
            <Input
              id="key-task"
              autoComplete="off"
              placeholder="nightly-backup"
              value={taskName}
              onValueChange={(value: string) => setTaskName(value)}
            />
          </Field>
        ) : null}
        <Field name="key-expires">
          <FieldLabel>Expires on (optional)</FieldLabel>
          <DatePicker
            value={expiresOn}
            onValueChange={(value: unknown) => setExpiresOn(typeof value === 'string' ? value : null)}
          />
          <FieldDescription>Empty = the default TTL (90 days). The key expires at the end of that day (UTC).</FieldDescription>
        </Field>
        {formError ? <Alert data-testid="keys-create-error">{formError}</Alert> : null}
        <DialogActions>
          <Button type="button" variant="default" size="md" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={busy}>
            Issue key
          </Button>
        </DialogActions>
      </form>
    </CreateDialog>
  );
}
