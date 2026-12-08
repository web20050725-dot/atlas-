import { describe, expect, it } from 'vitest';
import { searchTerms } from './kb.search';

describe('知识库中文检索词', () => {
  it('生成 CJK 二元组并去重', () => {
    expect(searchTerms('出差报销')).toEqual(['出差', '差报', '报销']);
  });

  it('保留英文单词并限制数量', () => {
    expect(searchTerms('VPN 申请')).toEqual(['vpn', '申请']);
    expect(
      searchTerms('一二三四五六七八九十一二三四五六七八九十一二三四五').length,
    ).toBeLessThanOrEqual(20);
  });
});
