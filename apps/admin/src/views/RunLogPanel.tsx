import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from 'lucide-react';
import { RunLog } from '../../../../packages/registry/items/run-log/react/run-log.js';
import { createAdminClient } from '../adapter.js';
import type { AppConfig } from '../config.js';
import { errorText } from '../format.js';

export function RunLogPanel({ runId, config, token }: { runId: string; config: AppConfig; token: string }) {
  const client = useMemo(() => createAdminClient({ base: config.apiBase, token }), [config.apiBase, token]);
  const [entries, setEntries] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [runError, setRunError] = useState('');
  const [runResult, setRunResult] = useState<unknown>(null);
  const [follow, setFollow] = useState(true);
  const textRef = useRef('');
  const loadedRef = useRef(0);
  const inFlightRef = useRef(false);

  const load = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const offset = loadedRef.current;
      const run = await client.getRun(runId, { logFromOffset: offset });
      setRunError(typeof run.error === 'string' ? run.error : '');
      setRunResult(run.result ?? null);
      if (typeof run.logTotalLength === 'number' && run.logTotalLength < offset) {
        loadedRef.current = 0;
        textRef.current = '';
        setEntries([]);
        const fresh = await client.getRun(runId, { logFromOffset: 0 });
        const first = fresh.logChunk ?? (fresh.logTotalLength === 0 ? '' : fresh.log ?? '');
        if (first.length > 0) {
          textRef.current = first;
          loadedRef.current = first.length;
          setEntries(first.replace(/\n$/, '').split('\n'));
        }
        setError('');
        return;
      }
      const chunk = run.logChunk ?? (offset === 0 ? run.log ?? '' : '');
      if (chunk.length > 0) {
        textRef.current = offset === 0 ? chunk : textRef.current + chunk;
        loadedRef.current = offset + chunk.length;
        setEntries(textRef.current.replace(/\n$/, '').split('\n'));
      }
      setError('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [client, runId]);

  useEffect(() => {
    textRef.current = '';
    loadedRef.current = 0;
    setEntries([]);
    setRunError('');
    setRunResult(null);
    setLoading(true);
    void load();
    if (config.refreshMs <= 0) return;
    const timer = setInterval(() => void load(), config.refreshMs);
    return () => clearInterval(timer);
  }, [load, config.refreshMs]);

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3 shadow-sm">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Terminal className="size-3.5" aria-hidden="true" />
        <span className="font-medium text-foreground">Run log</span>
        <span className="text-sm">{runId}</span>
      </div>
      <RunLog
        entries={
          entries.length > 0
            ? entries
            : runError
              ? runError.split('\n')
              : runResult !== null && runResult !== undefined
                ? JSON.stringify(runResult, null, 2).split('\n')
                : []
        }
        follow={follow}
        height={240}
        loading={loading}
        {...(error ? { error } : {})}
        emptyLabel="No log entries."
        onFollowChange={setFollow}
      />
    </div>
  );
}
