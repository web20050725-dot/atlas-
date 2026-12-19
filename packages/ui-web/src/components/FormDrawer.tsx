import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '../lib/cn';

export interface FormDrawerProps {
  open: boolean;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  width?: 'sm' | 'md' | 'lg';
  className?: string;
}

const widthClass = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-2xl',
} as const;

/** 侧滑表单容器；提交按钮与表单状态由调用方传入，避免组件库接管业务提交。 */
export function FormDrawer({
  open,
  title,
  description,
  children,
  footer,
  onClose,
  width = 'md',
  className,
}: FormDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, open]);

  if (!open) return null;

  const content = (
    <div className="fixed inset-0 z-50 !mt-0 flex justify-end" role="presentation">
      <button
        type="button"
        aria-label="关闭抽屉"
        className="absolute inset-0 cursor-default bg-[#18191C]/[0.18] backdrop-blur-[2px] transition-opacity dark:bg-black/60 dark:backdrop-blur-[2px]"
        onClick={onClose}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          'relative flex h-full w-full flex-col overflow-hidden rounded-l-[16px] border-l border-line bg-white/[0.92] shadow-[-12px_0_40px_-12px_rgba(24,25,28,0.14)] backdrop-blur-2xl dark:bg-surface dark:shadow-2xl dark:backdrop-blur-none',
          widthClass[width],
          className,
        )}
      >
        <header className="flex items-start justify-between gap-4 border-b border-line/80 bg-white/75 px-6 py-4 backdrop-blur-md dark:bg-surface dark:backdrop-blur-none">
          <div className="min-w-0">
            <h2 className="truncate text-[15px] font-semibold leading-[22px] tracking-[-0.01em] text-ink">
              {title}
            </h2>
            {description ? (
              <p className="mt-0.5 text-xs leading-5 text-ink-2">{description}</p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[8px] text-ink-3 transition-colors hover:bg-primary/[0.06] hover:text-ink dark:hover:bg-muted"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto bg-canvas/35 px-6 py-5 dark:bg-transparent">
          {children}
        </div>
        {footer ? (
          <footer className="border-t border-line/80 bg-white/85 px-6 py-3.5 backdrop-blur-md dark:bg-surface dark:backdrop-blur-none">
            {footer}
          </footer>
        ) : null}
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
