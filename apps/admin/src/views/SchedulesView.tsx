import { useContext, useEffect, useState } from 'react';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { CronField } from '../../../../packages/registry/items/cron-field/react/cron-field.js';
import { Field, FieldDescription, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { Input } from '../../../../packages/registry/items/input/react/input.js';
import { RunStatus } from '../../../../packages/registry/items/run-status/react/run-status.js';
import { SegmentedControl, SegmentedControlItem } from '../../../../packages/registry/items/segmented-control/react/segmented-control.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from '../../../../packages/registry/items/select/react/select.js';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { DatePicker } from '../../../../packages/registry/items/date-picker/react/date-picker.js';
import { TimeInput } from '../../../../packages/registry/items/time-input/react/time-input.js';
import { UpcomingRuns } from '../../../../packages/registry/items/upcoming-runs/react/upcoming-runs.js';
import type { ScheduleCreateInput, SchedulePatch, ScheduleRow, TaskRow } from '../adapter.js';
import { formatRule, formatStamp, wallClock } from '../format.js';
import { Alert } from '../components/alert.js';
import { DetailScreen, EntityLink, Facts, ListScreen, NavContext, PagedTable } from '../components/screen.js';
import { CreateDialog, DialogActions } from '../components/dialog.js';

export interface SchedulesViewProps {
  schedules: ScheduleRow[];
  schedulesError: string;
  canMutate: boolean;
}

type ScheduleTableRow = ScheduleRow & Record<string, unknown>;

const KINDS = ['cron', 'interval', 'once'] as const;
type Kind = (typeof KINDS)[number];

const PLACEHOLDERS: Record<Kind, string> = {
  cron: '0 2 * * *',
  interval: 'every 5m',
  once: '2026-12-31 09:00',
};

function isKind(value: string | null): value is Kind {
  return value === 'cron' || value === 'interval' || value === 'once';
}

/** A one-off value is "YYYY-MM-DD HH:MM" in the schedule's timezone; either half may be empty while editing. */
function splitOnce(value: string): { date: string | null; time: string | null } {
  const [d = '', t = ''] = value.trim().split(/\s+/);
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null,
    time: /^\d{2}:\d{2}$/.test(t) ? t : null,
  };
}

function joinOnce(date: string | null, time: string | null): string {
  return [date ?? '', time ?? ''].filter(Boolean).join(' ');
}

function onceValue(at: string, tz: string): string {
  const wall = wallClock(at, tz);
  return wall ? `${wall.date} ${wall.time}` : '';
}

function ruleError(kind: Kind, value: string): string {
  if (kind === 'once') {
    return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value.trim()) ? '' : `rule is required: ${PLACEHOLDERS.once}`;
  }
  return value.trim().length === 0 ? `rule is required: ${PLACEHOLDERS[kind]}` : '';
}

function stateBadges(schedule: ScheduleRow) {
  return (
    <>
      {schedule.paused ? <Badge variant="secondary">paused</Badge> : null}
      {schedule.disabled ? <Badge variant="destructive">disabled</Badge> : null}
      {!schedule.paused && !schedule.disabled ? <Badge variant="success">active</Badge> : null}
    </>
  );
}

