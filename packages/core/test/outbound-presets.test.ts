import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAlerts } from '../src/alerts.js';
import type { AlertsConfig } from '../src/alerts.js';
import { outboundEventId } from '../src/outbound/events.js';
import { isFanoutCandidate } from '../src/outbound/fanout.js';
import {
  ALERTS_PRESET_TYPES,
  ALERTS_SIGNATURE_HEADER,
  alertPresetSubId,
  alertsPresetMatcher,
  legacyAlertsSignatureHeader,
  syncAlertPresetSubscriptions,
  toAlertPresetSubscriptions,
} from '../src/outbound/presets.js';
import type { AlertsPresetConfig } from '../src/outbound/presets.js';
import { createOutboundWorker } from '../src/outbound/worker.js';
import type {
  OutboundDeliveryRecord,
  OutboundEventRecord,
  OutboundSubscriptionRecord,
  RunRecord,
} from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';

const NOW = new Date('2026-08-16T12:00:00Z');
const HOUR = 3600 * 1000;

function presetMatchers() {
  return { alerts: alertsPresetMatcher };
}

function cfg(sub: OutboundSubscriptionRecord): AlertsPresetConfig {
  return sub.presetConfig as unknown as AlertsPresetConfig;
}

function runEvent(
  type: 'run.failed' | 'run.succeeded' | 'run.cancelled',
  over: { taskName?: string | null; fields?: Record<string, unknown> } = {},
): OutboundEventRecord {
  const taskName = over.taskName === undefined ? 'task-a' : over.taskName;
  const occurredAt = NOW;
  const run = {
    id: 'run-1',
    status: type.slice(4),
    attempt: 1,
    error: type === 'run.failed' ? 'boom' : type === 'run.cancelled' ? 'stopped' : null,
    startedAt: occurredAt.toISOString(),
    finishedAt: occurredAt.toISOString(),
    scheduleId: null,
  };
  return {
    id: outboundEventId(`${type}:run-1:1`),
    type,
    contractVersion: 1,
    occurredAt,
    taskName,
    scheduleId: null,
    externalId: null,
    runId: 'run-1',
    payload: {
      version: 1,
      event: type,
      type,
      timestamp: occurredAt.toISOString(),
      task: { name: taskName ?? 'task-a', runner: 'http' },
      run,
      ...(over.fields ?? {}),
    },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: occurredAt,
  };
}

function missedEvent(taskName = 'task-a'): OutboundEventRecord {
  return {
    id: outboundEventId(`schedule.missed:${taskName}:${NOW.toISOString()}`),
    type: 'schedule.missed',
    contractVersion: 1,
    occurredAt: NOW,
    taskName,
    scheduleId: 'sched-1',
    externalId: null,
    runId: null,
    payload: {
      version: 1,
      event: 'schedule.missed',
      type: 'schedule.missed',
      timestamp: NOW.toISOString(),
      task: { name: taskName, runner: 'http' },
      schedule: { id: 'sched-1', scheduledAt: NOW.toISOString(), delayMs: 5000 },
    },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: NOW,
  };
}

function syncFailedEvent(consecutiveFailures = 1): OutboundEventRecord {
  return {
    id: outboundEventId(`sync.failed:${consecutiveFailures}:${NOW.toISOString()}`),
    type: 'sync.failed',
    contractVersion: 1,
    occurredAt: NOW,
    taskName: null,
    scheduleId: null,
    externalId: null,
    runId: null,
    payload: {
      version: 1,
      event: 'sync.failed',
      type: 'sync.failed',
      timestamp: NOW.toISOString(),
      error: 'broken',
      consecutiveFailures,
    },
    fanoutDone: true,
    fanoutAttempts: 1,
    createdAt: NOW,
  };
}

function matchedSubs(presets: OutboundSubscriptionRecord[], event: OutboundEventRecord) {
  return presets.filter((sub) => isFanoutCandidate(sub, event, { presetMatchers: presetMatchers() }));
}

function webhookUrl(sub: OutboundSubscriptionRecord): string {
  return sub.url;
}

