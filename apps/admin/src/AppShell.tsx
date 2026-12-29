import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Activity, CalendarClock, ChevronsUpDown, Database, KeyRound, ListChecks, LogOut, PanelLeft, Pause, Play, ScrollText, Send, Terminal, Users, Webhook } from 'lucide-react';
import { Badge } from '../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../packages/registry/items/button/react/button.js';
import { Separator } from '../../../packages/registry/items/separator/react/separator.js';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from '../../../packages/registry/items/sidebar/react/sidebar.js';
import type { AppConfig } from './config.js';
import type { MeSubject, QueueState } from './adapter.js';
import { NAV_GROUPS, isAdminOnlyRoute, routeLabel, routePath, type RouteId } from './router.js';
import { formatStamp } from './format.js';

const ICONS: Record<RouteId, ReactNode> = {
  overview: <Activity aria-hidden="true" />,
  runs: <Terminal aria-hidden="true" />,
  schedules: <CalendarClock aria-hidden="true" />,
  tasks: <ListChecks aria-hidden="true" />,
  sources: <Database aria-hidden="true" />,
  webhooks: <Webhook aria-hidden="true" />,
  'outbound/subscriptions': <Webhook aria-hidden="true" />,
  'outbound/deliveries': <Webhook aria-hidden="true" />,
  'outbound/events': <Webhook aria-hidden="true" />,
  tokens: <Send aria-hidden="true" />,
  'access/users': <Users aria-hidden="true" />,
  'access/keys': <KeyRound aria-hidden="true" />,
  'access/audit': <ScrollText aria-hidden="true" />,
};

const COLLAPSE_KEY = 'sched-sidebar-collapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

function subjectName(subject: MeSubject | null): string {
  if (!subject) return 'admin';
  if (subject.login) return subject.login;
  if (subject.label) return subject.label;
  if (subject.kind === 'system') return 'dev (no auth)';
  return subject.kind;
}

function subjectInitials(subject: MeSubject | null): string {
  const name = subjectName(subject).trim();
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  return (name.slice(0, 2) || 'AD').toUpperCase();
}

/** Hide text labels when the sidebar is collapsed (attribute sits on the provider). */
const COLLAPSED_HIDE = 'group-data-[collapsed]/sidebar-provider:hidden';
const COLLAPSED_CENTER = 'group-data-[collapsed]/sidebar-provider:justify-center group-data-[collapsed]/sidebar-provider:px-0';

export interface AppShellProps {
  config: AppConfig;
  route: RouteId;
  onNavigate: (route: RouteId) => void;
  queue: QueueState | null;
  queueNote: string;
  queueBusy: boolean;
  onQueueAction: (action: 'pause' | 'resume') => void;
  /** Admin screens (Users/Keys/Audit) are only linked for admins (task:5852). */
  isAdmin: boolean;
  /** Viewer role: mutating controls (queue pause, source actions) are disabled. */
  canOperate: boolean;
  /** Current subject + role from GET /me (null: legacy/unknown — full UI). */
  subject: MeSubject | null;
  /** Shown in the sidebar user menu for cookie-session users: POST /auth/logout then back to login. */
  onLogout?: () => void;
  children: ReactNode;
}

