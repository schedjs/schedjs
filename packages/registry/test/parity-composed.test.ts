// @vitest-environment happy-dom
/**
 * Parity gate for composed items (card, field, select, sidebar, tooltip): the same
 * markup tree is rendered in React and Vue and the canonized agent snapshots must match.
 */
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { mount } from '@vue/test-utils';
import { h, nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent as createReactAgent } from '@ui-sdk/react/agent';
import { createAgent as createVueAgent } from '@ui-sdk/vue/agent';
import { canonizeSnapshot, parityDiff, type CanonicalSnapshot } from '../src/parity.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../items/card/react/card.js';
import { Field, FieldControl, FieldDescription, FieldError, FieldLabel } from '../items/field/react/field.js';
import { Select, SelectContent, SelectItem, SelectItemText, SelectTrigger, SelectValue } from '../items/select/react/select.js';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from '../items/sidebar/react/sidebar.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../items/tooltip/react/tooltip.js';
import CardVue, { CardContent as CardContentVue, CardDescription as CardDescriptionVue, CardHeader as CardHeaderVue, CardTitle as CardTitleVue } from '../items/card/vue/card.vue';
import FieldVue, { FieldControl as FieldControlVue, FieldDescription as FieldDescriptionVue, FieldError as FieldErrorVue, FieldLabel as FieldLabelVue } from '../items/field/vue/field.vue';
import SelectVue, { SelectContent as SelectContentVue, SelectItem as SelectItemVue, SelectItemText as SelectItemTextVue, SelectTrigger as SelectTriggerVue, SelectValue as SelectValueVue } from '../items/select/vue/select.vue';
import SidebarVue, {
  SidebarContent as SidebarContentVue,
  SidebarGroup as SidebarGroupVue,
  SidebarGroupContent as SidebarGroupContentVue,
  SidebarMenu as SidebarMenuVue,
  SidebarMenuButton as SidebarMenuButtonVue,
  SidebarMenuItem as SidebarMenuItemVue,
  SidebarProvider as SidebarProviderVue,
} from '../items/sidebar/vue/sidebar.vue';
import TooltipVue, { TooltipContent as TooltipContentVue, TooltipTrigger as TooltipTriggerVue } from '../items/tooltip/vue/tooltip.vue';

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

type Tree = { react: unknown; vue: () => unknown };

const TREES: Record<string, Tree> = {
  card: {
    react: createElement(Card, null, [
      createElement(CardHeader, { key: 'h' }, [
        createElement(CardTitle, { key: 't' }, 'Runs'),
        createElement(CardDescription, { key: 'd' }, 'History'),
      ]),
      createElement(CardContent, { key: 'c' }, 'body'),
    ]),
    vue: () =>
      h(CardVue, null, () => [
        h(CardHeaderVue, null, () => [
          h(CardTitleVue, null, () => 'Runs'),
          h(CardDescriptionVue, null, () => 'History'),
        ]),
        h(CardContentVue, null, () => 'body'),
      ]),
  },
  field: {
    react: createElement(Field, { name: 'task' }, [
      createElement(FieldLabel, { key: 'l' }, 'Task'),
      createElement(FieldControl, { key: 'c', defaultValue: 'backup' }),
      createElement(FieldDescription, { key: 'd' }, 'Task name'),
      createElement(FieldError, { key: 'e' }, 'Required'),
    ]),
    vue: () =>
      h(FieldVue, { name: 'task' }, () => [
        h(FieldLabelVue, null, () => 'Task'),
        h(FieldControlVue, { defaultValue: 'backup' }),
        h(FieldDescriptionVue, null, () => 'Task name'),
        h(FieldErrorVue, null, () => 'Required'),
      ]),
  },
  select: {
    react: createElement(Select, { defaultValue: 'beta' }, [
      createElement(SelectTrigger, { key: 't' }, createElement(SelectValue, { placeholder: 'Pick task' })),
      createElement(SelectContent, { key: 'c' }, [
        createElement(SelectItem, { key: 'a', value: 'alpha' }, createElement(SelectItemText, null, 'Alpha')),
        createElement(SelectItem, { key: 'b', value: 'beta' }, createElement(SelectItemText, null, 'Beta')),
      ]),
    ]),
    vue: () =>
      h(SelectVue, { defaultValue: 'beta' }, () => [
        h(SelectTriggerVue, null, () => [h(SelectValueVue, { placeholder: 'Pick task' })]),
        h(SelectContentVue, null, () => [
          h(SelectItemVue, { value: 'alpha' }, () => [h(SelectItemTextVue, null, () => 'Alpha')]),
          h(SelectItemVue, { value: 'beta' }, () => [h(SelectItemTextVue, null, () => 'Beta')]),
        ]),
      ]),
  },
  sidebar: {
    react: createElement(SidebarProvider, null, [
      createElement(Sidebar, { key: 's' }, [
        createElement(SidebarContent, { key: 'c' }, [
          createElement(SidebarGroup, { key: 'g' }, [
            createElement(SidebarGroupContent, { key: 'gc' }, [
              createElement(SidebarMenu, { key: 'm' }, [
                createElement(SidebarMenuItem, { key: 'i' }, [
                  createElement(SidebarMenuButton, { isActive: true }, 'Runs'),
                ]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]),
    vue: () =>
      h(SidebarProviderVue, null, () =>
        h(SidebarVue, null, () => [
          h(SidebarContentVue, null, () => [
            h(SidebarGroupVue, null, () => [
              h(SidebarGroupContentVue, null, () => [
                h(SidebarMenuVue, null, () => [
                  h(SidebarMenuItemVue, null, () => [h(SidebarMenuButtonVue, { isActive: true }, () => 'Runs')]),
                ]),
              ]),
            ]),
          ]),
        ]),
      ),
  },
  tooltip: {
    react: createElement(Tooltip, null, [
      createElement(TooltipTrigger, { key: 't' }, 'Hover'),
      createElement(TooltipContent, { key: 'c' }, 'Tip text'),
    ]),
    vue: () =>
      h(TooltipVue, null, () => [
        h(TooltipTriggerVue, null, () => 'Hover'),
        h(TooltipContentVue, null, () => 'Tip text'),
      ]),
  },
};

async function reactSnapshot(item: string): Promise<CanonicalSnapshot> {
  const agent = createReactAgent();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(TREES[item]!.react as never);
  });
  const snap = canonizeSnapshot(item, agent.snapshot());
  act(() => root.unmount());
  container.remove();
  return snap;
}

async function vueSnapshot(item: string): Promise<CanonicalSnapshot> {
  const agent = createVueAgent();
  const wrapper = mount({ render: () => TREES[item]!.vue() } as never, { attachTo: document.body });
  await nextTick();
  const snap = canonizeSnapshot(item, agent.snapshot());
  wrapper.unmount();
  return snap;
}

describe('new primitives parity — composed items', () => {
  for (const item of Object.keys(TREES)) {
    it(`${item}: React snapshot equals Vue snapshot`, async () => {
      const react = await reactSnapshot(item);
      const vue = await vueSnapshot(item);
      const left = { item, steps: [{ name: 'initial', snapshot: react }] };
      const right = { item, steps: [{ name: 'initial', snapshot: vue }] };
      expect(parityDiff(left, right)).toEqual([]);
    });
  }
});
