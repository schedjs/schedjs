/**
 * Manifest transport dispatcher (requirements:197 §4; task:5790): one
 * `fetchManifest(source)` function for every source type. Hand this to
 * `createSourceSyncService({ fetchManifest })` / daemon `sourceFetcher`.
 * Instances are stateful (http ETag cache), so create one per daemon.
 */
import type { SourceRecord } from '../types.js';
import { createDockerManifestTransport } from './docker.js';
import type { DockerManifestTransportOptions } from './docker.js';
import { createHttpManifestTransport } from './http.js';
import type { HttpManifestTransportOptions } from './http.js';
import { createInternalManifestTransport } from './internal.js';
import type { InternalManifestTransportOptions } from './internal.js';
import { createMcpManifestTransport } from './mcp.js';
import type { McpManifestTransportOptions } from './mcp.js';
import { createProcessManifestTransport } from './process.js';
import type { ProcessManifestTransportOptions } from './process.js';
import { createSshManifestTransport } from './ssh.js';
import type { SshManifestTransportOptions } from './ssh.js';

export { createDockerManifestTransport } from './docker.js';
export type { DockerManifestTransportOptions, ExecFileResult } from './docker.js';
export { createHttpManifestTransport } from './http.js';
export type { HttpManifestTransportOptions } from './http.js';
export { createInternalManifestTransport } from './internal.js';
export type { InternalManifestProvider, InternalManifestTransportOptions } from './internal.js';
export { createMcpManifestTransport } from './mcp.js';
export type { McpManifestTransportOptions } from './mcp.js';
export { createProcessManifestTransport } from './process.js';
export type { ProcessManifestTransportOptions } from './process.js';
export { createSshManifestTransport } from './ssh.js';
export type {
  SshManifestConnectionAuth,
  SshManifestConnectionConfig,
  SshManifestTransport,
  SshManifestTransportFactory,
  SshManifestTransportOptions,
} from './ssh.js';

export interface ManifestTransportsOptions {
  http?: HttpManifestTransportOptions;
  docker?: DockerManifestTransportOptions;
  process?: ProcessManifestTransportOptions;
  ssh?: SshManifestTransportOptions;
  mcp?: McpManifestTransportOptions;
  internal?: InternalManifestTransportOptions;
}

/** Built-in fetcher for all six source types; unknown type → transport error. */
export function createManifestFetcher(options: ManifestTransportsOptions = {}): (source: SourceRecord) => Promise<unknown> {
  const http = createHttpManifestTransport(options.http);
  const docker = createDockerManifestTransport(options.docker);
  const process = createProcessManifestTransport(options.process);
  const ssh = createSshManifestTransport(options.ssh);
  const mcp = createMcpManifestTransport(options.mcp);
  const internal = options.internal ? createInternalManifestTransport(options.internal) : null;

  return async function fetchManifest(source: SourceRecord): Promise<unknown> {
    switch (source.type) {
      case 'http':
        return http(source);
      case 'docker':
        return docker(source);
      case 'process':
        return process(source);
      case 'ssh':
        return ssh(source);
      case 'mcp':
        return mcp(source);
      case 'internal':
        if (!internal) throw new Error(`source '${source.id}': no internal manifest providers configured`);
        return internal(source);
      default:
        throw new Error(`source '${source.id}': unknown source type '${String(source.type)}'`);
    }
  };
}
