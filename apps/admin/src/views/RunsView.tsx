import { Search } from 'lucide-react';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { Card, CardContent, CardHeader, CardTitle } from '../../../../packages/registry/items/card/react/card.js';
import { Field, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { Input, InputClear, InputGroup } from '../../../../packages/registry/items/input/react/input.js';
import { SegmentedControl, SegmentedControlItem } from '../../../../packages/registry/items/segmented-control/react/segmented-control.js';
import type { RunRow, RunStatus as RunStatusValue } from '../adapter.js';
import type { AppConfig } from '../config.js';
import { RunLogPanel } from './RunLogPanel.js';

export interface RunsViewProps {
  columns: DataTableColumn<RunRow>[];
  runs: RunRow[];
  totalRows: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  loading: boolean;
  error: string;
  statusFilter: RunStatusValue | '';
  onStatusFilter: (value: RunStatusValue | '') => void;
  taskDraft: string;
  onTaskDraftChange: (value: string) => void;
  onApplyTaskFilter: (value: string) => void;
  config: AppConfig;
  token: string;
}

const RUN_STATUSES: RunStatusValue[] = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];

export function RunsView(props: RunsViewProps) {
  const { columns, runs, totalRows, page, onPageChange, loading, error, statusFilter, config, token } = props;
  return (
    <Card id="runs" aria-labelledby="runs-heading" className="scroll-mt-20">
      <CardHeader>
        <CardTitle id="runs-heading">Runs</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label="Status filter"
            value={statusFilter || 'all'}
            onValueChange={(next) => {
              const valid =
                next !== null && next !== 'all' && (RUN_STATUSES as string[]).includes(next)
                  ? (next as RunStatusValue)
                  : '';
              props.onStatusFilter(valid);
            }}
          >
            {(['all', ...RUN_STATUSES] as const).map((status) => (
              <SegmentedControlItem key={status} value={status}>
                {status === 'all' ? 'all' : status}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          <Field name="run-task-filter" className="w-48">
            <FieldLabel className="sr-only">Task</FieldLabel>
            <InputGroup>
              <Search aria-hidden="true" />
              <Input
                id="run-task-filter"
                placeholder="Filter by task…"
                value={props.taskDraft}
                onValueChange={(value: string) => props.onTaskDraftChange(value)}
                onKeyDown={(e: { key?: string }) => {
                  if (e.key === 'Enter') props.onApplyTaskFilter(props.taskDraft);
                }}
              />
              <InputClear aria-label="Clear task filter" />
            </InputGroup>
          </Field>
        </div>
        <DataTable
          columns={columns}
          rows={runs}
          totalRows={totalRows}
          page={page}
          pageSize={props.pageSize}
          loading={loading}
          {...(error ? { error } : {})}
          emptyLabel="No runs."
          getRowId={(row) => row.id}
          showToolbar={false}
          onPageChange={onPageChange}
          onPageSizeChange={props.onPageSizeChange}
          renderExpanded={(row) => <RunLogPanel runId={row.id} config={config} token={token} />}
        />
      </CardContent>
    </Card>
  );
}
