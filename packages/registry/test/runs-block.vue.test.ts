// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import RunsBlock from '../items/runs-block/vue/runs-block.vue';

const agent = createAgent();
let wrapper: ReturnType<typeof mount> | null = null;

function stubs() {
  (HTMLElement.prototype as unknown as { showPopover: () => void }).showPopover = () => {};
  (HTMLElement.prototype as unknown as { hidePopover: () => void }).hidePopover = () => {};
  (Element.prototype as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [];
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
  (Element.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  (Element.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const ROWS = [
  { id: 'r1', taskName: 'nightly', runner: 'http', status: 'failed' },
  { id: 'r2', taskName: 'warmup', runner: 'docker', status: 'running' },
];

function mountRuns(props: Record<string, unknown> = {}) {
  wrapper = mount(RunsBlock as never, { props: { rows: ROWS, ...props }, attachTo: document.body } as never);
  return wrapper;
}

beforeEach(() => stubs());
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('runs-block (Vue)', () => {
  it('renders rows and covers loading/empty/error states', () => {
    const w = mountRuns({});
    expect(w.find('[data-run-id="r1"]').text()).toContain('nightly');
    expect(w.find('[data-run-id="r2"]').text()).toContain('running');
    w.unmount();
    wrapper = null;

    const empty = mountRuns({ rows: [] });
    expect(empty.text()).toContain('No runs.');
    empty.unmount();
    wrapper = null;

    const error = mountRuns({ error: 'boom' });
    expect(error.text()).toContain('boom');
    expect(error.find('[data-state]').attributes('data-state')).toBe('error');
    error.unmount();
    wrapper = null;

    const loading = mountRuns({ loading: true });
    expect(loading.text()).toContain('Loading runs…');
  });

  it('filters emit filterChange, paging emits pageChange', async () => {
    const w = mountRuns({ page: 1, hasMore: true });
    await w.find('select[aria-label="Status filter"]').setValue('failed');
    expect(w.emitted('filterChange')?.at(-1)).toEqual([{ status: 'failed' }]);
    await w.find('input[aria-label="Task filter"]').setValue('nightly');
    await w.find('form').trigger('submit');
    expect(w.emitted('filterChange')?.at(-1)).toEqual([{ status: 'failed', task: 'nightly' }]);
    const next = w.findAll('button').find((b) => b.text() === 'Next')!;
    await next.trigger('click');
    expect(w.emitted('pageChange')?.at(-1)).toEqual([2]);
  });

  it('bulk cancel/retry pass selected ids', async () => {
    const w = mountRuns({});
    const cancel = () => w.findAll('button').find((b) => b.text() === 'Cancel selected')!;
    expect((cancel().element as HTMLButtonElement).disabled).toBe(true);
    await w.find('input[aria-label="Select r1"]').setValue(true);
    await w.find('input[aria-label="Select r2"]').setValue(true);
    await cancel().trigger('click');
    expect(w.emitted('bulkCancel')?.at(-1)).toEqual([['r1', 'r2']]);
    await w.findAll('button').find((b) => b.text() === 'Retry selected')!.trigger('click');
    expect(w.emitted('bulkRetry')?.at(-1)).toEqual([['r1', 'r2']]);
  });

  it('delete is two-step: first click arms (sure?), second click emits delete', async () => {
    const w = mountRuns({});
    const del = () =>
      w
        .find('[data-run-id="r1"]')
        .findAll('button')
        .find((b) => b.text() === 'Delete' || b.text() === 'sure?')!;
    await del().trigger('click');
    expect(del().text()).toBe('sure?');
    expect(w.emitted('delete')).toBeUndefined();
    await del().trigger('click');
    expect(w.emitted('delete')?.at(-1)).toEqual(['r1']);
  });

  it('auto-refresh emits refresh on the refreshMs interval', async () => {
    mountRuns({ refreshMs: 15 });
    const deadline = Date.now() + 1500;
    while ((wrapper!.emitted('refresh') ?? []).length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect((wrapper!.emitted('refresh') ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('agent sees the runs action surface', async () => {
    const w = mountRuns({});
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Runs block'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    expect((entry as { actions?: string[] }).actions).toEqual(expect.arrayContaining(['refresh', 'bulkCancel', 'bulkRetry']));
    await w.find('input[aria-label="Select r1"]').setValue(true);
    const res = await agent.act({ steps: [{ ref: 'Runs block', action: 'bulkCancel' }] });
    expect(res.ok, res.error?.message).toBe(true);
    expect(w.emitted('bulkCancel')?.at(-1)).toEqual([['r1']]);
  });
});
