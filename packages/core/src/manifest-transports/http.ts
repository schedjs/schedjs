/**
 * HTTP manifest transport (requirements:197 §4; task:5790): GET the manifest
 * URL with ETag / If-None-Match; a 304 reuses the cached manifest (same digest
 * → sync no-op). Any non-2xx / network / non-JSON response is a transport
 * error (syncSource counts it, never `invalid`).
 */
import type { SourceRecord } from '../types.js';

export interface HttpManifestTransportOptions {
  /** Injectable fetch for tests; default global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

interface CachedManifest {
  etag: string | null;
  manifest: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function createHttpManifestTransport(
  options: HttpManifestTransportOptions = {},
): (source: SourceRecord) => Promise<unknown> {
  const fetchImpl = options.fetch ?? fetch;
  const cache = new Map<string, CachedManifest>();

  return async function fetchHttpManifest(source: SourceRecord): Promise<unknown> {
    const data = isRecord(source.data) ? source.data : {};
    const url = data.url ?? data.manifestUrl;
    if (typeof url !== 'string' || url.length === 0) {
      throw new Error(`source '${source.id}': http manifest transport requires data.url`);
    }
    const rawTimeout = typeof data.timeoutMs === 'number' ? data.timeoutMs : (options.timeoutMs ?? 30_000);
    const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 30_000;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (isRecord(data.headers)) {
      for (const [k, v] of Object.entries(data.headers)) if (typeof v === 'string') headers[k] = v;
    }
    const cached = cache.get(source.id);
    if (cached?.etag) headers['if-none-match'] = cached.etag;

    const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 304) {
      await res.body?.cancel?.().catch(() => undefined);
      if (!cached || !cached.etag) throw new Error(`source '${source.id}': http manifest 304 without a cached manifest`);
      return cached.manifest;
    }
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => undefined);
      throw new Error(`source '${source.id}': http manifest request failed with status ${res.status}`);
    }
    const text = await res.text();
    let manifest: unknown;
    try {
      manifest = JSON.parse(text);
    } catch {
      throw new Error(`source '${source.id}': http manifest response is not valid JSON`);
    }
    cache.set(source.id, { etag: res.headers.get('etag'), manifest });
    return manifest;
  };
}
