import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * One data-fetch mechanism for every admin screen (task: tables must not
 * flicker): keeps the last good data while a refresh is in flight, so `loading`
 * is true only until the current key has loaded once. Background reloads (poll
 * or manual) never flip it.
 */
export interface Resource<T> {
  data: T;
  /** True only before the first load of the current key — never on a refresh. */
  loading: boolean;
  error: string;
  /** Refetch keeping the current data on screen; resolves when the fetch settles. */
  reload: () => Promise<void>;
  setData: (next: T) => void;
}

export interface ResourceOptions<T> {
  initial: T;
  /** Start loading/polling only when true (route/admin gating). */
  enabled?: boolean;
  /** Poll interval in ms; 0 = no polling. */
  pollMs?: number;
  /** Identity of the query (page, filters). A new key resets data + loading. */
  key?: string;
  errorText?: (err: unknown) => string;
  onError?: (err: unknown) => void;
}

export function useResource<T>(fetcher: () => Promise<T>, opts: ResourceOptions<T>): Resource<T> {
  const { initial, enabled = true, pollMs = 0, key = '', errorText, onError } = opts;
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const initialRef = useRef(initial);
  initialRef.current = initial;
  const errorTextRef = useRef(errorText);
  errorTextRef.current = errorText;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const reqRef = useRef(0);
  const keyRef = useRef<string | null>(null);
  const dataRef = useRef(initial);
  const setDataBoth = useCallback((next: T) => {
    dataRef.current = next;
    setData(next);
  }, []);

  const reload = useCallback(async () => {
    const reqId = ++reqRef.current;
    try {
      const next = await fetcherRef.current();
      if (reqId !== reqRef.current) return;
      // unchanged poll result → keep the same object, no re-render (no flicker, no churn)
      if (JSON.stringify(next) !== JSON.stringify(dataRef.current)) setDataBoth(next);
      setError('');
      setLoading(false);
    } catch (err) {
      if (reqId !== reqRef.current) return;
      setError(errorTextRef.current ? errorTextRef.current(err) : String(err));
      setLoading(false);
      onErrorRef.current?.(err);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    if (keyRef.current !== key) {
      keyRef.current = key;
      reqRef.current++;
      dataRef.current = initialRef.current;
      setData(initialRef.current);
      setError('');
      setLoading(true);
    }
    void reload();
    if (pollMs <= 0) return;
    const timer = setInterval(() => void reload(), pollMs);
    return () => clearInterval(timer);
  }, [enabled, key, pollMs, reload]);

  return { data, loading, error, reload, setData: setDataBoth };
}