/** Rule form shared by the create page and the detail edit block. */
function ScheduleRuleFields({
  kind,
  value,
  tz,
  onKind,
  onValue,
  onTz,
}: {
  kind: Kind;
  value: string;
  tz: string;
  onKind: (kind: Kind) => void;
  onValue: (value: string) => void;
  onTz: (tz: string) => void;
}) {
  const { date, time } = splitOnce(value);
  return (
    <>
      <Field name="schedule-kind">
        <FieldLabel>Kind</FieldLabel>
        <SegmentedControl
          name="schedule-kind"
          value={kind}
          onValueChange={(next: string | null) => {
            if (isKind(next)) onKind(next);
          }}
        >
          {KINDS.map((k) => (
            <SegmentedControlItem key={k} value={k}>
              {k}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </Field>
      {kind === 'once' ? (
        <>
          <Field name="schedule-once-date">
            <FieldLabel>Date</FieldLabel>
            <DatePicker
              value={date}
              onValueChange={(next: unknown) =>
                onValue(joinOnce(typeof next === 'string' ? next : null, time))
              }
            />
          </Field>
          <Field name="schedule-once-time">
            <FieldLabel>Time</FieldLabel>
            <TimeInput
              value={time}
              hourCycle={24}
              onValueChange={(next: string | null) => onValue(joinOnce(date, next))}
            />
          </Field>
        </>
      ) : (
        <Field name="schedule-value">
          <FieldLabel htmlFor="schedule-value">Rule</FieldLabel>
          <Input
            id="schedule-value"
            autoComplete="off"
            placeholder={PLACEHOLDERS[kind]}
            value={value}
            onValueChange={(next: string) => onValue(next)}
          />
        </Field>
      )}
      {kind === 'cron' ? (
        <Field name="schedule-tz">
          <FieldLabel htmlFor="schedule-tz">Timezone</FieldLabel>
          <Input id="schedule-tz" autoComplete="off" placeholder="UTC" value={tz} onValueChange={(next: string) => onTz(next)} />
        </Field>
      ) : null}
    </>
  );
}

function ruleBody(kind: Kind, value: string): Record<string, unknown> {
  return { [kind]: value.trim() };
}

/** Configure → Schedules: list = DataTable; rule edit + cron preview on the entity page. */
export function SchedulesView({ schedules, schedulesError, canMutate }: SchedulesViewProps) {
  const nav = useContext(NavContext);

  const columns: DataTableColumn<ScheduleTableRow>[] = [
    {
      id: 'taskName',
      header: 'Task',
      cell: (row) => <EntityLink route="schedules" id={row.id}>{row.taskName}</EntityLink>,
    },
    {
      id: 'rule',
      header: 'Rule',
      cell: (row) => (
        <code className="rounded-md bg-muted px-1.5 py-0.5 text-sm text-muted-foreground">{formatRule(row)}</code>
      ),
    },
    { id: 'tz', header: 'Timezone' },
    {
      id: 'nextRunAt',
      header: 'Next run',
      cell: (row) =>
        row.schedule.kind === 'cron' ? (
          <UpcomingRuns cron={row.schedule.cron} timezone={row.tz} count={1} />
        ) : (
          <span className="text-sm text-muted-foreground">—</span>
        ),
    },
    {
      id: 'lastRunStatus',
      header: 'Last run',
      cell: (row) =>
        row.lastRunStatus ? (
          <RunStatus status={row.lastRunStatus} size="sm" />
        ) : (
          <span className="text-sm text-muted-foreground">no runs yet</span>
        ),
    },
    {
      id: 'state',
      header: 'State',
      cell: (row) => <span className="flex flex-wrap items-center gap-1.5">{stateBadges(row)}</span>,
    },
  ];

  return (
    <ListScreen
      id="schedules"
      title="Schedules"
      actions={
        <Button type="button" variant="primary" size="md" disabled={!canMutate} onClick={() => nav.go('schedules/new')}>
          New schedule
        </Button>
      }
      note={schedulesError}
    >
      <PagedTable
        columns={columns}
        rows={schedules.map((s) => ({ ...s }) as ScheduleTableRow)}
        emptyLabel="No schedules."
        getRowId={(row) => row.id}
      />
    </ListScreen>
  );
}

export interface ScheduleNewViewProps {
  tasks: TaskRow[];
  note: string;
  busy: boolean;
  onCreate: (input: ScheduleCreateInput) => void;
}

/** /schedules/new — imperative schedule on an existing task (POST /schedules). */
export function ScheduleNewView(props: ScheduleNewViewProps) {
  const { tasks, note, busy } = props;
  const nav = useContext(NavContext);
  const [taskName, setTaskName] = useState('');
  const [kind, setKind] = useState<Kind>('cron');
  const [value, setValue] = useState('');
  const [tz, setTz] = useState('UTC');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!pending || busy) return;
    setPending(false);
    if (note === '' && !formError) nav.go('schedules');
  }, [pending, busy, note, formError, nav]);

  function submit() {
    if (taskName.trim().length === 0) {
      setFormError('pick a task');
      return;
    }
    const invalid = ruleError(kind, value);
    if (invalid) {
      setFormError(invalid);
      return;
    }
    setFormError('');
    const input: ScheduleCreateInput = { taskName, schedule: ruleBody(kind, value) };
    if (kind === 'cron' && tz.trim().length > 0) input.tz = tz.trim();
    setPending(true);
    props.onCreate(input);
  }

  return (
    <CreateDialog
      id="schedules-new"
      title="Create schedule"
      description="An imperative schedule on an existing task: cron rule, interval or a one-off time."
      note={note}
      onClose={() => nav.go('schedules')}
    >
      <form
        id="schedules-create"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) submit();
        }}
      >
        <Field name="schedule-task">
          <FieldLabel>Task</FieldLabel>
          <Select value={taskName} onValueChange={(next: unknown) => typeof next === 'string' && setTaskName(next)}>
            <SelectTrigger aria-label="Task to schedule">
              <SelectValue placeholder="Pick task" />
            </SelectTrigger>
            <SelectContent>
              {tasks.map((t) => (
                <SelectItem key={t.name} value={t.name}>
                  <SelectItemText>{t.name}</SelectItemText>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <ScheduleRuleFields kind={kind} value={value} tz={tz} onKind={setKind} onValue={setValue} onTz={setTz} />
        {kind === 'cron' && value.trim().length > 0 ? (
          <div className="rounded-[10px] border border-border bg-muted/30 p-3">
            <CronField value={value} timezone={tz || 'UTC'} count={3} label="Cron expression" />
          </div>
        ) : null}
        {formError ? <Alert data-testid="schedules-create-error">{formError}</Alert> : null}
        <DialogActions>
          <Button type="button" variant="default" size="md" onClick={() => nav.go('schedules')}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={busy}>
            Create schedule
          </Button>
        </DialogActions>
      </form>
    </CreateDialog>
  );
}

export interface ScheduleDetailViewProps {
  scheduleId: string;
  schedules: ScheduleRow[];
  loading: boolean;
  note: string;
  busy: boolean;
  canMutate: boolean;
  onAction: (id: string, action: 'pause' | 'resume') => void;
  onUpdate: (id: string, patch: SchedulePatch) => void;
  onDelete: (id: string) => void;
}

/** /schedules/:id — rule edit, pause/resume, delete, cron preview. */
export function ScheduleDetailView(props: ScheduleDetailViewProps) {
  const { scheduleId, schedules, note, busy, canMutate } = props;
  const nav = useContext(NavContext);
  const schedule = schedules.find((s) => s.id === scheduleId) ?? null;

  const [kind, setKind] = useState<Kind>('cron');
  const [value, setValue] = useState('');
  const [tz, setTz] = useState('UTC');
  const [formError, setFormError] = useState('');
  const [armedDelete, setArmedDelete] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState(false);

  useEffect(() => {
    if (!schedule) return;
    const k = schedule.schedule.kind;
    setKind(k);
    setValue(
      k === 'cron'
        ? schedule.schedule.cron
        : k === 'interval'
          ? `${schedule.schedule.ms}ms`
          : onceValue(schedule.schedule.at, schedule.tz),
    );
    setTz(schedule.tz);
    setFormError('');
    setArmedDelete(false);
    setPendingDelete(false);
  }, [schedule?.id]);

  useEffect(() => {
    if (!pendingDelete || busy) return;
    setPendingDelete(false);
    if (note === '') nav.go('schedules');
  }, [pendingDelete, busy, note, nav]);

  useEffect(() => {
    if (!pendingUpdate || busy) return;
    setPendingUpdate(false);
  }, [pendingUpdate, busy]);

  if (!schedule) {
    return (
      <DetailScreen id="schedules-detail" backTarget="schedules" backLabel="Schedules" title={scheduleId}>
        <Alert>{props.loading ? 'Loading…' : 'Schedule not found.'}</Alert>
      </DetailScreen>
    );
  }

  const locked = busy || !canMutate;
  const cron = schedule.schedule.kind === 'cron' ? schedule.schedule.cron : '';

  function submitEdit() {
    if (!schedule) return;
    const invalid = ruleError(kind, value);
    if (invalid) {
      setFormError(invalid);
      return;
    }
    setFormError('');
    const patch: SchedulePatch = { schedule: ruleBody(kind, value) };
    if (kind === 'cron' && tz.trim().length > 0) patch.tz = tz.trim();
    setPendingUpdate(true);
    props.onUpdate(schedule.id, patch);
  }

  return (
    <DetailScreen
      id="schedules-detail"
      backTarget="schedules"
      backLabel="Schedules"
      title={schedule.taskName}
      badges={stateBadges(schedule)}
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={locked}
            onClick={() => props.onAction(schedule.id, schedule.paused ? 'resume' : 'pause')}
          >
            {schedule.paused ? 'Resume' : 'Pause'}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={locked}
            onClick={() => {
              if (armedDelete) {
                setPendingDelete(true);
                props.onDelete(schedule.id);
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
          { label: 'Id', value: schedule.id },
          { label: 'Rule', value: <code className="text-sm">{formatRule(schedule)}</code> },
          { label: 'Timezone', value: schedule.tz },
          {
            label: 'Last run',
            value: schedule.lastRunStatus ? (
              <RunStatus status={schedule.lastRunStatus} size="sm" />
            ) : (
              <span className="text-muted-foreground">no runs yet</span>
            ),
          },
          { label: 'Last run at', value: formatStamp(schedule.lastRunAt) },
          { label: 'Next run at', value: formatStamp(schedule.nextRunAt) },
        ]}
      />

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-muted-foreground">Edit rule</span>
        <form
          id="schedule-edit"
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!locked) submitEdit();
          }}
        >
          <ScheduleRuleFields kind={kind} value={value} tz={tz} onKind={setKind} onValue={setValue} onTz={setTz} />
          <Button type="submit" variant="primary" size="md" disabled={locked}>
            Save schedule
          </Button>
        </form>
        {formError ? <Alert data-testid="schedule-edit-error">{formError}</Alert> : null}
      </div>

      {cron ? (
        <div className="max-w-sm rounded-lg border border-border bg-muted/30 p-4">
          <CronField value={cron} timezone={schedule.tz} count={3} label="Cron expression" />
        </div>
      ) : null}
    </DetailScreen>
  );
}
