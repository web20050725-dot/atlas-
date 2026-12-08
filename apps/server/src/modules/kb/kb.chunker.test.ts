import { describe, expect, it } from 'vitest';
import { chunkDocument } from './kb.chunker';

describe('知识库切块', () => {
  it('按标题分层并保留章节标题', () => {
    const chunks = chunkDocument(`# 报销制度

员工出差前需提交申请。

## 交通标准

高铁二等座实报实销。

## 住宿标准

一线城市每晚不超过 600 元。`);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.map((chunk) => chunk.sectionTitle)).toContain('交通标准');
    expect(chunks.map((chunk) => chunk.sectionTitle)).toContain('住宿标准');
  });

  it('长文切块不超过 600 字且块间有上下文重叠', () => {
    const sentence = '这是用于验证切块边界与重叠逻辑的制度条款，包含报销标准与审批要求。';
    const chunks = chunkDocument(`# 制度\n\n${sentence.repeat(80)}`);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(600);
    }
    const previousTail = chunks[0]?.content.slice(-80) ?? '';
    expect(chunks[1]?.content.startsWith(previousTail)).toBe(true);
  });

  it('空文档返回空数组', () => {
    expect(chunkDocument('  \n\t ')).toEqual([]);
  });
});
