/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/sidebar.tsx
 */
"use client";
import type { ComponentProps, ReactNode } from "react";
import { definePrimitive } from "@ui-sdk/core";
import { createParts, usePart, usePrimitive, type PartProps } from "@ui-sdk/react/primitive";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const on = (value: boolean) => (value ? "" : undefined);

type SidebarOptions = {
  collapsed?: boolean;
  defaultCollapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean, details: unknown) => void;
  openMobile?: boolean;
  defaultOpenMobile?: boolean;
  onOpenMobileChange?: (open: boolean, details: unknown) => void;
  mobileBreakpoint?: number;
};

const shellAttrs = (state: { collapsed: boolean; isMobile: boolean; openMobile: boolean }) => ({
  "data-collapsed": on(!state.isMobile && state.collapsed),
  "data-mobile": on(state.isMobile),
  "data-open": on(state.isMobile && state.openMobile),
});

const sidebarPrimitive = definePrimitive({
  name: "sidebar",
  options: {
    collapsed: "boolean",
    defaultCollapsed: "boolean",
    onCollapsedChange: "callback",
    openMobile: "boolean",
    defaultOpenMobile: "boolean",
    onOpenMobileChange: "callback",
    mobileBreakpoint: "number",
  },
  controlled: ["collapsed", "openMobile"],
  state: (o: SidebarOptions) => ({
    collapsed: o.collapsed ?? o.defaultCollapsed ?? false,
    openMobile: o.openMobile ?? o.defaultOpenMobile ?? false,
    isMobile: false,
    ready: false,
  }),
  sync: (o: SidebarOptions) => ({
    ...(o.collapsed === undefined ? {} : { collapsed: o.collapsed }),
    ...(o.openMobile === undefined ? {} : { openMobile: o.openMobile }),
  }),
  api: (context) => {
    let remeasure: (() => void) | undefined;
    let width = context.options().mobileBreakpoint;
    context.onOptions((options) => {
      if (options.mobileBreakpoint === width) return;
      width = options.mobileBreakpoint;
      remeasure?.();
    });
    const setOpenMobile = (open: boolean) => {
      if (context.store.get().openMobile === open) return false;
      context.store.set({ openMobile: open });
      return true;
    };
    const setCollapsed = (collapsed: boolean) => {
      if (context.store.get().collapsed === collapsed) return false;
      context.store.set({ collapsed });
      return true;
    };
    return {
      setCollapsed,
      setOpenMobile,
      toggle() {
        const { isMobile, openMobile, collapsed } = context.store.get();
        return isMobile ? setOpenMobile(!openMobile) : setCollapsed(!collapsed);
      },
      choose() {
        if (context.store.get().isMobile) setOpenMobile(false);
      },
      watch(el: HTMLElement) {
        const measure = () => {
          const narrow = el.clientWidth < (context.options().mobileBreakpoint ?? 640);
          if (narrow === context.store.get().isMobile) return;
          context.store.set({ isMobile: narrow });
          if (!narrow && context.store.get().openMobile) setOpenMobile(false);
        };
        remeasure = measure;
        measure();
        if (typeof ResizeObserver === "undefined") return () => {
          if (remeasure === measure) remeasure = undefined;
        };
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => {
          observer.disconnect();
          if (remeasure === measure) remeasure = undefined;
        };
      },
    };
  },
  slots: (slot) => ({
    provider: slot({
      state: (state) => ({ collapsed: state.collapsed, isMobile: state.isMobile, openMobile: state.openMobile }),
      attrs: shellAttrs,
      bind: (el, part) => part.api.watch(el),
    }),
    root: slot({
      state: (state) => ({
        collapsed: !state.isMobile && state.collapsed,
        isMobile: state.isMobile,
        open: state.isMobile && state.openMobile,
      }),
      attrs: (state, part) => ({
        id: `${part.id}-sidebar`,
        ...shellAttrs(state),
        inert: on(state.isMobile && !state.openMobile),
      }),
    }),
    scrim: slot({
      present: (state) => state.isMobile,
      state: (state) => ({ open: state.openMobile }),
      attrs: (state) => ({ "aria-hidden": "true", "data-open": on(state.openMobile) }),
    }),
    trigger: slot({
      state: (state) => ({ open: state.isMobile ? state.openMobile : !state.collapsed, isMobile: state.isMobile }),
      attrs: (state, part) => {
        const open = state.isMobile ? state.openMobile : !state.collapsed;
        return {
          type: "button",
          "aria-controls": `${part.id}-sidebar`,
          "aria-expanded": String(open),
          "aria-label": state.isMobile ? (open ? "Close sidebar" : "Open sidebar") : open ? "Collapse sidebar" : "Expand sidebar",
          "data-open": on(open),
        };
      },
      press: ({ api }) => api.toggle(),
    }),
    header: slot({}),
    footer: slot({}),
    content: slot({}),
    group: slot({}),
    "group-label": slot({}),
    "group-content": slot({}),
    menu: slot({}),
    "menu-item": slot({}),
    "menu-button": slot<{ id?: string; isActive?: boolean; tooltip?: string; href?: string }, { active: boolean; collapsed: boolean }>({
      props: { id: "id", isActive: "boolean", tooltip: "string", href: "string" },
      state: (state, part) => ({
        active: !!part.props.isActive,
        collapsed: !state.isMobile && state.collapsed,
      }),
      attrs: (state, part) => ({
        id: part.props.id,
        ...(part.props.href === undefined ? { type: "button" } : { href: part.props.href }),
        "data-active": on(!!part.props.isActive),
        "aria-current": part.props.isActive ? "page" : undefined,
        title: !state.isMobile && state.collapsed ? part.props.tooltip : undefined,
      }),
      press: ({ api }) => api.choose(),
    }),
    label: slot({}),
    "menu-badge": slot({}),
    inset: slot({}),
  }),
  agent: { actions: ["toggle", "setCollapsed", "setOpenMobile"] },
});

