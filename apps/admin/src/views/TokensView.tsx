import { useContext, useState } from 'react';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { Field, FieldDescription, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { DatePicker } from '../../../../packages/registry/items/date-picker/react/date-picker.js';
import { Input } from '../../../../packages/registry/items/input/react/input.js';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import type { CreateTriggerTokenInput, TriggerTokenRow } from '../adapter.js';
import { formatStamp } from '../format.js';
import { Alert } from '../components/alert.js';
import { ListScreen, NavContext, PagedTable } from '../components/screen.js';
import { CreateDialog, DialogActions } from '../components/dialog.js';
import { IssuedSecret } from '../components/issued-secret.js';

export interface IssuedTriggerToken {
  plaintext: string;
  taskName: string;
  label: string;
}

export interface TokensViewProps {
  tokens: TriggerTokenRow[];
  loading: boolean;
  error: string;
  note: string;
  busy: boolean;
  onRevoke: (id: string) => void;
}

type TokenTableRow = TriggerTokenRow & Record<string, unknown>;

/** Access → Tokens (task:5862): trigger tokens through the `/tokens` alias, admin-only. */
export function TokensView(props: TokensViewProps) {
  const { tokens, loading, error, note, busy } = props;
  const nav = useContext(NavContext);
  const [armedId, setArmedId] = useState<string | null>(null);

  const columns: DataTableColumn<TokenTableRow>[] = [
    {
      id: 'taskName',
      header: 'Task',
      cell: (row) => <span>{row.taskName}</span>,
    },
    { id: 'label', header: 'Label' },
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
      id: 'state',
      header: 'State',
      cell: (row) =>
        row.revokedAt ? <Badge variant="secondary">revoked</Badge> : <Badge variant="success">active</Badge>,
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
            aria-label={`Revoke token ${row.label}`}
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
      id="tokens"
      title="Tokens"
      actions={
        <Button type="button" variant="primary" size="md" onClick={() => nav.go('tokens/new')}>
          New token
        </Button>
      }
      note={note ? <Alert data-testid="tokens-note">{note}</Alert> : null}
    >
      <PagedTable
        columns={columns}
        rows={tokens.map((t) => ({ ...t }) as TokenTableRow)}
        loading={loading}
        error={error}
        emptyLabel="No tokens."
        getRowId={(row) => row.id}
      />
    </ListScreen>
  );
}

export interface TokenNewViewProps {
  issued: IssuedTriggerToken | null;
  note: string;
  busy: boolean;
  onCreate: (input: CreateTriggerTokenInput) => void;
  onCloseIssued: () => void;
}

/** /tokens/new — create form of a trigger token. */
export function TokenNewView(props: TokenNewViewProps) {
  const { issued, note, busy } = props;
  const nav = useContext(NavContext);
  const [taskName, setTaskName] = useState('');
  const [label, setLabel] = useState('');
  const [expiresOn, setExpiresOn] = useState<string | null>(null);
  const [formError, setFormError] = useState('');

  function submitCreate() {
    if (taskName.trim().length === 0) {
      setFormError('taskName must be a non-empty string');
      return;
    }
    if (label.trim().length === 0) {
      setFormError('label must be a non-empty string');
      return;
    }
    setFormError('');
    const input: CreateTriggerTokenInput = { taskName: taskName.trim(), label: label.trim() };
    if (expiresOn) input.expiresAt = `${expiresOn}T23:59:59.000Z`;
    props.onCreate(input);
    setTaskName('');
    setLabel('');
    setExpiresOn(null);
  }

  const close = () => nav.go('tokens');

  if (issued) {
    return (
      <CreateDialog id="tokens-new" title="Token issued" onClose={close}>
        {note ? <Alert data-testid="tokens-note">{note}</Alert> : null}
        <IssuedSecret
          title={`Save this token now: task ${issued.taskName} · ${issued.label}.`}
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
      id="tokens-new"
      title="Create trigger token"
      description="A trigger token runs one task through POST /tasks/{name}/run."
      note={note ? <Alert data-testid="tokens-note">{note}</Alert> : null}
      onClose={close}
    >
      <form
        id="tokens-create"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) submitCreate();
        }}
      >
        <Field name="token-task">
          <FieldLabel htmlFor="token-task">Task name</FieldLabel>
          <Input
            id="token-task"
            autoComplete="off"
            placeholder="nightly-backup"
            value={taskName}
            onValueChange={(value: string) => setTaskName(value)}
          />
        </Field>
        <Field name="token-label">
          <FieldLabel htmlFor="token-label">Label</FieldLabel>
          <Input
            id="token-label"
            autoComplete="off"
            placeholder="ci-runner"
            value={label}
            onValueChange={(value: string) => setLabel(value)}
          />
        </Field>
        <Field name="token-expires">
          <FieldLabel>Expires on (optional)</FieldLabel>
          <DatePicker
            value={expiresOn}
            onValueChange={(value: unknown) => setExpiresOn(typeof value === 'string' ? value : null)}
          />
          <FieldDescription>Empty = no expiry. The token expires at the end of that day (UTC).</FieldDescription>
        </Field>
        {formError ? <Alert data-testid="tokens-create-error">{formError}</Alert> : null}
        <DialogActions>
          <Button type="button" variant="default" size="md" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={busy}>
            Issue token
          </Button>
        </DialogActions>
      </form>
    </CreateDialog>
  );
}
