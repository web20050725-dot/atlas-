import { describe, expect, it } from 'vitest';
import type { UnifiedCard } from '../src/types';
import { CardValidationError } from '../src/types';
import { validateCard } from '../src/validate';

const baseCard: UnifiedCard = {
  id: 'card-1',
  type: 'todo',
  title: '报销单待审批',
  subtitle: '张三提交',
  fields: [{ label: '金额', value: '¥ 5,000.00' }],
  actions: [
    { key: 'approve', label: '同意', style: 'primary', kind: 'callback', replyHint: '1' },
    {
      key: 'detail',
      label: '查看详情',
      style: 'default',
      kind: 'link',
      target: { type: 'task', id: 'task-1' },
    },
  ],
  footer: 'Atlas',
};

describe('validateCard', () => {
  it('接受完整卡片', () => {
    expect(() => validateCard(baseCard)).not.toThrow();
  });

  it('拒绝缺失 id / title / 非法类型', () => {
    expect(() => validateCard({ ...baseCard, id: '' })).toThrow(CardValidationError);
    expect(() => validateCard({ ...baseCard, title: '' })).toThrow(CardValidationError);
    expect(() => validateCard({ ...baseCard, type: 'bad' as never })).toThrow(CardValidationError);
  });

  it('拒绝非法 fields 与 actions', () => {
    expect(() => validateCard({ ...baseCard, fields: null as never })).toThrow(CardValidationError);
    expect(() =>
      validateCard({ ...baseCard, fields: [{ label: 1, value: 'x' } as never] }),
    ).toThrow(CardValidationError);
    expect(() => validateCard({ ...baseCard, actions: null as never })).toThrow(
      CardValidationError,
    );
    expect(() =>
      validateCard({
        ...baseCard,
        actions: [{ ...baseCard.actions[0]!, key: '' }],
      }),
    ).toThrow(CardValidationError);
    expect(() =>
      validateCard({
        ...baseCard,
        actions: [baseCard.actions[0]!, { ...baseCard.actions[0]! }],
      }),
    ).toThrow(/重复/);
    expect(() =>
      validateCard({
        ...baseCard,
        actions: [{ ...baseCard.actions[0]!, label: '' }],
      }),
    ).toThrow(CardValidationError);
    expect(() =>
      validateCard({
        ...baseCard,
        actions: [{ ...baseCard.actions[0]!, style: 'bad' as never }],
      }),
    ).toThrow(CardValidationError);
    expect(() =>
      validateCard({
        ...baseCard,
        actions: [{ ...baseCard.actions[0]!, kind: 'bad' as never }],
      }),
    ).toThrow(CardValidationError);
    expect(() =>
      validateCard({
        ...baseCard,
        actions: [{ ...baseCard.actions[0]!, target: { type: 'bad', id: '' } as never }],
      }),
    ).toThrow(CardValidationError);
  });

  it('拒绝非对象卡片', () => {
    expect(() => validateCard(null as never)).toThrow(CardValidationError);
  });
});
