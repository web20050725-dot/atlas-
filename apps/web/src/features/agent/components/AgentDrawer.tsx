import { useEffect, useMemo, useState } from 'react';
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

  useEffect(() => {
    if (!open) {
      setManualMode(null);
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

  const availableModes = useMemo(
    () => MODE_OPTIONS.filter((item) => !item.adminOnly || isConfigAdmin),
    [isConfigAdmin],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
      <button
        type="button"
        aria-label="关闭智能体"
        className="absolute inset-0 bg-[#18191C]/18 backdrop-blur-[3px] transition-opacity dark:bg-black/60 dark:backdrop-blur-[2px]"
        onClick={onClose}
      />
      <aside
        className={cn(
          'atlas-frosted-drawer relative flex h-full w-full max-w-[440px] flex-col overflow-hidden rounded-l-[16px]',
        )}
      >
        <header className="space-y-3 border-b border-line/80 bg-white/75 px-4 py-3.5 backdrop-blur-md dark:bg-surface dark:backdrop-blur-none">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-[8px] bg-primary text-primary-foreground shadow-sm">
                <Sparkles className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-ink">Atlas 智能体</h2>
                <p className="text-[11px] text-ink-3">
                  支持对话办事、查制度{isConfigAdmin ? '与改配置' : ''} · ⌘K 开关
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
                    'rounded-[6px] px-2 py-1.5 text-xs font-medium transition',
                    active ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </header>
        <div className="min-h-0 flex-1 p-3">
          <AgentChatPanel
            key={`${mode}:${location.pathname}:${JSON.stringify(focus)}`}
            mode={mode}
            focus={focus}
            allowPublish={mode === 'config' && isConfigAdmin}
            onPublished={() => {
              void queryClient.invalidateQueries({ queryKey: queryKeys.config.flows });
              void queryClient.invalidateQueries({ queryKey: queryKeys.config.forms });
              void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
            }}
            className="h-full"
          />
        </div>
      </aside>
    </div>
  );
}
