import { useMemo, useState } from 'react';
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
  submitLabel?: string;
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
    <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-ink-2">
      <label htmlFor={htmlFor}>{field.name}</label>
      {required ? <span className="text-danger">*</span> : null}
      {computed ? (
        <span className="inline-flex items-center gap-0.5 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal text-ink-3">
          <Calculator aria-hidden="true" className="h-3 w-3" />
          自动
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
    'w-full rounded-control border bg-surface px-3 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-primary disabled:cursor-not-allowed disabled:bg-muted',
    compact ? 'h-8 text-xs' : 'h-10',
    invalid ? 'border-danger' : 'border-line',
  );
  const common = {
    id,
    disabled: readOnly,
    'aria-invalid': invalid,
    className: base,
  };

  switch (field.type) {
    case 'textarea':
      return (
        <textarea
          {...common}
          rows={compact ? 2 : 4}
          value={displayValue(value)}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case 'number':
    case 'money':
    case 'percent':
      return (
        <input
          {...common}
          type="number"
          value={displayValue(value)}
          placeholder={field.placeholder}
          onChange={(event) => {
            const raw = event.target.value;
            onChange(raw === '' ? undefined : Number(raw));
          }}
        />
      );
    case 'date':
      return (
        <input
          {...common}
          type="date"
          value={displayValue(value)}
          onChange={(event) => onChange(event.target.value || undefined)}
        />
      );
    case 'datetime':
      return (
        <input
          {...common}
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
      return (
        <select
          {...common}
          multiple
          value={selected}
          onChange={(event) =>
            onChange(Array.from(event.target.selectedOptions).map((option) => option.value))
          }
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
    case 'boolean':
      return (
        <label className="inline-flex h-10 items-center gap-2 text-sm text-ink">
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            disabled={readOnly}
            aria-invalid={invalid}
            onChange={(event) => onChange(event.target.checked)}
            className="h-4 w-4 rounded border-line text-primary"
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
          className={cn(base, 'flex items-center bg-muted text-ink-2')}
        >
          {displayValue(value) || '—'}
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
  value = {},
  subtableValue = {},
  context = {},
  onChange,
  onSubmit,
  submitLabel = '保存',
  disabled = false,
  isSubmitting = false,
  className,
}: FormRendererProps) {
  const [data, setData] = useState<FormData>(value);
  const [subtables, setSubtables] = useState<SubtableData>(subtableValue);
  const [errors, setErrors] = useState<FormError[]>([]);
  const [submitted, setSubmitted] = useState(false);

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
      title: '',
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
        <FieldLabel
          field={field}
          required={effectiveState?.required === true}
          htmlFor={id}
          computed={effectiveState?.readonly === true}
        />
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
        {field.helpText ? <p className="mt-1 text-[11px] text-ink-3">{field.helpText}</p> : null}
        {error ? (
          <p role="alert" className="mt-1 text-[11px] text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <form
      className={cn('space-y-5', className)}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {state.warnings.length > 0 ? (
        <div className="rounded-control border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          {state.warnings[0]?.message}
        </div>
      ) : null}

      {groups.map((group) => {
        const fields = group.items
          .map((code) => fieldByCode.get(code))
          .filter((field): field is FieldDefinition => Boolean(field));
        if (fields.length === 0) return null;
        return (
          <section key={group.id} className="space-y-3">
            {group.title ? <h2 className="text-sm font-semibold text-ink">{group.title}</h2> : null}
            <div className={cn('grid gap-4', gridClass(group.columns))}>
              {fields.map((field) => renderField(field))}
            </div>
          </section>
        );
      })}

      {extraFields.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">其他字段</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {extraFields.map((field) => renderField(field))}
          </div>
        </section>
      ) : null}

      {(schema.subtables ?? []).map((subtable) => {
        const rows = state.subtables[subtable.code] ?? [];
        const countError = errorFor(errors, subtable.code, subtable.code);
        return (
          <section key={subtable.code} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink">{subtable.name}</h2>
              <button
                type="button"
                disabled={
                  disabled || (subtable.maxRows !== undefined && rows.length >= subtable.maxRows)
                }
                onClick={() => addSubtableRow(subtable.code)}
                className="inline-flex items-center gap-1 rounded-control border border-line px-2.5 py-1.5 text-xs text-ink-2 hover:bg-muted disabled:opacity-40"
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                添加行
              </button>
            </div>
            {rows.length === 0 ? (
              <EmptyState title="暂无明细" description="点击「添加行」录入子表数据。" />
            ) : (
              <div className="overflow-x-auto rounded-card border border-line">
                <table className="w-full min-w-max border-collapse text-sm">
                  <thead className="bg-muted/60">
                    <tr>
                      <th className="w-12 px-3 py-2 text-left text-xs text-ink-3">#</th>
                      {subtable.fields.map((field) => (
                        <th
                          key={field.code}
                          className="min-w-36 px-3 py-2 text-left text-xs text-ink-2"
                        >
                          {field.name}
                        </th>
                      ))}
                      <th className="w-12 px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, rowIndex) => (
                      <tr key={`${subtable.code}-${rowIndex}`} className="border-t border-line">
                        <td className="px-3 py-2 text-xs text-ink-3 num">{rowIndex + 1}</td>
                        {subtable.fields.map((field) => (
                          <td key={field.code} className="px-3 py-2">
                            {renderField(field, true, subtable.code, rowIndex, row)}
                          </td>
                        ))}
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            aria-label={`删除第 ${rowIndex + 1} 行`}
                            disabled={disabled}
                            onClick={() => removeSubtableRow(subtable.code, rowIndex)}
                            className="rounded-control p-1 text-ink-3 hover:bg-muted hover:text-danger"
                          >
                            <Trash2 aria-hidden="true" className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {countError ? (
              <p role="alert" className="text-xs text-danger">
                {countError}
              </p>
            ) : null}
          </section>
        );
      })}

      <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
        <button
          type="submit"
          disabled={disabled || isSubmitting}
          className="inline-flex h-10 items-center justify-center rounded-control bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
        >
          {isSubmitting ? '提交中…' : submitLabel}
        </button>
      </div>
    </form>
  );
}

/** 便于业务页面复用字段级的错误映射。 */
export function formErrorMap(errors: FormError[]): Record<string, string> {
  return Object.fromEntries(errors.map((error) => [error.field, error.message]));
}
