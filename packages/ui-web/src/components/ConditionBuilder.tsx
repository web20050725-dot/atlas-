import type { ConditionNode, ConditionOperator, FieldCondition, LogicCondition } from '@atlas/expr';
import { Plus, Trash2 } from 'lucide-react';
import { cn } from '../lib/cn';
import {
  conditionSummary,
  createFieldCondition,
  isLogicCondition,
  NO_VALUE_OPERATORS,
  normalizeConditionRoot,
  OPERATOR_LABELS,
  operatorsForField,
  type ConditionFieldOption,
} from '../lib/condition';

export interface ConditionBuilderProps {
  value: ConditionNode;
  onChange: (value: LogicCondition) => void;
  fields: ConditionFieldOption[];
  className?: string;
  disabled?: boolean;
}

function valueForInput(condition: FieldCondition): string {
  if (condition.value === undefined || condition.value === null) return '';
  if (Array.isArray(condition.value)) return condition.value.map(String).join(',');
  return String(condition.value);
}

function parseValue(raw: string, operator: ConditionOperator): unknown {
  if (operator === 'in' || operator === 'not_in' || operator === 'between') {
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return raw;
}

function ConditionRow({
  condition,
  fields,
  onChange,
  onRemove,
  disabled,
  depth,
}: {
  condition: FieldCondition;
  fields: ConditionFieldOption[];
  onChange: (next: FieldCondition) => void;
  onRemove?: () => void;
  disabled?: boolean;
  depth: number;
}) {
  const selected = fields.find((field) => field.value === condition.field);
  const operators = operatorsForField(selected?.type);
  const showValue = !NO_VALUE_OPERATORS.has(condition.op);

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface p-2',
        depth > 0 ? 'ml-4' : undefined,
      )}
    >
      <select
        aria-label="条件字段"
        value={condition.field}
        disabled={disabled}
        onChange={(event) => {
          const field = event.target.value;
          const nextField = fields.find((option) => option.value === field);
          const firstOperator = operatorsForField(nextField?.type)[0] ?? 'eq';
          onChange(createFieldCondition(field, firstOperator));
        }}
        className="h-8 min-w-32 rounded-control border border-line bg-surface px-2 text-xs text-ink"
      >
        <option value="">选择字段</option>
        {fields.map((field) => (
          <option key={field.value} value={field.value}>
            {field.label}
          </option>
        ))}
      </select>

      <select
        aria-label="条件运算符"
        value={condition.op}
        disabled={disabled}
        onChange={(event) =>
          onChange({ ...condition, op: event.target.value as ConditionOperator })
        }
        className="h-8 min-w-24 rounded-control border border-line bg-surface px-2 text-xs text-ink"
      >
        {operators.map((operator) => (
          <option key={operator} value={operator}>
            {OPERATOR_LABELS[operator]}
          </option>
        ))}
      </select>

      {showValue && selected?.type === 'select' ? (
        <select
          aria-label="条件值"
          value={valueForInput(condition)}
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...condition, value: parseValue(event.target.value, condition.op) })
          }
          className="h-8 min-w-28 rounded-control border border-line bg-surface px-2 text-xs text-ink"
        >
          <option value="">选择值</option>
          {(selected.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : showValue && selected?.type === 'boolean' ? (
        <select
          aria-label="条件值"
          value={valueForInput(condition)}
          disabled={disabled}
          onChange={(event) => onChange({ ...condition, value: event.target.value === 'true' })}
          className="h-8 min-w-24 rounded-control border border-line bg-surface px-2 text-xs text-ink"
        >
          <option value="">选择值</option>
          <option value="true">是</option>
          <option value="false">否</option>
        </select>
      ) : showValue ? (
        <input
          aria-label="条件值"
          type={
            selected?.type === 'number' ? 'number' : selected?.type === 'date' ? 'date' : 'text'
          }
          value={valueForInput(condition)}
          disabled={disabled}
          placeholder={
            condition.op === 'in' || condition.op === 'not_in'
              ? '多个值用逗号分隔'
              : condition.op === 'between'
                ? '起始,结束'
                : '输入值'
          }
          onChange={(event) =>
            onChange({ ...condition, value: parseValue(event.target.value, condition.op) })
          }
          className="h-8 min-w-36 flex-1 rounded-control border border-line bg-surface px-2 text-xs text-ink"
        />
      ) : null}

      {onRemove ? (
        <button
          type="button"
          aria-label="删除条件"
          disabled={disabled}
          onClick={onRemove}
          className="rounded-control p-1.5 text-ink-3 hover:bg-muted hover:text-danger"
        >
          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function ConditionGroupEditor({
  group,
  fields,
  onChange,
  onRemove,
  disabled,
  depth,
}: {
  group: LogicCondition;
  fields: ConditionFieldOption[];
  onChange: (next: LogicCondition) => void;
  onRemove?: () => void;
  disabled?: boolean;
  depth: number;
}) {
  const firstField = fields[0];

  return (
    <fieldset
      className={cn(
        'rounded-card border border-line bg-muted/30 p-3',
        depth > 0 ? 'mt-2 border-dashed' : undefined,
      )}
    >
      <legend className="sr-only">条件组</legend>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-control border border-line">
          {(['and', 'or'] as const).map((logic) => (
            <button
              key={logic}
              type="button"
              disabled={disabled}
              onClick={() => onChange({ ...group, logic })}
              className={cn(
                'px-2.5 py-1 text-xs',
                group.logic === logic
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-surface text-ink-2',
              )}
            >
              {logic === 'and' ? '且' : '或'}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            onChange({
              ...group,
              conditions: [...group.conditions, createFieldCondition(firstField?.value ?? '')],
            })
          }
          className="inline-flex items-center gap-1 rounded-control border border-line bg-surface px-2 py-1 text-xs text-ink-2 hover:bg-muted"
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          添加条件
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            onChange({
              ...group,
              conditions: [
                ...group.conditions,
                { logic: 'and', conditions: [createFieldCondition(firstField?.value ?? '')] },
              ],
            })
          }
          className="inline-flex items-center gap-1 rounded-control border border-line bg-surface px-2 py-1 text-xs text-ink-2 hover:bg-muted"
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          添加条件组
        </button>
        {onRemove ? (
          <button
            type="button"
            disabled={disabled}
            onClick={onRemove}
            className="ml-auto inline-flex items-center gap-1 rounded-control px-2 py-1 text-xs text-ink-3 hover:bg-muted hover:text-danger"
          >
            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
            删除组
          </button>
        ) : null}
      </div>

      {group.conditions.length === 0 ? (
        <p className="px-1 py-2 text-xs text-ink-3">暂无条件，点击「添加条件」开始。</p>
      ) : (
        <div className="space-y-2">
          {group.conditions.map((child, index) => {
            if (isLogicCondition(child)) {
              return (
                <ConditionGroupEditor
                  key={`group-${index}`}
                  group={child}
                  fields={fields}
                  disabled={disabled}
                  depth={depth + 1}
                  onChange={(next) =>
                    onChange({
                      ...group,
                      conditions: group.conditions.map((item, itemIndex) =>
                        itemIndex === index ? next : item,
                      ),
                    })
                  }
                  onRemove={() =>
                    onChange({
                      ...group,
                      conditions: group.conditions.filter((_, itemIndex) => itemIndex !== index),
                    })
                  }
                />
              );
            }
            return (
              <ConditionRow
                key={`condition-${index}`}
                condition={child}
                fields={fields}
                disabled={disabled}
                depth={depth}
                onChange={(next) =>
                  onChange({
                    ...group,
                    conditions: group.conditions.map((item, itemIndex) =>
                      itemIndex === index ? next : item,
                    ),
                  })
                }
                onRemove={() =>
                  onChange({
                    ...group,
                    conditions: group.conditions.filter((_, itemIndex) => itemIndex !== index),
                  })
                }
              />
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

/** 图形化条件构建器：编辑 and/or 条件树，不生成字符串表达式，直接输出条件 AST。 */
export function ConditionBuilder({
  value,
  onChange,
  fields,
  className,
  disabled = false,
}: ConditionBuilderProps) {
  const root = normalizeConditionRoot(value);
  return (
    <div className={cn('space-y-2', className)}>
      <p className="text-xs text-ink-3">条件预览：{conditionSummary(root)}</p>
      <ConditionGroupEditor
        group={root}
        fields={fields}
        onChange={onChange}
        disabled={disabled}
        depth={0}
      />
    </div>
  );
}
