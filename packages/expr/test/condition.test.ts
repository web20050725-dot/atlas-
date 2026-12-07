import { describe, expect, it } from 'vitest';
import { evaluateCondition } from '../src/condition';
import type { ConditionContext, ConditionNode } from '../src/types';
import { ExprError } from '../src/types';

const data = {
  total_amount: '5000',
  expense_type: 'travel',
  applicant: { name: '张三', dept: 'sales' },
  tags: ['urgent', 'vip'],
  empty_text: '  ',
  empty_array: [],
  org_id: 'org-child',
  org_path: '1.2.3',
};

const context: ConditionContext = {
  currentUser: { id: 'u1', name: '张三' },
  currentOrg: { id: 'org-root', path: '1.2' },
  today: '2026-12-07',
  now: '2026-12-07T10:00:00.000Z',
  orgPaths: {
    'org-root': '1.2',
    'org-child': '1.2.3',
    'org-other': '1.9',
  },
};

describe('evaluateCondition', () => {
  it('支持 and / or 与空逻辑组', () => {
    const node: ConditionNode = {
      logic: 'and',
      conditions: [
        { op: 'eq', field: 'expense_type', value: 'travel' },
        { op: 'gt', field: 'total_amount', value: 1000 },
      ],
    };
    expect(evaluateCondition(node, data)).toBe(true);
    expect(evaluateCondition({ logic: 'and', conditions: [] }, data)).toBe(true);
    expect(evaluateCondition({ logic: 'or', conditions: [] }, data)).toBe(false);
    expect(
      evaluateCondition(
        {
          logic: 'or',
          conditions: [
            { op: 'eq', field: 'expense_type', value: 'reception' },
            { op: 'eq', field: 'expense_type', value: 'travel' },
          ],
        },
        data,
      ),
    ).toBe(true);
  });

  it('支持 eq / neq，并兼容数值字符串与 number', () => {
    expect(evaluateCondition({ op: 'eq', field: 'total_amount', value: 5000 }, data)).toBe(true);
    expect(evaluateCondition({ op: 'neq', field: 'total_amount', value: 5001 }, data)).toBe(true);
    expect(evaluateCondition({ op: 'eq', field: 'applicant.name', value: '张三' }, data)).toBe(
      true,
    );
    expect(evaluateCondition({ op: 'neq', field: 'applicant.name', value: '李四' }, data)).toBe(
      true,
    );
    expect(evaluateCondition({ op: 'eq', field: 'missing', value: null }, data)).toBe(true);
  });

  it('支持 gt / gte / lt / lte 与日期比较', () => {
    expect(evaluateCondition({ op: 'gt', field: 'total_amount', value: 4999 }, data)).toBe(true);
    expect(evaluateCondition({ op: 'gte', field: 'total_amount', value: 5000 }, data)).toBe(true);
    expect(evaluateCondition({ op: 'lt', field: 'total_amount', value: 5001 }, data)).toBe(true);
    expect(evaluateCondition({ op: 'lte', field: 'total_amount', value: 5000 }, data)).toBe(true);
    expect(
      evaluateCondition({ op: 'gt', field: 'date', value: '2026-12-06' }, { date: '2026-12-07' }),
    ).toBe(true);
    expect(evaluateCondition({ op: 'gt', field: 'missing', value: 1 }, data)).toBe(false);
  });

  it('支持 in / not_in / contains / starts_with', () => {
    expect(
      evaluateCondition({ op: 'in', field: 'expense_type', value: ['travel', 'reception'] }, data),
    ).toBe(true);
    expect(
      evaluateCondition({ op: 'not_in', field: 'expense_type', value: ['reception'] }, data),
    ).toBe(true);
    expect(evaluateCondition({ op: 'not_in', field: 'expense_type', value: 'travel' }, data)).toBe(
      true,
    );
    expect(evaluateCondition({ op: 'contains', field: 'tags', value: 'vip' }, data)).toBe(true);
    expect(evaluateCondition({ op: 'contains', field: 'tags', value: 'lost' }, data)).toBe(false);
    expect(evaluateCondition({ op: 'contains', field: 'applicant.name', value: '张' }, data)).toBe(
      true,
    );
    expect(evaluateCondition({ op: 'contains', field: 'total_amount', value: '5' }, data)).toBe(
      true,
    );
    expect(
      evaluateCondition({ op: 'starts_with', field: 'expense_type', value: 'tra' }, data),
    ).toBe(true);
    expect(evaluateCondition({ op: 'starts_with', field: 'missing', value: 'x' }, data)).toBe(
      false,
    );
  });

  it('支持 is_empty / is_not_empty', () => {
    expect(evaluateCondition({ op: 'is_empty', field: 'empty_text' }, data)).toBe(true);
    expect(evaluateCondition({ op: 'is_empty', field: 'empty_array' }, data)).toBe(true);
    expect(evaluateCondition({ op: 'is_empty', field: 'missing' }, data)).toBe(true);
    expect(evaluateCondition({ op: 'is_not_empty', field: 'expense_type' }, data)).toBe(true);
    expect(evaluateCondition({ op: 'is_not_empty', field: 'empty_text' }, data)).toBe(false);
  });

  it('支持 between 闭区间', () => {
    expect(
      evaluateCondition({ op: 'between', field: 'total_amount', value: [5000, 6000] }, data),
    ).toBe(true);
    expect(
      evaluateCondition({ op: 'between', field: 'total_amount', value: [1, 4999] }, data),
    ).toBe(false);
    expect(evaluateCondition({ op: 'between', field: 'total_amount', value: [1] }, data)).toBe(
      false,
    );
  });

  it('支持上下文变量与 $today / $now', () => {
    expect(
      evaluateCondition({ op: 'eq', field: '$currentUser.id', value: 'u1' }, data, context),
    ).toBe(true);
    expect(
      evaluateCondition({ op: 'eq', field: '$currentOrg.path', value: '1.2' }, data, context),
    ).toBe(true);
    expect(
      evaluateCondition({ op: 'eq', field: '$today', value: '2026-12-07' }, data, context),
    ).toBe(true);
    expect(
      evaluateCondition(
        { op: 'gt', field: '$now', value: '2026-12-07T09:00:00.000Z' },
        data,
        context,
      ),
    ).toBe(true);
    expect(evaluateCondition({ op: 'is_not_empty', field: '$currentUser' }, data, context)).toBe(
      true,
    );
    expect(evaluateCondition({ op: 'is_empty', field: '$currentOrg' }, data)).toBe(true);
  });

  it('支持 in_org_subtree（路径、id、上下文）', () => {
    expect(
      evaluateCondition({ op: 'in_org_subtree', field: 'org_id', value: '1.2' }, data, context),
    ).toBe(true);
    expect(
      evaluateCondition({ op: 'in_org_subtree', field: 'org_path', value: '1.2' }, data, context),
    ).toBe(true);
    expect(
      evaluateCondition(
        { op: 'in_org_subtree', field: 'org_id', value: 'org-root' },
        data,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        { op: 'in_org_subtree', field: 'org_id', value: '$currentOrg.id' },
        data,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        { op: 'in_org_subtree', field: 'org_id', value: '$currentOrg' },
        data,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateCondition({ op: 'in_org_subtree', field: 'org_id', value: '1.9' }, data, context),
    ).toBe(false);
    expect(
      evaluateCondition(
        { op: 'in_org_subtree', field: 'orgs', value: ['1.9', '1.2.3'] },
        { orgs: ['1.2.3'] },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateCondition({ op: 'in_org_subtree', field: 'org_id' }, data, {
        orgPaths: { 'org-child': '1.2.3' },
        currentOrg: { path: '1.2' },
      }),
    ).toBe(true);
  });

  it('对非法条件抛错', () => {
    expect(() => evaluateCondition({ logic: 'xor', conditions: [] } as never, data)).toThrow(
      ExprError,
    );
    expect(() => evaluateCondition({ op: 'eq', field: '', value: 1 }, data)).toThrow(ExprError);
    expect(() => evaluateCondition({ op: 'unknown', field: 'x' } as never, data)).toThrow(
      /不支持的条件运算符/,
    );
    expect(() => evaluateCondition(null as never, data)).toThrow(ExprError);
  });

  it('对过深条件抛错', () => {
    let node: ConditionNode = { op: 'eq', field: 'x', value: 1 };
    for (let index = 0; index < 52; index += 1) {
      node = { logic: 'and', conditions: [node] };
    }
    expect(() => evaluateCondition(node, { x: 1 })).toThrow(/嵌套过深/);
  });
});