describe('alerts preset generation (task:6079, canon §23 C11)', () => {
  const base = (over: Partial<AlertsConfig> = {}): AlertsConfig => ({
    webhook: { url: 'https://alerts.test/hook', secret: 'legacy-secret', headers: { 'X-Ops': '1' }, timeoutMs: 4000 },
    ...over,
  });

  it('builds the root preset with defaults and canon fields', () => {
    const presets = toAlertPresetSubscriptions(
      { webhook: { url: 'https://alerts.test/hook' } },
      NOW,
    );
    expect(presets).toHaveLength(1);
    const root = presets[0]!;
    expect(root.id).toBe('alerts');
    expect(root.dedupKey).toBe('alerts');
    expect(root.preset).toBe('alerts');
    expect(root.taskNames).toBeNull();
    expect(root.externalIds).toBeNull();
    expect(root.fileManaged).toBe(true);
    expect(root.url).toBe('https://alerts.test/hook');
    expect(root.types).toEqual([...ALERTS_PRESET_TYPES]);
    expect(root.allowPrivate).toBe(true);
    expect(root.timeoutMs).toBeNull();
    expect(root.paused).toBe(false);
    expect(root.disabled).toBe(false);
    expect(cfg(root)).toMatchObject({
      on: ['failed'],
      onMissed: true,
      onStreak: 1,
      onSyncFailed: true,
      tasks: {},
      excludeTasks: [],
      legacySignature: false,
    });
    expect(root.secret).toMatch(/^whsec_[A-Za-z0-9+/]+=*$/);
    expect(Buffer.from(root.secret.slice('whsec_'.length), 'base64')).toHaveLength(32);
  });

  it('normalizes onStreak < 1 → 1 and carries configured fields', () => {
    for (const bad of [0, -2, 0.5]) {
      const [root] = toAlertPresetSubscriptions(base({ onStreak: bad }), NOW);
      expect(cfg(root!).onStreak).toBe(1);
    }
    const [root] = toAlertPresetSubscriptions(
      base({
        on: ['failed', 'succeeded', 'cancelled'],
        onMissed: false,
        onStreak: 3,
        onSyncFailed: false,
      }),
      NOW,
    );
    expect(cfg(root!)).toMatchObject({
      on: ['failed', 'succeeded', 'cancelled'],
      onMissed: false,
      onStreak: 3,
      onSyncFailed: false,
    });
    expect(root!.secret).toBe('legacy-secret');
    expect(cfg(root!).legacySignature).toBe(true);
    expect(root!.headers).toEqual({ 'X-Ops': '1' });
    expect(root!.timeoutMs).toBe(4000);
  });

  it('per-task webhook creates a separate preset alerts:<sha256(taskName)[:16]> and excludes the task from root', () => {
    const alerts: AlertsConfig = {
      on: ['failed'],
      onStreak: 2,
      webhook: { url: 'https://root.test/hook', secret: 'root-secret' },
      tasks: {
        crit: {
          webhook: { url: 'https://crit.test/hook' },
          on: ['failed', 'succeeded'],
          onStreak: 1,
          onMissed: false,
        },
        noisy: { on: ['failed'], onStreak: 3 },
      },
    };
    const presets = toAlertPresetSubscriptions(alerts, NOW);
    expect(presets).toHaveLength(2);
    const root = presets.find((p) => p.id === 'alerts')!;
    const crit = presets.find((p) => p.id === alertPresetSubId('crit'))!;
    expect(alertPresetSubId('crit')).toMatch(/^alerts:[0-9a-f]{16}$/);
    expect(crit).toBeDefined();
    expect(crit.taskNames).toEqual(['crit']);
    expect(crit.url).toBe('https://crit.test/hook');
    expect(crit.dedupKey).toBe(alertPresetSubId('crit'));
    expect(cfg(crit)).toMatchObject({
      on: ['failed', 'succeeded'],
      onStreak: 1,
      onMissed: false,
      onSyncFailed: true,
      legacySignature: false,
    });
    // crit has its own webhook → per-task sub and excluded from root; noisy stays in root overrides
    expect(cfg(root).excludeTasks).toEqual(['crit']);
    expect(cfg(root).tasks).toEqual({ noisy: { on: ['failed'], onStreak: 3 } });
    expect(cfg(root).onStreak).toBe(2);
  });

  it('clamps alerts.webhook.timeoutMs to [1000,60000] with a warning', () => {
    const logs: string[] = [];
    const [low] = toAlertPresetSubscriptions(
      { webhook: { url: 'https://a.test/h', timeoutMs: 500 } },
      NOW,
      (m) => logs.push(m),
    );
    expect(low!.timeoutMs).toBe(1000);
    expect(logs.some((l) => l.includes('timeoutMs'))).toBe(true);
    const logs2: string[] = [];
    const [high] = toAlertPresetSubscriptions(
      { webhook: { url: 'https://a.test/h', timeoutMs: 99999 } },
      NOW,
      (m) => logs2.push(m),
    );
    expect(high!.timeoutMs).toBe(60000);
    expect(logs2.some((l) => l.includes('timeoutMs'))).toBe(true);
    const logs3: string[] = [];
    const [ok] = toAlertPresetSubscriptions(
      { webhook: { url: 'https://a.test/h', timeoutMs: 5000 } },
      NOW,
      (m) => logs3.push(m),
    );
    expect(ok!.timeoutMs).toBe(5000);
    expect(logs3).toEqual([]);
  });

  it('silently drops reserved alert headers (case-insensitive)', () => {
    const [root] = toAlertPresetSubscriptions(
      {
        webhook: {
          url: 'https://a.test/h',
          headers: {
            'Content-Type': 'text/plain',
            Host: 'evil',
            'X-Sched-Signature-256': 'forged',
            'webhook-id': 'x',
            'User-Agent': 'evil',
            'X-Keep': 'yes',
          },
        },
      },
      NOW,
    );
    expect(root!.headers).toEqual({ 'X-Keep': 'yes' });
  });

  it('returns no presets without a webhook; per-task webhook alone still yields its preset', () => {
    expect(toAlertPresetSubscriptions(undefined, NOW)).toEqual([]);
    expect(toAlertPresetSubscriptions({ on: ['failed'] }, NOW)).toEqual([]);
    const only = toAlertPresetSubscriptions(
      { tasks: { solo: { webhook: { url: 'https://solo.test/h' } } } },
      NOW,
    );
    expect(only).toHaveLength(1);
    expect(only[0]!.id).toBe(alertPresetSubId('solo'));
  });
});

