import { Card, CardContent, CardHeader, CardTitle } from '../../../../packages/registry/items/card/react/card.js';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { RunStatus } from '../../../../packages/registry/items/run-status/react/run-status.js';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { formatStamp } from '../format.js';
import type { OutboundStats, OutboundSubscriptionRow, QueueState, RunRow, SourceRow } from '../adapter.js';
import { Alert } from '../components/alert.js';
import { EntityLink, PagedTable } from '../components/screen.js';

const runColumns: DataTableColumn<RunRow>[] = [
  {
    id: 'taskName',
    header: 'Task',
    cell: (run) => <span>{run.taskName}</span>,
  },
  {
    id: 'runner',
    header: 'Runner',
    cell: (run) => <span className="text-sm text-muted-foreground">{run.runner}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    cell: (run) => (
      <RunStatus
        status={run.status}
        attempt={run.attempt ?? 1}
        {...(run.retryOf ? { retryOf: run.retryOf } : {})}
        {...(typeof run.progress === 'number' ? { progress: run.progress } : {})}
      />
    ),
  },
  {
    id: 'startedAt',
    header: 'Started',
    cell: (run) => <span className="text-sm text-muted-foreground">{formatStamp(run.startedAt)}</span>,
  },
];

const driftColumns: DataTableColumn<SourceRow>[] = [
  {
    id: 'id',
    header: 'Source',
    cell: (s) => <EntityLink route="sources" id={s.id}>{s.id}</EntityLink>,
  },
  { id: 'type', header: 'Type', cell: (s) => <span className="text-sm text-muted-foreground">{s.type}</span> },
  { id: 'state', header: 'State', cell: (s) => <Badge variant={s.state === 'ok' ? 'success' : s.state === 'degraded' ? 'warning' : s.state === 'invalid' ? 'destructive' : 'secondary'}>{s.state}</Badge> },
  {
    id: 'lastError',
    header: 'Last error',
    cell: (s) =>
      s.lastError ? (
        <span className="text-sm text-destructive">{s.lastError}</span>
      ) : (
        <span className="text-sm text-muted-foreground">—</span>
      ),
  },
];

export interface OverviewViewProps {
  healthOk: boolean | null;
  healthError: string;
  version: string;
  queue: QueueState | null;
  queueNote: string;
  queueBusy: boolean;
  /** operator+ — queue pause/resume is disabled for viewers. */
  canOperate: boolean;
  onQueueAction: (action: 'pause' | 'resume') => void;
  running: RunRow[];
  /** True when more than the fetched cap (100) runs match. */
  runningCapped: boolean;
  queuedCount: number;
  queuedCapped: boolean;
  failed: RunRow[];
  failedCapped: boolean;
  runsLoading: boolean;
  runsError: string;
  driftSources: SourceRow[];
  policyDrift: boolean;
  sourcesError: string;
  /** Outbound delivery backlog snapshot (GET /outbound/stats); null when not loaded yet. */
  outboundStats?: OutboundStats | null;
  outboundSubscriptions?: OutboundSubscriptionRow[];
  outboundError?: string;
}

/**
 * Monitor → Overview (task:5860, brainstorm:295 Р1/Р2): the single composition
 * page — is sched alive (health + queue), what runs now, what failed in the
 * last 24h, and which sources drifted. Queue counts are derived from runs; the
 * admin API's /queue carries only the pause flag.
 */
