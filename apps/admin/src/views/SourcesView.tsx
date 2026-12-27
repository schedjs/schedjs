import { useContext } from 'react';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { Field, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { Input } from '../../../../packages/registry/items/input/react/input.js';
import type { PolicyStatus, SecretMeta, SourceRow, SourceTaskRow, SourceTokenMeta } from '../adapter.js';
import { Alert } from '../components/alert.js';
import { DetailScreen, EntityLink, Facts, ListScreen, NavContext, PagedTable } from '../components/screen.js';

function stateVariant(state: SourceRow['state']): 'success' | 'warning' | 'destructive' | 'secondary' {
  return state === 'ok' ? 'success' : state === 'degraded' ? 'warning' : state === 'invalid' ? 'destructive' : 'secondary';
}

type SourceTableRow = SourceRow & Record<string, unknown>;

export interface SourcesViewProps {
  sources: SourceRow[];
  sourcesError: string;
  sourceBusy: boolean;
  canMutate: boolean;
  refreshSource: (id: string) => void;
}

/** Configure → Sources: list = DataTable, detail = /sources/:id (tasks, tokens, policy). */
export function SourcesView({ sources, sourcesError, sourceBusy, canMutate, refreshSource }: SourcesViewProps) {
  const nav = useContext(NavContext);
  const columns: DataTableColumn<SourceTableRow>[] = [
    {
      id: 'id',
      header: 'Source',
      cell: (row) => <EntityLink route="sources" id={row.id}>{row.id}</EntityLink>,
    },
    { id: 'type', header: 'Type', cell: (row) => <span className="text-sm text-muted-foreground">{row.type}</span> },
    {
      id: 'state',
      header: 'State',
      cell: (row) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge variant={stateVariant(row.state)}>{row.state}</Badge>
          {row.policyDrift === true ? <Badge variant="warning">policy-drift</Badge> : null}
        </span>
      ),
    },
    {
      id: 'lastError',
      header: 'Last error',
      cell: (row) =>
        row.lastError ? (
          <span className="text-sm text-destructive">{row.lastError}</span>
        ) : (
          <span className="text-sm text-muted-foreground">no sync errors</span>
        ),
    },
    {
      id: 'actions',
      header: '',
      cell: (row) => (
        <span className="flex justify-end">
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={sourceBusy}
            aria-label={`Refresh source ${row.id}`}
            onClick={() => refreshSource(row.id)}
          >
            Refresh
          </Button>
        </span>
      ),
    },
  ];

  return (
    <ListScreen
      id="sources"
      title="Sources"
      actions={
        <Button type="button" variant="primary" size="md" disabled={!canMutate} onClick={() => nav.go('sources/new')}>
          New source
        </Button>
      }
      note={sourcesError}
    >
      <PagedTable
        columns={columns}
        rows={sources.map((s) => ({ ...s }) as SourceTableRow)}
        emptyLabel="No sources."
        getRowId={(row) => row.id}
      />
    </ListScreen>
  );
}

type SourceTaskTableRow = SourceTaskRow & Record<string, unknown>;
type SourceTokenTableRow = SourceTokenMeta & Record<string, unknown>;

