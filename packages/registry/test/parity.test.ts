// @vitest-environment happy-dom
/**
 * Parity gate (task:5625): one agent scenario (snapshot/act) per registry item,
 * run against both bindings; canonized snapshots must match with diff 0.
 */
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent as createReactAgent } from '@ui-sdk/react/agent';
import { createAgent as createVueAgent } from '@ui-sdk/vue/agent';
import { canonizeSnapshot, parityDiff, stableStringify, type CanonicalScenario } from '../src/parity.js';
import { CronField } from '../items/cron-field/react/cron-field.js';
import { RunStatus } from '../items/run-status/react/run-status.js';
import { QueueHealth } from '../items/queue-health/react/queue-health.js';
import { RunsBlock } from '../items/runs-block/react/runs-block.js';
import { ScheduleForm } from '../items/schedule-form/react/schedule-form.js';
import { WebhookDeliveries } from '../items/webhook-deliveries/react/webhook-deliveries.js';
import { OutboundSubscriptions } from '../items/outbound-subscriptions/react/outbound-subscriptions.js';
import { OutboundDeliveries } from '../items/outbound-deliveries/react/outbound-deliveries.js';
import { TokensList } from '../items/tokens-list/react/tokens-list.js';
import { UpcomingRuns } from '../items/upcoming-runs/react/upcoming-runs.js';
import { DataTable } from '../items/data-table/react/data-table.js';
import { RunLog } from '../items/run-log/react/run-log.js';
import { Badge } from '../items/badge/react/badge.js';
import { Button } from '../items/button/react/button.js';
import { Input } from '../items/input/react/input.js';
import { SegmentedControl } from '../items/segmented-control/react/segmented-control.js';
import { Separator } from '../items/separator/react/separator.js';
import CronFieldVue from '../items/cron-field/vue/cron-field.vue';
import RunStatusVue from '../items/run-status/vue/run-status.vue';
import QueueHealthVue from '../items/queue-health/vue/queue-health.vue';
import RunsBlockVue from '../items/runs-block/vue/runs-block.vue';
import ScheduleFormVue from '../items/schedule-form/vue/schedule-form.vue';
import WebhookDeliveriesVue from '../items/webhook-deliveries/vue/webhook-deliveries.vue';
import OutboundSubscriptionsVue from '../items/outbound-subscriptions/vue/outbound-subscriptions.vue';
import OutboundDeliveriesVue from '../items/outbound-deliveries/vue/outbound-deliveries.vue';
import TokensListVue from '../items/tokens-list/vue/tokens-list.vue';
import UpcomingRunsVue from '../items/upcoming-runs/vue/upcoming-runs.vue';
import DataTableVue from '../items/data-table/vue/data-table.vue';
import RunLogVue from '../items/run-log/vue/run-log.vue';
import BadgeVue from '../items/badge/vue/badge.vue';
import ButtonVue from '../items/button/vue/button.vue';
import InputVue from '../items/input/vue/input.vue';
import SegmentedControlVue from '../items/segmented-control/vue/segmented-control.vue';
import SeparatorVue from '../items/separator/vue/separator.vue';
import { PARITY_SCENARIOS, type ParityScenario } from './parity.scenarios.js';

type AnyComponent = never;

const REACT: Record<string, AnyComponent> = {
  'cron-field': CronField as never,
  'run-status': RunStatus as never,
  'queue-health': QueueHealth as never,
  'runs-block': RunsBlock as never,
  'schedule-form': ScheduleForm as never,
  'webhook-deliveries': WebhookDeliveries as never,
  'outbound-subscriptions': OutboundSubscriptions as never,
  'outbound-deliveries': OutboundDeliveries as never,
  'tokens-list': TokensList as never,
  'upcoming-runs': UpcomingRuns as never,
  'data-table': DataTable as never,
  'run-log': RunLog as never,
  badge: Badge as never,
  button: Button as never,
  input: Input as never,
  'segmented-control': SegmentedControl as never,
  separator: Separator as never,
};
const VUE: Record<string, AnyComponent> = {
  'cron-field': CronFieldVue as never,
  'run-status': RunStatusVue as never,
  'queue-health': QueueHealthVue as never,
  'runs-block': RunsBlockVue as never,
  'schedule-form': ScheduleFormVue as never,
  'webhook-deliveries': WebhookDeliveriesVue as never,
  'outbound-subscriptions': OutboundSubscriptionsVue as never,
  'outbound-deliveries': OutboundDeliveriesVue as never,
  'tokens-list': TokensListVue as never,
  'upcoming-runs': UpcomingRunsVue as never,
  'data-table': DataTableVue as never,
  'run-log': RunLogVue as never,
  badge: BadgeVue as never,
  button: ButtonVue as never,
  input: InputVue as never,
  'segmented-control': SegmentedControlVue as never,
  separator: SeparatorVue as never,
};

function shims() {
  (globalThis as unknown as { __UI_SDK_STRICT__?: boolean }).__UI_SDK_STRICT__ = true;
  (HTMLElement.prototype as unknown as { showPopover: () => void }).showPopover = () => {};
  (HTMLElement.prototype as unknown as { hidePopover: () => void }).hidePopover = () => {};
  (Element.prototype as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [];
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
  (Element.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  (Element.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
  (HTMLElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

beforeEach(() => {
  shims();
});

afterEach(() => {
  document.body.innerHTML = '';
});

async function runReact(scenario: ParityScenario): Promise<CanonicalScenario> {
  const agent = createReactAgent();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(createElement(REACT[scenario.name] as never, scenario.props));
  });
  const collected: CanonicalScenario['steps'] = [];
  for (const step of scenario.steps) {
    if (step.steps && step.steps.length > 0) {
      const result = await agent.act({ steps: step.steps });
      expect(result.ok, `${scenario.name} react/${step.name}: ${result.error?.message}`).toBe(true);
      act(() => {});
    }
    collected.push({ name: step.name, snapshot: canonizeSnapshot(scenario.name, agent.snapshot()) });
  }
  act(() => root.unmount());
  container.remove();
  return { item: scenario.name, steps: collected };
}

async function runVue(scenario: ParityScenario): Promise<CanonicalScenario> {
  const agent = createVueAgent();
  const wrapper = mount(VUE[scenario.name] as never, {
    props: scenario.props,
    attachTo: document.body,
  } as never);
  await nextTick();
  const collected: CanonicalScenario['steps'] = [];
  for (const step of scenario.steps) {
    if (step.steps && step.steps.length > 0) {
      const result = await agent.act({ steps: step.steps });
      expect(result.ok, `${scenario.name} vue/${step.name}: ${result.error?.message}`).toBe(true);
      await nextTick();
    }
    collected.push({ name: step.name, snapshot: canonizeSnapshot(scenario.name, agent.snapshot()) });
  }
  wrapper.unmount();
  return { item: scenario.name, steps: collected };
}

describe('React/Vue agent parity (diff 0 after canonization)', () => {
  for (const scenario of PARITY_SCENARIOS) {
    it(`${scenario.name}: canonical snapshots are identical`, async () => {
      const react = await runReact(scenario);
      const vue = await runVue(scenario);
      const diffs = parityDiff(react, vue);
      if (diffs.length > 0) {
        throw new Error(
          `${scenario.name}: parity diff ${diffs.length}\n${diffs.join('\n')}\n\nREACT ${stableStringify(react)}\n\nVUE ${stableStringify(vue)}`,
        );
      }
      expect(diffs).toEqual([]);
      expect(stableStringify(react)).toBe(stableStringify(vue));
    });
  }
});
