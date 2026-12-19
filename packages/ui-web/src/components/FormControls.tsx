import {
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '../lib/cn';

/** 统一表单输入框基础样式：8px 圆角、14px 字号、浅色白雾内高光与深色原生暗底。 */
export const CONTROL_BASE_CLASS =
  'w-full rounded-control border border-primary/10 bg-white/65 px-3 text-sm text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] transition-all placeholder:text-ink-3 focus-visible:border-primary/25 focus-visible:bg-white/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50 dark:border-line dark:bg-surface dark:shadow-none dark:focus-visible:border-primary dark:focus-visible:bg-surface dark:focus-visible:ring-primary/20';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type = 'text', ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      className={cn('flex h-9 py-1.5', CONTROL_BASE_CLASS, className)}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select
      ref={ref}
      className={cn('h-9 py-1.5 pr-8', CONTROL_BASE_CLASS, className)}
      {...props}
    >
      {children}
    </select>
  ),
);
Select.displayName = 'Select';

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, rows = 3, ...props }, ref) => (
    <textarea
      ref={ref}
      rows={rows}
      className={cn('min-h-[84px] py-2 leading-5', CONTROL_BASE_CLASS, className)}
      {...props}
    />
  ),
);
Textarea.displayName = 'Textarea';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  id?: string;
  className?: string;
}

/** 统一开关控件：替代简陋原生复选框。 */
export function Switch({ checked, onChange, disabled, label, id, className }: SwitchProps) {
  return (
    <label
      htmlFor={id}
      className={cn(
        'inline-flex items-center gap-2.5 text-[13px] font-medium text-ink select-none',
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        className,
      )}
    >
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25',
          checked
            ? 'border-primary bg-primary'
            : 'border-primary/15 bg-muted dark:border-line dark:bg-muted',
        )}
      >
        <span
          className={cn(
            'inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform',
            checked ? 'translate-x-[18px]' : 'translate-x-0.5',
          )}
        />
      </button>
      {label ? <span>{label}</span> : null}
    </label>
  );
}

export interface FormFieldProps {
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}

/** 统一表单字段容器：13px Medium 标签 + 12px 辅助说明与错误提示。 */
export function FormField({
  label,
  required,
  hint,
  error,
  htmlFor,
  children,
  className,
}: FormFieldProps) {
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={htmlFor} className="block text-[13px] font-medium leading-5 text-ink">
        {label}
        {required ? <span className="ml-0.5 text-danger">*</span> : null}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-xs leading-4 text-danger">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs leading-4 text-ink-3">{hint}</p>
      ) : null}
    </div>
  );
}
