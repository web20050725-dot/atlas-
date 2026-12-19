import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

const toneClass: Record<StatusTone, string> = {
  success: 'border border-success/20 bg-success/15 text-success',
  warning: 'border border-warning/25 bg-warning/15 text-warning',
  danger: 'border border-danger/25 bg-danger/15 text-danger',
  info: 'border border-primary/25 bg-primary/15 text-primary',
  neutral: 'border border-line bg-muted text-ink-2',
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
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium leading-5',
        toneClass[tone],
        className,
      )}
    >
      {label}
    </span>
  );
}
