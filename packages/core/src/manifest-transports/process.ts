/**
 * Process manifest transport (requirements:197 §4; task:5790): the manifest is
 * a local file (`data.file` / `data.manifestFile`) or the stdout of a command
 * argv (`data.command`, no shell — process-runner contract). Failures and
 * non-JSON output are transport errors.
 */
import { readFile as nodeReadFile } from 'node:fs/promises';
import { execFile as nodeExecFile } from 'node:child_process';
import type { SourceRecord } from '../types.js';

export interface ProcessManifestTransportOptions {
  readFile?: (path: string) => Promise<string>;
  execFile?: (file: string, args: string[], timeoutMs: number) => Promise<{ stdout: string }>;
  timeoutMs?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function defaultExecFile(file: string, args: string[], timeoutMs: number): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    nodeExecFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${file} failed: ${err.message}${stderr ? ` — ${String(stderr).trim()}` : ''}`));
        return;
      }
      resolve({ stdout: String(stdout) });
    });
  });
}

export function createProcessManifestTransport(
  options: ProcessManifestTransportOptions = {},
): (source: SourceRecord) => Promise<unknown> {
  const readFile = options.readFile ?? ((path: string) => nodeReadFile(path, 'utf8'));
  const exec = options.execFile ?? defaultExecFile;

  return async function fetchProcessManifest(source: SourceRecord): Promise<unknown> {
    const data = isRecord(source.data) ? source.data : {};
    const timeoutMs = typeof data.timeoutMs === 'number' ? data.timeoutMs : (options.timeoutMs ?? 30_000);
    let text: string;
    const command = data.command;
    if (Array.isArray(command) && command.length > 0 && command.every((x) => typeof x === 'string')) {
      const { stdout } = await exec(command[0] as string, command.slice(1) as string[], timeoutMs);
      text = stdout;
    } else {
      const file = data.file ?? data.manifestFile;
      if (typeof file !== 'string' || file.length === 0) {
        throw new Error(`source '${source.id}': process manifest transport requires data.file or data.command`);
      }
      text = await readFile(file);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`source '${source.id}': process manifest is not valid JSON`);
    }
  };
}
