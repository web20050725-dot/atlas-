import { useEffect, useMemo } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import { focusForPage } from '../agent-context';
import type { AgentMode } from '../api';
import { AgentChatPanel } from './AgentChatPanel';

export { focusForPage };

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
  const focus = useMemo(() => focusForPage(location.pathname, params), [location.pathname, params]);
  const mode: AgentMode = useMemo(() => {
    if (modeOverride !== 'auto') return modeOverride;
    if (
      location.pathname.startsWith('/meta') ||
      location.pathname.startsWith('/flow/definitions') ||
      location.pathname.startsWith('/automation') ||
      location.pathname.startsWith('/templates') ||
      location.pathname.startsWith('/studio/chat')
    ) {
      return 'config';
    }
    return 'action';
  }, [location.pathname, modeOverride]);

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
        className="absolute inset-0 bg-ink/30 backdrop-blur-[1px]"
        onClick={onClose}
      />
      <aside
        className={cn(
          'relative flex h-full w-full max-w-[460px] flex-col border-l border-line bg-canvas shadow-2xl',
        )}
      >
        <header className="flex items-center justify-between gap-2 border-b border-line bg-surface px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 place-items-center rounded-control bg-primary text-primary-foreground">
              <Sparkles className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-ink">Atlas 智能体</h2>
              <p className="text-[10px] text-ink-3">自动带入当前页面上下文 · ⌘K 开关</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </header>
        <div className="min-h-0 flex-1 p-3">
          <AgentChatPanel
            key={`${mode}:${location.pathname}:${JSON.stringify(focus)}`}
            mode={mode}
            focus={focus}
            allowPublish={mode === 'config'}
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
