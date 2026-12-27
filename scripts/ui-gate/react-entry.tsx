import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import './harness.css';
import { applyTheme, query } from './demos-data.js';
import { reactDemo } from './demos-react.js';
import { RunLog } from '../../packages/registry/items/run-log/react/run-log.js';
import { logLines } from './demos-data.js';

const { item, theme, mode } = query();
applyTheme(theme);
const host = document.getElementById('item')!;

if (mode === 'perf') {
  const entries = logLines(10000);
  const run = () => {
    const container = document.createElement('div');
    host.append(container);
    const t0 = performance.now();
    const root = createRoot(container);
    flushSync(() => {
      root.render(createElement(RunLog as never, { entries, height: 240 } as never));
    });
    const ms = performance.now() - t0;
    flushSync(() => root.unmount());
    container.remove();
    return ms;
  };
  run();
  const samples = Array.from({ length: 5 }, run);
  (window as unknown as { __gatePerf?: number[] }).__gatePerf = samples;
  (window as unknown as { __gateReady?: boolean }).__gateReady = true;
} else {
  createRoot(host).render(reactDemo(item));
  requestAnimationFrame(() => {
    (window as unknown as { __gateReady?: boolean }).__gateReady = true;
  });
}
