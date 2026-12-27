import type { ScheduleRow } from './adapter.js';

export function formatStamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${d.toISOString().slice(0, 19).replace('T', ' ')}Z`;
}

export function formatRule(schedule: ScheduleRow): string {
  const s = schedule.schedule;
  if (s.kind === 'cron') return s.cron;
  if (s.kind === 'interval') return `every ${s.ms}ms`;
  return `once at ${formatStamp(String(s.at))}`;
}

/** Wall-clock date and time of an instant in a timezone: date "YYYY-MM-DD", time "HH:MM". */
export function wallClock(iso: string, tz: string): { date: string; time: string } | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  for (const zone of [tz || 'UTC', 'UTC']) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(d);
      const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
      return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
    } catch {
      /* unknown zone: fall back to UTC */
    }
  }
  return null;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