export function OverviewView(props: OverviewViewProps) {
  const {
    healthOk,
    healthError,
    version,
    queue,
    queueNote,
    queueBusy,
    canOperate,
    onQueueAction,
    running,
    runningCapped,
    queuedCount,
    queuedCapped,
    failed,
    failedCapped,
    runsLoading,
    runsError,
    driftSources,
    policyDrift,
    sourcesError,
    outboundStats = null,
    outboundSubscriptions = [],
    outboundError = '',
  } = props;

  const healthVariant = healthOk === null ? 'secondary' : healthOk ? 'success' : 'destructive';
  const healthText =
    healthOk === null ? 'checking…' : healthOk ? `healthy${version ? ` · v${version}` : ''}` : 'unreachable';
  const queueText = queueNote
    ? 'queue: n/a'
    : queue === null
      ? 'queue: …'
      : queue.paused
        ? `queue: paused (since ${formatStamp(queue.pausedAt)})`
        : 'queue: active';
  const queueDisabled = queueBusy || queueNote.length > 0 || !canOperate || queue === null;

  return (
    <Card id="overview" aria-labelledby="overview-heading" className="scroll-mt-20">
      <CardHeader>
        <CardTitle id="overview-heading">Overview</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant={healthVariant} dot data-testid="overview-health">
            {healthText}
          </Badge>
          <span data-testid="overview-queue-state" className="text-sm font-medium text-foreground">
            {queueText}
          </span>
          <span className="flex-1" />
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={queueDisabled || queue?.paused === true}
            onClick={() => onQueueAction('pause')}
          >
            Pause
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={queueDisabled || queue?.paused !== true}
            onClick={() => onQueueAction('resume')}
          >
            Resume
          </Button>
        </div>
        {healthError ? (
          <Alert data-testid="overview-health-error">
              health: {healthError}
            </Alert>
        ) : null}
        {queueNote ? (
          <Alert data-testid="overview-queue-error">
              queue: {queueNote}
            </Alert>
        ) : null}
        {runsError ? (
          <Alert data-testid="overview-error">
              runs: {runsError}
            </Alert>
        ) : null}

        <section className="flex flex-col gap-2" aria-label="Running now">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium text-foreground">Running now</h2>
            <Badge variant="secondary">{runningCapped ? `${running.length}+` : running.length}</Badge>
          </div>
          {runsLoading && running.length === 0 ? (
            <p className="text-sm text-muted-foreground">Loading runs…</p>
          ) : null}
          <div data-testid="overview-running">
            <PagedTable
              columns={runColumns}
              rows={running}
              emptyLabel="Nothing is running."
              getRowId={(run) => run.id}
            />
          </div>
          {!runsLoading && !runsError && running.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing is running.</p>
          ) : null}
          {runningCapped ? <p className="text-sm text-muted-foreground">Showing the first 100.</p> : null}
        </section>

        <section className="flex flex-col gap-2" aria-label="Queued">
          <h2 className="text-sm font-medium text-foreground">Queued</h2>
          {runsLoading && !runsError ? (
            <p className="text-sm text-muted-foreground">Loading runs…</p>
          ) : runsError ? (
            <p className="text-sm text-muted-foreground">Queued count unavailable.</p>
          ) : (
            <p className="text-sm text-muted-foreground">
              <span data-testid="overview-queued" className="font-medium text-foreground">
                {queuedCount}
                {queuedCapped ? '+' : ''}
              </span>{' '}
              run{queuedCount === 1 && !queuedCapped ? '' : 's'} waiting in the queue.
            </p>
          )}
        </section>

        <section className="flex flex-col gap-2" aria-label="Failures in the last 24 hours">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium text-foreground">Failures · last 24h</h2>
            <Badge variant={failed.length > 0 ? 'destructive' : 'secondary'}>
              {failedCapped ? `${failed.length}+` : failed.length}
            </Badge>
          </div>
          <div data-testid="overview-failed">
            <PagedTable
              columns={runColumns}
              rows={failed}
              emptyLabel="No failed runs in the last 24h."
              getRowId={(run) => run.id}
            />
          </div>
          {!runsLoading && !runsError && failed.length === 0 ? (
            <p className="text-sm text-muted-foreground">No failed runs in the last 24h.</p>
          ) : null}
          {failedCapped ? <p className="text-sm text-muted-foreground">Showing the first 100.</p> : null}
        </section>

        <section className="flex flex-col gap-2" aria-label="Source drift">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium text-foreground">Source drift</h2>
            {policyDrift ? <Badge variant="warning">policy drift</Badge> : null}
            <Badge variant={driftSources.length > 0 ? 'warning' : 'secondary'} count={driftSources.length} />
          </div>
          {sourcesError ? (
            <Alert data-testid="overview-sources-error">
              sources: {sourcesError}
            </Alert>
          ) : null}
          <div data-testid="overview-drift">
            <PagedTable
              columns={driftColumns}
              rows={driftSources}
              emptyLabel="No source drift."
              getRowId={(s) => s.id}
            />
          </div>
          {!sourcesError && driftSources.length === 0 ? (
            <p className="text-sm text-muted-foreground">No source drift.</p>
          ) : null}
        </section>

        <section className="flex flex-col gap-2" aria-label="Outbound delivery backlog" data-testid="overview-outbound">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium text-foreground">Outbound deliveries</h2>
            <Badge variant={outboundStats && outboundStats.dead > 0 ? 'destructive' : 'secondary'} data-testid="overview-outbound-dead">
              dead {outboundStats ? outboundStats.dead : 0}
            </Badge>
          </div>
          {outboundError ? (
            <Alert data-testid="overview-outbound-error">{outboundError}</Alert>
          ) : null}
          <div className="flex flex-col gap-1 text-sm text-muted-foreground">
            {outboundStats ? (
              <>
                <p>
                  oldest pending {formatStamp(outboundStats.oldestPendingAt)} · oldest dead{' '}
                  {formatStamp(outboundStats.oldestDeadAt)} · subscriptions {outboundStats.subscriptions}
                </p>
                {Object.keys(outboundStats.deadBySubscription).length > 0 ? (
                  <ul className="flex flex-col gap-0.5">
                    {Object.entries(outboundStats.deadBySubscription).map(([id, count]) => {
                      const sub = outboundSubscriptions.find((s) => s.id === id);
                      return (
                        <li key={id}>
                          {sub ? sub.url : `${id} (deleted)`}: {count} dead
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p>No dead deliveries.</p>
                )}
              </>
            ) : outboundError ? null : (
              <p>Loading outbound stats…</p>
            )}
          </div>
        </section>
      </CardContent>
    </Card>
  );
}
