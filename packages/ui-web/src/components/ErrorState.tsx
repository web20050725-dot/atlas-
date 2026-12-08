import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { cn } from '../lib/cn';

export interface ErrorStateProps {
  title?: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

/** 请求失败、渲染失败时的统一错误态。 */
export function ErrorState({
  title = '加载失败',
  description = '请稍后重试；若持续失败，请联系管理员。',
  action,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        'flex min-h-36 flex-col items-center justify-center gap-2 rounded-card border border-danger/30 bg-surface px-6 py-8 text-center',
        className,
      )}
    >
      <AlertTriangle aria-hidden="true" className="h-8 w-8 text-danger" />
      <p className="text-sm font-medium text-ink">{title}</p>
      <p className="max-w-md text-xs text-ink-2">{description}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
