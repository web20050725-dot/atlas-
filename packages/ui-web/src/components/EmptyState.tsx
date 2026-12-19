import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';
import { cn } from '../lib/cn';

export interface EmptyStateProps {
  title?: string;
  description?: string;
  action?: ReactNode;
  /** card=独立磨砂卡片态；inline=嵌入表格或面板内部时的无边框透明态 */
  variant?: 'card' | 'inline';
  className?: string;
}

/** 列表、表格与画布的统一空态。 */
export function EmptyState({
  title = '暂无数据',
  description,
  action,
  variant = 'card',
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 text-center',
        variant === 'card'
          ? 'min-h-40 rounded-card border border-dashed border-line bg-white/55 px-6 py-10 backdrop-blur-xl dark:bg-surface'
          : 'min-h-32 px-4 py-8',
        className,
      )}
    >
      <Inbox aria-hidden="true" className="h-7 w-7 text-ink-3" />
      <p className="text-sm font-medium text-ink">{title}</p>
      {description ? <p className="max-w-md text-xs leading-5 text-ink-2">{description}</p> : null}
      {action ? <div className="mt-1.5">{action}</div> : null}
    </div>
  );
}
