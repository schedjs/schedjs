/**
 * MCP manifest transport (requirements:197 §4, §16.5; task:5790): a source of
 * type `mcp` has no hand-written manifest — `tools/list` of the MCP server is
 * mapped to `sched.manifest/v1`:
 *   tool.name → tasks[].id, tool.inputSchema → tasks[].inputSchema,
 *   tool.description → tasks[].description, config = { server, tool }.
 * The generated tasks carry NO `runner` field (mcp forbids it; validateManifest
 * normalizes runner=mcp). Transport failure → rejected promise (sync counts it).
 */
import { MANIFEST_SCHEMA } from '../manifest.js';
import type { SourceRecord } from '../types.js';

export interface McpManifestTransportOptions {
  /** Injectable fetch for tests; default global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

interface McpTool {
  name?: unknown;
  description?: unknown;
  inputSchema?: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function parseBody(text: string, contentType: string | null): unknown {
  if (text.trim() === '') return null;
  if (contentType && contentType.includes('text/event-stream')) {
    // SSE: events are blank-line delimited; an event payload is its concatenated data: lines
    let last: unknown = null;
    let dataLines: string[] = [];
    const flush = () => {
      if (dataLines.length === 0) return;
      const payload = dataLines.join('\n').trim();
      dataLines = [];
      if (!payload) return;
      try {
        last = JSON.parse(payload);
      } catch {
        /* ignore keep-alives */
      }
    };
    for (const line of text.split(/\r?\n/)) {
      if (line === '') {
        flush();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5));
      }
    }
    flush();
    return last;
  }
  return JSON.parse(text);
}

export function createMcpManifestTransport(
  options: McpManifestTransportOptions = {},
): (source: SourceRecord) => Promise<unknown> {
  const fetchImpl = options.fetch ?? fetch;

  return async function fetchMcpManifest(source: SourceRecord): Promise<unknown> {
    const data = isRecord(source.data) ? source.data : {};
    const server = isRecord(data.server)
      ? data.server
      : typeof data.url === 'string'
        ? { transport: 'http', url: data.url }
        : null;
    if (!server || server.transport !== 'http' || typeof server.url !== 'string' || server.url.length === 0) {
      throw new Error(`source '${source.id}': mcp manifest transport requires data.server { transport: 'http', url }`);
    }
    const timeoutMs = typeof data.timeoutMs === 'number' ? data.timeoutMs : (options.timeoutMs ?? 30_000);
    const baseHeaders: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (isRecord(server.headers)) {
      for (const [k, v] of Object.entries(server.headers)) if (typeof v === 'string') baseHeaders[k] = v;
    }
    let sessionId: string | null = null;

    const rpc = async (body: unknown): Promise<unknown> => {
      const headers = { ...baseHeaders, ...(sessionId ? { 'mcp-session-id': sessionId } : {}) };
      const res = await fetchImpl(server.url as string, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const sid = res.headers.get('mcp-session-id');
      if (sid) sessionId = sid;
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`source '${source.id}': mcp request failed with status ${res.status}${text ? ` — ${text.slice(0, 200)}` : ''}`);
      }
      const parsed = parseBody(text, res.headers.get('content-type'));
      if (isRecord(parsed) && parsed.error) {
        throw new Error(`source '${source.id}': mcp error ${JSON.stringify(parsed.error)}`);
      }
      return parsed;
    };

    await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'sched', version: '0.62.0' },
      },
    });
    await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const listed = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const tools = isRecord(listed) && isRecord(listed.result) ? listed.result.tools : undefined;
    if (!Array.isArray(tools)) {
      throw new Error(`source '${source.id}': mcp tools/list returned no tools array`);
    }
    const seen = new Set<string>();
    for (const t of tools as McpTool[]) {
      if (typeof t.name !== 'string' || t.name.length === 0) {
        throw new Error(`source '${source.id}': mcp tools/list returned a tool without a name`);
      }
      if (seen.has(t.name)) {
        throw new Error(`source '${source.id}': mcp tools/list returned duplicate tool '${t.name}'`);
      }
      seen.add(t.name);
    }
    const tasks = (tools as McpTool[]).map((t) => {
      const name = t.name as string;
      return {
        id: name,
        config: { server, tool: name },
        ...(t.inputSchema !== undefined ? { inputSchema: t.inputSchema } : {}),
        ...(typeof t.description === 'string' && t.description.length > 0 ? { description: t.description } : {}),
      };
    });
    return { schema: MANIFEST_SCHEMA, tasks };
  };
}
