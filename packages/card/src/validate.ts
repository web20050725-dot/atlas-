import type { UnifiedCard } from './types';
import { CardValidationError } from './types';

const CARD_TYPES = new Set(['todo', 'notice', 'preview', 'guide_question', 'action_confirm']);
const STYLES = new Set(['primary', 'danger', 'default']);
const KINDS = new Set(['callback', 'link']);
const TARGET_TYPES = new Set(['task', 'record', 'changeset', 'guide']);

export function validateCard(card: UnifiedCard): void {
  if (!card || typeof card !== 'object') {
    throw new CardValidationError('INVALID_CARD', '卡片必须是对象');
  }
  if (!card.id || typeof card.id !== 'string') {
    throw new CardValidationError('INVALID_CARD', '卡片 id 不能为空');
  }
  if (!card.title || typeof card.title !== 'string') {
    throw new CardValidationError('INVALID_CARD', '卡片标题不能为空');
  }
  if (!CARD_TYPES.has(card.type)) {
    throw new CardValidationError('INVALID_CARD', '卡片类型非法');
  }
  if (!Array.isArray(card.fields)) {
    throw new CardValidationError('INVALID_CARD', '卡片 fields 必须是数组');
  }
  for (const field of card.fields) {
    if (!field || typeof field.label !== 'string' || typeof field.value !== 'string') {
      throw new CardValidationError('INVALID_CARD', '卡片字段必须包含 label 与 value 字符串');
    }
  }
  if (!Array.isArray(card.actions)) {
    throw new CardValidationError('INVALID_CARD', '卡片 actions 必须是数组');
  }

  const keys = new Set<string>();
  for (const action of card.actions) {
    if (!action || typeof action.key !== 'string' || !action.key) {
      throw new CardValidationError('INVALID_CARD', '卡片动作 key 不能为空');
    }
    if (keys.has(action.key)) {
      throw new CardValidationError('DUPLICATE_ACTION', `卡片动作 key 重复：${action.key}`);
    }
    keys.add(action.key);
    if (!action.label || typeof action.label !== 'string') {
      throw new CardValidationError('INVALID_CARD', `动作 ${action.key} 缺少 label`);
    }
    if (!STYLES.has(action.style)) {
      throw new CardValidationError('INVALID_CARD', `动作 ${action.key} 样式非法`);
    }
    if (!KINDS.has(action.kind)) {
      throw new CardValidationError('INVALID_CARD', `动作 ${action.key} 类型非法`);
    }
    if (action.target) {
      if (!TARGET_TYPES.has(action.target.type) || !action.target.id) {
        throw new CardValidationError('INVALID_CARD', `动作 ${action.key} target 非法`);
      }
    }
  }
}
