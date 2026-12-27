import { describe, expect, it } from 'vitest';
import { describeCron, isValidTimezone, nextRuns, validateCron } from '../src/index.js';

const FROM = new Date('2026-01-01T00:00:00Z');

describe('validateCron', () => {
  it('accepts a valid 5-field cron expression', () => {
    expect(validateCron('*/15 * * * *')).toEqual({ ok: true });
    expect(validateCron('0 9 * * 1-5')).toEqual({ ok: true });
  });

  it('rejects an invalid expression with a readable error', () => {
    const res = validateCron('not a cron');
    expect(res.ok).toBe(false);
    expect(res.error).toBeTypeOf('string');
    expect(res.error!.length).toBeGreaterThan(0);
    expect(validateCron('61 * * * *').ok).toBe(false);
  });

  it('rejects an empty expression', () => {
    const res = validateCron('   ');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/empty/i);
  });

  it('rejects an unknown timezone', () => {
    const res = validateCron('0 9 * * *', { timezone: 'Not/AZone' });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/timezone/i);
  });

  it('isValidTimezone knows IANA zones', () => {
    expect(isValidTimezone('UTC')).toBe(true);
    expect(isValidTimezone('Europe/Moscow')).toBe(true);
    expect(isValidTimezone('Not/AZone')).toBe(false);
  });
});

describe('describeCron', () => {
  it('describes the common shapes in human text', () => {
    expect(describeCron('* * * * *')).toBe('Every minute');
    expect(describeCron('*/15 * * * *')).toBe('Every 15 minutes');
    expect(describeCron('0 * * * *')).toBe('Every hour at :00');
    expect(describeCron('0 9 * * *')).toBe('Every day at 09:00');
    expect(describeCron('30 6 * * 1-5')).toBe('Weekdays at 06:30');
    expect(describeCron('0 12 * * 0')).toBe('Sundays at 12:00');
  });

  it('falls back to the raw expression for complex shapes', () => {
    expect(describeCron('1,7 3-5 1,15 * *')).toBe('Cron 1,7 3-5 1,15 * *');
  });
});

describe('nextRuns', () => {
  it('returns N upcoming dates', () => {
    const dates = nextRuns('*/15 * * * *', { count: 3, timezone: 'UTC', from: FROM });
    expect(dates.map((d) => d.toISOString())).toEqual([
      '2026-01-01T00:15:00.000Z',
      '2026-01-01T00:30:00.000Z',
      '2026-01-01T00:45:00.000Z',
    ]);
  });

  it('defaults count to 5', () => {
    expect(nextRuns('0 * * * *', { timezone: 'UTC', from: FROM })).toHaveLength(5);
  });

  it('changing the timezone changes the resulting instants', () => {
    const utc = nextRuns('0 9 * * *', { count: 1, timezone: 'UTC', from: FROM })[0]!;
    const msk = nextRuns('0 9 * * *', { count: 1, timezone: 'Europe/Moscow', from: FROM })[0]!;
    expect(utc.toISOString()).toBe('2026-01-01T09:00:00.000Z');
    expect(msk.toISOString()).toBe('2026-01-01T06:00:00.000Z');
  });

  it('throws a readable error on an invalid expression', () => {
    expect(() => nextRuns('bad cron', { timezone: 'UTC', from: FROM })).toThrow();
  });
});