export function AppShell(props: AppShellProps) {
  const { config, route, onNavigate, queue, queueNote, queueBusy, onQueueAction, isAdmin, subject, canOperate } = props;
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  const navGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => isAdmin || !isAdminOnlyRoute(item.id)),
  })).filter((group) => group.items.length > 0);
  const queueLabel = queueNote
    ? 'queue: n/a'
    : queue === null
      ? 'queue: …'
      : queue.paused
        ? `queue: paused (since ${formatStamp(queue.pausedAt)})`
        : 'queue: active';
  const queueVariant = queueNote ? 'secondary' : queue === null ? 'secondary' : queue.paused ? 'secondary' : 'success';

  function updateCollapsed(next: boolean) {
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
    } catch {
      /* private mode */
    }
  }

  useEffect(() => {
    if (!userMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) setUserMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUserMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [userMenuOpen]);

  return (
    <SidebarProvider
      className="min-h-screen bg-background text-foreground antialiased"
      collapsed={collapsed}
    >
      <Sidebar className="sticky top-0 h-screen self-start">
        <SidebarHeader className={collapsed ? 'justify-center px-0' : ''}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Activity className="size-4" aria-hidden="true" />
          </span>
          <span className={`flex min-w-0 flex-1 flex-col leading-tight ${COLLAPSED_HIDE}`}>
            <span className="truncate text-sm font-semibold">sched</span>
            <span className="truncate text-xs text-muted-foreground">admin</span>
          </span>
        </SidebarHeader>
        <SidebarContent>
          {navGroups.map((group) => (
            <SidebarGroup key={group.label}>
              <SidebarGroupLabel className={COLLAPSED_HIDE}>{group.label}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.items.map((item) => (
                    <SidebarMenuItem key={item.id}>
                      <SidebarMenuButton
                        href={routePath(config.appBase, item.id)}
                        isActive={route === item.id}
                        tooltip={item.label}
                        onClick={(e: { preventDefault?: () => void }) => {
                          e.preventDefault?.();
                          onNavigate(item.id);
                        }}
                      >
                        {ICONS[item.id]}
                        <SidebarLabel className={COLLAPSED_HIDE}>{item.label}</SidebarLabel>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </SidebarContent>
        <SidebarFooter className="border-t border-border/60">
          <div ref={userMenuRef} className="relative">
            <button
              type="button"
              data-testid="user-menu-button"
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              aria-label="User menu"
              onClick={() => setUserMenuOpen((open) => !open)}
              className={`flex w-full cursor-pointer items-center gap-2 rounded-[9px] px-2 py-1.5 text-left outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring ${collapsed ? COLLAPSED_CENTER : ''}`}
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-xs font-medium text-primary-foreground">
                {subjectInitials(subject)}
              </span>
              <span className={`grid min-w-0 flex-1 leading-tight ${COLLAPSED_HIDE}`}>
                <span className="truncate text-sm font-medium text-foreground">{subjectName(subject)}</span>
                <span data-testid="subject-role" className="truncate text-xs text-muted-foreground">
                  {subject ? `${subject.role}${subject.login ? ` · ${subject.login}` : subject.label ? ` · ${subject.label}` : ''}` : 'unknown'}
                </span>
              </span>
              <ChevronsUpDown className={`size-4 shrink-0 text-muted-foreground ${COLLAPSED_HIDE}`} aria-hidden="true" />
            </button>

            {userMenuOpen ? (
              <div
                role="menu"
                data-testid="user-menu"
                className={`absolute bottom-full left-0 z-50 mb-1 flex flex-col gap-1 rounded-[12px] border border-border bg-popover p-1.5 text-popover-foreground shadow-lg ${collapsed ? 'w-60' : 'w-full'}`}
              >
                <div className="flex items-center gap-2 px-2 py-1.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-xs font-medium text-primary-foreground">
                    {subjectInitials(subject)}
                  </span>
                  <span className="grid min-w-0 flex-1 leading-tight">
                    <span className="truncate text-sm font-medium">{subjectName(subject)}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {subject ? subject.role : 'legacy'} · {subject?.kind ?? 'unknown'}
                    </span>
                  </span>
                </div>
                {props.onLogout ? (
                  <>
                    <Separator />
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-sm text-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => {
                        setUserMenuOpen(false);
                        props.onLogout?.();
                      }}
                    >
                      <LogOut className="size-4" aria-hidden="true" />
                      sign out
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </SidebarFooter>
      </Sidebar>

      <SidebarInset>
        <header className="sticky top-0 z-10 flex h-14 items-center gap-3 border-b border-border bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:px-6">
          <button
            type="button"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            onClick={() => updateCollapsed(!collapsed)}
            className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-[8px] text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PanelLeft className="size-4" aria-hidden="true" />
          </button>
          <div className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Admin</span>
            <span className="text-muted-foreground">/</span>
            <span className="font-medium">{routeLabel(route)}</span>
          </div>
          <span className="flex-1" />
          <Badge variant={queueVariant} dot data-testid="queue-state">
            {queueLabel}
          </Badge>
          <Button
            type="button"
            variant="default"
            size="sm"
            aria-label={queue?.paused ? 'Resume queue' : 'Pause queue'}
            disabled={queueBusy || queueNote.length > 0 || queue === null || !canOperate}
            onClick={() => onQueueAction(queue?.paused ? 'resume' : 'pause')}
          >
            {queue?.paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
            {queue?.paused ? 'resume' : 'pause'}
          </Button>
        </header>

        <main className="flex w-full flex-col gap-8 px-4 py-6 md:px-6 md:py-8">{props.children}</main>
      </SidebarInset>
    </SidebarProvider>
  );
}
