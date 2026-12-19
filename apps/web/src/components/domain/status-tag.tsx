import { getStatusMeta, type StatusTone } from '@/config/status';
import { cn } from '@/lib/utils';

const toneClass: Record<StatusTone, string> = {
  success:
    'border-line bg-white/80 text-ink dark:border-success/25 dark:bg-success/15 dark:text-success',
  warning:
    'border-line bg-white/80 text-ink dark:border-warning/25 dark:bg-warning/15 dark:text-warning',
  danger:
    'border-danger/20 bg-danger/[0.06] text-danger dark:border-danger/25 dark:bg-danger/15 dark:text-danger',
  info: 'border-line bg-white/80 text-ink dark:border-primary/25 dark:bg-primary/15 dark:text-primary',
  neutral: 'border-line bg-muted/70 text-ink-2 dark:border-line dark:bg-muted dark:text-ink-2',
};

const dotClass: Record<StatusTone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-ink dark:bg-primary',
  neutral: 'bg-ink-3',
};

interface StatusTagProps {
  status: string;
  className?: string;
}

export function StatusTag({ status, className }: StatusTagProps) {
  const meta = getStatusMeta(status);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium leading-5',
        toneClass[meta.tone],
        className,
      )}
    >
      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotClass[meta.tone])} aria-hidden="true" />
      {meta.label}
    </span>
  );
}
