// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '@ui-sdk/vue/agent';
import TokensList from '../items/tokens-list/vue/tokens-list.vue';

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

const TOKENS = [
  { id: 't1', label: 'ci', taskName: 'nightly', createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, revokedAt: null },
  { id: 't2', label: 'old', taskName: 'nightly', createdAt: '2025-01-01T00:00:00.000Z', lastUsedAt: null, revokedAt: '2026-01-01T00:00:00.000Z' },
];

function mountTokens(props: Record<string, unknown> = {}) {
  wrapper = mount(TokensList as never, { props: { tokens: TOKENS, ...props }, attachTo: document.body } as never);
  return wrapper;
}

beforeEach(() => stubs());
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('tokens-list (Vue)', () => {
  it('renders tokens with label/task/dates and revoked marker; covers states', () => {
    const w = mountTokens({});
    const active = w.find('[data-token-id="t1"]');
    expect(active.text()).toContain('ci');
    expect(active.text()).toContain('task nightly');
    expect(active.text()).toContain('2026-01-01T00:00:00.000Z');
    expect(w.find('[data-token-id="t2"]').text()).toContain('revoked');
    w.unmount();
    wrapper = null;

    const empty = mountTokens({ tokens: [] });
    expect(empty.text()).toContain('No tokens.');
    empty.unmount();
    wrapper = null;

    const err = mountTokens({ error: 'boom' });
    expect(err.find('[data-state]').attributes('data-state')).toBe('error');
    err.unmount();
    wrapper = null;

    const loading = mountTokens({ loading: true });
    expect(loading.text()).toContain('Loading tokens…');
  });

  it('revoke is two-step with confirmation', async () => {
    const w = mountTokens({});
    const btn = () =>
      w
        .find('[data-token-id="t1"]')
        .findAll('button')
        .find((b) => b.text() === 'Revoke' || b.text() === 'Confirm revoke')!;
    await btn().trigger('click');
    expect(btn().text()).toBe('Confirm revoke');
    expect(w.emitted('revoke')).toBeUndefined();
    await btn().trigger('click');
    expect(w.emitted('revoke')?.at(-1)).toEqual(['t1']);
    expect(w.find('[data-token-id="t2"]').find('button').exists()).toBe(false);
  });

  it('agent revokes a token and sees the list', async () => {
    const w = mountTokens({});
    const entry = agent.snapshot().find((e) => (e.label ?? '').includes('Tokens list'));
    expect(entry, JSON.stringify(agent.snapshot())).toBeTruthy();
    const res = await agent.act({ steps: [{ ref: 'Tokens list', action: 'revoke', args: ['t1'] }] });
    expect(res.ok, res.error?.message).toBe(true);
    expect(w.emitted('revoke')).toBeUndefined();
    const res2 = await agent.act({ steps: [{ ref: 'Tokens list', action: 'revoke', args: ['t1'] }] });
    expect(res2.ok, res2.error?.message).toBe(true);
    expect(w.emitted('revoke')?.at(-1)).toEqual(['t1']);
  });
});
