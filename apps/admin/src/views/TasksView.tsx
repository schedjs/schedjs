import { useContext, useEffect, useState } from 'react';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { Field, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { Input } from '../../../../packages/registry/items/input/react/input.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from '../../../../packages/registry/items/select/react/select.js';
import { SegmentedControl, SegmentedControlItem } from '../../../../packages/registry/items/segmented-control/react/segmented-control.js';
import type { TaskRow } from '../adapter.js';
import { Alert } from '../components/alert.js';
import { DetailScreen, Facts, ListScreen, NavContext, PagedTable } from '../components/screen.js';

const RUNNERS = ['http', 'docker', 'process', 'ssh', 'mcp', 'internal'] as const;
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export function TasksView({
  tasksError,
  originFilter,
  onOriginFilter,
  originOptions,
  columns,
  filteredTasks,
  loading,
  canMutate,
}: {
  tasksError: string;
  originFilter: string;
  onOriginFilter: (value: string) => void;
  originOptions: string[];
  columns: DataTableColumn<TaskRow>[];
  filteredTasks: TaskRow[];
  loading: boolean;
  canMutate: boolean;
}) {
  const nav = useContext(NavContext);
  return (
    <ListScreen
      id="tasks"
      title="Tasks"
      toolbar={
        <SegmentedControl
          aria-label="Origin filter"
          value={originFilter || 'all'}
          onValueChange={(next) => {
            if (next === null) return;
            onOriginFilter(next === 'all' ? '' : next);
          }}
        >
          {['all', ...originOptions].map((origin) => (
            <SegmentedControlItem key={origin} value={origin}>
              {origin === 'all' ? 'all' : origin}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      }
      actions={
        <Button type="button" variant="primary" size="md" disabled={!canMutate} onClick={() => nav.go('tasks/new')}>
          New task
        </Button>
      }
      note={tasksError}
    >
      <PagedTable
        columns={columns}
        rows={filteredTasks}
        loading={loading}
        emptyLabel="No tasks."
        getRowId={(row) => row.name}
      />
    </ListScreen>
  );
}

interface TaskParam {
  name: string;
  type: string;
  required: boolean;
  description: string;
  def?: string;
}

/** JSON Schema properties of a task's inputSchema → readable param rows (name/type/description/default). */
function taskParams(schema: unknown): TaskParam[] {
  if (!schema || typeof schema !== 'object') return [];
  const root = schema as { properties?: Record<string, unknown>; required?: unknown };
  const props = root.properties && typeof root.properties === 'object' ? root.properties : {};
  const required = new Set(Array.isArray(root.required) ? root.required.map(String) : []);
  return Object.entries(props).map(([name, raw]) => {
    const p = (raw && typeof raw === 'object' ? raw : {}) as {
      type?: unknown;
      description?: unknown;
      default?: unknown;
    };
    const type = Array.isArray(p.type) ? p.type.join(' | ') : typeof p.type === 'string' ? p.type : 'any';
    return {
      name,
      type,
      required: required.has(name),
      description: typeof p.description === 'string' ? p.description : '',
      ...(p.default !== undefined ? { def: JSON.stringify(p.default) } : {}),
    };
  });
}

export interface TaskDetailViewProps {
  taskName: string;
  tasks: TaskRow[];
  loading: boolean;
  note: string;
  busy: boolean;
  canMutate: boolean;
  onRun: (name: string) => void;
  onAction: (name: string, action: 'pause' | 'resume') => void;
  onDelete: (name: string) => void;
}

/** /tasks/:name — run now, pause/resume, delete. */
export function TaskDetailView(props: TaskDetailViewProps) {
  const { taskName, tasks, note, busy, canMutate } = props;
  const nav = useContext(NavContext);
  const task = tasks.find((t) => t.name === taskName) ?? null;
  const [armedDelete, setArmedDelete] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(false);

  useEffect(() => {
    setArmedDelete(false);
    setPendingDelete(false);
  }, [taskName]);

  useEffect(() => {
    if (!pendingDelete || busy) return;
    setPendingDelete(false);
    if (note === '') nav.go('tasks');
  }, [pendingDelete, busy, note, nav]);

  if (!task) {
    return (
      <DetailScreen id="tasks-detail" backTarget="tasks" backLabel="Tasks" title={taskName}>
        <Alert>{props.loading ? 'Loading…' : 'Task not found.'}</Alert>
      </DetailScreen>
    );
  }

  const locked = busy || !canMutate;
  const extra = task as unknown as {
    label?: string | null;
    description?: string | null;
    tz?: string;
    priority?: number;
    timeoutMs?: number | null;
    onOverlap?: string;
    retry?: unknown;
    inputSchema?: unknown;
    config?: Record<string, unknown>;
  };
  const params = taskParams(extra.inputSchema);
  return (
    <DetailScreen
      id="tasks-detail"
      backTarget="tasks"
      backLabel="Tasks"
      title={task.name}
      badges={
        <>
          <span className="text-sm text-muted-foreground">{task.runner}</span>
          {task.meta?.orphaned === true ? <Badge variant="destructive">orphaned</Badge> : null}
          {task.meta?.pinned === true ? <Badge variant="secondary">pinned</Badge> : null}
          {task.paused === true ? <Badge variant="secondary">paused</Badge> : null}
          {task.disabled === true ? <Badge variant="destructive">disabled</Badge> : null}
          {task.meta?.orphaned !== true && task.meta?.pinned !== true && task.paused !== true && task.disabled !== true ? (
            <Badge variant="success">active</Badge>
          ) : null}
        </>
      }
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="primary" size="sm" disabled={locked} onClick={() => props.onRun(task.name)}>
            Run now
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={locked}
            onClick={() => props.onAction(task.name, task.paused ? 'resume' : 'pause')}
          >
            {task.paused ? 'Resume' : 'Pause'}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={locked}
            onClick={() => {
              if (armedDelete) {
                setPendingDelete(true);
                props.onDelete(task.name);
              } else {
                setArmedDelete(true);
              }
            }}
          >
            {armedDelete ? 'Confirm delete' : 'Delete'}
          </Button>
        </span>
      }
      note={note}
    >
      <Facts
        items={[
          { label: 'Name', value: task.name },
          { label: 'Runner', value: task.runner },
          { label: 'Origin', value: task.origin ?? 'manual' },
          ...(extra.label ? [{ label: 'Label', value: extra.label }] : []),
          ...(extra.description ? [{ label: 'Description', value: extra.description }] : []),
          { label: 'Timezone', value: extra.tz ?? 'UTC' },
          { label: 'Priority', value: String(extra.priority ?? 0) },
          {
            label: 'Timeout',
            value:
              extra.timeoutMs === -1
                ? 'never auto-terminate'
                : typeof extra.timeoutMs === 'number'
                  ? `${extra.timeoutMs} ms`
                  : 'engine default',
          },
          { label: 'On overlap', value: extra.onOverlap ?? 'skip' },
          ...(extra.retry ? [{ label: 'Retry', value: JSON.stringify(extra.retry) }] : []),
        ]}
      />
      <section aria-labelledby="task-params-heading" className="flex flex-col gap-2">
        <h2 id="task-params-heading" className="text-sm font-medium text-foreground">
          Params
        </h2>
        {params.length === 0 ? (
          <p className="text-sm text-muted-foreground">No params schema.</p>
        ) : (
          <ul data-testid="task-params" className="flex flex-col gap-2">
            {params.map((p) => (
              <li key={p.name} className="flex flex-col gap-0.5 rounded-[10px] bg-muted/40 px-3 py-2">
                <span className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium text-foreground">{p.name}</span>
                  <span className="text-sm text-muted-foreground">{p.type}</span>
                  {p.required ? <span className="text-sm text-muted-foreground">required</span> : null}
                  {p.def !== undefined ? (
                    <span className="text-sm text-muted-foreground">default {p.def}</span>
                  ) : null}
                </span>
                {p.description ? <span className="text-sm text-muted-foreground">{p.description}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {extra.config && Object.keys(extra.config).length > 0 ? (
        <section aria-labelledby="task-config-heading" className="flex flex-col gap-2">
          <h2 id="task-config-heading" className="text-sm font-medium text-foreground">
            Runner config
          </h2>
          <code className="block break-all rounded-[10px] bg-muted/40 px-3 py-2 font-mono text-sm text-muted-foreground">
            {JSON.stringify(extra.config, null, 2)}
          </code>
        </section>
      ) : null}
    </DetailScreen>
  );
}