const sourceTaskColumns = (
  sourceId: string,
  sourceBusy: boolean,
  action: (id: string, taskId: string, action: 'accept' | 'reject' | 'pin' | 'unpin') => void,
): DataTableColumn<SourceTaskTableRow>[] => [
  {
    id: 'name',
    header: 'Task',
    cell: (row) => {
      const shortId = row.name.startsWith(`${sourceId}:`) ? row.name.slice(sourceId.length + 1) : row.name;
      return <span>{shortId}</span>;
    },
  },
  {
    id: 'flags',
    header: 'Flags',
    cell: (row) => (
      <span className="flex flex-wrap items-center gap-1.5">
        {row.orphaned === true ? <Badge variant="destructive">orphaned</Badge> : null}
        {row.drifted === true ? <Badge variant="warning">drift</Badge> : null}
        {row.pinned === true ? <Badge variant="secondary">pinned</Badge> : null}
        <span className="text-sm text-muted-foreground">owner: {row.owner ?? 'manifest'}</span>
      </span>
    ),
  },
  {
    id: 'actions',
    header: '',
    cell: (row) => {
      const shortId = row.name.startsWith(`${sourceId}:`) ? row.name.slice(sourceId.length + 1) : row.name;
      return (
        <span className="flex flex-wrap items-center justify-end gap-2">
          {row.drifted === true ? (
            <>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={sourceBusy}
                aria-label={`Accept drift for ${shortId}`}
                onClick={() => action(sourceId, shortId, 'accept')}
              >
                accept
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={sourceBusy}
                aria-label={`Reject drift for ${shortId}`}
                onClick={() => action(sourceId, shortId, 'reject')}
              >
                reject
              </Button>
            </>
          ) : null}
          {row.pinned === true ? (
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={sourceBusy}
              aria-label={`Unpin ${shortId}`}
              onClick={() => action(sourceId, shortId, 'unpin')}
            >
              unpin
            </Button>
          ) : (
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={sourceBusy}
              aria-label={`Pin ${shortId}`}
              onClick={() => action(sourceId, shortId, 'pin')}
            >
              pin
            </Button>
          )}
        </span>
      );
    },
  },
];

const sourceTokenColumns = (
  sourceId: string,
  sourceBusy: boolean,
  revoke: (id: string, tokenId: string) => void,
): DataTableColumn<SourceTokenTableRow>[] => [
  { id: 'label', header: 'Label', cell: (row) => <span>{row.label}</span> },
  {
    id: 'id',
    header: 'Token id',
    cell: (row) => <span className="rounded bg-muted px-1.5 py-0.5 text-sm text-muted-foreground">{row.id}</span>,
  },
  {
    id: 'state',
    header: 'State',
    cell: (row) => (row.revokedAt ? <Badge variant="secondary">revoked</Badge> : <Badge variant="success">active</Badge>),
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
            disabled={sourceBusy}
            aria-label={`Revoke token ${row.id}`}
            onClick={() => revoke(sourceId, row.id)}
          >
            revoke
          </Button>
        </span>
      ),
  },
];

/** Type-specific source config (url, image, file, host, provider, server) as readable facts. */
function sourceDataFacts(data: Record<string, unknown> | undefined): Array<{ label: string; value: string }> {
  const d = data ?? {};
  const out: Array<{ label: string; value: string }> = [];
  const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
  const url = str(d.url);
  if (url) out.push({ label: 'Manifest URL', value: url });
  const image = str(d.image);
  if (image) out.push({ label: 'Image', value: image });
  const file = str(d.file);
  if (file) out.push({ label: 'Manifest file', value: file });
  const host = str(d.host);
  if (host) out.push({ label: 'Host', value: host });
  const auth = (d.auth && typeof d.auth === 'object' ? d.auth : null) as { keyFromEnv?: unknown } | null;
  const keyFromEnv = auth ? str(auth.keyFromEnv) : null;
  if (keyFromEnv) out.push({ label: 'Key from env', value: keyFromEnv });
  const provider = str(d.provider);
  if (provider) out.push({ label: 'Provider', value: provider });
  if (d.server !== undefined) out.push({ label: 'Server config', value: JSON.stringify(d.server) });
  if (d.ceiling !== undefined) out.push({ label: 'Ceiling', value: JSON.stringify(d.ceiling) });
  return out;
}

export interface SourceDetailViewProps {
  sourceId: string;
  sources: SourceRow[];
  loading: boolean;
  sourceNote: string;
  sourceBusy: boolean;
  refreshSource: (id: string) => void;
  purgeSource: (id: string) => void;
  sourceTasks: SourceTaskRow[];
  sourceTaskAction: (id: string, taskId: string, action: 'accept' | 'reject' | 'pin' | 'unpin') => void;
  issuedToken: string;
  tokenLabel: string;
  onTokenLabelChange: (value: string) => void;
  issueToken: (id: string) => void;
  sourceTokens: SourceTokenMeta[];
  revokeToken: (id: string, tokenId: string) => void;
  policy: PolicyStatus | null;
  secretNames: SecretMeta[];
}

