import { useEffect, useRef } from 'react';

/**
 * Run `fn` after `value` stops changing for `ms` — filters apply automatically
 * while typing, no Apply button. The first render is skipped (nothing to apply).
 */
export function useDebounced(key: string, ms: number, fn: () => void) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seen = useRef<string | null>(null);

  useEffect(() => {
    if (seen.current === null) {
      seen.current = key;
      return;
    }
    if (seen.current === key) return;
    const timer = setTimeout(() => {
      seen.current = key;
      fnRef.current();
    }, ms);
    return () => clearTimeout(timer);
  }, [key, ms]);
}
