import { useState } from 'react';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { Field, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { DatePicker } from '../../../../packages/registry/items/date-picker/react/date-picker.js';
import { Input, InputClear, InputGroup } from '../../../../packages/registry/items/input/react/input.js';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { formatStamp } from '../format.js';
import type { AuditFilter, AuditRow } from '../adapter.js';
import { Alert } from '../components/alert.js';
import { ListScreen, PagedTable } from '../components/screen.js';
import { useDebounced } from '../components/use-debounced.js';

export interface AuditViewProps {
  events: AuditRow[];
  loading: boolean;
  error: string;
  filter: AuditFilter;
  onFilter: (filter: AuditFilter) => void;
}

type AuditTableRow = AuditRow & Record<string, unknown>;

/** Detail arrives as a JSON string — indent it when it parses, otherwise show it as-is. */
function prettyDetail(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

const auditColumns: DataTableColumn<AuditTableRow>[] = [
  {
    id: 'at',
    header: 'Time',
    cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.at)}</span>,
  },
  {
    id: 'actor',
    header: 'Actor',
    cell: (row) => <span className="text-sm text-muted-foreground">{row.actor ?? 'anonymous'}</span>,
  },
  {
    id: 'action',
    header: 'Action',
    cell: (row) => <span>{row.action}</span>,
  },
  {
    id: 'target',
    header: 'Target',
    cell: (row) => (
      <span className="flex flex-wrap items-center gap-1.5">
        {row.taskName ? <span className="text-sm text-muted-foreground">task {row.taskName}</span> : null}
        {row.sourceId ? <span className="text-sm text-muted-foreground">source {row.sourceId}</span> : null}
      </span>
    ),
  },
];

/**
 * Admin-only Audit screen (task:5855, decision:119). Read-only: the admin API
 * exposes GET /audit only; pruning is the local CLI `sched audit prune`.
 */
export function AuditView(props: AuditViewProps) {
  const { events, loading, error, filter } = props;
  const [actor, setActor] = useState(filter.actor ?? '');
  const [action, setAction] = useState(filter.action ?? '');
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [limit, setLimit] = useState(filter.limit === undefined ? '' : String(filter.limit));
  const [formError, setFormError] = useState('');

  // filters apply automatically while typing — no Apply button
  useDebounced(`${actor}|${action}|${from}|${to}|${limit}`, 300, () => applyFilter());

  function applyFilter() {
    const next: AuditFilter = {};
    if (from && to && from > to) {
      setFormError('from must not be after to');
      return;
    }
    if (limit.trim()) {
      const parsed = Number(limit.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
        setFormError('limit must be an integer between 1 and 1000');
        return;
      }
      next.limit = parsed;
    }
    setFormError('');
    if (actor.trim()) next.actor = actor.trim();
    if (action.trim()) next.action = action.trim();
    if (from) next.from = `${from}T00:00:00.000Z`;
    if (to) next.to = `${to}T23:59:59.999Z`;
    props.onFilter(next);
  }

  function resetFilter() {
    setActor('');
    setAction('');
    setFrom(null);
    setTo(null);
    setLimit('');
    setFormError('');
  }

  return (
    <ListScreen
      id="audit"
      title="Audit"
      toolbar={
        <>
          <form
            id="audit-filter"
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
            }}
          >
            <Field name="audit-actor" className="min-w-36 flex-1">
              <FieldLabel htmlFor="audit-filter-actor">Actor</FieldLabel>
              <InputGroup>
                <Input
                  id="audit-filter-actor"
                  autoComplete="off"
                  placeholder="user:… / key:…"
                  value={actor}
                  onValueChange={(value: string) => setActor(value)}
                />
                <InputClear aria-label="Clear actor" />
              </InputGroup>
            </Field>
            <Field name="audit-action" className="min-w-36 flex-1">
              <FieldLabel htmlFor="audit-filter-action">Action</FieldLabel>
              <InputGroup>
                <Input
                  id="audit-filter-action"
                  autoComplete="off"
                  placeholder="key.issue"
                  value={action}
                  onValueChange={(value: string) => setAction(value)}
                />
                <InputClear aria-label="Clear action" />
              </InputGroup>
            </Field>
            <Field name="audit-from" className="min-w-40 flex-1">
              <FieldLabel>From (day)</FieldLabel>
              <DatePicker
                value={from}
                onValueChange={(value: unknown) => setFrom(typeof value === 'string' ? value : null)}
              />
            </Field>
            <Field name="audit-to" className="min-w-40 flex-1">
              <FieldLabel>To (day)</FieldLabel>
              <DatePicker
                value={to}
                onValueChange={(value: unknown) => setTo(typeof value === 'string' ? value : null)}
              />
            </Field>
            <Field name="audit-limit" className="w-28">
              <FieldLabel htmlFor="audit-filter-limit">Limit</FieldLabel>
              <InputGroup>
                <Input
                  id="audit-filter-limit"
                  autoComplete="off"
                  placeholder="100"
                  value={limit}
                  onValueChange={(value: string) => setLimit(value)}
                />
                <InputClear aria-label="Clear limit" />
              </InputGroup>
            </Field>
            <Button type="button" variant="default" size="md" onClick={resetFilter}>
              Reset
            </Button>
          </form>
          {formError ? <Alert data-testid="audit-filter-error">{formError}</Alert> : null}
        </>
      }
      note={error ? <Alert data-testid="audit-load-error">{error}</Alert> : null}
    >
      <PagedTable
        columns={auditColumns}
        rows={events.map((e) => ({ ...e }) as AuditTableRow)}
        loading={loading}
        emptyLabel="No audit events."
        getRowId={(row) => row.id}
        renderExpanded={(row) =>
          row.detail ? (
            <div className="rounded-[10px] bg-background px-3 py-2 shadow-[0_0_0_1px_var(--border)]">
              <code className="block font-mono text-sm break-all text-muted-foreground">
                {prettyDetail(row.detail)}
              </code>
            </div>
          ) : (
            <span className="px-1 text-sm text-muted-foreground">no detail</span>
          )
        }
      />
    </ListScreen>
  );
}
