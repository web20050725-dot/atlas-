import { describe, expect, it } from 'vitest';
import { evaluateFormula, evaluateFormulaValue } from '../src/formula/evaluate';
import { parseFormula } from '../src/formula/parser';
import { ExprError } from '../src/types';

const context = {
  data: {
    amount: '100.5',
    tax: '0.5',
    zero: '0',
    name: 'Atlas',
    empty: '',
    dateA: '2026-12-08',
    dateB: '2026-12-07',
    items: [
      { amount: '2', name: 'A' },
      { amount: '3', name: 'B' },
      { amount: '', name: 'C' },
    ],
  },
  subtables: {
    lines: [{ qty: '2', price: '3.5' }],
  },
  variables: {
    $currentUser: { name: '张三' },
  },
  today: '2026-12-07',
  now: '2026-12-07T10:00:00.000Z',
};

describe('evaluateFormula', () => {
  it('执行算术并保持 decimal.js 精度', () => {
    expect(evaluateFormulaValue('ADD(0.1, 0.2)')).toBe('0.3');
    expect(evaluateFormulaValue('SUB(10, 3.5)')).toBe('6.5');
    expect(evaluateFormulaValue('MUL(2, 3, 4)')).toBe('24');
    expect(evaluateFormulaValue('DIV(1, 4)')).toBe('0.25');
    expect(evaluateFormulaValue('ROUND(1.235, 2)')).toBe('1.24');
    expect(evaluateFormulaValue('ABS(-2.5)')).toBe('2.5');
    expect(evaluateFormulaValue('MAX(1, 9, 3)')).toBe('9');
    expect(evaluateFormulaValue('MIN(1, 9, 3)')).toBe('1');
    expect(evaluateFormulaValue('ADD(amount, tax)', context)).toBe('101');
  });

  it('除零返回 null 并标记警告', () => {
    const result = evaluateFormula('DIV(1, 0)');
    expect(result.value).toBeNull();
    expect(result.warnings.map((warning) => warning.code)).toContain('DIV_BY_ZERO');
  });

  it('支持 SUM / AVG / COUNT 子表列', () => {
    expect(evaluateFormulaValue('SUM(items, "amount")', context)).toBe('5');
    expect(evaluateFormulaValue('AVG(items, "amount")', context)).toBe('2.5');
    expect(evaluateFormulaValue('COUNT(items, "amount")', context)).toBe('2');
    expect(evaluateFormulaValue('SUM(items)', { data: { items: ['1', '2'] } })).toBe('3');
    expect(evaluateFormulaValue('AVG(items)', { data: { items: [] } })).toBeNull();
    expect(evaluateFormulaValue('SUM(items)', { data: { items: [] } })).toBe('0');
    expect(evaluateFormulaValue('COUNT(items)', { data: { items: [] } })).toBe('0');
  });

  it('支持 IF / AND / OR / NOT / COALESCE 并短路', () => {
    expect(evaluateFormulaValue('IF(true, 1, 0)')).toBe('1');
    expect(evaluateFormulaValue('IF(false, DIV(1, 0), 2)')).toBe('2');
    expect(evaluateFormula('IF(false, DIV(1, 0), 2)').warnings).toHaveLength(0);
    expect(evaluateFormulaValue('AND(true, true)')).toBe(true);
    expect(evaluateFormulaValue('OR(false, true)')).toBe(true);
    expect(evaluateFormulaValue('NOT(false)')).toBe(true);
    expect(evaluateFormulaValue('COALESCE(null, "x", "y")')).toBe('x');
    expect(evaluateFormulaValue('COALESCE(null, null)')).toBeNull();
  });

  it('支持 TODAY / NOW / DATE_DIFF_DAYS / DATE_DIFF_HOURS', () => {
    expect(evaluateFormulaValue('TODAY()', context)).toBe('2026-12-07');
    expect(evaluateFormulaValue('NOW()', context)).toBe('2026-12-07T10:00:00.000Z');
    expect(evaluateFormulaValue('DATE_DIFF_DAYS(dateA, dateB)', context)).toBe('1');
    expect(evaluateFormulaValue('DATE_DIFF_HOURS(dateA, dateB)', context)).toBe('24');
    expect(evaluateFormulaValue('TODAY()', { now: '2026-12-08T01:00:00.000Z' })).toMatch(
      /^2026-12-0[78]$/,
    );
  });

  it('支持 CONCAT / LEN 与字段解析', () => {
    expect(evaluateFormulaValue('CONCAT(name, "-", amount)', context)).toBe('Atlas-100.5');
    expect(evaluateFormulaValue('CONCAT(name, null, empty)', context)).toBe('Atlas');
    expect(evaluateFormulaValue('LEN("你好")')).toBe('2');
    expect(evaluateFormulaValue('qty', { subtables: { qty: '3' } })).toBe('3');
    expect(evaluateFormulaValue('$currentUser.name', context)).toBe('张三');
    expect(evaluateFormulaValue('$missing.name', context)).toBeNull();
    expect(evaluateFormulaValue('missing', context)).toBeNull();
  });

  it('支持 AST 字面量与 JSON 结果转换', () => {
    expect(evaluateFormulaValue({ type: 'literal', value: 42 })).toBe(42);
    expect(evaluateFormulaValue({ type: 'literal', value: true })).toBe(true);
    expect(evaluateFormulaValue({ type: 'literal', value: null })).toBeNull();
    expect(
      evaluateFormulaValue({
        type: 'call',
        name: 'ADD',
        args: [
          { type: 'literal', value: '1' },
          { type: 'literal', value: '2' },
        ],
      }),
    ).toBe('3');
    expect(evaluateFormulaValue('items', context)).toBe(JSON.stringify(context.data.items));
  });

  it('返回可恢复警告而不是抛错', () => {
    expect(evaluateFormula('ADD("abc", 1)').warnings[0]?.code).toBe('INVALID_NUMBER');
    expect(evaluateFormula('ROUND(1.2, 99)').warnings[0]?.code).toBe('INVALID_ARGUMENT');
    expect(evaluateFormula('DATE_DIFF_DAYS("bad", dateA)').warnings[0]?.code).toBe('INVALID_DATE');
    expect(evaluateFormula('AVG(items)', { data: { items: [] } }).warnings[0]?.code).toBe(
      'EMPTY_AGGREGATE',
    );
  });

  it('对非法公式与未知函数抛错', () => {
    expect(() => parseFormula('')).toThrow(ExprError);
    expect(() => parseFormula('ADD(1, 2')).toThrow(ExprError);
    expect(() => parseFormula('ADD(1,)')).toThrow(ExprError);
    expect(() => parseFormula('1 2')).toThrow(ExprError);
    expect(() => parseFormula('ADD(1, @)')).toThrow(ExprError);
    expect(() => parseFormula('CONCAT("abc)')).toThrow(ExprError);
    expect(() => evaluateFormula('EVAL(1)')).toThrow(/不支持的公式函数/);
    expect(() => evaluateFormula('ADD(1)')).toThrow(/需要/);
    expect(() => evaluateFormula('ROUND(1,2,3)')).toThrow(/需要/);
    expect(() =>
      evaluateFormula(
        {
          type: 'call',
          name: 'SUM',
          args: [
            { type: 'field', path: 'items' },
            { type: 'literal', value: 1 },
          ],
        },
        context,
      ),
    ).toThrow(/第二个参数/);
  });

  it('支持字符串转义与嵌套函数解析', () => {
    expect(parseFormula('ADD(1, MUL(2, 3))')).toEqual({
      type: 'call',
      name: 'ADD',
      args: [
        { type: 'literal', value: '1' },
        {
          type: 'call',
          name: 'MUL',
          args: [
            { type: 'literal', value: '2' },
            { type: 'literal', value: '3' },
          ],
        },
      ],
    });
    expect(evaluateFormulaValue('CONCAT("a\\n", \'b\')')).toBe('a\nb');
    expect(evaluateFormulaValue('CONCAT("a\\t", "b")')).toBe('a\tb');
    expect(evaluateFormulaValue('CONCAT("a\\\\", "b")')).toBe('a\\b');
  });

  it('拒绝非法 AST 节点', () => {
    expect(() => evaluateFormula(null as never)).toThrow(ExprError);
    expect(() => evaluateFormula({ type: 'field', path: '' })).toThrow(ExprError);
    expect(() => evaluateFormula({ type: 'call', name: 'ADD', args: [] })).toThrow(ExprError);
    expect(() => evaluateFormula({ type: 'literal', value: { bad: true } } as never)).toThrow(
      ExprError,
    );
    expect(() => evaluateFormula({ type: 'unknown' } as never)).toThrow(ExprError);
  });
});
