import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '../lib/cn';

const WIDTH_CLASS: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'max-w-[440px]',
  md: 'max-w-[540px]',
  lg: 'max-w-[680px]',
};

export interface ModalProps {
  open: boolean;
  title: string;
  description?: string;
  width?: 'sm' | 'md' | 'lg';
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * 标准居中磨砂弹窗：用于轻量级新建（≤5 字段）、快捷打卡、查重等场景。
 * 遵循 DESIGN.md：圆角 14px、高白雾磨砂前景、轻雾遮罩、15px 标题、Escape 关闭与 body 滚动锁定。
 */
export function Modal({
  open,
  title,
  description,
  width = 'md',
  onClose,
  footer,
  children,
  className,
}: ModalProps) {
  useEffect(() => {
    if (!open) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const content = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#18191C]/20 p-4 backdrop-blur-[4px] dark:bg-black/55"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={cn(
          'flex max-h-[88vh] w-full flex-col overflow-hidden rounded-[14px] border border-[#18191C]/10 bg-white/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_24px_60px_-12px_rgba(24,25,28,0.16),0_4px_16px_-4px_rgba(24,25,28,0.06)] backdrop-blur-2xl dark:border-line dark:bg-surface dark:shadow-[0_24px_60px_rgba(0,0,0,0.55)]',
          WIDTH_CLASS[width],
          className,
        )}
      >
        <header className="flex items-start justify-between gap-3 border-b border-line/80 px-6 py-4">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold leading-[22px] tracking-[-0.01em] text-ink">
              {title}
            </h2>
            {description ? <p className="mt-0.5 text-xs leading-4 text-ink-2">{description}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-muted hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer ? (
          <footer className="flex items-center justify-end gap-2.5 border-t border-line/80 bg-white/40 px-6 py-3.5 dark:bg-canvas/40">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>
  );

  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
