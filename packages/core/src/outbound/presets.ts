import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { AlertsConfig, WebhookChannelConfig } from '../alerts.js';
import type { Storage } from '../storage.js';
import type { OutboundEventRecord, OutboundSubscriptionRecord } from '../types.js';
import { RESERVED_HEADERS } from './ssrf.js';

/**
 * alerts → outbound preset subscriptions (canon §23 C11, requirements:268
 * AC3/AC4). The legacy `createAlerts` stays as the embedded, storage-less
 * export; the daemon uses this durable layer instead.
 *
 * Root preset `alerts` (taskNames=null) carries merged per-task overrides in
 * `presetConfig.tasks`; a task with its own `webhook` gets a separate preset
 * `alerts:<sha256(taskName)[:16]>` (taskNames=[taskName]) and is listed in the
 * root's `excludeTasks`, so an event lands in exactly one preset subscription.
 * The preset predicate mirrors `createAlerts` decision-for-decision.
 */

export const ALERTS_PRESET_TYPES = [
  'run.failed',
  'run.succeeded',
  'run.cancelled',
  'schedule.missed',
  'sync.failed',
] as const;

export const ALERTS_SIGNATURE_HEADER = 'x-sched-signature-256';

const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 60000;
const ROTATION_TTL_MS = 24 * 60 * 60 * 1000;

export interface AlertsPresetTaskOverride {
  on?: string[];
  onMissed?: boolean;
  onStreak?: number;
}

export interface AlertsPresetConfig {
  on: string[];
  onMissed: boolean;
  onStreak: number;
  onSyncFailed: boolean;
  tasks: Record<string, AlertsPresetTaskOverride>;
  excludeTasks: string[];
  /** true only when the alerts config supplied its own secret (legacy header). */
  legacySignature: boolean;
}

/** Per-task preset subscription id/dedupKey: `alerts:<sha256(taskName)[:16]>`. */
export function alertPresetSubId(taskName: string): string {
  return `alerts:${createHash('sha256').update(taskName).digest('hex').slice(0, 16)}`;
}

function normalizeStreak(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  const n = Math.floor(value);
  return n < 1 ? 1 : n;
}

function generateSecret(): string {
  return `whsec_${randomBytes(32).toString('base64')}`;
}

function sanitizeHeaders(headers: Record<string, string> | undefined): Record<string, string> | null {
  if (!headers) return null;
  const reserved = new Set<string>(RESERVED_HEADERS);
  const seen = new Set<string>();
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== 'string') continue;
    const lower = name.toLowerCase();
    if (reserved.has(lower)) continue; // legacy alerts headers: silently dropped
    if (seen.has(lower)) continue; // case-duplicate: keep the first
    seen.add(lower);
    out[name] = value;
  }
  return Object.keys(out).length === 0 ? null : out;
}

function sanitizeTimeout(
  webhook: WebhookChannelConfig,
  where: string,
  log: (message: string) => void,
): number | null {
  const raw = webhook.timeoutMs;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const clamped = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.trunc(raw)));
  if (clamped !== raw) {
    log(`sched: alerts ${where}: timeoutMs ${raw} is outside ${MIN_TIMEOUT_MS}..${MAX_TIMEOUT_MS}, clamped to ${clamped}`);
  }
  return clamped;
}

function webhookSecret(webhook: WebhookChannelConfig): { secret: string; configured: boolean } {
  const configured = typeof webhook.secret === 'string' && webhook.secret.length > 0;
  return { secret: configured ? webhook.secret! : generateSecret(), configured };
}

