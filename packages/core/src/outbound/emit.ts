import type { Storage } from '../storage.js';
import type { OutboundEventRecord } from '../types.js';
import { OUTBOUND_EVENTS } from './events.js';
import type { OutboundEventDefinition, OutboundEventFields, OutboundEventType } from './events.js';

export type { OutboundEventFields } from './events.js';

export interface OutboundEmitOptions {
  /** Beacon sink: the event is appended here (appendOutboundEvent). */
  storage: Pick<Storage, 'appendOutboundEvent'>;
  /** false → the whole outbound layer is off: emit is a no-op (requirements:266). Default: true. */
  enabled?: boolean;
  /** Fanout hook (task:6072); absent → the event is only appended. */
  fanout?: (event: OutboundEventRecord) => void | Promise<void>;
  /** Wake the delivery worker in-process (task:6073); a hint, never a failure. */
  nudge?: () => void;
  now?: () => Date;
  log?: (message: string) => void;
  /** Append backoff schedule (canon C4: 3 attempts = 100 ms, 500 ms between). */
  retryDelaysMs?: number[];
}

export interface OutboundEmitter {
  readonly enabled: boolean;
  emit<T extends OutboundEventType>(type: T, fields: OutboundEventFields<T>): Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Outbound emit (canon §23 C4): build the canonical draft from the registry →
 * append (3 attempts, 100/500 ms backoff) → fanout hook → nudge. Never throws:
 * an outbound problem is an observability problem, never an engine failure.
 */
export function createOutboundEmitter(options: OutboundEmitOptions): OutboundEmitter {
  const enabled = options.enabled ?? true;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string) => console.error(message));
  const delays = options.retryDelaysMs ?? [100, 500];

  // FIFO append queue: events land in the order they were emitted (pause before
  // resume, run.started before its terminal), even when the caller does not
  // await (engine.pause() is sync).
  let queue: Promise<void> = Promise.resolve();

  function emit<T extends OutboundEventType>(type: T, fields: OutboundEventFields<T>): Promise<void> {
    const run = queue.then(() => deliver(type, fields));
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function deliver<T extends OutboundEventType>(type: T, fields: OutboundEventFields<T>): Promise<void> {
    if (!enabled) return;
    const definition = OUTBOUND_EVENTS[type] as unknown as OutboundEventDefinition<OutboundEventFields<T>>;
    let record: OutboundEventRecord;
    try {
      const draft = definition.build(fields);
      record = {
        id: draft.id,
        type: draft.type,
        contractVersion: draft.contractVersion,
        occurredAt: draft.occurredAt,
        taskName: draft.taskName,
        scheduleId: draft.scheduleId,
        externalId: draft.externalId,
        runId: draft.runId,
        payload: draft.payload,
        fanoutDone: false,
        fanoutAttempts: 0,
        createdAt: now(),
      };
    } catch (err) {
      log(`sched: outbound ${type} build failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        await options.storage.appendOutboundEvent(record);
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (attempt === delays.length) {
          log(`sched: outbound ${type} append failed after ${attempt + 1} attempts: ${message}`);
          return;
        }
        await sleep(delays[attempt]!);
      }
    }
    if (options.fanout) {
      try {
        await options.fanout(record);
      } catch (err) {
        log(`sched: outbound ${type} fanout failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    try {
      options.nudge?.();
    } catch {
      // a wake-up hint is best-effort by definition
    }
  }

  return { enabled, emit };
}
