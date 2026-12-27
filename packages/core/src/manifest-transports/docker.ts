/**
 * Docker manifest transport (requirements:197 §4; task:5790): reads
 * `/sched/manifest.json` from inside the source image —
 * `docker run --rm <image> cat /sched/manifest.json`.
 *
 * With `data.pull: true` the image is pulled first, so a moved tag (new
 * image digest) is picked up on the next sync; the manifest digest still
 * decides no-op vs apply in syncSource.
 */
import { execFile as nodeExecFile } from 'node:child_process';
import type { SourceRecord } from '../types.js';

export interface ExecFileResult {
  stdout: string;
  stderr?: string;
}

export interface DockerManifestTransportOptions {
  /** Docker CLI binary; default 'docker'. */
  dockerBin?: string;
  /** Injectable command runner (tests); default child_process.execFile. */
  execFile?: (file: string, args: string[], timeoutMs: number) => Promise<ExecFileResult>;
  timeoutMs?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function defaultExecFile(file: string, args: string[], timeoutMs: number): Promise<ExecFileResult> {
  return new Promise((resolve, reject) => {
    nodeExecFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${file} ${args.join(' ')} failed: ${err.message}${stderr ? ` — ${String(stderr).trim()}` : ''}`));
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export function createDockerManifestTransport(
  options: DockerManifestTransportOptions = {},
): (source: SourceRecord) => Promise<unknown> {
  const dockerBin = options.dockerBin ?? 'docker';
  const exec = options.execFile ?? defaultExecFile;

  return async function fetchDockerManifest(source: SourceRecord): Promise<unknown> {
    const data = isRecord(source.data) ? source.data : {};
    const image = data.image;
    if (typeof image !== 'string' || image.length === 0) {
      throw new Error(`source '${source.id}': docker manifest transport requires data.image`);
    }
    const manifestPath = typeof data.manifestPath === 'string' ? data.manifestPath : '/sched/manifest.json';
    const timeoutMs = typeof data.timeoutMs === 'number' ? data.timeoutMs : (options.timeoutMs ?? 60_000);
    if (data.pull === true) {
      await exec(dockerBin, ['pull', image], timeoutMs);
    }
    const { stdout } = await exec(dockerBin, ['run', '--rm', image, 'cat', manifestPath], timeoutMs);
    try {
      return JSON.parse(stdout);
    } catch {
      throw new Error(`source '${source.id}': docker manifest at ${manifestPath} is not valid JSON`);
    }
  };
}
