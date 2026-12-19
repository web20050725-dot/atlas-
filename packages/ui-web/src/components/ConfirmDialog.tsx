import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '../lib/cn';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: string;
  summary?: {
    label: string;
    value?: string;
  };
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  confirmDisabled?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  className?: string;
}

/** 居中确认弹窗：用于驳回、删除、作废、版本撤回等高危或需二次确认的场景。 */
export function ConfirmDialog({
  open,
  title,
  description,
  summary,
  children,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'primary',
  confirmDisabled = false,
  loading = false,
  onConfirm,
  onClose,
  className,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !loading) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [loading, onClose, open]);

  if (!open) return null;

  const content = (
    <div className="fixed inset-0 z-50 !mt-0 flex items-center justify-center p-4" role="presentation">
      <button
        type="button"
        aria-label="关闭弹窗"
        disabled={loading}
        className="absolute inset-0 cursor-default bg-[#18191C]/[0.22] backdrop-blur-[2px] transition-opacity dark:bg-black/60 dark:backdrop-blur-[2px]"
        onClick={onClose}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          'relative w-full max-w-[460px] overflow-hidden rounded-[14px] border border-line bg-white/95 shadow-[0_24px_60px_-12px_rgba(24,25,28,0.18),0_4px_16px_-4px_rgba(24,25,28,0.06)] backdrop-blur-2xl dark:bg-surface dark:shadow-2xl dark:backdrop-blur-none',
          className,
        )}
      >
        <div className="space-y-4 p-6">
          <header className="flex items-start justify-between gap-3">
            <h2 className="text-[15px] font-semibold leading-[22px] tracking-[-0.01em] text-ink">
              {title}
            </h2>
            <button
              type="button"
              aria-label="关闭"
              disabled={loading}
              onClick={onClose}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-[6px] text-ink-3 transition-colors hover:bg-primary/[0.06] hover:text-ink disabled:opacity-40 dark:hover:bg-muted"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </header>

          {description ? (
            <p className="text-[13px] leading-relaxed text-ink-2">{description}</p>
          ) : null}

          {summary ? (
            <div className="flex items-center justify-between gap-3 rounded-[8px] border border-line/80 bg-muted/65 px-3.5 py-2.5 text-[13px]">
              <span className="truncate font-medium text-ink">{summary.label}</span>
              {summary.value ? (
                <span className="num shrink-0 font-semibold text-ink">{summary.value}</span>
              ) : null}
            </div>
          ) : null}

          {children ? <div className="space-y-2.5">{children}</div> : null}

          <footer className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={loading}
              onClick={onClose}
              className="atlas-btn-frosted inline-flex h-9 items-center justify-center rounded-[8px] px-4 text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              disabled={confirmDisabled || loading}
              onClick={onConfirm}
              className={cn(
                'inline-flex h-9 items-center justify-center rounded-[8px] px-4 text-[13px] font-medium transition-all disabled:pointer-events-none disabled:opacity-50',
                tone === 'danger'
                  ? 'bg-danger text-white shadow-sm hover:brightness-105'
                  : 'atlas-btn-obsidian',
              )}
            >
              {loading ? '处理中…' : confirmLabel}
            </button>
          </footer>
        </div>
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
