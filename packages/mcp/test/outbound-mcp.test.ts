import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createAdminApi } from '@schedjs/admin-api';
import { createSqliteStorage } from '@schedjs/core';
import { AdminApiClient } from '../src/client.js';
import { MUTATIONS, TOOL_DEFS, runTool } from '../src/tools.js';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((c) => c()));
});

async function start() {
  const storage = createSqliteStorage(new DatabaseSync(':memory:'));
  const api = createAdminApi({
    engine: { triggerTask: async () => null, retryRun: async () => null, cancelRun: async () => null } as never,
    storage,
    auth: { mode: 'none' },
  });
  const port = await api.listen(0);
  closers.push(() => api.close());
  const client = new AdminApiClient(`http://127.0.0.1:${port}`);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const text = await runTool(client, name, args);
    return JSON.parse(text);
  };
  return { call, client, storage };
}

const OUTBOUND_TOOLS = [
  'list_outbound_subscriptions',
  'get_outbound_subscription',
  'create_outbound_subscription',
  'update_outbound_subscription',
  'delete_outbound_subscription',
  'outbound_subscription_action',
  'list_outbound_event_types',
  'list_outbound_events',
  'get_outbound_event',
  'list_outbound_deliveries',
  'get_outbound_delivery',
  'outbound_stats',
  'resubmit_outbound_delivery',
  'discard_outbound_delivery',
];

const OUTBOUND_MUTATIONS = [
  'create_outbound_subscription',
  'update_outbound_subscription',
  'delete_outbound_subscription',
  'outbound_subscription_action',
  'resubmit_outbound_delivery',
  'discard_outbound_delivery',
];

