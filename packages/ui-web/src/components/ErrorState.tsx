import type { ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { cn } from '../lib/cn';
import { Button } from './Button';

export interface ErrorStateProps {
  title?: string;
  description?: string;
  action?: ReactNode;
  onRetry?: () => void;
  className?: string;
}

/** 请求失败、渲染失败时的统一错误态。 */
export function ErrorState({
  title = '加载失败',
  description = '请稍后重试；若持续失败，请联系管理员。',
  action,
  onRetry,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        'flex min-h-36 flex-col items-center justify-center gap-2 rounded-card border border-danger/25 bg-white/65 px-6 py-8 text-center backdrop-blur-xl dark:bg-surface',
        className,
      )}
    >
      <AlertTriangle aria-hidden="true" className="h-7 w-7 text-danger" />
      <p className="text-sm font-medium text-ink">{title}</p>
      <p className="max-w-md text-xs leading-5 text-ink-2">{description}</p>
      {action ? (
        <div className="mt-1.5">{action}</div>
      ) : onRetry ? (
        <div className="mt-1.5">
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RotateCcw className="h-3.5 w-3.5" />
            重新加载
          </Button>
        </div>
      ) : null}
    </div>
  );
}
