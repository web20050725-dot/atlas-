import { useEffect, useMemo } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import type { AgentMode } from '../api';
import { AgentChatPanel } from './AgentChatPanel';

function focusForPage(
  pathname: string,
  params: URLSearchParams,
): Record<string, unknown> | undefined {
  if (pathname.startsWith('/meta/forms')) {
    const code = params.get('code');
    return code ? { type: 'form', code, label: `表单 ${code}` } : undefined;
  }
  if (pathname.startsWith('/flow/definitions')) {
    const code = params.get('code');
    const node = params.get('node');
    if (!code) return undefined;
    return {
      type: node ? 'flow_node' : 'flow',
      code,
      ...(node ? { node } : {}),
      label: `流程 ${code}${node ? ` · 节点 ${node}` : ''}`,
    };
  }
  if (pathname.startsWith('/org')) {
    const unit = params.get('unit');
    return unit ? { type: 'org_unit', code: unit, label: `组织 ${unit}` } : undefined;
  }
  if (pathname.startsWith('/meta/objects')) {
    const code = params.get('code');
    return code ? { type: 'object', code, label: `业务对象 ${code}` } : undefined;
  }
  return undefined;
}

export function AgentDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const location = useLocation();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const focus = useMemo(() => focusForPage(location.pathname, params), [location.pathname, params]);
  const mode: AgentMode = useMemo(() => {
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
  }, [location.pathname]);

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
            key={`${mode}:${JSON.stringify(focus ?? {})}`}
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