/** /sources/:id — tasks, push tokens, ceiling & policy, secret names. */
export function SourceDetailView(props: SourceDetailViewProps) {
  const {
    sourceId,
    sources,
    sourceNote,
    sourceBusy,
    sourceTasks,
    issuedToken,
    tokenLabel,
    sourceTokens,
    policy,
    secretNames,
  } = props;
  const source = sources.find((s) => s.id === sourceId) ?? null;
  if (!source) {
    return (
      <DetailScreen id="sources-detail" backTarget="sources" backLabel="Sources" title={sourceId}>
        <Alert>{props.loading ? 'Loading…' : 'Source not found.'}</Alert>
      </DetailScreen>
    );
  }

  return (
    <DetailScreen
      id="sources-detail"
      backTarget="sources"
      backLabel="Sources"
      title={source.id}
      badges={
        <>
          <span className="text-sm text-muted-foreground">{source.type}</span>
          <Badge variant={stateVariant(source.state)}>{source.state}</Badge>
          {source.policyDrift === true ? <Badge variant="warning">policy-drift</Badge> : null}
        </>
      }
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={sourceBusy}
            aria-label={`Refresh source ${source.id}`}
            onClick={() => props.refreshSource(source.id)}
          >
            Refresh
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={sourceBusy}
            aria-label={`Purge tasks of ${source.id}`}
            onClick={() => props.purgeSource(source.id)}
          >
            Purge tasks
          </Button>
        </span>
      }
      note={sourceNote}
    >
      <Facts
        items={[
          { label: 'Id', value: source.id },
          { label: 'Type', value: source.type },
          ...sourceDataFacts(source.data),
          {
            label: 'Last error',
            value: source.lastError ? (
              <span className="text-destructive">{source.lastError}</span>
            ) : (
              <span className="text-muted-foreground">no sync errors</span>
            ),
          },
        ]}
      />

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-muted-foreground">Tasks</span>
        <PagedTable
          columns={sourceTaskColumns(source.id, sourceBusy, props.sourceTaskAction)}
          rows={sourceTasks.map((t) => ({ ...t }) as SourceTaskTableRow)}
          emptyLabel="No imported tasks."
          getRowId={(row) => (row.name.startsWith(`${source.id}:`) ? row.name.slice(source.id.length + 1) : row.name)}
        />
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-muted-foreground">Push tokens</span>
        {issuedToken ? (
          <p className="rounded-md border border-border bg-background p-2 text-sm">
            new token (shown once): <code className="break-all">{issuedToken}</code>
          </p>
        ) : null}
        <div className="flex flex-wrap items-end gap-2">
          <Field name="token-label" className="w-44">
            <FieldLabel className="sr-only" htmlFor="token-label">Token label</FieldLabel>
            <Input id="token-label" placeholder="label" value={tokenLabel} onValueChange={props.onTokenLabelChange} />
          </Field>
          <Button
            type="button"
            variant="default"
            size="md"
            disabled={sourceBusy}
            aria-label={`Issue token for ${source.id}`}
            onClick={() => props.issueToken(source.id)}
          >
            Issue token
          </Button>
        </div>
        <PagedTable
          columns={sourceTokenColumns(source.id, sourceBusy, props.revokeToken)}
          rows={sourceTokens.map((t) => ({ ...t }) as SourceTokenTableRow)}
          emptyLabel="No push tokens."
          getRowId={(row) => row.id}
        />
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-muted-foreground">Ceiling &amp; policy</span>
        {policy ? (
          <span className="text-sm text-muted-foreground">policy-drift: {policy.drift === true ? 'yes' : 'no'}</span>
        ) : null}
        <pre className="overflow-x-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-sm">
          {JSON.stringify(
            {
              ceiling: source.data?.ceiling ?? null,
              global: policy?.global ?? null,
            },
            null,
            2,
          )}
        </pre>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-muted-foreground">Secret names</span>
        {secretNames.length === 0 ? (
          <span className="text-sm text-muted-foreground">No secrets.</span>
        ) : (
          <span className="flex flex-wrap gap-2">
            {secretNames.map((secret) => (
              <span key={secret.name} className="text-sm text-muted-foreground">
                {secret.name}
              </span>
            ))}
          </span>
        )}
      </div>
    </DetailScreen>
  );
}
