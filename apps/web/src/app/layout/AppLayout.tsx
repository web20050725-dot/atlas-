import { useQuery, useQueryClient } from '@tanstack/react-query';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Award,
  BarChart3,
  Blocks,
  Bot,
  Building2,
  CalendarDays,
  ChevronDown,
  Circle,
  Clock,
  Contact,
  ClipboardList,
  Database,
  FileClock,
  FilePlus2,
  FileText,
  FlaskConical,
  FolderKanban,
  HelpCircle,
  Megaphone,
  GitBranch,
  Headphones,
  History,
  LayoutDashboard,
  LogOut,
  Moon,
  Network,
  Package,
  PanelLeft,
  Plug,
  QrCode,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
  Users,
  UserCheck,
  Warehouse,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Watermark } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { MODULES } from '@/config/modules';
import { filterModules } from '@/lib/permission';
import { agentApi, type AgentMode } from '@/features/agent/api';
import { AgentDrawer } from '@/features/agent/components/AgentDrawer';
import { QuickHelpDrawer } from '@/app/components/QuickHelpDrawer';
import { shouldShowFloatingBall } from '@/features/agent/floating-ball';
import { notificationsApi } from '@/features/notifications/api';
import { NotificationBell } from '@/features/notifications/components/NotificationBell';
import { useRealtimeEvents } from '@/features/notifications/useRealtimeEvents';
import { authApi } from '@/features/auth/api';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';
import { useUiStore } from '@/stores/ui';
import { cn } from '@/lib/utils';

const iconMap: Record<string, LucideIcon> = {
  Activity,
  LayoutDashboard,
  Building2,
  Network,
  Users,
  ShieldCheck,
  Blocks,
  Database,
  FileClock,
  FilePlus2,
  FileText,
  Workflow,
  GitBranch,
  ClipboardList,
  Sparkles,
  Bot,
  Settings,
  History,
  Headphones,
  FlaskConical,
  Package,
  Plug,
  QrCode,
  Warehouse,
  Zap,
  Circle,
  CalendarDays,
  FolderKanban,
  Megaphone,
  Contact,
  BarChart3,
  Clock,
  UserCheck,
  Award,
};

function NavIcon({ name, className }: { name: string; className?: string }) {
  const Icon = iconMap[name] ?? Circle;
  return <Icon className={className} aria-hidden="true" />;
}

