import type { ReactNode } from 'react';
import { RotateCcw, Search } from 'lucide-react';
import { cn } from '../lib/cn';
import { Button } from './Button';
import { CONTROL_BASE_CLASS } from './FormControls';

export type FilterFieldType = 'text' | 'select' | 'date';

export interface FilterOption {
  value: string;
  label: string;
}

export interface FilterField {
  key: string;
  label: string;
  type?: FilterFieldType;
  placeholder?: string;
  options?: FilterOption[];
}

export type FilterValues = Record<string, string>;

export interface FilterBarProps {
  fields: FilterField[];
  value: FilterValues;
  onChange: (value: FilterValues) => void;
  onSearch?: () => void;
  onReset?: () => void;
  extra?: ReactNode;
  className?: string;
}

/** 列表页统一筛选条；筛选值由 URL 查询态或页面状态持有，组件不自行存储。 */
export function FilterBar({
  fields,
  value,
  onChange,
  onSearch,
  onReset,
  extra,
  className,
}: FilterBarProps) {
  const setValue = (key: string, next: string): void => {
    onChange({ ...value, [key]: next });
  };

  return (
    <form
      role="search"
      className={cn(
        'atlas-frosted-panel flex flex-wrap items-end gap-3 rounded-[14px] p-3.5',
        className,
      )}
      onSubmit={(event) => {
        event.preventDefault();
        onSearch?.();
      }}
    >
      {fields.map((field) => (
        <label
          key={field.key}
          className="flex min-w-40 flex-1 flex-col gap-1 text-[13px] font-medium text-ink-2"
        >
          <span>{field.label}</span>
          {field.type === 'select' ? (
            <select
              aria-label={field.label}
              value={value[field.key] ?? ''}
              onChange={(event) => setValue(field.key, event.target.value)}
              className={cn('h-9 py-1.5', CONTROL_BASE_CLASS)}
            >
              <option value="">全部</option>
              {(field.options ?? []).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              aria-label={field.label}
              type={field.type === 'date' ? 'date' : 'search'}
              value={value[field.key] ?? ''}
              placeholder={field.placeholder}
              onChange={(event) => setValue(field.key, event.target.value)}
              className={cn('h-9 py-1.5', CONTROL_BASE_CLASS)}
            />
          )}
        </label>
      ))}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" size="md">
          <Search aria-hidden="true" className="h-4 w-4" />
          查询
        </Button>
        <Button type="button" variant="outline" size="md" onClick={onReset}>
          <RotateCcw aria-hidden="true" className="h-4 w-4" />
          重置
        </Button>
        {extra}
      </div>
    </form>
  );
}
