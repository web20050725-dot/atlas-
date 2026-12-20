import { useEffect, useMemo, useRef, useState } from 'react';
import {
  resolveFormState,
  validateForm,
  type FieldDefinition,
  type FormData,
  type FormError,
  type FormRuntimeContext,
  type FormSchema,
  type FormState,
  type SubtableData,
} from '@atlas/form-core';
import { Calculator, Plus, Trash2 } from 'lucide-react';
import { cn } from '../lib/cn';
import { EmptyState } from './EmptyState';

export interface FormRendererProps {
  schema: FormSchema;
  value?: FormData;
  subtableValue?: SubtableData;
  context?: FormRuntimeContext;
  onChange?: (data: FormData, subtables: SubtableData) => void;
  onSubmit?: (data: FormData, subtables: SubtableData) => void;
  /** 可选表单 id，供外部抽屉/弹窗按钮通过 form 属性触发原生校验提交 */
  formId?: string;
  submitLabel?: string;
  hideSubmit?: boolean;
  disabled?: boolean;
  isSubmitting?: boolean;
  className?: string;
}

interface Option {
  value: string;
  label: string;
}

function optionsOf(field: FieldDefinition): Option[] {
  const raw = field.config?.options;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    if (typeof record.value !== 'string') return [];
    return [
      {
        value: record.value,
        label: typeof record.label === 'string' ? record.label : record.value,
      },
    ];
  });
}

function displayValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (Array.isArray(value)) return value.map((item) => String(item)).join('、');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function gridClass(columns: 1 | 2 | 3): string {
  if (columns === 1) return 'grid-cols-1';
  if (columns === 3) return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3';
  return 'grid-cols-1 md:grid-cols-2';
}

function FieldLabel({
  field,
  required,
  htmlFor,
  computed,
}: {
  field: FieldDefinition;
  required: boolean;
  htmlFor: string;
  computed: boolean;
}) {
  return (
    <div className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium leading-5 text-ink">
      <label htmlFor={htmlFor}>{field.name}</label>
      {required ? <span className="text-danger">*</span> : null}
      {computed ? (
        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-line/80 bg-muted/80 px-1.5 py-0.5 text-xs font-normal leading-4 text-ink-2">
          <Calculator aria-hidden="true" className="h-3 w-3" />
          自动计算
        </span>
      ) : null}
    </div>
  );
}