interface AppLayoutProps {
  children: ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  const user = useSessionStore((state) => state.user);
  const clearSession = useSessionStore((state) => state.clearSession);
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const theme = useUiStore((state) => state.theme);
  const toggleTheme = useUiStore((state) => state.toggleTheme);
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [agentOpen, setAgentOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [adminMenuOpen, setAdminMenuOpen] = useState(true);
  const [agentModeOverride, setAgentModeOverride] = useState<'auto' | AgentMode>('auto');
  const [quickQuery, setQuickQuery] = useState('');
  const [quickSearchFocused, setQuickSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mustChangePassword = Boolean(user?.mustChangePassword);
  useRealtimeEvents(Boolean(user) && !mustChangePassword);
  const floatingBall = useQuery({
    queryKey: queryKeys.agent.floatingBall,
    queryFn: agentApi.floatingBall,
    enabled: Boolean(user) && !mustChangePassword,
    staleTime: 60_000,
  });
  const unreadSummary = useQuery({
    queryKey: queryKeys.notifications.unread,
    queryFn: notificationsApi.unreadCount,
    enabled: Boolean(user) && !mustChangePassword,
    staleTime: 15_000,
  });
  const todoBadgeCount = unreadSummary.data?.todo ?? 0;

  useEffect(() => {
    if (mustChangePassword) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        setQuickSearchFocused(true);
      } else if (key === 'j') {
        event.preventDefault();
        setAgentOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mustChangePassword]);

  const visibleModules = filterModules(MODULES, user?.permissions ?? []);
  const dailyModules = visibleModules.filter((module) => module.section === 'daily');
  const adminModules = visibleModules.filter((module) => module.section === 'admin');
  const activeItem = visibleModules
    .flatMap((module) => module.children)
    .slice()
    .sort((a, b) => b.path.length - a.path.length)
    .find((item) => location.pathname.startsWith(item.path));

  const searchableItems = visibleModules.flatMap((module) =>
    module.children.map((item) => ({
      ...item,
      moduleLabel: module.label,
    })),
  );
  const filteredNavItems = quickQuery.trim()
    ? searchableItems
        .filter((item) => {
          const kw = quickQuery.trim().toLowerCase();
          return (
            item.label.toLowerCase().includes(kw) ||
            item.moduleLabel.toLowerCase().includes(kw) ||
            item.path.toLowerCase().includes(kw)
          );
        })
        .slice(0, 6)
    : [];

  const handleLogout = () => {
    void authApi.logout().catch(() => undefined);
    clearSession();
    queryClient.clear();
    setAgentOpen(false);
    setAgentModeOverride('auto');
    navigate('/login', { replace: true });
  };

  const openAgent = (mode: 'auto' | AgentMode = 'auto') => {
    setAgentModeOverride(mode);
    setAgentOpen(true);
  };

  const closeAgent = () => {
    setAgentOpen(false);
    setAgentModeOverride('auto');
  };

  const showFloatingBall =
    Boolean(user) &&
    !mustChangePassword &&
    Boolean(floatingBall.data) &&
    (floatingBall.data ? shouldShowFloatingBall(floatingBall.data, location.pathname) : false);

  if (mustChangePassword) {
    return (
      <div className="flex min-h-screen flex-col">
        <header className="atlas-frosted-topbar flex h-16 shrink-0 items-center justify-between px-6">
          <div className="flex items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-sm font-bold text-primary-foreground shadow-sm">
              A
            </span>
            <div>
              <p className="text-sm font-bold text-ink">Atlas</p>
              <p className="text-xs text-ink-3">首次登录安全校验</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={handleLogout}>
            <LogOut className="h-4 w-4" />
            退出登录
          </Button>
        </header>
        <div className="flex-1">{children}</div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen">
      <aside
        className={cn(
          'atlas-frosted-sidebar sticky top-0 z-40 flex h-screen shrink-0 flex-col justify-between px-3 py-3 transition-all duration-200',
          sidebarCollapsed ? 'w-[68px]' : 'w-[228px]',
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className={cn(
              'mb-3 flex h-11 shrink-0 items-center gap-2.5',
              sidebarCollapsed ? 'justify-center px-0' : 'px-2',
            )}
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/15 bg-primary text-sm font-bold tracking-tight text-primary-foreground shadow-sm">
              A
            </span>
            {!sidebarCollapsed ? (
              <div className="min-w-0 leading-tight">
                <p className="truncate text-[15px] font-bold tracking-tight text-ink">Atlas</p>
                <p className="truncate text-[11px] text-ink-3">企业一体化平台</p>
              </div>
            ) : null}
          </div>

          <nav className="flex-1 space-y-4 overflow-y-auto pr-0.5">
            {dailyModules.map((module) => (
              <div key={module.key} className="space-y-0.5">
                {!sidebarCollapsed ? (
                  <p className="mb-1 px-2.5 text-[11px] font-medium tracking-wide text-ink-3">
                    {module.label}
                  </p>
                ) : null}
                {module.children.map((item) => {
                  const showTodoBadge = item.path === '/flow/tasks' && todoBadgeCount > 0;
                  return (
                    <NavLink
                      key={item.name}
                      to={item.path}
                      end={item.path === '/system'}
                      className={({ isActive }) =>
                        cn(
                          'flex items-center justify-between gap-2 rounded-full px-3 py-2 text-[13px] transition-all duration-200 active:scale-[0.98]',
                          isActive ? 'atlas-nav-active' : 'atlas-nav-inactive font-medium',
                          sidebarCollapsed && 'mx-auto h-9 w-9 justify-center px-0',
                        )
                      }
                      title={sidebarCollapsed ? item.label : undefined}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <NavIcon name={item.icon} className="h-[17px] w-[17px] shrink-0" />
                        {!sidebarCollapsed ? <span className="truncate">{item.label}</span> : null}
                      </span>
                      {!sidebarCollapsed && showTodoBadge ? (
                        <span className="num shrink-0 rounded-full border border-white/70 bg-primary/[0.08] px-1.5 py-0.5 text-[11px] font-medium leading-none text-ink dark:border-line dark:bg-primary/20 dark:text-primary">
                          {todoBadgeCount > 99 ? '99+' : todoBadgeCount}
                        </span>
                      ) : null}
                    </NavLink>
                  );
                })}
              </div>
            ))}

            {adminModules.length > 0 ? (
              <div className="space-y-3 pt-1">
                <div className="mx-2 h-px bg-primary/[0.08] dark:bg-line" />
                {!sidebarCollapsed ? (
                  <button
                    type="button"
                    onClick={() => setAdminMenuOpen((prev) => !prev)}
                    className="flex w-full items-center justify-between px-2.5 text-[11px] font-medium tracking-wide text-ink-3 transition-colors hover:text-ink"
                  >
                    <span>系统管理与配置</span>
                    <ChevronDown
                      className={cn(
                        'h-3.5 w-3.5 transition-transform duration-200',
                        !adminMenuOpen && '-rotate-90',
                      )}
                    />
                  </button>
                ) : null}
                {(adminMenuOpen || sidebarCollapsed) &&
                  adminModules.map((module) => (
                    <div key={module.key} className="space-y-0.5">
                      {!sidebarCollapsed ? (
                        <p className="mb-1 px-2.5 text-[11px] font-medium tracking-wide text-ink-3">
                          {module.label}
                        </p>
                      ) : null}
                      {module.children.map((item) => (
                        <NavLink
                          key={item.name}
                          to={item.path}
                          end={item.path === '/system'}
                          className={({ isActive }) =>
                            cn(
                              'flex items-center gap-2.5 rounded-full px-3 py-2 text-[13px] transition-all duration-200 active:scale-[0.98]',
                              isActive ? 'atlas-nav-active' : 'atlas-nav-inactive font-medium',
                              sidebarCollapsed && 'mx-auto h-9 w-9 justify-center px-0',
                            )
                          }
                          title={sidebarCollapsed ? item.label : undefined}
                        >
                          <NavIcon name={item.icon} className="h-[17px] w-[17px] shrink-0" />
                          {!sidebarCollapsed ? (
                            <span className="truncate">{item.label}</span>
                          ) : null}
                        </NavLink>
                      ))}
                    </div>
                  ))}
              </div>
            ) : null}
          </nav>
        </div>

        <div className="mt-2 shrink-0 border-t border-primary/[0.08] pt-2.5 dark:border-line">
          <div
            className={cn(
              'flex items-center justify-between rounded-xl px-2 py-1.5 transition-colors hover:bg-primary/[0.05] dark:hover:bg-muted',
              sidebarCollapsed && 'justify-center px-0',
            )}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/80 bg-primary/10 text-ink dark:border-line dark:bg-primary/15 dark:text-primary">
                {user?.name ? (
                  <span className="text-[11px] font-semibold">{user.name.slice(0, 1)}</span>
                ) : (
                  <User className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </span>
              {!sidebarCollapsed ? (
                <div className="min-w-0">
                  <p className="truncate text-[12.5px] font-medium text-ink">
                    {user?.name ?? '未登录'}
                    {user?.isConfigAdmin ? ' · 配置管理员' : ''}
                  </p>
                  {!user?.isConfigAdmin && user?.employeeNo ? (
                    <p className="truncate text-[11px] text-ink-3">{user.employeeNo}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
            {!sidebarCollapsed ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 shrink-0 rounded-md px-0 text-ink-3 hover:text-ink"
                onClick={handleLogout}
                aria-label="退出登录"
                title="退出登录"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="atlas-frosted-topbar sticky top-0 z-30 flex h-14 items-center justify-between gap-3 px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 rounded-lg px-0 text-ink-2 hover:text-ink"
              onClick={toggleSidebar}
              aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
              title={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            >
              <PanelLeft className="h-[18px] w-[18px]" aria-hidden="true" />
            </Button>
            <div className="min-w-0">
              <p className="truncate text-[15px] font-semibold tracking-tight text-ink">
                {activeItem?.label ?? 'Atlas'}
              </p>
            </div>
          </div>

          <div className="relative hidden max-w-[440px] flex-1 md:block">
            <div className="flex h-9 items-center gap-2 rounded-full border border-primary/10 bg-white/55 px-3.5 text-[13px] text-ink-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] transition-all focus-within:border-primary/20 focus-within:bg-white/85 dark:border-line dark:bg-muted/80 dark:shadow-none dark:focus-within:border-primary dark:focus-within:bg-surface">
              <Search className="h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                value={quickQuery}
                onFocus={() => setQuickSearchFocused(true)}
                onBlur={() => setTimeout(() => setQuickSearchFocused(false), 150)}
                onChange={(event) => setQuickQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && filteredNavItems[0]) {
                    navigate(filteredNavItems[0].path);
                    setQuickQuery('');
                    setQuickSearchFocused(false);
                  }
                }}
                placeholder="搜索页面、菜单或快捷跳转..."
                className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-3"
                aria-label="全局搜索"
              />
              <kbd className="num shrink-0 rounded-md border border-primary/10 bg-white/75 px-1.5 py-0.5 text-[11px] font-medium text-ink-2 dark:border-line dark:bg-surface dark:text-ink-3">
                ⌘K
              </kbd>
            </div>
            {quickSearchFocused && quickQuery.trim() ? (
              <div className="absolute left-0 right-0 top-11 z-50 rounded-2xl border border-line bg-white/[0.92] p-1.5 shadow-xl backdrop-blur-2xl dark:bg-surface dark:backdrop-blur-none">
                {filteredNavItems.length > 0 ? (
                  filteredNavItems.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      onMouseDown={(event) => {
                        event.preventDefault();
                        navigate(item.path);
                        setQuickQuery('');
                        setQuickSearchFocused(false);
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs text-ink transition-colors hover:bg-primary/[0.05] dark:hover:bg-muted"
                    >
                      <span className="flex items-center gap-2 font-medium">
                        <NavIcon name={item.icon} className="h-3.5 w-3.5 text-ink-2 dark:text-primary" />
                        {item.label}
                      </span>
                      <span className="text-[11px] text-ink-3">{item.moduleLabel}</span>
                    </button>
                  ))
                ) : (
                  <button
                    type="button"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      setQuickQuery('');
                      setQuickSearchFocused(false);
                      openAgent('auto');
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink hover:bg-primary/[0.06] dark:text-primary dark:hover:bg-primary/10"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>未匹配到菜单，直接让 Atlas 智能体帮你办理「{quickQuery.trim()}」</span>
                  </button>
                )}
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-1 text-xs text-ink-3">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 rounded-lg px-0 text-ink-2 hover:text-ink"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
              title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
            >
              {theme === 'dark' ? (
                <Sun className="h-[17px] w-[17px] text-warning" aria-hidden="true" />
              ) : (
                <Moon className="h-[17px] w-[17px]" aria-hidden="true" />
              )}
            </Button>
            <NotificationBell />
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-ink-2 hover:text-ink"
              onClick={() => setHelpOpen(true)}
            >
              <HelpCircle className="h-4 w-4" />
              <span className="hidden sm:inline">使用帮助</span>
            </Button>
            <div className="mx-1 hidden h-4 w-px bg-primary/10 dark:bg-line sm:block" />
            <button
              type="button"
              className="atlas-btn-obsidian inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium"
              onClick={() => openAgent('auto')}
            >
              <Bot className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">智能体</span>
              <span className="hidden font-mono text-[11px] opacity-80 lg:inline">⌘J</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 lg:px-7 lg:py-6">
          {children}
        </main>
      </div>
      {showFloatingBall && floatingBall.data && !agentOpen ? (
        <button
          type="button"
          data-testid="agent-floating-ball"
          aria-label={floatingBall.data.label}
          title={floatingBall.data.label}
          onClick={() => openAgent(floatingBall.data.mode)}
          className="atlas-btn-obsidian fixed bottom-6 right-6 z-40 flex h-11 items-center gap-2 rounded-full px-4 text-sm font-medium shadow-xl"
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          <span>{floatingBall.data.label}</span>
        </button>
      ) : null}
      <AgentDrawer open={agentOpen} onClose={closeAgent} modeOverride={agentModeOverride} />
      <QuickHelpDrawer
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        onOpenAgent={(mode) => openAgent(mode)}
      />
      <Watermark
        text={`${user?.name ?? '未登录'} / ${user?.employeeNo ?? '无工号'}`}
        subtext="Atlas 内部资料 请勿外传"
        theme={theme}
      />
    </div>
  );
}
