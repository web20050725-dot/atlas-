import { describe, expect, it } from 'vitest';
import {
  NO_HIT_ANSWER,
  citationsFromHits,
  extractiveAnswer,
  guardAnswer,
  restrictedAnswer,
} from './qa.guard';
import type { RetrievedChunk } from '../kb/kb.repository';

const hits: RetrievedChunk[] = [
  {
    chunkId: 'c1',
    docId: 'd1',
    title: '差旅报销制度',
    category: 'public',
    sectionTitle: '交通标准',
    content: '高铁二等座实报实销。',
    score: 1,
  },
  {
    chunkId: 'c2',
    docId: 'd1',
    title: '差旅报销制度',
    category: 'public',
    sectionTitle: '住宿标准',
    content: '一线城市每晚不超过 600 元。',
    score: 0.9,
  },
];

describe('制度问答出站守卫', () => {
  it('删除越界引用并保留授权引用', () => {
    const result = guardAnswer({
      answer: '高铁二等座可以报销 [1]，住宿超标需说明 [9]。',
      maxCitation: 2,
      restrictedTitles: [],
    });
    expect(result.answer).toContain('[1]');
    expect(result.answer).not.toContain('[9]');
    expect(result.invalidCitations).toEqual([9]);
  });

  it('遮盖无权访问的文档标题并限制 1500 字', () => {
    const result = guardAnswer({
      answer: `《薪酬制度》规定总监年薪 200 万。${'补充说明。'.repeat(400)}`,
      maxCitation: 2,
      restrictedTitles: ['薪酬制度'],
    });
    expect(result.answer).not.toContain('薪酬制度');
    expect(result.answer).toContain('受限资料');
    expect(result.redactedTitles).toEqual(['薪酬制度']);
    expect(result.answer.length).toBeLessThanOrEqual(1500);
  });

  it('抽取式降级保留原文引用与来源', () => {
    const answer = extractiveAnswer(hits);
    expect(answer).toContain('高铁二等座实报实销。 [1]');
    expect(answer).toContain('《差旅报销制度》 · 交通标准');
  });

  it('引用编号与召回片段一一对应', () => {
    expect(citationsFromHits(hits).map((citation) => citation.index)).toEqual([1, 2]);
  });

  it('无检索结果与无权提示不泄露原文', () => {
    expect(NO_HIT_ANSWER).toContain('暂未找到');
    const denied = restrictedAnswer(['hr']);
    expect(denied).toContain('无权查看');
    expect(denied).not.toContain('薪酬');
  });
});