const parts = createParts(sidebarPrimitive, {
  scrim: "div",
  trigger: "button",
  "menu-button": "button",
  header: "div",
  footer: "div",
  content: "div",
  group: "div",
  "group-label": "div",
  "group-content": "div",
  menu: "ul",
  "menu-item": "li",
  label: "span",
  "menu-badge": "span",
  inset: "main",
});

export interface SidebarProviderProps extends SidebarOptions {
  className?: string;
  children?: ReactNode;
}

export function SidebarProvider({
  collapsed,
  defaultCollapsed,
  onCollapsedChange,
  openMobile,
  defaultOpenMobile,
  onOpenMobileChange,
  mobileBreakpoint = 640,
  className,
  children,
  ...rest
}: SidebarProviderProps) {
  const handle = usePrimitive(sidebarPrimitive, {
    collapsed,
    defaultCollapsed,
    onCollapsedChange,
    openMobile,
    defaultOpenMobile,
    onOpenMobileChange,
    mobileBreakpoint,
  } as any);
  return usePart(
    handle,
    "provider",
    {},
    {
      ...(rest as any),
      className: cx("sched-sidebar-provider group/sidebar-provider relative flex", className),
      children,
    },
    "div",
  );
}

export function Sidebar({ className, ...props }: PartProps<"aside", Record<string, unknown>>) {
  const Scrim = parts.Scrim;
  const aside = usePart(
    sidebarPrimitive,
    "root",
    {},
    {
      ...(props as any),
      className: cx(
        "sched-sidebar flex w-60 shrink-0 flex-col overflow-hidden bg-muted/45 text-foreground shadow-[inset_-1px_0_0_rgb(0_0_0/0.07)] dark:bg-card dark:shadow-[inset_-1px_0_0_rgb(255_255_255/0.07)]",
        "transition-[width] duration-300 ease-out data-collapsed:w-14",
        "data-mobile:absolute data-mobile:inset-y-0 data-mobile:left-0 data-mobile:z-40 data-mobile:w-[17rem] data-mobile:max-w-[85%] data-mobile:-translate-x-[calc(100%+48px)] data-mobile:transition-[translate] data-mobile:data-open:translate-x-0",
        className as string,
      ),
    },
    "aside",
  );
  return (
    <>
      <Scrim className="pointer-events-none absolute inset-0 z-30 bg-black/25 opacity-0 transition-opacity data-open:pointer-events-auto data-open:opacity-100 dark:bg-black/50" />
      {aside}
    </>
  );
}

