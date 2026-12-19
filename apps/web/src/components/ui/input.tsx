import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type = 'text', ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      className={cn(
        'flex h-9 w-full rounded-control border border-primary/10 bg-white/60 px-3 py-2 text-sm text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] transition-all placeholder:text-ink-3 focus-visible:border-primary/25 focus-visible:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50 dark:border-line dark:bg-surface dark:shadow-none dark:focus-visible:border-primary dark:focus-visible:bg-surface dark:focus-visible:ring-primary/20',
        className,
      )}
      {...props}
    />
  ),
);

Input.displayName = 'Input';
