/**
 * Internal in-process manifest transport (requirements:197 §4; task:5790):
 * the embedding host (an internal catalog, CRM or planner) registers a
 * provider per source id (or `data.provider` name) that returns a manifest
 * object — the same service layer, not a second protocol.
 */
import type { SourceRecord } from '../types.js';

export type InternalManifestProvider = (source: SourceRecord) => unknown | Promise<unknown>;

export interface InternalManifestTransportOptions {
  /** Providers keyed by source id or by `data.provider` name. */
  providers: Record<string, InternalManifestProvider>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function createInternalManifestTransport(
  options: InternalManifestTransportOptions,
): (source: SourceRecord) => Promise<unknown> {
  return async function fetchInternalManifest(source: SourceRecord): Promise<unknown> {
    const data = isRecord(source.data) ? source.data : {};
    const name = typeof data.provider === 'string' ? data.provider : source.id;
    const providers = options.providers;
    const provider =
      Object.hasOwn(providers, name)
        ? providers[name]
        : Object.hasOwn(providers, source.id)
          ? providers[source.id]
          : undefined;
    if (!provider) {
      throw new Error(`source '${source.id}': no internal manifest provider registered for '${name}'`);
    }
    return provider(source);
  };
}
