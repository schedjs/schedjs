import { describe, expect, it } from 'vitest';
import { canonizeNode, canonizeSnapshot, parityDiff, stableStringify } from '../src/parity.js';

describe('canonizeSnapshot (parity gate normalizer)', () => {
  it('maps an agent entry to {role,label,value,state} without binding-specific ref/source', () => {
    const entries = [
      {
        ref: 'c1',
        component: 'input',
        label: 'Cron expression',
        value: '*/15 * * * *',
        actions: ['setValue', 'clear'],
        source: 'components/ui/cron-field.tsx:12',
      },
    ];
    const snap = canonizeSnapshot('cron-field', entries);
    expect(snap).toEqual({
      item: 'cron-field',
      nodes: [
        {
          role: 'input',
          label: 'Cron expression',
          value: '*/15 * * * *',
          state: { actions: ['clear', 'setValue'] },
        },
      ],
    });
  });

  it('gives diff 0 for entries differing only in ref / source / key order', () => {
    const react = [{ ref: 'c1', component: 'input', label: 'Cron expression', value: '0 9 * * *', actions: ['setValue'] }];
    const vue = [{ actions: ['setValue'], value: '0 9 * * *', label: 'Cron expression', component: 'input', ref: 'c7', source: 'vue/x.vue' }];
    expect(canonizeSnapshot('cron-field', react)).toEqual(canonizeSnapshot('cron-field', vue));
    expect(stableStringify(canonizeSnapshot('cron-field', react))).toBe(stableStringify(canonizeSnapshot('cron-field', vue)));
  });

  it('defaults missing label to empty string and missing value to null, keeps other state sorted', () => {
    const node = canonizeNode({ ref: 'x', component: 'run-status', error: '', actions: [] });
    expect(node).toEqual({ role: 'run-status', label: '', value: null, state: { actions: [], error: '' } });
  });

  it('normalizes nested state values (objects sorted, arrays kept in order, undefined dropped)', () => {
    const node = canonizeNode({
      ref: 'x',
      component: 'data-table',
      label: 'Data table',
      b: 1,
      a: { z: 2, y: 3 },
      skipped: undefined,
      items: [{ label: 'r2', value: 'r2' }, { label: 'r1', value: 'r1' }],
    } as never);
    expect(node.value).toBe(null);
    expect(Object.keys(node.state)).toEqual(['a', 'b', 'items']);
    expect(node.state.a).toEqual({ y: 3, z: 2 });
    expect(node.state.items).toEqual([
      { label: 'r2', value: 'r2' },
      { label: 'r1', value: 'r1' },
    ]);
    expect(stableStringify(canonizeNode({ ref: 'x', component: 'c', skipped: undefined } as never))).not.toContain('skipped');
  });

  it('parityDiff is empty for identical scenarios and names the differing path otherwise', () => {
    const a = { item: 'run-status', steps: [{ name: 'initial', snapshot: canonizeSnapshot('run-status', [{ ref: 'c1', component: 'run-status', label: 'Run status: Queued' }]) }] };
    const b = { item: 'run-status', steps: [{ name: 'initial', snapshot: canonizeSnapshot('run-status', [{ ref: 'c2', component: 'run-status', label: 'Run status: Queued' }]) }] };
    expect(parityDiff(a, b)).toEqual([]);
    const c = { item: 'run-status', steps: [{ name: 'initial', snapshot: canonizeSnapshot('run-status', [{ ref: 'c2', component: 'run-status', label: 'Run status: Failed' }]) }] };
    const diffs = parityDiff(a, c);
    expect(diffs.length).toBe(1);
    expect(diffs[0]).toContain('steps[0].snapshot.nodes[0].label');
    const d = { item: 'run-status', steps: [{ name: 'initial', snapshot: canonizeSnapshot('run-status', []) }] };
    expect(parityDiff(a, d).length).toBeGreaterThan(0);
    expect(parityDiff(a, { ...a, item: 'other' }).length).toBe(1);
  });
});
