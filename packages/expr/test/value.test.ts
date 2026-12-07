import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  compareValues,
  formatLocalDate,
  getAtPath,
  isEmptyValue,
  isRecord,
  looseEquals,
  normalizeOrgPath,
  stringifyValue,
  toDate,
  toDecimal,
  truthy,
} from '../src/internal/value';

describe('internal value helpers', () => {
  it('isRecord 仅接受普通对象', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord(new Date())).toBe(false);
    expect(isRecord('x')).toBe(false);
  });

  it('getAtPath 支持对象、数组与缺失路径', () => {
    const source = { a: [{ b: 1 }], nested: { value: 'x' } };
    expect(getAtPath(source, 'a.0.b')).toBe(1);
    expect(getAtPath(source, 'nested.value')).toBe('x');
    expect(getAtPath(source, 'a.9.b')).toBeUndefined();
    expect(getAtPath(source, 'a.x')).toBeUndefined();
    expect(getAtPath('x', 'a')).toBeUndefined();
    expect(getAtPath(null, 'a.b')).toBeUndefined();
    expect(getAtPath(source, '')).toBe(source);
  });

  it('toDecimal 处理 Decimal、数字、字符串与非法值', () => {
    expect(toDecimal(new Decimal('1.2'))?.toString()).toBe('1.2');
    expect(toDecimal(2)?.toString()).toBe('2');
    expect(toDecimal(' 3.4 ')?.toString()).toBe('3.4');
    expect(toDecimal('')).toBeNull();
    expect(toDecimal('abc')).toBeNull();
    expect(toDecimal(Number.POSITIVE_INFINITY)).toBeNull();
    expect(toDecimal(true)).toBeNull();
  });

  it('toDate 处理 Date、时间戳、字符串与非法值', () => {
    expect(toDate(new Date('2026-12-07T00:00:00.000Z'))?.toISOString()).toBe(
      '2026-12-07T00:00:00.000Z',
    );
    expect(toDate(0)?.toISOString()).toBe('1970-01-01T00:00:00.000Z');
    expect(toDate('2026-12-07')?.toISOString()).toContain('2026-12-07');
    expect(toDate('')).toBeNull();
    expect(toDate('not-a-date')).toBeNull();
    expect(toDate(new Date('invalid'))).toBeNull();
  });

  it('isEmptyValue 与 truthy 覆盖边界', () => {
    expect(isEmptyValue(null)).toBe(true);
    expect(isEmptyValue(undefined)).toBe(true);
    expect(isEmptyValue('  ')).toBe(true);
    expect(isEmptyValue([])).toBe(true);
    expect(isEmptyValue({})).toBe(true);
    expect(isEmptyValue({ a: 1 })).toBe(false);
    expect(isEmptyValue(0)).toBe(false);
    expect(truthy(false)).toBe(false);
    expect(truthy(0)).toBe(false);
    expect(truthy(Number.NaN)).toBe(false);
    expect(truthy('')).toBe(false);
    expect(truthy([])).toBe(false);
    expect(truthy('x')).toBe(true);
  });

  it('looseEquals 与 compareValues 覆盖数值、数组、对象与日期', () => {
    expect(looseEquals(null, undefined)).toBe(true);
    expect(looseEquals(null, 0)).toBe(false);
    expect(looseEquals('1', 1)).toBe(true);
    expect(looseEquals([1, 2], [1, 2])).toBe(true);
    expect(looseEquals([1], [1, 2])).toBe(false);
    expect(looseEquals({ a: 1 }, { a: 1 })).toBe(true);
    expect(looseEquals({ a: 1 }, { a: 2 })).toBe(false);
    expect(looseEquals(new Date('2026-12-07'), new Date('2026-12-07'))).toBe(true);
    expect(compareValues('1', 2)).toBeLessThan(0);
    expect(compareValues('2026-12-07', '2026-12-08')).toBeLessThan(0);
    expect(compareValues('a', 'b')).not.toBeNull();
    expect(compareValues({}, {})).toBeNull();
  });

  it('stringifyValue 与日期路径工具', () => {
    expect(stringifyValue(null)).toBe('');
    expect(stringifyValue('x')).toBe('x');
    expect(stringifyValue(1)).toBe('1');
    expect(stringifyValue(false)).toBe('false');
    expect(stringifyValue(new Date('2026-12-07T00:00:00.000Z'))).toBe('2026-12-07T00:00:00.000Z');
    expect(stringifyValue({ a: 1 })).toBe('{"a":1}');
    expect(formatLocalDate(new Date(2026, 11, 7))).toBe('2026-12-07');
    expect(normalizeOrgPath('1.2.3.')).toBe('1.2.3');
  });
});
