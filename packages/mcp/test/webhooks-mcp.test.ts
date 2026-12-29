import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAdminApi } from '@schedjs/admin-api';
import { createSqliteStorage } from '@schedjs/core';
import { AdminApiClient } from '../src/client.js';
import { createMcpServer } from '../src/server.js';
import { MUTATIONS, runTool, TOOL_DEFS } from '../src/tools.js';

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
  const adminClient = new AdminApiClient(`http://127.0.0.1:${port}`);
  const mcp = createMcpServer({ client: adminClient });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await mcp.connect(st);
  await client.connect(ct);
  closers.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const content = res.content as Array<{ type: string; text?: string }>;
    const text = content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
    return { isError: res.isError ?? false, text };
  };
  return { call, storage };
}

describe('MCP webhooks/tokens/deliveries tools (task:5564)', () => {
  it('TOOL_DEFS / MUTATIONS / AdminApiClient agree: every tool has a switch case and a client method', async () => {
    const expectedMethods: Record<string, string> = {
      list_webhooks: 'listWebhooks',
      get_webhook: 'getWebhook',
      create_webhook: 'createWebhook',
      update_webhook: 'updateWebhook',
      delete_webhook: 'deleteWebhook',
      list_tokens: 'listTokens',
      create_token: 'createToken',
      revoke_token: 'revokeToken',
      list_deliveries: 'listDeliveries',
    };
    const client = new AdminApiClient('http://127.0.0.1:1');
    for (const [tool, method] of Object.entries(expectedMethods)) {
      expect(typeof (client as unknown as Record<string, unknown>)[method]).toBe('function');
      expect(TOOL_DEFS.some((d) => d.name === tool)).toBe(true);
    }
    const names = new Set(TOOL_DEFS.map((d) => d.name));
    for (const m of MUTATIONS) expect(names.has(m)).toBe(true);
    expect([...MUTATIONS].filter((n) => /webhook|token/.test(n)).sort()).toEqual([
      'create_token',
      'create_webhook',
      'delete_webhook',
      'revoke_token',
      'update_webhook',
    ]);
    // reads are not mutations
    for (const read of ['list_webhooks', 'get_webhook', 'list_tokens', 'list_deliveries']) {
      expect(MUTATIONS.has(read)).toBe(false);
    }

    // every TOOL_DEFS name is covered by the runTool switch
    const fake = new Proxy(
      {},
      {
        get: (_t, prop) => async () => (String(prop).startsWith('list') ? [] : {}),
      },
    ) as AdminApiClient;
    const sample: Record<string, unknown> = {
      name: 'task-a',
      taskName: 'task-a',
      label: 'l',
      provider: 'generic',
      secret: 's',
      scheduleId: 's1',
      runId: 'r1',
      webhookId: 'w1',
      tokenId: 't1',
      subscriptionId: 'sub_1',
      deliveryId: 'dlv_1',
      eventId: 'evt_1',
      action: 'pause',
      types: ['run.failed'],
      id: 'src1',
      sourceId: 'src1',
      taskId: 't1',
      type: 'http',
      policy: {},
      schedule: { interval: '1h' },
    };
    for (const def of TOOL_DEFS) {
      const required = ((def.inputSchema as { required?: string[] }).required ?? []).slice();
      const args: Record<string, unknown> = {};
      for (const key of required) args[key] = sample[key] ?? 'x';
      await expect(runTool(fake, def.name, args), def.name).resolves.toBeTypeOf('string');
    }
  });

  it('end-to-end: create_webhook → list/get/update → delete_webhook', async () => {
    const { call } = await start();
    const created = await call('create_webhook', {
      taskName: 'deploy',
      provider: 'github',
      secret: 'top-secret',
      template: { repo: '$.repository.name' },
      dedupKey: 'k1',
    });
    expect(created.isError).toBe(false);
    expect(created.text).not.toContain('top-secret');
    const webhook = JSON.parse(created.text) as { id: string; hasSecret: boolean };
    expect(webhook.id).toBeTruthy();
    expect(webhook.hasSecret).toBe(true);

    const listed = await call('list_webhooks');
    expect(JSON.parse(listed.text)).toHaveLength(1);
    expect(listed.text).not.toContain('top-secret');

    const got = await call('get_webhook', { webhookId: webhook.id });
    expect(JSON.parse(got.text).id).toBe(webhook.id);

    const updated = await call('update_webhook', { webhookId: webhook.id, priority: 4 });
    expect(JSON.parse(updated.text).priority).toBe(4);

    const deleted = await call('delete_webhook', { webhookId: webhook.id });
    expect(deleted.isError).toBe(false);
    const after = await call('list_webhooks');
    expect(JSON.parse(after.text)).toHaveLength(0);
  });

  it('end-to-end: create_token → list_tokens → revoke_token; list_deliveries returns rows', async () => {
    const { call, storage } = await start();
    const created = await call('create_token', { taskName: 'deploy', label: 'ci' });
    expect(created.isError).toBe(false);
    const body = JSON.parse(created.text) as { token: { id: string }; plaintext: string };
    expect(body.plaintext).toBeTruthy();

    const listed = await call('list_tokens');
    const tokens = JSON.parse(listed.text) as Array<Record<string, unknown>>;
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.id).toBe(body.token.id);
    expect(listed.text).not.toContain(body.plaintext);

    const revoked = await call('revoke_token', { tokenId: body.token.id });
    expect(revoked.isError).toBe(false);
    const stored = (await storage.listTriggerTokens())[0]!;
    expect(stored.revokedAt).not.toBeNull();

    const deliveries = await call('list_deliveries');
    expect(deliveries.isError).toBe(false);
    expect(JSON.parse(deliveries.text)).toEqual([]);
  });

  it('tool errors surface admin-api 400 for a bad webhook declaration', async () => {
    const { call } = await start();
    const res = await call('create_webhook', { taskName: 'deploy', provider: 'nope', secret: 's' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/provider/i);
  });
});
