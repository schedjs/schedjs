// @vitest-environment happy-dom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Badge } from '../items/badge/react/badge.js';
import { Button } from '../items/button/react/button.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../items/card/react/card.js';
import { Field, FieldControl, FieldDescription, FieldError, FieldLabel } from '../items/field/react/field.js';
import { Input } from '../items/input/react/input.js';
import { SegmentedControl, SegmentedControlItem } from '../items/segmented-control/react/segmented-control.js';
import { Select, SelectContent, SelectItem, SelectItemText, SelectTrigger, SelectValue } from '../items/select/react/select.js';
import { Separator } from '../items/separator/react/separator.js';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from '../items/sidebar/react/sidebar.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../items/tooltip/react/tooltip.js';

let container: HTMLDivElement;
let root: Root;

function mount(node: unknown) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(node as never);
  });
  return container;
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
  act(() => root?.unmount());
  container?.remove();
  document.body.innerHTML = '';
});

describe('new primitives (React)', () => {
  it('badge renders variants, count, dot and agent label', () => {
    const el = mount(createElement(Badge, { variant: 'success', dot: true, count: 12, max: 10, text: '10+' }, 'ok'));
    const badge = el.querySelector('.sched-badge')!;
    expect(badge.getAttribute('data-variant')).toBe('success');
    expect(badge.getAttribute('data-dot')).toBe('');
    expect(badge.textContent).toContain('10+');
    expect(badge.getAttribute('aria-label')).toBe('Badge: 10+');
  });

  it('badge carries semantic tone variants (warning, info)', () => {
    const warn = mount(createElement(Badge, { variant: 'warning' }, 'degraded'));
    expect(warn.querySelector('.sched-badge')!.className).toContain('bg-amber-50');
    const info = mount(createElement(Badge, { variant: 'info' }, 'running'));
    expect(info.querySelector('.sched-badge')!.className).toContain('bg-sky-50');
  });

  it('button renders variant/size and fires onClick', () => {
    const onClick = vi.fn();
    const el = mount(createElement(Button, { variant: 'primary', size: 'sm', onClick }, 'Pause'));
    const btn = el.querySelector('button')!;
    expect(btn.getAttribute('data-variant')).toBe('primary');
    expect(btn.textContent).toBe('Pause');
    act(() => btn.click());
    expect(onClick).toHaveBeenCalled();
  });

  it('card composes header/title/description/content', () => {
    const el = mount(
      createElement(Card, { interactive: true }, [
        createElement(CardHeader, { key: 'h' }, [
          createElement(CardTitle, { key: 't' }, 'Runs'),
          createElement(CardDescription, { key: 'd' }, 'Execution history'),
        ]),
        createElement(CardContent, { key: 'c' }, 'body'),
      ]),
    );
    const card = el.querySelector('.sched-card')!;
    expect(card.getAttribute('data-interactive')).toBe('');
    expect(card.textContent).toContain('Runs');
    expect(card.textContent).toContain('Execution history');
    expect(card.textContent).toContain('body');
  });

  it('field composes label, control, description and error', () => {
    const el = mount(
      createElement(Field, { name: 'task', invalid: true }, [
        createElement(FieldLabel, { key: 'l' }, 'Task'),
        createElement(FieldControl, { key: 'c', defaultValue: 'backup' }),
        createElement(FieldDescription, { key: 'd' }, 'Task name'),
        createElement(FieldError, { key: 'e' }, 'Required'),
      ]),
    );
    expect(el.textContent).toContain('Task');
    expect(el.textContent).toContain('Task name');
    expect(el.textContent).toContain('Required');
    expect(el.querySelector('input')?.value).toBe('backup');
  });

  it('input renders with sched-input class and placeholder', () => {
    const el = mount(createElement(Input, { placeholder: 'Filter by task…', defaultValue: 'abc' }));
    const input = el.querySelector('input.sched-input') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.placeholder).toBe('Filter by task…');
    expect(input.value).toBe('abc');
  });

  it('separator renders orientation', () => {
    const el = mount(createElement(Separator, { orientation: 'vertical' }));
    expect(el.querySelector('.sched-separator')).toBeTruthy();
  });

  it('segmented-control renders items and checked state', () => {
    const el = mount(
      createElement(
        SegmentedControl,
        { defaultValue: 'runs', 'aria-label': 'Section' },
        createElement(SegmentedControlItem, { value: 'runs' }, 'Runs'),
        createElement(SegmentedControlItem, { value: 'schedules' }, 'Schedules'),
      ),
    );
    const rootEl = el.querySelector('.sched-segmented-control')!;
    expect(rootEl.textContent).toContain('Runs');
    expect(rootEl.textContent).toContain('Schedules');
    const items = rootEl.querySelectorAll('[role="radio"]');
    expect(items.length).toBe(2);
  });

  it('segmented-control items are type=button and never submit a surrounding form', () => {
    const onSubmit = vi.fn((e: Event) => e.preventDefault());
    const el = mount(
      createElement(
        'form',
        { onSubmit },
        createElement(
          SegmentedControl,
          { defaultValue: 'all', name: 'seg' },
          createElement(SegmentedControlItem, { value: 'all' }, 'All'),
          createElement(SegmentedControlItem, { value: 'admin' }, 'Admin'),
        ),
      ),
    );
    const buttons = [...el.querySelectorAll('button')];
    const admin = buttons.find((b) => b.textContent?.trim() === 'Admin')!;
    expect(admin).toBeTruthy();
    expect(admin.getAttribute('type')).toBe('button');
    act(() => admin.click());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('select renders trigger, value and items', () => {
    const el = mount(
      createElement(
        Select,
        { defaultValue: 'beta' },
        createElement(SelectTrigger, null, createElement(SelectValue, { placeholder: 'Pick task' })),
        createElement(
          SelectContent,
          null,
          createElement(SelectItem, { value: 'alpha' }, createElement(SelectItemText, null, 'Alpha')),
          createElement(SelectItem, { value: 'beta' }, createElement(SelectItemText, null, 'Beta')),
        ),
      ),
    );
    expect(el.querySelector('.sched-select-trigger')).toBeTruthy();
    expect(el.textContent).toContain('Beta');
  });

  it('tooltip renders trigger', () => {
    const el = mount(
      createElement(Tooltip, null, [
        createElement(TooltipTrigger, { key: 't' }, 'Hover'),
        createElement(TooltipContent, { key: 'c' }, 'Tip text'),
      ]),
    );
    expect(el.textContent).toContain('Hover');
  });

  it('sidebar renders provider, menu button, active state and trigger', () => {
    const el = mount(
      createElement(
        SidebarProvider,
        null,
        createElement(Sidebar, null, [
          createElement(SidebarTrigger, { key: 'tr' }),
          createElement(
            SidebarContent,
            { key: 'c' },
            createElement(
              SidebarGroup,
              null,
              createElement(
                SidebarGroupContent,
                null,
                createElement(
                  SidebarMenu,
                  null,
                  createElement(
                    SidebarMenuItem,
                    null,
                    createElement(SidebarMenuButton, { isActive: true }, 'Runs'),
                  ),
                ),
              ),
            ),
          ),
        ]),
      ),
    );
    const aside = el.querySelector('.sched-sidebar')!;
    expect(aside).toBeTruthy();
    expect(aside.textContent).toContain('Runs');
    const active = el.querySelector('[data-active]')!;
    expect(active.getAttribute('aria-current')).toBe('page');
    expect(el.querySelector('[data-slot="sidebar-trigger"]')?.getAttribute('aria-controls')).toBeTruthy();
    expect(el.querySelector('[data-slot="sidebar-trigger"]')?.getAttribute('aria-label')).toMatch(/sidebar/);
  });
});
