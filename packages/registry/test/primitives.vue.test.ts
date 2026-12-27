// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { h } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Badge from '../items/badge/vue/badge.vue';
import Button from '../items/button/vue/button.vue';
import Card, { CardContent, CardDescription, CardHeader, CardTitle } from '../items/card/vue/card.vue';
import Field, { FieldControl, FieldDescription, FieldError, FieldLabel } from '../items/field/vue/field.vue';
import Input from '../items/input/vue/input.vue';
import SegmentedControl, { SegmentedControlItem } from '../items/segmented-control/vue/segmented-control.vue';
import Select, {
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from '../items/select/vue/select.vue';
import Separator from '../items/separator/vue/separator.vue';
import Sidebar, {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from '../items/sidebar/vue/sidebar.vue';
import Tooltip, { TooltipContent, TooltipTrigger } from '../items/tooltip/vue/tooltip.vue';

let wrapper: ReturnType<typeof mount> | null = null;

function mountIn(component: unknown, props: Record<string, unknown> = {}, slots: Record<string, unknown> = {}) {
  wrapper = mount(component as never, { props, slots, attachTo: document.body } as never);
  return wrapper;
}

beforeEach(() => {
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
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

describe('new primitives (Vue)', () => {
  it('badge renders variants, count, dot and agent label', () => {
    const w = mountIn(Badge, { variant: 'success', dot: true, count: 12, max: 10, text: '10+' }, { default: () => 'ok' });
    const badge = w.find('.sched-badge');
    expect(badge.attributes('data-variant')).toBe('success');
    expect(badge.attributes('data-dot')).toBe('');
    expect(w.text()).toContain('10+');
    expect(badge.attributes('aria-label')).toBe('Badge: 10+');
  });

  it('badge carries semantic tone variants (warning, info)', () => {
    const warn = mountIn(Badge, { variant: 'warning' }, { default: () => 'degraded' });
    expect(warn.find('.sched-badge').classes().join(' ')).toContain('bg-amber-50');
    const info = mountIn(Badge, { variant: 'info' }, { default: () => 'running' });
    expect(info.find('.sched-badge').classes().join(' ')).toContain('bg-sky-50');
  });

  it('button renders variant/size and fires onClick', async () => {
    const onClick = vi.fn();
    const w = mountIn(Button, { variant: 'primary', size: 'sm', onClick }, { default: () => 'Pause' });
    const btn = w.find('button');
    expect(btn.attributes('data-variant')).toBe('primary');
    expect(btn.text()).toBe('Pause');
    await btn.trigger('click');
    expect(onClick).toHaveBeenCalled();
  });

  it('card composes header/title/description/content', () => {
    const w = mountIn(
      Card,
      { interactive: true },
      {
        default: () => [
          h(CardHeader, null, () => [h(CardTitle, null, () => 'Runs'), h(CardDescription, null, () => 'Execution history')]),
          h(CardContent, null, () => 'body'),
        ],
      },
    );
    const card = w.find('.sched-card');
    expect(card.attributes('data-interactive')).toBe('');
    expect(card.text()).toContain('Runs');
    expect(card.text()).toContain('Execution history');
    expect(card.text()).toContain('body');
  });

  it('field composes label, control, description and error', () => {
    const w = mountIn(
      Field,
      { name: 'task', invalid: true },
      {
        default: () => [
          h(FieldLabel, null, () => 'Task'),
          h(FieldControl, { defaultValue: 'backup' }),
          h(FieldDescription, null, () => 'Task name'),
          h(FieldError, null, () => 'Required'),
        ],
      },
    );
    expect(w.text()).toContain('Task');
    expect(w.text()).toContain('Task name');
    expect(w.text()).toContain('Required');
    expect((w.find('input').element as HTMLInputElement).value).toBe('backup');
  });

  it('input renders with sched-input class and placeholder', () => {
    const w = mountIn(Input, { placeholder: 'Filter by task…', defaultValue: 'abc' });
    const input = w.find('input.sched-input');
    expect(input.exists()).toBe(true);
    expect(input.attributes('placeholder')).toBe('Filter by task…');
    expect((input.element as HTMLInputElement).value).toBe('abc');
  });

  it('separator renders orientation', () => {
    const w = mountIn(Separator, { orientation: 'vertical' });
    expect(w.find('.sched-separator').exists()).toBe(true);
  });

  it('segmented-control renders items and checked state', () => {
    const w = mountIn(
      SegmentedControl,
      { defaultValue: 'runs', 'aria-label': 'Section' },
      {
        default: () => [
          h(SegmentedControlItem, { value: 'runs' }, () => 'Runs'),
          h(SegmentedControlItem, { value: 'schedules' }, () => 'Schedules'),
        ],
      },
    );
    const rootEl = w.find('.sched-segmented-control');
    expect(rootEl.text()).toContain('Runs');
    expect(rootEl.text()).toContain('Schedules');
    expect(rootEl.findAll('[role="radio"]').length).toBe(2);
  });

  it('select renders trigger, value and items', () => {
    const w = mountIn(
      Select,
      { defaultValue: 'beta' },
      {
        default: () => [
          h(SelectTrigger, null, () => [h(SelectValue, { placeholder: 'Pick task' })]),
          h(SelectContent, null, () => [
            h(SelectItem, { value: 'alpha' }, () => [h(SelectItemText, null, () => 'Alpha')]),
            h(SelectItem, { value: 'beta' }, () => [h(SelectItemText, null, () => 'Beta')]),
          ]),
        ],
      },
    );
    expect(w.find('.sched-select-trigger').exists()).toBe(true);
    expect(w.text()).toContain('Beta');
  });

  it('tooltip renders trigger', () => {
    const w = mountIn(
      Tooltip,
      {},
      {
        default: () => [
          h(TooltipTrigger, null, () => 'Hover'),
          h(TooltipContent, null, () => 'Tip text'),
        ],
      },
    );
    expect(w.text()).toContain('Hover');
  });

  it('sidebar renders provider, menu button, active state and trigger', () => {
    const w = mountIn(
      SidebarProvider,
      {},
      {
        default: () =>
          h(Sidebar, null, () => [
            h(SidebarTrigger),
            h(SidebarContent, null, () => [
              h(SidebarGroup, null, () => [
                h(SidebarGroupContent, null, () => [
                  h(SidebarMenu, null, () => [
                    h(SidebarMenuItem, null, () => [h(SidebarMenuButton, { isActive: true }, () => 'Runs')]),
                  ]),
                ]),
              ]),
            ]),
          ]),
      },
    );
    const aside = w.find('.sched-sidebar');
    expect(aside.exists()).toBe(true);
    expect(aside.text()).toContain('Runs');
    const active = w.find('[data-active]');
    expect(active.attributes('aria-current')).toBe('page');
    const trigger = w.find('[data-slot="sidebar-trigger"]');
    expect(trigger.exists()).toBe(true);
    expect(trigger.attributes('aria-controls')).toBeTruthy();
  });
});
