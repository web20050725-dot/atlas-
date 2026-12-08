import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

const toneClass: Record<StatusTone, string> = {
  success: 'bg-success text-white',
  warning: 'bg-warning text-white',
  danger: 'bg-danger text-white',
  info: 'bg-primary text-primary-foreground',
  neutral: 'bg-muted text-ink-2',
};

export interface StatusTagProps {
  label: ReactNode;
  tone?: StatusTone;
  className?: string;
}

/** 状态标签只接收已映射好的文案与语义色，不在组件内维护业务状态字典。 */
export function StatusTag({ label, tone = 'neutral', className }: StatusTagProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium',
        toneClass[tone],
        className,
      )}
    >
      {label}
    </span>
  );
}
