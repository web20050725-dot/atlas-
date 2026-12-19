import type { ReactNode } from 'react';
import { RotateCcw, Search } from 'lucide-react';
import { cn } from '../lib/cn';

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
        'flex flex-wrap items-end gap-3 rounded-card border border-line bg-surface/70 p-3.5 shadow-card backdrop-blur-xl dark:bg-surface dark:backdrop-blur-none',
        className,
      )}
      onSubmit={(event) => {
        event.preventDefault();
        onSearch?.();
      }}
    >
      {fields.map((field) => (
        <label key={field.key} className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-ink-2">
          <span>{field.label}</span>
          {field.type === 'select' ? (
            <select
              aria-label={field.label}
              value={value[field.key] ?? ''}
              onChange={(event) => setValue(field.key, event.target.value)}
              className="h-9 rounded-control border border-line bg-surface/80 px-3 text-sm text-ink outline-none focus:border-primary dark:bg-surface"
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
              className="h-9 rounded-control border border-line bg-surface/80 px-3 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-primary dark:bg-surface"
            />
          )}
        </label>
      ))}
      <div className="flex items-center gap-2">
        <button
          type="submit"
          className="inline-flex h-9 items-center gap-1.5 rounded-control bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90"
        >
          <Search aria-hidden="true" className="h-4 w-4" />
          查询
        </button>
        <button
          type="button"
          onClick={onReset}
          className="inline-flex h-9 items-center gap-1.5 rounded-control border border-line px-3 text-sm text-ink-2 hover:bg-muted"
        >
          <RotateCcw aria-hidden="true" className="h-4 w-4" />
          重置
        </button>
        {extra}
      </div>
    </form>
  );
}