function basePreset(
  id: string,
  webhook: WebhookChannelConfig,
  taskNames: string[] | null,
  presetConfig: AlertsPresetConfig,
  where: string,
  now: Date,
  log: (message: string) => void,
): OutboundSubscriptionRecord {
  const { secret } = webhookSecret(webhook);
  return {
    id,
    url: webhook.url,
    secret,
    previousSecret: null,
    previousSecretExpiresAt: null,
    types: [...ALERTS_PRESET_TYPES],
    taskNames,
    externalIds: null,
    headers: sanitizeHeaders(webhook.headers),
    // Legacy alerts (operator-owned tasks.json block) accepted any URL,
    // including localhost — keep that behaviour for the preset layer.
    allowPrivate: true,
    timeoutMs: sanitizeTimeout(webhook, where, log),
    paused: false,
    disabled: false,
    disabledBy: null,
    disabledAt: null,
    enabledAt: now,
    lastDeliveredAt: null,
    preset: 'alerts',
    presetConfig: { ...presetConfig },
    fileManaged: true,
    dedupKey: id,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Build the desired file-managed preset subscriptions from an alerts config
 * (canon §23 C11): root `alerts` (taskNames=null) + per-task
 * `alerts:<sha256(taskName)[:16]>` for every task with its own webhook.
 */
export function toAlertPresetSubscriptions(
  alerts: AlertsConfig | undefined,
  now: Date,
  log: (message: string) => void = (message) => console.warn(message),
): OutboundSubscriptionRecord[] {
  if (!alerts) return [];
  const out: OutboundSubscriptionRecord[] = [];
  const rootOn = alerts.on ?? ['failed'];
  const rootOnMissed = alerts.onMissed ?? true;
  const rootOnStreak = normalizeStreak(alerts.onStreak ?? 1);
  const rootOnSyncFailed = alerts.onSyncFailed ?? true;

  const overrides: Record<string, AlertsPresetTaskOverride> = {};
  const excludeTasks: string[] = [];
  const taskEntries = Object.entries(alerts.tasks ?? {});
  for (const [taskName, task] of taskEntries) {
    if (task.webhook && typeof task.webhook.url === 'string') {
      excludeTasks.push(taskName);
      continue;
    }
    const override: AlertsPresetTaskOverride = {};
    if (task.on !== undefined) override.on = [...task.on];
    if (task.onMissed !== undefined) override.onMissed = task.onMissed;
    if (task.onStreak !== undefined) override.onStreak = normalizeStreak(task.onStreak);
    overrides[taskName] = override;
  }

  if (alerts.webhook && typeof alerts.webhook.url === 'string') {
    const rootCfg: AlertsPresetConfig = {
      on: [...rootOn],
      onMissed: rootOnMissed,
      onStreak: rootOnStreak,
      onSyncFailed: rootOnSyncFailed,
      tasks: overrides,
      excludeTasks,
      legacySignature: typeof alerts.webhook.secret === 'string' && alerts.webhook.secret.length > 0,
    };
    out.push(basePreset('alerts', alerts.webhook, null, rootCfg, 'alerts.webhook', now, log));
  }

  for (const [taskName, task] of taskEntries) {
    if (!task.webhook || typeof task.webhook.url !== 'string') continue;
    const effectiveOn = task.on ?? rootOn;
    const effectiveOnMissed = task.onMissed ?? rootOnMissed;
    const effectiveOnStreak = normalizeStreak(task.onStreak ?? rootOnStreak);
    const id = alertPresetSubId(taskName);
    const cfg: AlertsPresetConfig = {
      on: [...effectiveOn],
      onMissed: effectiveOnMissed,
      onStreak: effectiveOnStreak,
      onSyncFailed: rootOnSyncFailed,
      tasks: {},
      excludeTasks: [],
      legacySignature: typeof task.webhook.secret === 'string' && task.webhook.secret.length > 0,
    };
    out.push(basePreset(id, task.webhook, [taskName], cfg, `alerts.tasks.${taskName}.webhook`, now, log));
  }
  return out;
}

/**
 * Preset predicate interface for fanout (canon §23 C11/D11): mirrors
 * createAlerts decision-for-decision — run.failed onStreak gate,
 * run.succeeded/cancelled by `on`, schedule.missed by `onMissed`,
 * sync.failed by `onSyncFailed` with the consecutiveFailures===1 dedupe.
 */
export function alertsPresetMatcher(
  event: OutboundEventRecord,
  subscription: OutboundSubscriptionRecord,
): boolean {
  if (subscription.preset !== 'alerts') return false;
  const cfg = subscription.presetConfig as unknown as Partial<AlertsPresetConfig> | null;
  if (!cfg || typeof cfg !== 'object') return false;
  const payload = (event.payload ?? {}) as Record<string, unknown>;

  if (event.type === 'sync.failed') {
    const onSyncFailed = cfg.onSyncFailed ?? true;
    return onSyncFailed && payload.consecutiveFailures === 1;
  }

  if (
    event.type !== 'run.failed' &&
    event.type !== 'run.succeeded' &&
    event.type !== 'run.cancelled' &&
    event.type !== 'schedule.missed'
  ) {
    return false;
  }

  const taskRef = payload.task as { name?: unknown } | undefined;
  const taskName = typeof taskRef?.name === 'string' ? taskRef.name : null;
  if (taskName === null) return false;
  const excluded = Array.isArray(cfg.excludeTasks) ? cfg.excludeTasks : [];
  if (excluded.includes(taskName)) return false;
  const override = cfg.tasks?.[taskName];
  const on: string[] = override?.on ?? cfg.on ?? ['failed'];
  const onMissed = override?.onMissed ?? cfg.onMissed ?? true;
  const onStreak = normalizeStreak(override?.onStreak ?? cfg.onStreak ?? 1);

  if (event.type === 'schedule.missed') return onMissed;
  if (event.type === 'run.cancelled') return on.includes('cancelled');
  if (event.type === 'run.succeeded') return on.includes('succeeded');
  // run.failed: on gate + onStreak gate (1 = every failure, >1 = crossing only)
  if (!on.includes('failed')) return false;
  const consecutive =
    typeof payload.consecutiveFailures === 'number' ? payload.consecutiveFailures : 1;
  return onStreak > 1 ? consecutive === onStreak : true;
}

/**
 * Legacy alerts signature header: only for alerts preset subscriptions whose
 * alerts config supplied a secret, HMAC over the raw body with the secret
 * string as UTF-8 (createAlerts behaviour). Null → header must be omitted.
 */
export function legacyAlertsSignatureHeader(
  subscription: OutboundSubscriptionRecord,
  body: string,
): string | null {
  if (subscription.preset !== 'alerts') return null;
  const cfg = subscription.presetConfig as unknown as Partial<AlertsPresetConfig> | null;
  if (!cfg?.legacySignature) return null;
  if (typeof subscription.secret !== 'string' || subscription.secret.length === 0) return null;
  return `sha256=${createHmac('sha256', subscription.secret).update(body).digest('hex')}`;
}

/**
 * Reconcile alerts preset subscriptions with the alerts config (canon C11/C12):
 * upsert fields, preserve createdAt/lastDeliveredAt, rotate a configured
 * secret change (previousSecret 24h, one retry then log+skip), keep a generated
 * secret stable across syncs, removed presets → disabledBy:'sync' + pending
 * cancelled, returning → lift sync-disable with enabledAt=now, operator stop
 * untouched, runtime rows untouched.
 */
export async function syncAlertPresetSubscriptions(
  storage: Storage,
  alerts: AlertsConfig | undefined,
  now: Date,
  log: (message: string) => void = (message) => console.warn(message),
): Promise<void> {
  const desired = toAlertPresetSubscriptions(alerts, now, log);
  const desiredIds = new Set(desired.map((s) => s.id));
  const existing = await storage.listOutboundSubscriptions();

  for (const cur of existing) {
    if (!cur.fileManaged || cur.preset !== 'alerts') continue;
    if (desiredIds.has(cur.id)) continue;
    if (cur.disabled) continue;
    const won = await storage.updateOutboundSubscription(cur.id, {
      expect: { disabled: false },
      patch: { disabled: true, disabledBy: 'sync', disabledAt: now, updatedAt: now },
    });
    if (won) {
      await storage.cancelPendingOutboundDeliveries({
        subscriptionId: cur.id,
        now,
        reason: 'subscription-disabled',
      });
    }
  }

  for (const raw of desired) {
    const cur = await storage.getOutboundSubscription(raw.id);
    if (!cur) {
      await storage.upsertOutboundSubscription(raw);
      continue;
    }
    if (!cur.fileManaged) continue; // runtime row with a colliding id — never touched
    if (cur.preset !== 'alerts') continue; // an explicit subscriptions[] row owns this id

    const desiredCfg = raw.presetConfig as unknown as AlertsPresetConfig;
    let decl = raw;
    if (!desiredCfg.legacySignature) {
      // generated whsec_ secret: keep the stored one so re-sync never rotates it
      decl = {
        ...raw,
        secret: cur.secret,
        previousSecret: cur.previousSecret,
        previousSecretExpiresAt: cur.previousSecretExpiresAt,
      };
    }
    const secretChanged = cur.secret !== decl.secret;
    if (secretChanged) {
      let rotated = await storage.rotateOutboundSecret(cur.id, {
        expectSecret: cur.secret,
        newSecret: decl.secret,
        previousSecret: cur.secret,
        previousSecretExpiresAt: new Date(now.getTime() + ROTATION_TTL_MS),
        updatedAt: now,
      });
      if (!rotated) {
        const fresh = await storage.getOutboundSubscription(cur.id);
        if (fresh && fresh.secret !== decl.secret) {
          rotated = await storage.rotateOutboundSecret(cur.id, {
            expectSecret: fresh.secret,
            newSecret: decl.secret,
            previousSecret: fresh.secret,
            previousSecretExpiresAt: new Date(now.getTime() + ROTATION_TTL_MS),
            updatedAt: now,
          });
        } else if (fresh) {
          rotated = true;
        }
      }
      if (!rotated) {
        log(`sched: outbound preset ${cur.id}: secret rotation CAS conflict — skip`);
        continue;
      }
    }

    const patch: Partial<Omit<OutboundSubscriptionRecord, 'id' | 'createdAt'>> = {
      url: decl.url,
      types: decl.types,
      taskNames: decl.taskNames,
      externalIds: null,
      headers: decl.headers,
      allowPrivate: decl.allowPrivate,
      timeoutMs: decl.timeoutMs,
      paused: decl.paused,
      preset: 'alerts',
      presetConfig: decl.presetConfig,
      fileManaged: true,
      dedupKey: decl.dedupKey,
      updatedAt: now,
    };
    if (cur.disabled) {
      const syncDisabled = cur.disabledBy === 'sync';
      const autoGoneRecover =
        (cur.disabledBy === 'auto' || cur.disabledBy === 'gone') &&
        (cur.url !== decl.url || secretChanged);
      if (syncDisabled || autoGoneRecover) {
        patch.disabled = false;
        patch.disabledBy = null;
        patch.disabledAt = null;
        patch.enabledAt = now;
      }
    }
    await storage.updateOutboundSubscription(cur.id, { patch });
  }
}
