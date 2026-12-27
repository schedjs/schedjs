/**
 * SSH manifest transport (requirements:197 §4; task:5790): runs a remote
 * command that prints the manifest (default `cat /sched/manifest.json`, or
 * `data.file` / `data.command`) over an ssh2 connection. Auth comes from env
 * refs (`auth.keyFromEnv` | `auth.passwordFromEnv`), host-key pins supported;
 * the transport seam is injectable for tests (ssh-runner pattern).
 */
import { Client } from 'ssh2';
import type { SourceRecord } from '../types.js';

export interface SshManifestConnectionConfig {
  host: string;
  port: number;
  username: string;
}

export interface SshManifestConnectionAuth {
  privateKey?: string;
  password?: string;
}

export interface SshManifestTransport {
  exec(
    command: string,
    hooks: { onStdout(chunk: string): void; onStderr(chunk: string): void },
  ): Promise<{ code: number | null }>;
  kill(): void;
  close(): void;
}

export type SshManifestTransportFactory = (
  config: SshManifestConnectionConfig,
  auth: SshManifestConnectionAuth,
  fingerprints: string[] | undefined,
) => SshManifestTransport;

export interface SshManifestTransportOptions {
  /** Injectable transport factory for tests; default ssh2 Client. */
  transport?: SshManifestTransportFactory;
  /** Env source for *_fromEnv refs; default process.env. */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** ssh2-backed transport; host-key pins mirror the ssh runner's SHA256/base64/hex matching. */
function ssh2TransportFactory(
  config: SshManifestConnectionConfig,
  auth: SshManifestConnectionAuth,
  fingerprints: string[] | undefined,
): SshManifestTransport {
  const client = new Client();
  let stream: { close?: () => void; signal?: (sig: string) => void } | null = null;
  let failInFlight: ((err: Error) => void) | null = null;
  const pins = fingerprints?.map((p) => p.replace(/^SHA256:/i, '').toLowerCase());
  const hostVerifier = (key: string | Buffer): boolean => {
    if (!pins || pins.length === 0) return true;
    const hex = Buffer.isBuffer(key) ? key.toString('hex') : key;
    const b64 = Buffer.from(hex, 'hex').toString('base64');
    return pins.some((p) => p === hex.toLowerCase() || p === b64.toLowerCase());
  };
  // Persistent error listener: an ssh2 'error' after 'ready' with no listener
  // crashes the process; it settles the in-flight exec instead.
  client.on('error', (err: Error) => {
    const fail = failInFlight;
    failInFlight = null;
    fail?.(err);
  });
  return {
    exec(command, hooks) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          failInFlight = null;
          reject(err);
        };
        failInFlight = fail;
        client.once('ready', () => {
          client.exec(command, (err, s) => {
            if (err) {
              fail(err);
              return;
            }
            stream = s;
            s.on('data', (chunk: Buffer) => hooks.onStdout(chunk.toString('utf8')));
            s.stderr.on('data', (chunk: Buffer) => hooks.onStderr(chunk.toString('utf8')));
            s.on('close', (c: number | null) => {
              if (settled) return;
              settled = true;
              failInFlight = null;
              client.end();
              resolve({ code: c ?? null });
            });
          });
        });
        client.connect({
          host: config.host,
          port: config.port,
          username: config.username,
          ...(auth.privateKey !== undefined ? { privateKey: auth.privateKey } : {}),
          ...(auth.password !== undefined ? { password: auth.password } : {}),
          ...(pins ? { hostVerifier } : {}),
        });
      });
    },
    kill() {
      try {
        stream?.signal?.('TERM');
        stream?.close?.();
      } finally {
        client.end();
      }
    },
    close() {
      client.end();
    },
  };
}

export function createSshManifestTransport(
  options: SshManifestTransportOptions = {},
): (source: SourceRecord) => Promise<unknown> {
  const factory = options.transport ?? ssh2TransportFactory;
  const env = options.env ?? process.env;

  return async function fetchSshManifest(source: SourceRecord): Promise<unknown> {
    const data = isRecord(source.data) ? source.data : {};
    const host = data.host;
    const username = data.username;
    if (typeof host !== 'string' || host.length === 0 || typeof username !== 'string' || username.length === 0) {
      throw new Error(`source '${source.id}': ssh manifest transport requires data.host and data.username`);
    }
    const port = typeof data.port === 'number' ? data.port : 22;
    const authIn = isRecord(data.auth) ? data.auth : {};
    let auth: SshManifestConnectionAuth;
    if (typeof authIn.keyFromEnv === 'string') {
      const privateKey = env[authIn.keyFromEnv];
      if (!privateKey) throw new Error(`source '${source.id}': env ${authIn.keyFromEnv} is not set`);
      auth = { privateKey };
    } else if (typeof authIn.passwordFromEnv === 'string') {
      const password = env[authIn.passwordFromEnv];
      if (!password) throw new Error(`source '${source.id}': env ${authIn.passwordFromEnv} is not set`);
      auth = { password };
    } else {
      throw new Error(`source '${source.id}': ssh manifest transport requires data.auth.keyFromEnv or passwordFromEnv`);
    }
    const fingerprints = Array.isArray(data.fingerprints)
      ? data.fingerprints.filter((x): x is string => typeof x === 'string')
      : undefined;
    const file = typeof data.file === 'string' && data.file.length > 0 ? data.file : '/sched/manifest.json';
    const command = typeof data.command === 'string' && data.command.length > 0 ? data.command : `cat ${shellQuote(file)}`;
    const timeoutMs = typeof data.timeoutMs === 'number' ? data.timeoutMs : (options.timeoutMs ?? 30_000);

    const transport = factory({ host, port, username }, auth, fingerprints);
    let stdout = '';
    let stderr = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await new Promise<{ code: number | null }>((resolve, reject) => {
        timer = setTimeout(() => {
          transport.kill();
          reject(new Error(`ssh manifest command timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        transport
          .exec(command, {
            onStdout: (c) => {
              stdout += c;
            },
            onStderr: (c) => {
              stderr += c;
            },
          })
          .then(resolve, reject);
      });
      if (result.code !== 0) {
        throw new Error(
          `source '${source.id}': ssh manifest command exited with code ${String(result.code)}${stderr ? ` — ${stderr.trim()}` : ''}`,
        );
      }
    } finally {
      if (timer) clearTimeout(timer);
      transport.close();
    }
    try {
      return JSON.parse(stdout);
    } catch {
      throw new Error(`source '${source.id}': ssh manifest output is not valid JSON`);
    }
  };
}
