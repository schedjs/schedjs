import { mount } from '@vue/test-utils';
import { createApp, h } from 'vue';
import './harness.css';
import { applyTheme, query } from './demos-data.js';
import { vueDemo } from './demos-vue.js';
import RunLog from '../../packages/registry/items/run-log/vue/run-log.vue';
import { logLines } from './demos-data.js';

const { item, theme, mode } = query();
applyTheme(theme);
const host = document.getElementById('item')!;

if (mode === 'perf') {
  const entries = logLines(10000);
  const run = () => {
    const el = document.createElement('div');
    host.append(el);
    const t0 = performance.now();
    const app = createApp({ render: () => h(RunLog as never, { entries, height: 240 }) });
    app.mount(el);
    const ms = performance.now() - t0;
    app.unmount();
    el.remove();
    return ms;
  };
  run();
  const samples = Array.from({ length: 5 }, run);
  (window as unknown as { __gatePerf?: number[] }).__gatePerf = samples;
  (window as unknown as { __gateReady?: boolean }).__gateReady = true;
} else {
  const demo = vueDemo(item);
  mount(demo.component as never, { props: demo.props, attachTo: host } as never);
  requestAnimationFrame(() => {
    (window as unknown as { __gateReady?: boolean }).__gateReady = true;
  });
}