describe('alerts preset predicate (C11 parity)', () => {
  const rootPreset = (over: Partial<AlertsConfig> = {}) =>
    toAlertPresetSubscriptions(
      { webhook: { url: 'https://a.test/h' }, ...over },
      NOW,
    );

  it('run.failed: on gate + onStreak gate (1 = every failure, >1 = crossing only)', () => {
    const [every] = rootPreset({ on: ['failed'], onStreak: 1 });
    expect(matchedSubs([every!], runEvent('run.failed', { fields: { consecutiveFailures: 1 } }))).toHaveLength(1);
    expect(matchedSubs([every!], runEvent('run.failed', { fields: { consecutiveFailures: 2 } }))).toHaveLength(1);
    const [crossing] = rootPreset({ on: ['failed'], onStreak: 2 });
    expect(matchedSubs([crossing!], runEvent('run.failed', { fields: { consecutiveFailures: 1 } }))).toHaveLength(0);
    expect(matchedSubs([crossing!], runEvent('run.failed', { fields: { consecutiveFailures: 2 } }))).toHaveLength(1);
    expect(matchedSubs([crossing!], runEvent('run.failed', { fields: { consecutiveFailures: 3 } }))).toHaveLength(0);
    const [noFail] = rootPreset({ on: ['succeeded'] });
    expect(matchedSubs([noFail!], runEvent('run.failed', { fields: { consecutiveFailures: 1 } }))).toHaveLength(0);
  });

  it('run.succeeded/cancelled gated by on; previousFailures presence does not change the decision', () => {
    const [plain] = rootPreset({ on: ['failed'] });
    expect(matchedSubs([plain!], runEvent('run.succeeded', { fields: { previousFailures: 2 } }))).toHaveLength(0);
    const [withOk] = rootPreset({ on: ['failed', 'succeeded', 'cancelled'], onStreak: 2 });
    expect(
      matchedSubs([withOk!], runEvent('run.succeeded', { fields: { previousFailures: 2 } })),
    ).toHaveLength(1);
    expect(matchedSubs([withOk!], runEvent('run.succeeded'))).toHaveLength(1);
    expect(matchedSubs([withOk!], runEvent('run.cancelled'))).toHaveLength(1);
    const [onlyFail] = rootPreset({ on: ['failed'] });
    expect(matchedSubs([onlyFail!], runEvent('run.cancelled'))).toHaveLength(0);
  });

  it('schedule.missed follows onMissed; per-task overrides apply (field-wise, arrays replace)', () => {
    const presets = rootPreset({
      on: ['failed'],
      onMissed: true,
      tasks: { mute: { onMissed: false }, loud: { on: ['cancelled'] } },
    });
    expect(matchedSubs(presets, missedEvent('task-a'))).toHaveLength(1);
    expect(matchedSubs(presets, missedEvent('mute'))).toHaveLength(0);
    expect(matchedSubs(presets, missedEvent('loud'))).toHaveLength(1);
    const [off] = rootPreset({ onMissed: false });
    expect(matchedSubs([off!], missedEvent('task-a'))).toHaveLength(0);
    // per-task on replaces arrays: loud has on=['cancelled'] → failed does not match
    expect(matchedSubs(presets, runEvent('run.failed', { taskName: 'loud', fields: { consecutiveFailures: 1 } }))).toHaveLength(0);
    expect(matchedSubs(presets, runEvent('run.cancelled', { taskName: 'loud' }))).toHaveLength(1);
  });

  it('sync.failed: onSyncFailed + consecutiveFailures===1 only, root preset with taskName=null', () => {
    const [on] = rootPreset({ onSyncFailed: true });
    expect(matchedSubs([on!], syncFailedEvent(1))).toHaveLength(1);
    expect(matchedSubs([on!], syncFailedEvent(2))).toHaveLength(0);
    const [off] = rootPreset({ onSyncFailed: false });
    expect(matchedSubs([off!], syncFailedEvent(1))).toHaveLength(0);
  });

  it('per-task preset matches only its task; root excludes it (exactly one subscription)', () => {
    const presets = rootPreset({
      tasks: { crit: { webhook: { url: 'https://crit.test/h' } } },
    });
    const failedCrit = runEvent('run.failed', { taskName: 'crit', fields: { consecutiveFailures: 1 } });
    expect(matchedSubs(presets, failedCrit)).toHaveLength(1);
    expect(matchedSubs(presets, failedCrit)[0]!.id).toBe(alertPresetSubId('crit'));
    const failedOther = runEvent('run.failed', { taskName: 'other', fields: { consecutiveFailures: 1 } });
    expect(matchedSubs(presets, failedOther)).toHaveLength(1);
    expect(matchedSubs(presets, failedOther)[0]!.id).toBe('alerts');
    // sync.failed (taskName=null) goes to the root preset only
    const syncSubs = matchedSubs(presets, syncFailedEvent(1));
    expect(syncSubs).toHaveLength(1);
    expect(syncSubs[0]!.id).toBe('alerts');
  });

  it('other outbound event types never match the alerts preset', () => {
    const [root] = rootPreset();
    const orphaned = { ...runEvent('run.failed'), type: 'run.orphaned', payload: { ...(runEvent('run.failed').payload as object), type: 'run.orphaned' } };
    expect(matchedSubs([root!], orphaned as OutboundEventRecord)).toHaveLength(0);
  });
});

