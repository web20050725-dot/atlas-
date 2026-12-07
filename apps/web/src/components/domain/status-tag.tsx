import { getStatusMeta, type StatusTone } from '@/config/status';
import { cn } from '@/lib/utils';

const toneClass: Record<StatusTone, string> = {
  success: 'bg-success text-white',
  warning: 'bg-warning text-white',
  danger: 'bg-danger text-white',
  info: 'bg-primary text-primary-foreground',
  neutral: 'bg-muted text-ink-2',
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
        'inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium',
        toneClass[meta.tone],
        className,
      )}
    >
      {meta.label}
    </span>
  );
}