function FieldControl({
  field,
  fieldState,
  value,
  disabled,
  compact,
  onChange,
  id,
  invalid,
}: {
  field: FieldDefinition;
  fieldState?: FormState;
  value: unknown;
  disabled: boolean;
  compact?: boolean;
  onChange: (value: unknown) => void;
  id: string;
  invalid: boolean;
}) {
  const readOnly = disabled || fieldState?.readonly === true;
  const base = cn(
    'w-full rounded-[8px] border bg-white/85 px-3 text-sm text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] outline-none transition-all placeholder:text-ink-3 focus:border-primary/40 focus:bg-white focus:ring-2 focus:ring-primary/10 disabled:cursor-not-allowed disabled:bg-muted/70 disabled:text-ink-2 disabled:shadow-none dark:bg-surface dark:shadow-none dark:focus:border-primary dark:focus:bg-surface dark:focus:ring-primary/20 dark:disabled:bg-muted',
    compact ? 'h-8 px-2.5 text-[13px]' : 'h-9',
    invalid ? 'border-danger focus:border-danger focus:ring-danger/15' : 'border-line',
  );
  const common = {
    id,
    disabled: readOnly,
    'aria-label': compact ? field.name : undefined,
    'aria-invalid': invalid,
    className: base,
  };

  switch (field.type) {
    case 'textarea':
      return (
        <textarea
          {...common}
          className={cn(base, 'h-auto py-2 leading-relaxed')}
          rows={compact ? 2 : 3}
          value={displayValue(value)}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case 'money':
    case 'number':
    case 'percent': {
      const isMoney =
        field.type === 'money' ||
        (field.type === 'number' && /金额|单价|费用|预算|总价/.test(field.name));
      const inputEl = (
        <input
          {...common}
          className={cn(base, 'num', isMoney && (compact ? 'pl-6' : 'pl-7'))}
          type="number"
          value={displayValue(value)}
          placeholder={field.placeholder}
          onChange={(event) => {
            const raw = event.target.value;
            onChange(raw === '' ? undefined : Number(raw));
          }}
        />
      );
      if (!isMoney) return inputEl;
      return (
        <div className="relative">
          <span
            aria-hidden="true"
            className={cn(
              'num pointer-events-none absolute top-1/2 -translate-y-1/2 font-medium text-ink-3',
              compact ? 'left-2 text-xs' : 'left-3 text-[13px]',
            )}
          >
            ¥
          </span>
          {inputEl}
        </div>
      );
    }
    case 'date':
      return (
        <input
          {...common}
          className={cn(base, 'num')}
          type="date"
          value={displayValue(value)}
          onChange={(event) => onChange(event.target.value || undefined)}
        />
      );
    case 'datetime':
      return (
        <input
          {...common}
          className={cn(base, 'num')}
          type="datetime-local"
          value={displayValue(value)}
          onChange={(event) => onChange(event.target.value || undefined)}
        />
      );
    case 'select': {
      const options = optionsOf(field);
      return (
        <select
          {...common}
          value={displayValue(value)}
          onChange={(event) => onChange(event.target.value || undefined)}
        >
          <option value="">请选择</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
    case 'multi_select': {
      const options = optionsOf(field);
      const selected = Array.isArray(value) ? value.map(String) : [];
      const toggleOption = (optVal: string) => {
        if (readOnly) return;
        const next = selected.includes(optVal)
          ? selected.filter((item) => item !== optVal)
          : [...selected, optVal];
        onChange(next);
      };
      return (
        <div
          id={id}
          role="group"
          aria-label={field.name}
          className={cn(
            'flex flex-wrap gap-1.5 rounded-[8px] border bg-white/70 p-2 dark:bg-surface',
            invalid ? 'border-danger' : 'border-line',
          )}
        >
          {options.length === 0 ? (
            <span className="text-xs text-ink-3">暂无可选项</span>
          ) : (
            options.map((option) => {
              const active = selected.includes(option.value);
              return (
                <button
                  key={option.value}
                  type="button"
                  disabled={readOnly}
                  aria-pressed={active}
                  onClick={() => toggleOption(option.value)}
                  className={cn(
                    'rounded-[6px] border px-2.5 py-1 text-[13px] font-medium transition-colors disabled:opacity-50',
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-line bg-white/80 text-ink-2 hover:bg-muted hover:text-ink dark:bg-muted/60',
                  )}
                >
                  {option.label}
                </button>
              );
            })
          )}
        </div>
      );
    }
    case 'boolean':
      return (
        <label className="inline-flex h-9 items-center gap-2 text-sm text-ink">
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            disabled={readOnly}
            aria-invalid={invalid}
            onChange={(event) => onChange(event.target.checked)}
            className="h-4 w-4 rounded-[4px] border-line accent-primary"
          />
          <span>{field.placeholder ?? '是'}</span>
        </label>
      );
    case 'formula':
    case 'lookup':
    case 'rollup':
      return (
        <div
          id={id}
          aria-readonly="true"
          className={cn(
            base,
            'num flex items-center justify-between bg-muted/70 font-medium text-ink shadow-none dark:bg-muted',
          )}
        >
          <span>{displayValue(value) || '—'}</span>
        </div>
      );
    case 'image':
    case 'file':
    case 'signature':
    case 'location':
    case 'user':
    case 'org':
    case 'position':
    case 'relation':
    default:
      return (
        <input
          {...common}
          type="text"
          value={displayValue(value)}
          placeholder={field.placeholder ?? (field.type === 'file' ? '文件由上传组件回填' : '')}
          onChange={(event) => onChange(event.target.value || undefined)}
        />
      );
  }
}

function errorFor(
  errors: FormError[],
  fieldCode: string,
  subtable?: string,
  rowIndex?: number,
): string | undefined {
  return errors.find(
    (error) =>
      error.field === fieldCode && error.subtable === subtable && error.rowIndex === rowIndex,
  )?.message;
}

/** 元数据表单渲染器：布局分组、子表、联动规则与公式都由 form-core 统一求值。 */
export function FormRenderer({
  schema,
  value,
  subtableValue,
  context = {},
  onChange,
  onSubmit,
  formId,
  submitLabel = '保存',
  hideSubmit = false,
  disabled = false,
  isSubmitting = false,
  className,
}: FormRendererProps) {
  const [data, setData] = useState<FormData>(() => value ?? {});
  const [subtables, setSubtables] = useState<SubtableData>(() => subtableValue ?? {});
  const [errors, setErrors] = useState<FormError[]>([]);
  const [submitted, setSubmitted] = useState(false);

  // 仅当调用方显式传入且外部值引用发生变化时同步状态，兼容非受控与受控场景
  const prevValueRef = useRef<FormData | undefined>(value);
  const prevSubtableRef = useRef<SubtableData | undefined>(subtableValue);
  useEffect(() => {
    if (value !== undefined && value !== prevValueRef.current) {
      prevValueRef.current = value;
      setData(value);
    }
  }, [value]);
  useEffect(() => {
    if (subtableValue !== undefined && subtableValue !== prevSubtableRef.current) {
      prevSubtableRef.current = subtableValue;
      setSubtables(subtableValue);
    }
  }, [subtableValue]);

  const state = useMemo(
    () => resolveFormState(schema, data, subtables, context),
    [context, data, schema, subtables],
  );

  const fieldByCode = useMemo(
    () => new Map(schema.fields.map((field) => [field.code, field])),
    [schema.fields],
  );

  const commit = (nextData: FormData, nextSubtables: SubtableData): void => {
    const nextState = resolveFormState(schema, nextData, nextSubtables, context);
    setData(nextState.data);
    setSubtables(nextState.subtables);
    onChange?.(nextState.data, nextState.subtables);
    if (submitted)
      setErrors(validateForm(schema, nextState.data, nextState.subtables, context).errors);
  };

  const setField = (code: string, nextValue: unknown): void => {
    commit({ ...data, [code]: nextValue }, subtables);
  };

  const setSubtableCell = (
    code: string,
    rowIndex: number,
    fieldCode: string,
    nextValue: unknown,
  ): void => {
    const rows = (subtables[code] ?? []).map((row, index) =>
      index === rowIndex ? { ...row, [fieldCode]: nextValue } : row,
    );
    commit(data, { ...subtables, [code]: rows });
  };

  const addSubtableRow = (code: string): void => {
    const rows = subtables[code] ?? [];
    commit(data, { ...subtables, [code]: [...rows, {}] });
  };

  const removeSubtableRow = (code: string, rowIndex: number): void => {
    const rows = (subtables[code] ?? []).filter((_, index) => index !== rowIndex);
    commit(data, { ...subtables, [code]: rows });
  };

  const submit = (): void => {
    setSubmitted(true);
    const result = validateForm(schema, data, subtables, context);
    setErrors(result.errors);
    if (result.valid) onSubmit?.(result.data, result.subtables);
  };

  const groups = schema.layout?.groups ?? [
    {
      id: 'default',
      title: '基础信息',
      columns: 2 as const,
      items: schema.fields.map((field) => field.code),
    },
  ];
  const groupedCodes = new Set(groups.flatMap((group) => group.items));
  const extraFields = schema.fields.filter((field) => !groupedCodes.has(field.code));

  const renderField = (
    field: FieldDefinition,
    compact = false,
    subtable?: string,
    rowIndex?: number,
    row?: Record<string, unknown>,
  ) => {
    const fieldState = state.fields[field.code];
    const computed = field.type === 'formula' || field.type === 'lookup' || field.type === 'rollup';
    const effectiveState: FormState | undefined =
      fieldState ??
      (subtable !== undefined
        ? { visible: true, required: field.required === true, readonly: computed }
        : undefined);
    if (effectiveState && !effectiveState.visible) return null;
    const id =
      subtable !== undefined
        ? `field-${subtable}-${rowIndex ?? 0}-${field.code}`
        : `field-${field.code}`;
    const error = errorFor(errors, field.code, subtable, rowIndex);

    return (
      <div
        key={id}
        className={cn(
          'min-w-0',
          !compact && field.type === 'textarea' ? 'md:col-span-2' : undefined,
        )}
      >
        {!compact ? (
          <FieldLabel
            field={field}
            required={effectiveState?.required === true}
            htmlFor={id}
            computed={computed}
          />
        ) : null}
        <FieldControl
          id={id}
          field={field}
          fieldState={effectiveState}
          value={
            subtable !== undefined && rowIndex !== undefined
              ? row?.[field.code]
              : effectiveState?.value
          }
          disabled={disabled}
          compact={compact}
          invalid={Boolean(error)}
          onChange={(next) =>
            subtable !== undefined && rowIndex !== undefined
              ? setSubtableCell(subtable, rowIndex, field.code, next)
              : setField(field.code, next)
          }
        />
        {field.helpText && !compact ? (
          <p className="mt-1 text-xs leading-4 text-ink-3">{field.helpText}</p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-1 text-xs leading-4 text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <form
      id={formId}
      className={cn('space-y-4', className)}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {state.warnings.length > 0 ? (
        <div className="rounded-[8px] border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          {state.warnings[0]?.message}
        </div>
      ) : null}

      {groups.map((group) => {
        const fields = group.items
          .map((code) => fieldByCode.get(code))
          .filter((field): field is FieldDefinition => Boolean(field));
        if (fields.length === 0) return null;
        return (
          <section
            key={group.id}
            className="space-y-3.5 rounded-[12px] border border-line/80 bg-white/75 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] dark:bg-surface/80 dark:shadow-none"
          >
            {group.title ? (
              <h2 className="flex items-center gap-2 text-[13px] font-semibold tracking-tight text-ink">
                <span className="h-1.5 w-1.5 rounded-full bg-ink dark:bg-primary" aria-hidden="true" />
                {group.title}
              </h2>
            ) : null}
            <div className={cn('grid gap-4', gridClass(group.columns))}>
              {fields.map((field) => renderField(field))}
            </div>
          </section>
        );
      })}

      {extraFields.length > 0 ? (
        <section className="space-y-3.5 rounded-[12px] border border-line/80 bg-white/75 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] dark:bg-surface/80 dark:shadow-none">
          <h2 className="flex items-center gap-2 text-[13px] font-semibold tracking-tight text-ink">
            <span className="h-1.5 w-1.5 rounded-full bg-ink-2 dark:bg-primary" aria-hidden="true" />
            其他字段
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {extraFields.map((field) => renderField(field))}
          </div>
        </section>
      ) : null}

      {(schema.subtables ?? []).map((subtable) => {
        const rows = state.subtables[subtable.code] ?? [];
        const countError = errorFor(errors, subtable.code, subtable.code);
        return (
          <section
            key={subtable.code}
            className="space-y-3 rounded-[12px] border border-line/80 bg-white/75 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] dark:bg-surface/80 dark:shadow-none"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-[13px] font-semibold tracking-tight text-ink">
                <span className="h-1.5 w-1.5 rounded-full bg-ink dark:bg-primary" aria-hidden="true" />
                {subtable.name}
              </h2>
              <span className="num text-xs text-ink-3">共 {rows.length} 项</span>
            </div>
            {rows.length === 0 ? (
              <EmptyState
                variant="inline"
                title="暂无明细"
                description="点击下方「添加行」录入子表数据。"
                className="min-h-24 py-5"
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-max border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-line text-xs font-medium text-ink-2">
                      <th className="w-10 pb-2 pr-2 text-left font-medium">#</th>
                      {subtable.fields.map((field) => (
                        <th
                          key={field.code}
                          className="min-w-32 pb-2 pr-2 text-left font-medium"
                        >
                          {field.name}
                          {field.required ? <span className="ml-0.5 text-danger">*</span> : null}
                        </th>
                      ))}
                      <th className="w-10 pb-2 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/60">
                    {rows.map((row, rowIndex) => (
                      <tr key={`${subtable.code}-${rowIndex}`}>
                        <td className="num py-2.5 pr-2 text-[13px] text-ink-3">{rowIndex + 1}</td>
                        {subtable.fields.map((field) => (
                          <td key={field.code} className="py-2.5 pr-2">
                            {renderField(field, true, subtable.code, rowIndex, row)}
                          </td>
                        ))}
                        <td className="py-2.5 text-right">
                          <button
                            type="button"
                            aria-label={`删除第 ${rowIndex + 1} 行`}
                            disabled={disabled}
                            onClick={() => removeSubtableRow(subtable.code, rowIndex)}
                            className="inline-grid h-7 w-7 place-items-center rounded-[6px] text-ink-3 transition-colors hover:bg-danger/10 hover:text-danger"
                          >
                            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                disabled={
                  disabled || (subtable.maxRows !== undefined && rows.length >= subtable.maxRows)
                }
                onClick={() => addSubtableRow(subtable.code)}
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-dashed border-line bg-white/60 px-3 text-xs font-medium text-ink-2 transition-colors hover:border-primary/40 hover:bg-white hover:text-ink disabled:opacity-40 dark:bg-transparent dark:hover:bg-muted"
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                添加行
              </button>
            </div>
            {countError ? (
              <p role="alert" className="text-xs text-danger">
                {countError}
              </p>
            ) : null}
          </section>
        );
      })}

      {!hideSubmit ? (
        <div className="flex items-center justify-end gap-2 border-t border-line/80 pt-4">
          <button
            type="submit"
            disabled={disabled || isSubmitting}
            className="atlas-btn-obsidian inline-flex h-9 items-center justify-center rounded-[8px] px-4 text-[13px] font-medium transition-all disabled:opacity-50"
          >
            {isSubmitting ? '提交中…' : submitLabel}
          </button>
        </div>
      ) : null}
    </form>
  );
}

/** 便于业务页面复用字段级的错误映射。 */
export function formErrorMap(errors: FormError[]): Record<string, string> {
  return Object.fromEntries(errors.map((error) => [error.field, error.message]));
}