describe('golden parity: alerts preset vs createAlerts (AC3)', () => {
  interface LegacyPost {
    url: string;
    rawBody: string;
    body: Record<string, unknown>;
    headers: Record<string, string>;
  }

  function makeLegacy(config: AlertsConfig) {
    const posts: LegacyPost[] = [];
    const alerts = createAlerts(config, {
      sleep: async () => {},
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        const rawBody = String(init?.body ?? '{}');
        posts.push({
          url: String(url),
          rawBody,
          body: JSON.parse(rawBody) as Record<string, unknown>,
          headers: (init?.headers ?? {}) as Record<string, string>,
        });
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    return { alerts, posts };
  }

  function makeRun(status: 'failed' | 'succeeded' | 'cancelled', taskName: string): RunRecord {
    return {
      id: 'run-1',
      taskName,
      runner: 'http',
      status,
      data: null,
      result: null,
      error: status === 'failed' ? 'boom' : status === 'cancelled' ? 'stopped' : null,
      progress: null,
      log: null,
      artifacts: null,
      workerRef: null,
      attempt: 1,
      trigger: 'schedule',
      triggeredBy: null,
      scheduleId: null,
      temporary: false,
      retryOf: null,
      startedAt: NOW,
      finishedAt: NOW,
    };
  }

  /** Subset of the C3 payload that legacy createAlerts used to send (additive fields ignored). */
  function legacySubset(event: OutboundEventRecord): Record<string, unknown> {
    const payload = event.payload as Record<string, unknown>;
    if (event.type === 'schedule.missed') {
      return {
        version: 1,
        event: 'missed-slot',
        task: payload.task,
        schedule: payload.schedule,
      };
    }
    if (event.type === 'sync.failed') {
      return {
        version: 1,
        event: 'sync.failed',
        error: payload.error,
        consecutiveFailures: payload.consecutiveFailures,
      };
    }
    const run = payload.run as Record<string, unknown>;
    const legacyRun: Record<string, unknown> = {
      id: run.id,
      status: run.status,
      attempt: run.attempt,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
    };
    if (event.type !== 'run.succeeded') legacyRun.error = run.error;
    const out: Record<string, unknown> = {
      version: 1,
      event: event.type,
      task: payload.task,
      run: legacyRun,
    };
    if (payload.consecutiveFailures !== undefined) out.consecutiveFailures = payload.consecutiveFailures;
    if (payload.previousFailures !== undefined) out.previousFailures = payload.previousFailures;
    return out;
  }

  const configs: Array<{ name: string; config: AlertsConfig }> = [
    {
      name: 'defaults: on=failed, onStreak=1, no secret',
      config: { webhook: { url: 'https://alerts.test/hook' } },
    },
    {
      name: 'on=failed+succeeded+cancelled, onStreak=2, secret configured',
      config: {
        on: ['failed', 'succeeded', 'cancelled'],
        onStreak: 2,
        webhook: { url: 'https://alerts.test/hook', secret: 'shared-secret' },
      },
    },
    {
      name: 'onStreak=3 with per-task override (arrays replace)',
      config: {
        on: ['failed', 'succeeded'],
        onStreak: 3,
        webhook: { url: 'https://alerts.test/hook' },
        tasks: { t1: { onStreak: 2 }, t2: { on: ['cancelled'], onMissed: false } },
      },
    },
    {
      name: 'onStreak=0 normalizes to 1',
      config: {
        on: ['failed', 'succeeded'],
        onStreak: 0,
        webhook: { url: 'https://alerts.test/hook' },
      },
    },
    {
      name: 'silenced on=[] and onSyncFailed=false',
      config: {
        on: [],
        onMissed: false,
        onSyncFailed: false,
        webhook: { url: 'https://alerts.test/hook' },
      },
    },
    {
      name: 'per-task webhook routes to its own channel',
      config: {
        on: ['failed'],
        webhook: { url: 'https://root.test/hook', secret: 'root-secret' },
        tasks: {
          t1: { webhook: { url: 'https://crit.test/hook', secret: 'task-secret' }, on: ['failed', 'succeeded'] },
        },
      },
    },
  ];

  for (const { name, config } of configs) {
    it(`matrix parity: ${name}`, async () => {
      const { alerts, posts } = makeLegacy(config);
      const presets = toAlertPresetSubscriptions(config, NOW);

      for (const taskName of ['t1', 't2', 't3']) {
        for (const status of ['failed', 'succeeded', 'cancelled'] as const) {
          for (const previousFailures of [0, 1, 2, 3]) {
            const before = posts.length;
            await alerts.handleFinal(makeRun(status, taskName), { previousFailures });
            const legacyPosted = posts.length > before;

            const fields: Record<string, unknown> =
              status === 'failed'
                ? { consecutiveFailures: previousFailures + 1 }
                : status === 'succeeded' && previousFailures > 0
                  ? { previousFailures }
                  : {};
            const event = runEvent(`run.${status}`, { taskName, fields: { ...fields } });
            const matched = matchedSubs(presets, event);
            expect(matched.length, `${name} ${status} ${taskName} pf=${previousFailures}`).toBe(
              legacyPosted ? 1 : 0,
            );
            if (legacyPosted) {
              const post = posts[posts.length - 1]!;
              const sub = matched[0]!;
              expect(post.url).toBe(webhookUrl(sub));
              expect(legacySubset(event)).toMatchObject(post.body);
              // signature secret matches the routed channel's configured secret
              const configuredSecret = sub.preset === 'alerts' && sub.taskNames !== null
                ? config.tasks?.[taskName]?.webhook?.secret
                : config.tasks?.[taskName]?.webhook?.secret ?? config.webhook?.secret;
              if (configuredSecret === undefined) {
                expect(post.headers['X-Sched-Signature-256']).toBeUndefined();
                expect(legacyAlertsSignatureHeader(sub, post.rawBody)).toBeNull();
              } else {
                const expected = `sha256=${createHmac('sha256', configuredSecret).update(post.rawBody).digest('hex')}`;
                expect(post.headers['X-Sched-Signature-256']).toBe(expected);
                expect(legacyAlertsSignatureHeader(sub, post.rawBody)).toBe(post.headers['X-Sched-Signature-256']);
                expect(legacyAlertsSignatureHeader(sub, 'other-body')).not.toBe(post.headers['X-Sched-Signature-256']);
              }
            }
          }
        }

        // schedule.missed parity
        const beforeMissed = posts.length;
        await alerts.handleEvent({
          type: 'missed-slot',
          taskName,
          runner: 'http',
          scheduleId: 'sched-1',
          scheduledAt: NOW,
          delayMs: 5000,
        });
        const missedPosted = posts.length > beforeMissed;
        const missedSubs = matchedSubs(presets, missedEvent(taskName));
        expect(missedSubs.length, `${name} missed ${taskName}`).toBe(missedPosted ? 1 : 0);
        if (missedPosted) {
          const post = posts[posts.length - 1]!;
          expect(legacySubset(missedEvent(taskName))).toMatchObject(post.body);
        }
      }

      // sync.failed parity (global; dedupe at consecutiveFailures===1)
      for (const cf of [1, 2]) {
        const beforeSync = posts.length;
        await alerts.handleEvent({ type: 'sync-failed', error: 'broken', consecutiveFailures: cf });
        const posted = posts.length > beforeSync;
        const subs = matchedSubs(presets, syncFailedEvent(cf));
        expect(subs.length, `${name} sync ${cf}`).toBe(posted ? 1 : 0);
        if (posted) {
          expect(legacySubset(syncFailedEvent(cf))).toMatchObject(posts[posts.length - 1]!.body);
        }
      }
    });
  }
});

describe('worker legacy X-Sched-Signature-256 header (task:6079)', () => {
  let server: Server;
  let port: number;
  const received: Array<{ headers: IncomingMessage['headers']; body: string }> = [];

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(200);
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function deliverPreset(alerts: AlertsConfig) {
    const storage = new MemoryStorage();
    const [sub] = toAlertPresetSubscriptions(alerts, NOW);
    await storage.upsertOutboundSubscription(sub!);
    const event = runEvent('run.failed', { taskName: 'task-a', fields: { consecutiveFailures: 1 } });
    await storage.appendOutboundEvent(event);
    const delivery: OutboundDeliveryRecord = {
      id: 'dlv_preset',
      eventId: event.id,
      subscriptionId: sub!.id,
      status: 'pending',
      reason: null,
      attempts: 0,
      attemptLogSeq: 0,
      nextAttemptAt: NOW,
      leaseToken: null,
      leaseUntil: null,
      lastStatusCode: null,
      lastError: null,
      attemptLog: [],
      createdAt: NOW,
      resubmittedAt: null,
      resubmitCount: 0,
      finishedAt: null,
    };
    await storage.createOutboundDelivery(delivery);
    const worker = createOutboundWorker({ storage, now: () => NOW });
    await worker.tickOnce(NOW);
    return { sub: sub!, event, stored: (await storage.getOutboundDelivery('dlv_preset'))! };
  }

  it('adds the legacy header only when alerts.webhook.secret is configured (raw-string HMAC)', async () => {
    received.length = 0;
    const { stored, event } = await deliverPreset({
      webhook: { url: `http://127.0.0.1:${port}/hook`, secret: 'legacy-secret' },
    });
    expect(stored.status).toBe('delivered');
    expect(received).toHaveLength(1);
    const req = received[0]!;
    expect(req.body).toBe(JSON.stringify(event.payload));
    expect(req.headers[ALERTS_SIGNATURE_HEADER]).toBe(
      `sha256=${createHmac('sha256', 'legacy-secret').update(req.body).digest('hex')}`,
    );
    // standard webhook signature is present too
    expect(String(req.headers['webhook-signature'])).toMatch(/^v1,/);
  });

  it('omits the legacy header when the secret was generated (configured secret absent)', async () => {
    received.length = 0;
    const { stored, sub } = await deliverPreset({
      webhook: { url: `http://127.0.0.1:${port}/hook` },
    });
    expect(stored.status).toBe('delivered');
    expect(cfg(sub).legacySignature).toBe(false);
    const req = received[0]!;
    expect(req.headers[ALERTS_SIGNATURE_HEADER]).toBeUndefined();
    expect(String(req.headers['webhook-signature'])).toMatch(/^v1,/);
  });
});

describe('syncAlertPresetSubscriptions (task:6079, C11/C12)', () => {
  const alertsCfg = (over: Partial<AlertsConfig> = {}): AlertsConfig => ({
    webhook: { url: 'https://alerts.test/hook', secret: 'root-secret' },
    ...over,
  });

  it('creates root + per-task presets and stays idempotent (generated secret stable, createdAt kept)', async () => {
    const storage = new MemoryStorage();
    const config = alertsCfg({
      tasks: { crit: { webhook: { url: 'https://crit.test/hook' } } },
    });
    await syncAlertPresetSubscriptions(storage, config, NOW);
    const root = (await storage.getOutboundSubscription('alerts'))!;
    const crit = (await storage.getOutboundSubscription(alertPresetSubId('crit')))!;
    expect(root.fileManaged).toBe(true);
    expect(root.preset).toBe('alerts');
    expect(crit.taskNames).toEqual(['crit']);
    expect(crit.secret).toMatch(/^whsec_/); // generated, no configured task secret
    expect(crit.createdAt).toEqual(NOW);

    // a stored row with older createdAt/lastDeliveredAt survives re-sync; generated secret is not rotated
    const older = new Date(NOW.getTime() - 5 * HOUR);
    const later = new Date(NOW.getTime() + HOUR);
    await storage.upsertOutboundSubscription({
      ...crit,
      createdAt: older,
      lastDeliveredAt: new Date(NOW.getTime() - HOUR),
    });
    await syncAlertPresetSubscriptions(storage, config, later);
    const critAgain = (await storage.getOutboundSubscription(alertPresetSubId('crit')))!;
    expect(critAgain.createdAt).toEqual(older);
    expect(critAgain.lastDeliveredAt).toEqual(new Date(NOW.getTime() - HOUR));
    expect(critAgain.secret).toBe(crit.secret); // generated secret stable across syncs
    expect(critAgain.previousSecret).toBeNull();
  });

  it('rotates a configured secret change (previousSecret 24h) and updates url/fields', async () => {
    const storage = new MemoryStorage();
    await syncAlertPresetSubscriptions(storage, alertsCfg(), NOW);
    await syncAlertPresetSubscriptions(
      storage,
      alertsCfg({ webhook: { url: 'https://alerts2.test/hook', secret: 'new-secret' }, onStreak: 2 }),
      new Date(NOW.getTime() + HOUR),
    );
    const root = (await storage.getOutboundSubscription('alerts'))!;
    expect(root.url).toBe('https://alerts2.test/hook');
    expect(root.secret).toBe('new-secret');
    expect(root.previousSecret).toBe('root-secret');
    expect(root.previousSecretExpiresAt).toEqual(new Date(NOW.getTime() + HOUR + 24 * HOUR));
    expect(cfg(root).onStreak).toBe(2);
  });

  it('removed alerts/presets → sync-disabled + pending cancelled; returning lifts it with enabledAt=now; runtime untouched', async () => {
    const storage = new MemoryStorage();
    await syncAlertPresetSubscriptions(storage, alertsCfg(), NOW);
    await storage.upsertOutboundSubscription({
      id: 'sub_runtime',
      url: 'https://rt.test/hook',
      secret: `whsec_${Buffer.alloc(32, 2).toString('base64')}`,
      previousSecret: null,
      previousSecretExpiresAt: null,
      types: ['run.failed'],
      taskNames: null,
      externalIds: null,
      headers: null,
      allowPrivate: false,
      timeoutMs: null,
      paused: false,
      disabled: false,
      disabledBy: null,
      disabledAt: null,
      enabledAt: NOW,
      lastDeliveredAt: null,
      preset: null,
      presetConfig: null,
      fileManaged: false,
      dedupKey: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const ev = runEvent('run.failed', { fields: { consecutiveFailures: 1 } });
    const eventId = ev.id;
    await storage.appendOutboundEvent(ev);
    await storage.createOutboundDelivery({
      id: 'dlv_alerts_pending',
      eventId,
      subscriptionId: 'alerts',
      status: 'pending',
      reason: null,
      attempts: 0,
      attemptLogSeq: 0,
      nextAttemptAt: NOW,
      leaseToken: null,
      leaseUntil: null,
      lastStatusCode: null,
      lastError: null,
      attemptLog: [],
      createdAt: NOW,
      resubmittedAt: null,
      resubmitCount: 0,
      finishedAt: null,
    });

    await syncAlertPresetSubscriptions(storage, undefined, NOW);
    const gone = (await storage.getOutboundSubscription('alerts'))!;
    expect(gone.disabled).toBe(true);
    expect(gone.disabledBy).toBe('sync');
    const cancelled = (await storage.getOutboundDelivery('dlv_alerts_pending'))!;
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.reason).toBe('subscription-disabled');
    expect((await storage.getOutboundSubscription('sub_runtime'))!.disabled).toBe(false);

    await syncAlertPresetSubscriptions(storage, alertsCfg(), new Date(NOW.getTime() + HOUR));
    const back = (await storage.getOutboundSubscription('alerts'))!;
    expect(back.disabled).toBe(false);
    expect(back.disabledBy).toBeNull();
    expect(back.enabledAt).toEqual(new Date(NOW.getTime() + HOUR));
  });

  it('operator-disabled preset stays operator-disabled when config changes', async () => {
    const storage = new MemoryStorage();
    await syncAlertPresetSubscriptions(storage, alertsCfg(), NOW);
    await storage.updateOutboundSubscription('alerts', {
      expect: { disabled: false },
      patch: { disabled: true, disabledBy: 'operator', disabledAt: NOW },
    });
    await syncAlertPresetSubscriptions(
      storage,
      alertsCfg({ webhook: { url: 'https://new.test/hook', secret: 'root-secret' } }),
      NOW,
    );
    const root = (await storage.getOutboundSubscription('alerts'))!;
    expect(root.disabled).toBe(true);
    expect(root.disabledBy).toBe('operator');
  });
});