type PartComponentProps = Record<string, unknown> & { className?: string; children?: ReactNode };

export function SidebarTrigger({ className, ...props }: PartComponentProps) {
  return (
    <parts.Trigger
      {...(props as any)}
      className={cx(
        "grid size-8 shrink-0 cursor-pointer place-items-center rounded-[8px] text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    />
  );
}

export function SidebarHeader({ className, ...props }: PartComponentProps) {
  return <parts.Header {...(props as any)} className={cx("flex h-12 shrink-0 items-center gap-2 px-2", className)} />;
}

export function SidebarFooter({ className, ...props }: PartComponentProps) {
  return <parts.Footer {...(props as any)} className={cx("flex flex-col gap-1 px-2 py-2", className)} />;
}

export function SidebarContent({ className, ...props }: PartComponentProps) {
  return (
    <parts.Content
      {...(props as any)}
      className={cx("flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-2 py-1", className)}
    />
  );
}

export function SidebarGroup({ className, ...props }: PartComponentProps) {
  return <parts.Group {...(props as any)} className={cx("flex flex-col", className)} />;
}

export function SidebarGroupLabel({ className, ...props }: PartComponentProps) {
  return (
    <parts.GroupLabel
      {...(props as any)}
      className={cx("flex h-7 w-full items-center gap-1 rounded-[8px] px-3 text-[11px] leading-none font-medium whitespace-nowrap text-muted-foreground", className)}
    />
  );
}

export function SidebarGroupContent({ className, ...props }: PartComponentProps) {
  return <parts.GroupContent {...(props as any)} className={cx("min-w-0", className)} />;
}

export function SidebarMenu({ className, ...props }: PartComponentProps) {
  return <parts.Menu {...(props as any)} className={cx("flex list-none flex-col gap-px p-0", className)} />;
}

export function SidebarMenuItem({ className, ...props }: PartComponentProps) {
  return <parts.MenuItem {...(props as any)} className={cx("min-w-0", className)} />;
}

export interface SidebarMenuButtonProps {
  isActive?: boolean;
  tooltip?: string;
  href?: string;
  id?: string;
  className?: string;
  children?: ReactNode;
  [key: string]: unknown;
}

export function SidebarMenuButton({ className, ...props }: SidebarMenuButtonProps) {
  const render = props.href ? <a /> : undefined;
  return (
    <parts.MenuButton
      {...(props as any)}
      render={render}
      className={cx(
        "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[9px] px-3 text-left text-[13px] leading-none font-medium whitespace-nowrap text-muted-foreground outline-none select-none",
        "not-data-active:hover:bg-foreground/5 hover:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-sm dark:data-active:bg-accent",
        "focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
        "[&>svg]:size-4 [&>svg]:shrink-0 [&>[data-slot=sidebar-label]]:min-w-0 [&>[data-slot=sidebar-label]]:flex-1 [&>[data-slot=sidebar-label]]:truncate",
        className,
      )}
    />
  );
}

export function SidebarLabel({ className, ...props }: PartComponentProps) {
  return <parts.Label {...(props as any)} className={cx("min-w-0 flex-1 truncate", className)} />;
}

export function SidebarMenuBadge({ className, ...props }: PartComponentProps) {
  return (
    <parts.MenuBadge
      {...(props as any)}
      className={cx(
        "ml-auto grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full bg-foreground/10 px-1.5 text-[11px] leading-none font-medium text-muted-foreground tabular-nums",
        className,
      )}
    />
  );
}

export function SidebarInset({ className, ...props }: PartComponentProps) {
  return <parts.Inset {...(props as any)} className={cx("min-w-0 flex-1", className)} />;
}

export default Sidebar;
