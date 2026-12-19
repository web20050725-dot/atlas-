import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import { useSessionStore } from '@/stores/session';
import { focusForPage } from '../agent-context';
import type { AgentMode } from '../api';
import { AgentChatPanel } from './AgentChatPanel';

export { focusForPage };

const MODE_OPTIONS: Array<{ value: AgentMode; label: string; adminOnly?: boolean }> = [
  { value: 'action', label: '办事助手' },
  { value: 'qa', label: '制度问答' },
  { value: 'config', label: '配置助手', adminOnly: true },
];

function resolveInitialMode(
  pathname: string,
  modeOverride: 'auto' | AgentMode,
  isConfigAdmin: boolean,
): AgentMode {
  if (modeOverride !== 'auto') {
    if (modeOverride === 'config' && !isConfigAdmin) return 'action';
    return modeOverride;
  }
  if (
    isConfigAdmin &&
    (pathname.startsWith('/meta') ||
      pathname.startsWith('/flow/definitions') ||
      pathname.startsWith('/automation') ||
      pathname.startsWith('/templates') ||
      pathname.startsWith('/studio/chat'))
  ) {
    return 'config';
  }
  return 'action';
}

export function AgentDrawer({
  open,
  onClose,
  modeOverride = 'auto',
}: {
  open: boolean;
  onClose: () => void;
  modeOverride?: 'auto' | AgentMode;
}) {
  const location = useLocation();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const isConfigAdmin = Boolean(useSessionStore((state) => state.user?.isConfigAdmin));
  const focus = useMemo(() => focusForPage(location.pathname, params), [location.pathname, params]);

  const suggestedMode = useMemo(
    () => resolveInitialMode(location.pathname, modeOverride, isConfigAdmin),
    [location.pathname, modeOverride, isConfigAdmin],
  );
  const [manualMode, setManualMode] = useState<AgentMode | null>(null);
  const [hasOpened, setHasOpened] = useState(open);
  const [visitedModes, setVisitedModes] = useState<AgentMode[]>([]);

  useEffect(() => {
    if (open) {
      setHasOpened(true);
    }
    if (!open) {
      return;
    }
    if (modeOverride !== 'auto') {
      setManualMode(modeOverride === 'config' && !isConfigAdmin ? 'action' : modeOverride);
    }
  }, [open, modeOverride, isConfigAdmin]);

  const mode: AgentMode = useMemo(() => {
    const chosen = manualMode ?? suggestedMode;
    if (chosen === 'config' && !isConfigAdmin) return 'action';
    return chosen;
  }, [manualMode, suggestedMode, isConfigAdmin]);

  useEffect(() => {
    if (open) {
      setVisitedModes((prev) => (prev.includes(mode) ? prev : [...prev, mode]));
    }
  }, [open, mode]);

  const availableModes = useMemo(
    () => MODE_OPTIONS.filter((item) => !item.adminOnly || isConfigAdmin),
    [isConfigAdmin],
  );

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open && !hasOpened) return null;

  const content = (
    <div
      className={cn(
        'fixed inset-0 z-50 !mt-0 flex justify-end',
        !open && 'pointer-events-none hidden',
      )}
      role="dialog"
      aria-modal={open ? 'true' : undefined}
      aria-hidden={!open}
    >
      <button
        type="button"
        aria-label="关闭智能体"
        className="absolute inset-0 bg-[#18191C]/[0.14] backdrop-blur-[1.5px] transition-opacity dark:bg-black/50 dark:backdrop-blur-[1.5px]"
        onClick={onClose}
      />
      <aside
        className={cn(
          'atlas-frosted-drawer relative flex h-full w-full max-w-[440px] flex-col overflow-hidden rounded-l-[16px]',
        )}
      >
        <header className="space-y-3 border-b border-line/80 px-4 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-[8px] bg-primary text-primary-foreground shadow-sm">
                <Sparkles className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-[15px] font-semibold leading-5 text-ink">Atlas 智能体</h2>
                <p className="text-xs text-ink-2">
                  支持对话办事、查制度{isConfigAdmin ? '与改配置' : ''} · ⌘J 开关
                </p>
              </div>
            </div>
            <Button variant="ghost" size="sm" className="h-8 w-8 rounded-[8px] px-0" aria-label="关闭" onClick={onClose}>
              <X className="h-4 w-4" />
            </Button>
          </div>
          <div
            role="tablist"
            aria-label="切换智能体模式"
            className="grid gap-1 rounded-[8px] border border-line/70 bg-muted/80 p-1"
            style={{ gridTemplateColumns: `repeat(${availableModes.length}, minmax(0, 1fr))` }}
          >
            {availableModes.map((item) => {
              const active = mode === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setManualMode(item.value)}
                  className={cn(
                    'rounded-[6px] px-2 py-1.5 text-[13px] font-medium transition',
                    active ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </header>
        <div className="min-h-0 flex-1">
          {(visitedModes.length > 0 ? visitedModes : [mode]).map((visitedMode) => (
            <div
              key={visitedMode}
              className={cn('h-full', visitedMode !== mode && 'hidden')}
            >
              <AgentChatPanel
                mode={visitedMode}
                embedded
                focus={focus}
                allowPublish={visitedMode === 'config' && isConfigAdmin}
                onPublished={() => {
                  void queryClient.invalidateQueries({ queryKey: queryKeys.config.flows });
                  void queryClient.invalidateQueries({ queryKey: queryKeys.config.forms });
                  void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
                }}
                className="h-full"
              />
            </div>
          ))}
        </div>
      </aside>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
