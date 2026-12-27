import { CronExpressionParser } from 'cron-parser';

export interface CronValidationResult {
  ok: boolean;
  error?: string;
}

export interface ValidateCronOptions {
  timezone?: string | undefined;
}

export interface NextRunsOptions extends ValidateCronOptions {
  count?: number | undefined;
  from?: Date | undefined;
}

const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function validateCron(expression: string, options: ValidateCronOptions = {}): CronValidationResult {
  const expr = expression.trim();
  if (expr.length === 0) return { ok: false, error: 'Cron expression is empty' };
  const timezone = options.timezone ?? 'UTC';
  if (!isValidTimezone(timezone)) return { ok: false, error: `Unknown timezone "${timezone}"` };
  try {
    CronExpressionParser.parse(expr, { tz: timezone });
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message };
  }
}

function pad2(value: string | undefined): string {
  if (value === undefined) return '00';
  return value.length === 1 ? `0${value}` : value;
}

function describeWeekday(field: string | undefined): string | null {
  if (field === undefined || field === '*') return null;
  if (field === '1-5') return 'Weekdays';
  if (field === '0,6' || field === '6,0' || field === '6-0') return 'Weekends';
  if (/^\d$/.test(field)) return WEEKDAYS[Number(field)] ?? null;
  return null;
}

/** Human-readable one-line description for the common cron shapes; raw expression otherwise. */
export function describeCron(expression: string): string {
  const expr = expression.trim();
  const parts = expr.split(/\s+/);
  if (parts.length !== 5) return `Cron ${expr}`;
  const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string];
  const raw = `Cron ${expr}`;
  if (dom !== '*' || month !== '*') return raw;

  const weekday = describeWeekday(dow);
  if (dow !== '*' && weekday === null) return raw;

  if (minute === '*' && hour === '*' && dow === '*') return 'Every minute';
  const stepMatch = /^\*\/(\d+)$/.exec(minute);
  if (stepMatch && hour === '*' && dow === '*') {
    const every = Number(stepMatch[1]);
    return every === 1 ? 'Every minute' : `Every ${every} minutes`;
  }
  const minuteIsNumber = /^\d+$/.test(minute);
  if (minuteIsNumber && hour === '*' && dow === '*') {
    return `Every hour at :${pad2(minute)}`;
  }
  const hourIsNumber = /^\d+$/.test(hour);
  if (minuteIsNumber && hourIsNumber) {
    const time = `${pad2(hour)}:${pad2(minute)}`;
    if (weekday === null) return `Every day at ${time}`;
    return `${weekday} at ${time}`;
  }
  return raw;
}

/**
 * Upcoming run instants for a cron expression in a timezone.
 * Throws on an invalid expression or unknown timezone.
 */
export function nextRuns(expression: string, options: NextRunsOptions = {}): Date[] {
  const timezone = options.timezone ?? 'UTC';
  const count = options.count ?? 5;
  const from = options.from ?? new Date();
  if (!Number.isInteger(count) || count < 1) throw new Error('count must be a positive integer');
  if (!isValidTimezone(timezone)) throw new Error(`Unknown timezone "${timezone}"`);
  const currentDate = from;
  const interval = CronExpressionParser.parse(expression.trim(), { currentDate, tz: timezone });
  const dates: Date[] = [];
  for (let i = 0; i < count; i += 1) {
    dates.push(interval.next().toDate());
  }
  return dates;
}
