import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MANIFEST_SCHEMA } from '../src/manifest.js';
import { createManifestFetcher } from '../src/manifest-transports/index.js';
import { createSource } from '../src/sources.js';
import { syncSource } from '../src/sources.js';
import { validateManifest } from '../src/manifest.js';
import type { SourceRecord } from '../src/types.js';
import { MemoryStorage } from './helpers/memory-storage.js';


/** docker CLI + daemon reachable? (opt-in fixture test for the docker transport) */
function dockerAvailable(): boolean {
  try {
    execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

const NOW = new Date('2026-08-16T12:00:00Z');
const manifest = (id = 't1') => ({
  schema: MANIFEST_SCHEMA,
  tasks: [{ id, config: { url: 'https://worker.example/run' } }],
});

async function withServer(
  handler: (req: { method?: string | undefined; url?: string | undefined; headers: Record<string, string | string[] | undefined>; body: string }, res: import('node:http').ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => handler({ method: req.method, url: req.url, headers: req.headers, body }, res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function source(over: Partial<SourceRecord>): SourceRecord {
  return {
    id: 'src1',
    type: 'http',
    state: 'ok',
    lastError: null,
    data: {},
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

describe('manifest transports (task:5790)', () => {
  it('http: GET manifest and 304 via ETag reuses the cached manifest (sync no-op)', async () => {
    let hits = 0;
    const srv = await withServer((req, res) => {
      hits++;
      if (req.headers['if-none-match'] === '"v1"') {
        res.writeHead(304).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', etag: '"v1"' });
      res.end(JSON.stringify(manifest()));
    });
    try {
      const storage = new MemoryStorage();
      await createSource(storage, { id: 'src1', type: 'http', data: { url: `${srv.url}/manifest.json` } }, NOW);
      const fetcher = createManifestFetcher();
      const r1 = await syncSource(storage, 'src1', { fetchManifest: fetcher, now: () => NOW });
      expect(r1.outcome).toBe('applied');
      expect((await storage.getTask('src1:t1'))!.config).toEqual({ url: 'https://worker.example/run' });

      // second pull: server answers 304 → cached manifest → same digest → noop
      const r2 = await syncSource(storage, 'src1', { fetchManifest: fetcher, trigger: 'pull', now: () => NOW });
      expect(r2.outcome).toBe('noop');
      expect(hits).toBe(2);
    } finally {
      await srv.close();
    }
  });

  it('docker: reads /sched/manifest.json via docker run --rm <image> cat', async () => {
    const calls: string[][] = [];
    let pulled = 0;
    const fetcher = createManifestFetcher({
      docker: {
        execFile: async (file, args) => {
          calls.push([file, ...args]);
          if (args[0] === 'pull') {
            pulled++;
            return { stdout: '' };
          }
          return { stdout: JSON.stringify(manifest('d1')) };
        },
      },
    });
    const src = source({ type: 'docker', id: 'docksrc', data: { image: 'registry/img:1', pull: true } });
    const raw = await fetcher(src);
    expect(calls).toEqual([
      ['docker', 'pull', 'registry/img:1'],
      ['docker', 'run', '--rm', 'registry/img:1', 'cat', '/sched/manifest.json'],
    ]);
    expect(pulled).toBe(1);
    expect(validateManifest(raw, { sourceType: 'docker', sourceId: 'docksrc' }).ok).toBe(true);
  });

  it('process: file manifest and command stdout both parse; bad output is a transport error', async () => {
    const fetcher = createManifestFetcher({
      process: {
        readFile: async (p) => {
          if (p === '/etc/sched/manifest.json') return JSON.stringify(manifest('f1'));
          throw new Error('ENOENT');
        },
        execFile: async (file, args) => {
          if (file === 'echo-manifest') return { stdout: JSON.stringify(manifest('c1')) };
          throw new Error(`spawn ${file} ${args.join(' ')} failed`);
        },
      },
    });
    const fromFile = validateManifest(await fetcher(source({ type: 'process', data: { file: '/etc/sched/manifest.json' } })), {
      sourceType: 'process',
    });
    expect(fromFile.ok).toBe(true);
    expect(fromFile.manifest!.tasks[0]!.id).toBe('f1');
    const fromCmd = validateManifest(
      await fetcher(source({ type: 'process', data: { command: ['echo-manifest', '--json'] } })),
      { sourceType: 'process' },
    );
    expect(fromCmd.manifest!.tasks[0]!.id).toBe('c1');
    await expect(fetcher(source({ type: 'process', data: { file: '/missing' } }))).rejects.toThrow(/ENOENT/);
  });

  it('ssh: runs the remote command over the transport seam; env-ref auth; failure exits are transport errors', async () => {
    const commands: string[] = [];
    const fetcher = createManifestFetcher({
      ssh: {
        env: { SSH_KEY: 'PRIVATE' },
        transport: () => ({
          async exec(command, hooks) {
            commands.push(command);
            if (command.includes('bad')) return { code: 1 };
            hooks.onStdout(JSON.stringify(manifest('s1')));
            return { code: 0 };
          },
          kill() {},
          close() {},
        }),
      },
    });
    const ok = await fetcher(
      source({
        type: 'ssh',
        data: { host: 'h', username: 'u', auth: { keyFromEnv: 'SSH_KEY' } },
      }),
    );
    expect(commands[0]).toBe("cat '/sched/manifest.json'");
    expect(validateManifest(ok, { sourceType: 'ssh' }).manifest!.tasks[0]!.id).toBe('s1');

    const bad = source({
      type: 'ssh',
      id: 'bad-ssh',
      data: { host: 'h', username: 'u', auth: { keyFromEnv: 'SSH_KEY' }, command: 'bad' },
    });
    await expect(fetcher(bad)).rejects.toThrow(/code 1/);
  });

  it('mcp: tools/list → sched.manifest tasks (id, inputSchema, runner=mcp, no runner field), imported via sync', async () => {
    const srv = await withServer((req, res) => {
      const body = JSON.parse(req.body) as { id?: number; method: string };
      res.writeHead(200, { 'content-type': 'application/json' });
      if (body.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } }));
        return;
      }
      if (body.method === 'notifications/initialized') {
        res.end('');
        return;
      }
      if (body.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                {
                  name: 'run_report',
                  description: 'Run the report',
                  inputSchema: { type: 'object', properties: { day: { type: 'string' } } },
                },
              ],
            },
          }),
        );
        return;
      }
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'nope' } }));
    });
    try {
      const storage = new MemoryStorage();
      const serverCfg = { transport: 'http', url: `${srv.url}/mcp` };
      await createSource(storage, { id: 'mcpsrc', type: 'mcp', data: { server: serverCfg } }, NOW);
      const fetcher = createManifestFetcher();
      const res = await syncSource(storage, 'mcpsrc', { fetchManifest: fetcher, now: () => NOW });
      expect(res.outcome).toBe('applied');
      const task = (await storage.getTask('mcpsrc:run_report'))!;
      expect(task.runner).toBe('mcp');
      expect(task.config).toEqual({ server: serverCfg, tool: 'run_report' });
      expect(task.inputSchema).toEqual({ type: 'object', properties: { day: { type: 'string' } } });
      expect(task.description).toBe('Run the report');
      expect(task.origin).toBe('source:mcpsrc');
    } finally {
      await srv.close();
    }
  });

  it('internal: in-process provider returns the manifest; sync imports its tasks', async () => {
    const fetcher = createManifestFetcher({
      internal: {
        providers: {
          src1: (s) => manifest(`by-${s.id}`),
        },
      },
    });
    const storage = new MemoryStorage();
    await createSource(storage, { id: 'src1', type: 'internal' }, NOW);
    const res = await syncSource(storage, 'src1', { fetchManifest: fetcher, now: () => NOW });
    expect(res.outcome).toBe('applied');
    expect(res.applied.created).toEqual(['src1:by-src1']);
    expect((await storage.getTask('src1:by-src1'))!.runner).toBe('internal');
  });

  it('docker/process/ssh manifests are imported by syncSource (validate → tasks <source>:<id>)', async () => {
    const manifestFor = (id: string, runner: 'docker' | 'process' | 'ssh') => ({
      schema: MANIFEST_SCHEMA,
      tasks: [
        {
          id,
          config:
            runner === 'docker'
              ? { image: 'registry/worker:1' }
              : runner === 'process'
                ? { command: ['node', 'worker.mjs'] }
                : { command: 'node worker.mjs' },
        },
      ],
    });

    // docker: seam execFile (pull + run cat) → sync imports docksrc:d1 with runner docker
    const storage = new MemoryStorage();
    await createSource(storage, { id: 'docksrc', type: 'docker', data: { image: 'registry/img:1' } }, NOW);
    const dockerFetcher = createManifestFetcher({
      docker: {
        execFile: async (_file, args) => ({ stdout: args[0] === 'pull' ? '' : JSON.stringify(manifestFor('d1', 'docker')) }),
      },
    });
    const dRes = await syncSource(storage, 'docksrc', { fetchManifest: dockerFetcher, now: () => NOW });
    expect(dRes.outcome).toBe('applied');
    expect(dRes.applied.created).toEqual(['docksrc:d1']);
    expect((await storage.getTask('docksrc:d1'))!.runner).toBe('docker');

    // process: file manifest → sync imports procsrc:p1 with runner process
    await createSource(storage, { id: 'procsrc', type: 'process', data: { file: '/etc/sched/m.json' } }, NOW);
    const procFetcher = createManifestFetcher({
      process: { readFile: async () => JSON.stringify(manifestFor('p1', 'process')) },
    });
    const pRes = await syncSource(storage, 'procsrc', { fetchManifest: procFetcher, now: () => NOW });
    expect(pRes.applied.created).toEqual(['procsrc:p1']);
    expect((await storage.getTask('procsrc:p1'))!.runner).toBe('process');

    // ssh: transport seam → sync imports sshsrc:s1 with runner ssh
    await createSource(storage, { id: 'sshsrc', type: 'ssh', data: { host: 'h', username: 'u', auth: { keyFromEnv: 'SSH_KEY' } } }, NOW);
    const sshFetcher = createManifestFetcher({
      ssh: {
        env: { SSH_KEY: 'PRIVATE' },
        transport: () => ({
          async exec(_command, hooks) {
            hooks.onStdout(JSON.stringify(manifestFor('s1', 'ssh')));
            return { code: 0 };
          },
          kill() {},
          close() {},
        }),
      },
    });
    const sRes = await syncSource(storage, 'sshsrc', { fetchManifest: sshFetcher, now: () => NOW });
    expect(sRes.applied.created).toEqual(['sshsrc:s1']);
    expect((await storage.getTask('sshsrc:s1'))!.runner).toBe('ssh');

    // ssh with an explicit custom command (data.command): the seam runs THAT command, not the default cat
    const customCommands: string[] = [];
    await createSource(
      storage,
      { id: 'sshsrc2', type: 'ssh', data: { host: 'h', username: 'u', auth: { keyFromEnv: 'SSH_KEY' }, command: 'print-manifest' } },
      NOW,
    );
    const sshCustomFetcher = createManifestFetcher({
      ssh: {
        env: { SSH_KEY: 'PRIVATE' },
        transport: () => ({
          async exec(command, hooks) {
            customCommands.push(command);
            hooks.onStdout(JSON.stringify(manifestFor('s2', 'ssh')));
            return { code: 0 };
          },
          kill() {},
          close() {},
        }),
      },
    });
    const cRes = await syncSource(storage, 'sshsrc2', { fetchManifest: sshCustomFetcher, now: () => NOW });
    expect(customCommands).toEqual(['print-manifest']);
    expect(cRes.applied.created).toEqual(['sshsrc2:s2']);
  });

  it.skipIf(!dockerAvailable())(
    'docker (real image): pulls /sched/manifest.json out of an image via docker run and sync imports the task',
    async () => {
      const base = process.env.SCHED_TEST_DOCKER_BASE ?? 'alpine:3.20';
      const tag = `sched-manifest-fixture:test-${process.pid}`;
      const ctx = mkdtempSync(join(tmpdir(), 'sched-docker-fixture-'));
      try {
        writeFileSync(
          join(ctx, 'manifest.json'),
          JSON.stringify({
            schema: MANIFEST_SCHEMA,
            tasks: [{ id: 'real1', config: { image: 'registry/worker:1' } }],
          }),
        );
        writeFileSync(join(ctx, 'Dockerfile'), `FROM ${base}
COPY manifest.json /sched/manifest.json
`);
        execFileSync('docker', ['build', '-q', '-t', tag, ctx], { stdio: 'pipe' });

        const storage = new MemoryStorage();
        await createSource(storage, { id: 'realdock', type: 'docker', data: { image: tag, pull: false } }, NOW);
        const fetcher = createManifestFetcher();
        const res = await syncSource(storage, 'realdock', { fetchManifest: fetcher, now: () => NOW });
        expect(res.outcome).toBe('applied');
        expect(res.applied.created).toEqual(['realdock:real1']);
        expect((await storage.getTask('realdock:real1'))!.origin).toBe('source:realdock');
      } finally {
        try {
          execFileSync('docker', ['rmi', '-f', tag], { stdio: 'pipe' });
        } catch {
          /* best effort */
        }
        rmSync(ctx, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it('transport failures are classified as transport (counter/degraded), not invalid', async () => {
    const storage = new MemoryStorage();
    await createSource(storage, { id: 'src1', type: 'internal' }, NOW);
    const fetcher = createManifestFetcher({ internal: { providers: {} } });
    const r1 = await syncSource(storage, 'src1', { fetchManifest: fetcher, warn: () => {}, now: () => NOW });
    expect(r1.outcome).toBe('transport-error');
    expect(r1.issues).toEqual([]);
    expect((await storage.getSource('src1'))!.state).toBe('ok'); // below N=3
    expect((await storage.getSource('src1'))!.data.transportFailures).toBe(1);
  });
});
