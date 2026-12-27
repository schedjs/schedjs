import { describe, expect, it } from 'vitest';
import {
  RUN_STATUSES,
  clampProgress,
  runStatusTone,
  attemptOf,
  isRetry,
  isRunStatus,
  isTerminalStatus,
  statusLabel,
} from '../src/index.js';

describe('run statuses (headless)', () => {
  it('exposes the five sched run statuses in contract order', () => {
    expect(RUN_STATUSES).toEqual(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
  });

  it('isRunStatus accepts only the five statuses', () => {
    for (const s of RUN_STATUSES) expect(isRunStatus(s)).toBe(true);
    expect(isRunStatus('done')).toBe(false);
    expect(isRunStatus('')).toBe(false);
    expect(isRunStatus(undefined)).toBe(false);
    expect(isRunStatus(42)).toBe(false);
  });

  it('statusLabel returns a human label for every status', () => {
    expect(statusLabel('queued')).toBe('Queued');
    expect(statusLabel('running')).toBe('Running');
    expect(statusLabel('succeeded')).toBe('Succeeded');
    expect(statusLabel('failed')).toBe('Failed');
    expect(statusLabel('cancelled')).toBe('Cancelled');
  });

  it('isTerminalStatus is true only for finished statuses', () => {
    expect(isTerminalStatus('queued')).toBe(false);
    expect(isTerminalStatus('running')).toBe(false);
    expect(isTerminalStatus('succeeded')).toBe(true);
    expect(isTerminalStatus('failed')).toBe(true);
    expect(isTerminalStatus('cancelled')).toBe(true);
  });

  it('attemptOf defaults to 1 and honours explicit attempts', () => {
    expect(attemptOf({})).toBe(1);
    expect(attemptOf({ attempt: 1 })).toBe(1);
    expect(attemptOf({ attempt: 3 })).toBe(3);
    expect(attemptOf({ attempt: 0 })).toBe(1);
  });

  it('isRetry is true when retryOf is present or attempt > 1', () => {
    expect(isRetry({})).toBe(false);
    expect(isRetry({ attempt: 1 })).toBe(false);
    expect(isRetry({ attempt: 2 })).toBe(true);
    expect(isRetry({ retryOf: 'run-1' })).toBe(true);
    expect(isRetry({ retryOf: '' })).toBe(false);
  });
});

describe('run status tone and progress', () => {
  it('maps each status to a semantic tone', () => {
    expect(runStatusTone('queued')).toBe('muted');
    expect(runStatusTone('running')).toBe('info');
    expect(runStatusTone('succeeded')).toBe('success');
    expect(runStatusTone('failed')).toBe('error');
    expect(runStatusTone('cancelled')).toBe('neutral');
  });

  it('clamps progress into 0..100 and rejects non-numbers', () => {
    expect(clampProgress(0)).toBe(0);
    expect(clampProgress(42.6)).toBe(43);
    expect(clampProgress(150)).toBe(100);
    expect(clampProgress(-5)).toBe(0);
    expect(clampProgress(undefined)).toBeNull();
    expect(clampProgress(Number.NaN)).toBeNull();
  });
});
