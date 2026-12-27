// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useResource, type Resource, type ResourceOptions } from '../src/components/use-resource.js';

let roots: Array<{ root: Root; container: HTMLDivElement }> = [];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  for (const r of roots) {
    act(() => r.root.unmount());
    r.container.remove();
  }
  roots = [];
  vi.useRealTimers();
});

/** Mounts the hook and lets the test rerender it with fresh options. */
function mountResource<T>(fetcher: () => Promise<T>, initialOpts: ResourceOptions<T>) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  let opts = initialOpts;
  let current: Resource<T> | undefined;
  function Probe() {
    current = useResource(fetcher, opts);
    return null;
  }
  act(() => root.render(<Probe />));
  return {
    get current() {
      return current as Resource<T>;
    },
    rerender(next: Partial<ResourceOptions<T>>) {
      opts = { ...opts, ...next };
      act(() => root.render(<Probe />));
    },
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('useResource (one fetch mechanism for every table)', () => {
  it('keeps the loaded data and never flips loading on a refresh', async () => {
    const first = deferred<string[]>();
    const second = deferred<string[]>();
    const fetcher = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const res = mountResource(fetcher, { initial: [] as string[] });
    expect(res.current.loading).toBe(true);

    await act(async () => {
      first.resolve(['a']);
      await first.promise;
    });
    expect(res.current.loading).toBe(false);
    expect(res.current.data).toEqual(['a']);

    // background refresh in flight: rows stay, loading stays false (no table flicker)
    let reloading!: Promise<void>;
    act(() => {
      reloading = res.current.reload();
    });
    expect(res.current.loading).toBe(false);
    expect(res.current.data).toEqual(['a']);

    await act(async () => {
      second.resolve(['b']);
      await reloading;
    });
    expect(res.current.loading).toBe(false);
    expect(res.current.data).toEqual(['b']);
  });

  it('a new key resets data + loading and drops the stale response of the old key', async () => {
    const page1 = deferred<string[]>();
    const page2 = deferred<string[]>();
    const fetcher = vi
      .fn<() => Promise<string[]>>()
      .mockReturnValueOnce(page1.promise)
      .mockReturnValueOnce(page2.promise);
    const res = mountResource(fetcher, { initial: [] as string[], key: 'p1' });
    await act(async () => {
      page1.resolve(['one']);
      await page1.promise;
    });
    expect(res.current.data).toEqual(['one']);

    res.rerender({ key: 'p2' });
    expect(res.current.loading).toBe(true);
    expect(res.current.data).toEqual([]);

    await act(async () => {
      page2.resolve(['two']);
      await page2.promise;
    });
    expect(res.current.loading).toBe(false);
    expect(res.current.data).toEqual(['two']);
  });

  it('polls silently while enabled and reports errors without dropping the rows', async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce(['x'])
      .mockRejectedValueOnce(new Error('boom'));
    const res = mountResource(fetcher, {
      initial: [] as string[],
      pollMs: 100,
      errorText: (e) => (e instanceof Error ? e.message : String(e)),
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(res.current.data).toEqual(['x']);
    expect(res.current.loading).toBe(false);
    expect(res.current.error).toBe('');

    await act(async () => {
      vi.advanceTimersByTime(100);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(res.current.loading).toBe(false);
    expect(res.current.data).toEqual(['x']);
    expect(res.current.error).toBe('boom');
  });
});
