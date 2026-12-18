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
  ChevronRight,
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
  Menu,
  Network,
  Package,
  Plug,
  QrCode,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  UserCheck,
  Warehouse,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Watermark } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { MODULES } from '@/config/modules';
import { filterModules } from '@/lib/permission';
import { agentApi, type AgentMode } from '@/features/agent/api';
import { AgentDrawer } from '@/features/agent/components/AgentDrawer';
import { QuickHelpDrawer } from '@/app/components/QuickHelpDrawer';
import { shouldShowFloatingBall } from '@/features/agent/floating-ball';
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
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [agentOpen, setAgentOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [adminMenuOpen, setAdminMenuOpen] = useState(true);
  const [agentModeOverride, setAgentModeOverride] = useState<'auto' | AgentMode>('auto');
  const mustChangePassword = Boolean(user?.mustChangePassword);
  useRealtimeEvents(Boolean(user) && !mustChangePassword);
  const floatingBall = useQuery({
    queryKey: queryKeys.agent.floatingBall,
    queryFn: agentApi.floatingBall,
    enabled: Boolean(user) && !mustChangePassword,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (mustChangePassword) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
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
      <div className="flex min-h-screen flex-col bg-canvas">
        <header className="flex h-16 shrink-0 items-center justify-between border-b border-line bg-surface px-6">
          <div className="flex items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-primary text-sm font-semibold text-primary-foreground">
              A
            </span>
            <div>
              <p className="text-sm font-semibold text-ink">Atlas</p>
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
    <div className="flex min-h-screen bg-canvas">
      <aside
        className={cn(
          'flex shrink-0 flex-col border-r border-line bg-surface transition-all',
          sidebarCollapsed ? 'w-[76px]' : 'w-[240px]',
        )}
      >
        <div className="flex h-16 items-center gap-3 border-b border-line px-4">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-primary text-sm font-semibold text-primary-foreground">
            A
          </span>
          {!sidebarCollapsed ? (
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink">Atlas</p>
              <p className="truncate text-xs text-ink-3">企业一体化平台</p>
            </div>
          ) : null}
        </div>

        <nav className="flex-1 space-y-5 overflow-y-auto p-3">
          {dailyModules.map((module) => (
            <div key={module.key} className="space-y-1">
              {!sidebarCollapsed ? (
                <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-ink-3">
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
                      'flex items-center gap-3 rounded-control px-3 py-2 text-sm transition-colors',
                      isActive
                        ? 'bg-primary text-primary-foreground'
                        : 'text-ink-2 hover:bg-muted hover:text-ink',
                      sidebarCollapsed && 'justify-center px-2',
                    )
                  }
                  title={sidebarCollapsed ? item.label : undefined}
                >
                  <NavIcon name={item.icon} className="h-4 w-4 shrink-0" />
                  {!sidebarCollapsed ? <span className="truncate">{item.label}</span> : null}
                </NavLink>
              ))}
            </div>
          ))}

          {adminModules.length > 0 ? (
            <div className="space-y-4 border-t border-line pt-4">
              {!sidebarCollapsed ? (
                <button
                  type="button"
                  onClick={() => setAdminMenuOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between px-2 text-[11px] font-semibold tracking-wider text-ink-2 hover:text-ink"
                >
                  <span>系统管理与配置</span>
                  {adminMenuOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : null}
              {(adminMenuOpen || sidebarCollapsed) &&
                adminModules.map((module) => (
                  <div key={module.key} className="space-y-1">
                    {!sidebarCollapsed ? (
                      <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-ink-3">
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
                            'flex items-center gap-3 rounded-control px-3 py-2 text-sm transition-colors',
                            isActive
                              ? 'bg-primary text-primary-foreground'
                              : 'text-ink-2 hover:bg-muted hover:text-ink',
                            sidebarCollapsed && 'justify-center px-2',
                          )
                        }
                        title={sidebarCollapsed ? item.label : undefined}
                      >
                        <NavIcon name={item.icon} className="h-4 w-4 shrink-0" />
                        {!sidebarCollapsed ? <span className="truncate">{item.label}</span> : null}
                      </NavLink>
                    ))}
                  </div>
                ))}
            </div>
          ) : null}
        </nav>

        <div className="border-t border-line p-3">
          <div className={cn('flex items-center gap-3', sidebarCollapsed && 'justify-center')}>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold text-ink-2">
              {user?.name.slice(0, 1) ?? '?'}
            </span>
            {!sidebarCollapsed ? (
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink">{user?.name ?? '未登录'}</p>
                <p className="truncate text-xs text-ink-3">{user?.employeeNo ?? '演示账号'}</p>
              </div>
            ) : null}
            {!sidebarCollapsed ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2"
                onClick={handleLogout}
                aria-label="退出登录"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between border-b border-line bg-surface px-4 lg:px-6">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              className="h-9 px-2"
              onClick={toggleSidebar}
              aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </Button>
            <div>
              <p className="text-sm font-medium text-ink">{activeItem?.label ?? 'Atlas'}</p>
              <p className="text-xs text-ink-3">企业一体化管理平台</p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs text-ink-3">
            <NotificationBell />
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 text-ink-2"
              onClick={() => setHelpOpen(true)}
            >
              <HelpCircle className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">使用帮助</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5"
              onClick={() => openAgent('auto')}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">智能体</span>
              <kbd className="hidden rounded border border-line bg-muted px-1 text-[10px] lg:inline">
                ⌘K
              </kbd>
            </Button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6">{children}</main>
      </div>
      {showFloatingBall && floatingBall.data && !agentOpen ? (
        <button
          type="button"
          data-testid="agent-floating-ball"
          aria-label={floatingBall.data.label}
          title={floatingBall.data.label}
          onClick={() => openAgent(floatingBall.data.mode)}
          className="fixed bottom-6 right-6 z-40 flex h-12 items-center gap-2 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground shadow-xl transition hover:brightness-105"
        >
          <Sparkles className="h-5 w-5" aria-hidden="true" />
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
      />
    </div>
  );
}