describe('MCP outbound webhook tools (task:6082, canon C14)', () => {
  it('exactly 14 outbound tools registered; mutations marked, reads not; client methods exist', async () => {
    const registered = TOOL_DEFS.map((d) => d.name).filter((n) => n.includes('outbound'));
    expect(registered.sort()).toEqual([...OUTBOUND_TOOLS].sort());
    expect([...MUTATIONS].filter((n) => n.includes('outbound')).sort()).toEqual([...OUTBOUND_MUTATIONS].sort());
    for (const read of OUTBOUND_TOOLS.filter((n) => !OUTBOUND_MUTATIONS.includes(n))) {
      expect(MUTATIONS.has(read)).toBe(false);
    }
    const methods: Record<string, string> = {
      list_outbound_subscriptions: 'listOutboundSubscriptions',
      get_outbound_subscription: 'getOutboundSubscription',
      create_outbound_subscription: 'createOutboundSubscription',
      update_outbound_subscription: 'updateOutboundSubscription',
      delete_outbound_subscription: 'deleteOutboundSubscription',
      outbound_subscription_action: 'outboundSubscriptionAction',
      list_outbound_event_types: 'listOutboundEventTypes',
      list_outbound_events: 'listOutboundEvents',
      get_outbound_event: 'getOutboundEvent',
      list_outbound_deliveries: 'listOutboundDeliveries',
      get_outbound_delivery: 'getOutboundDelivery',
      outbound_stats: 'getOutboundStats',
      resubmit_outbound_delivery: 'resubmitOutboundDelivery',
      discard_outbound_delivery: 'discardOutboundDelivery',
    };
    const client = new AdminApiClient('http://127.0.0.1:1');
    for (const [tool, method] of Object.entries(methods)) {
      expect(typeof (client as unknown as Record<string, unknown>)[method], method).toBe('function');
      expect(TOOL_DEFS.some((d) => d.name === tool), tool).toBe(true);
    }

    // every TOOL_DEFS name is covered by the runTool switch
    const fake = new Proxy(
      {},
      {
        get: (_t, prop) =>
          prop === 'outboundSubscriptionAction'
            ? async () => ({ subscription: {} })
            : async () => (String(prop).startsWith('list') ? [] : {}),
      },
    ) as AdminApiClient;
    const sample: Record<string, unknown> = {
      subscriptionId: 'sub_1',
      deliveryId: 'dlv_1',
      eventId: 'evt_1',
      action: 'pause',
      url: 'https://example.test/hook',
      types: ['run.failed'],
      schedule: { interval: '1h' },
      policy: {},
      provider: 'generic',
      webhookId: 'w1',
      tokenId: 't1',
      sourceId: 'src1',
      taskId: 't1',
      taskName: 'task-a',
      label: 'l',
      secret: 's',
    };
    for (const def of TOOL_DEFS) {
      const required = ((def.inputSchema as { required?: string[] }).required ?? []).slice();
      const args: Record<string, unknown> = {};
      for (const key of required) args[key] = sample[key] ?? 'x';
      await expect(runTool(fake, def.name, args), def.name).resolves.toBeTypeOf('string');
    }
  });

  it('end-to-end: create → list/get/update → lifecycle action → rotate → delete; secret only once', async () => {
    const { call } = await start();
    const created = await call('create_outbound_subscription', {
      url: 'https://example.test/hook',
      types: ['run.failed'],
      taskNames: ['task-*'],
      headers: { 'X-Custom': 'v' },
    });
    expect(created.secret).toMatch(/^whsec_/);
    expect(created.subscription.hasSecret).toBe(true);
    expect('secret' in created.subscription).toBe(false);
    const id = created.subscription.id as string;

    const listed = await call('list_outbound_subscriptions');
    expect(listed.subscriptions).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.secret);

    const got = await call('get_outbound_subscription', { subscriptionId: id });
    expect(got.id).toBe(id);
    expect(JSON.stringify(got)).not.toContain(created.secret);

    const updated = await call('update_outbound_subscription', { subscriptionId: id, timeoutMs: 5000 });
    expect(updated.timeoutMs).toBe(5000);

    const paused = await call('outbound_subscription_action', { subscriptionId: id, action: 'pause' });
    expect(paused.paused).toBe(true);
    const resumed = await call('outbound_subscription_action', { subscriptionId: id, action: 'resume' });
    expect(resumed.paused).toBe(false);
    const disabled = await call('outbound_subscription_action', { subscriptionId: id, action: 'disable' });
    expect(disabled.disabled).toBe(true);
    expect(disabled.disabledBy).toBe('operator');
    const enabled = await call('outbound_subscription_action', { subscriptionId: id, action: 'enable' });
    expect(enabled.disabled).toBe(false);

    const rotated = await call('outbound_subscription_action', { subscriptionId: id, action: 'rotate' });
    expect(rotated.id).toBe(id);
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(rotated.secret).not.toBe(created.secret);
    expect(typeof rotated.previousSecretExpiresAt).toBe('string');

    const deleted = await call('delete_outbound_subscription', { subscriptionId: id });
    expect(deleted).toEqual({ deleted: true, cancelledDeliveries: 0 });
    expect((await call('list_outbound_subscriptions')).subscriptions).toHaveLength(0);
  });

  it('end-to-end: event types, stats, events/deliveries lists and error propagation', async () => {
    const { call, storage } = await start();
    const types = await call('list_outbound_event_types');
    expect(types.types).toHaveLength(12);
    expect(types.types.find((t: any) => t.type === 'run.failed')).toMatchObject({ contractVersion: 1 });

    const stats = await call('outbound_stats');
    expect(stats).toMatchObject({ pending: 0, inflight: 0, dead: 0, subscriptions: 0 });
    expect(stats.deadBySubscription).toEqual({});

    const events = await call('list_outbound_events', { type: 'run.failed', limit: 10 });
    expect(events).toEqual({ events: [], nextCursor: null });
    const deliveries = await call('list_outbound_deliveries', { status: 'pending', limit: 10 });
    expect(deliveries).toEqual({ deliveries: [], nextCursor: null });

    // admin API errors surface as thrown Error with the server code
    await expect(call('get_outbound_event', { eventId: 'evt_missing' })).rejects.toThrow('event-not-found');
    await expect(call('get_outbound_delivery', { deliveryId: 'dlv_missing' })).rejects.toThrow('delivery-not-found');
    await expect(call('get_outbound_subscription', { subscriptionId: 'sub_missing' })).rejects.toThrow('not-found');
    await expect(
      call('outbound_subscription_action', { subscriptionId: 'sub_missing', action: 'bogus' }),
    ).rejects.toThrow(/action/);
    await expect(
      call('create_outbound_subscription', { url: 'http://127.0.0.1/h', types: ['run.failed'] }),
    ).rejects.toThrow('invalid-url');

    // seed one event + delivery and read them back through the tools
    const sub = await storage.upsertOutboundSubscription({
      id: 'sub_seed',
      url: 'https://example.test/hook',
      secret: 'whsec_seedsecret',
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
      enabledAt: new Date('2026-08-16T12:00:00Z'),
      lastDeliveredAt: null,
      preset: null,
      presetConfig: null,
      fileManaged: false,
      dedupKey: null,
      createdAt: new Date('2026-08-16T12:00:00Z'),
      updatedAt: new Date('2026-08-16T12:00:00Z'),
    });
    expect(sub.created).toBe(true);
    const evId = 'evt_0123456789abcdef01234567';
    const now = new Date('2026-08-16T12:00:00Z');
    await storage.appendOutboundEvent({
      id: evId,
      type: 'run.failed',
      contractVersion: 1,
      occurredAt: now,
      taskName: 'task-a',
      scheduleId: null,
      externalId: null,
      runId: 'run-1',
      payload: { version: 1, event: 'run.failed', type: 'run.failed' },
      fanoutDone: true,
      fanoutAttempts: 1,
      createdAt: now,
    });
    const dlvId = 'dlv_00000000-0000-0000-0000-000000000001';
    await storage.createOutboundDelivery({
      id: dlvId,
      eventId: evId,
      subscriptionId: 'sub_seed',
      status: 'dead',
      reason: null,
      attempts: 1,
      attemptLogSeq: 1,
      nextAttemptAt: now,
      leaseToken: null,
      leaseUntil: null,
      lastStatusCode: 500,
      lastError: 'http-500',
      attemptLog: [
        { n: 1, at: now, statusCode: 500, durationMs: 5, error: 'http-500', responseBody: null },
      ],
      createdAt: now,
      resubmittedAt: null,
      resubmitCount: 0,
      finishedAt: now,
    });

    const gotEvent = await call('get_outbound_event', { eventId: evId });
    expect(gotEvent.id).toBe(evId);
    expect(gotEvent.type).toBe('run.failed');
    expect(gotEvent.fanoutAttempts).toBe(1);

    const gotDelivery = await call('get_outbound_delivery', { deliveryId: dlvId });
    expect(gotDelivery.id).toBe(dlvId);
    expect(gotDelivery.attemptLog).toHaveLength(1);
    expect(gotDelivery.event.id).toBe(evId);

    const stats2 = await call('outbound_stats');
    expect(stats2.dead).toBe(1);
    expect(stats2.deadBySubscription.sub_seed).toBe(1);

    const resubmitted = await call('resubmit_outbound_delivery', { deliveryId: dlvId });
    expect(resubmitted.status).toBe('pending');
    await storage.updateOutboundDelivery(dlvId, { expect: {}, patch: { status: 'dead' } });
    const discarded = await call('discard_outbound_delivery', { deliveryId: dlvId });
    expect(discarded.status).toBe('discarded');
  });

  it('strips write-only secret fields in the MCP layer (defense in depth, task:6126)', async () => {
    const leaky = {
      id: 'sub_1',
      url: 'https://example.test/hook',
      types: ['run.failed'],
      hasSecret: true,
      secret: 'whsec_leak',
      previousSecret: 'whsec_old',
      presetConfig: { token: 'leak' },
      headers: [['X-Custom', 'v']],
    };
    const client = {
      listOutboundSubscriptions: async () => ({ subscriptions: [leaky] }),
      getOutboundSubscription: async () => leaky,
      updateOutboundSubscription: async () => leaky,
      createOutboundSubscription: async () => ({ subscription: leaky, secret: 'whsec_once' }),
      outboundSubscriptionAction: async () => ({ subscription: leaky }),
      deleteOutboundSubscription: async () => ({ deleted: true, cancelledDeliveries: 0 }),
    } as unknown as AdminApiClient;

    const list = JSON.parse(await runTool(client, 'list_outbound_subscriptions', {}));
    const got = JSON.parse(await runTool(client, 'get_outbound_subscription', { subscriptionId: 'sub_1' }));
    const updated = JSON.parse(
      await runTool(client, 'update_outbound_subscription', { subscriptionId: 'sub_1', timeoutMs: 5000 }),
    );
    const paused = JSON.parse(
      await runTool(client, 'outbound_subscription_action', { subscriptionId: 'sub_1', action: 'pause' }),
    );
    for (const out of [list.subscriptions[0], got, updated, paused]) {
      expect(out.id).toBe('sub_1');
      expect(out.hasSecret).toBe(true);
      expect('secret' in out).toBe(false);
      expect('previousSecret' in out).toBe(false);
      expect('presetConfig' in out).toBe(false);
    }
    expect(JSON.stringify([list, got, updated, paused])).not.toContain('whsec_');

    // create still shows the plaintext secret once, but never nested secrets
    const created = JSON.parse(
      await runTool(client, 'create_outbound_subscription', {
        url: 'https://example.test/hook',
        types: ['run.failed'],
      }),
    );
    expect(created.secret).toBe('whsec_once');
    expect('secret' in created.subscription).toBe(false);
    expect(JSON.stringify(created)).not.toContain('whsec_leak');
  });

  it('limits outbound list limit to 1..200 and rejects garbage patch types (task:6126)', async () => {
    const { call } = await start();
    await expect(call('list_outbound_events', { limit: 201 })).rejects.toThrow(/<= 200/);
    await expect(call('list_outbound_deliveries', { limit: 201 })).rejects.toThrow(/<= 200/);
    await expect(call('list_outbound_events', { limit: 0 })).rejects.toThrow(/>= 1/);
    // boundary values still pass local validation and reach the API
    expect(await call('list_outbound_events', { limit: 200 })).toEqual({ events: [], nextCursor: null });

    const { call: call2 } = await start();
    const created = await call2('create_outbound_subscription', {
      url: 'https://example.test/hook',
      types: ['run.failed'],
    });
    const id = created.subscription.id as string;
    await expect(call2('update_outbound_subscription', { subscriptionId: id, types: 'run.failed' })).rejects.toThrow(
      /'types' must be an array of strings/,
    );
    await expect(call2('update_outbound_subscription', { subscriptionId: id, timeoutMs: 'soon' })).rejects.toThrow(
      /'timeoutMs' must be an integer/,
    );
    await expect(call2('update_outbound_subscription', { subscriptionId: id, paused: 'yes' })).rejects.toThrow(
      /'paused' must be a boolean/,
    );
    await expect(call2('update_outbound_subscription', { subscriptionId: id, headers: { A: 1 } })).rejects.toThrow(
      /header names to strings/,
    );
    await expect(call2('update_outbound_subscription', { subscriptionId: id, taskNames: 'task-*' })).rejects.toThrow(
      /'taskNames' must be an array of strings or null/,
    );
    // null clears nullable fields
    const cleared = await call2('update_outbound_subscription', { subscriptionId: id, taskNames: null, headers: null });
    expect(cleared.taskNames).toBeNull();
  });
});
