import type { RetrievedChunk } from '../kb/kb.repository';

const MAX_ANSWER = 1_500;
const CITATION_PATTERN = /\[(\d{1,3})\]/g;

export interface Citation {
  index: number;
  docId: string;
  title: string;
  sectionTitle: string;
}

export interface GuardResult {
  answer: string;
  invalidCitations: number[];
  redactedTitles: string[];
}

export function citationsFromHits(hits: RetrievedChunk[]): Citation[] {
  return hits.map((hit, index) => ({
    index: index + 1,
    docId: hit.docId,
    title: hit.title,
    sectionTitle: hit.sectionTitle,
  }));
}

/** 出站守卫：删除越界引用、遮盖无权文档标题、限制 1500 字，并返回审计需要的命中信息。 */
export function guardAnswer(input: {
  answer: string;
  maxCitation: number;
  restrictedTitles: string[];
}): GuardResult {
  const invalidCitations: number[] = [];
  // 清洗模型偶尔复述的内部提示词 XML 标签（如 <source id="1">、<untrusted_data>、<ocr>）
  let answer = input.answer
    .replace(/<\/?(?:source|untrusted_data|ocr)(?:\s+[^>]*)?>/gi, '')
    .replace(CITATION_PATTERN, (raw, value: string) => {
      const index = Number(value);
      if (index >= 1 && index <= input.maxCitation) return raw;
      invalidCitations.push(index);
      return '';
    });

  const redactedTitles: string[] = [];
  for (const title of input.restrictedTitles) {
    const trimmed = title.trim();
    if (trimmed.length < 2) continue;
    if (answer.includes(trimmed)) {
      answer = answer.split(trimmed).join('受限资料');
      redactedTitles.push(trimmed);
    }
  }

  answer = answer.replace(/\n{3,}/g, '\n\n').trim();
  if (answer.length > MAX_ANSWER) {
    answer = `${answer.slice(0, MAX_ANSWER - 1)}…`;
  }
  return {
    answer,
    invalidCitations,
    redactedTitles,
  };
}

export function extractiveAnswer(hits: RetrievedChunk[]): string {
  const selected = hits.slice(0, 3);
  if (selected.length === 0) return NO_HIT_ANSWER;
  const body = selected
    .map((hit, index) => `${hit.content.slice(0, 500)} [${index + 1}]`)
    .join('\n\n');
  const sources = selected
    .map(
      (hit, index) =>
        `[${index + 1}] 《${hit.title}》${hit.sectionTitle ? ` · ${hit.sectionTitle}` : ''}`,
    )
    .join('\n');
  return `模型服务暂不可用，以下为知识库原文摘要：\n\n${body}\n\n来源：\n${sources}`;
}

export const NO_HIT_ANSWER =
  '知识库中暂未找到可回答该问题的内容。你可以换一种说法，或联系管理员补充相关制度文档。';

export function restrictedAnswer(categories: string[]): string {
  const labels = categories.slice(0, 3).join('、');
  return `该问题涉及【${labels || '受限'}】类资料，当前角色无权查看。如需访问，请联系管理员申请对应知识库权限。`;
}

export function sourceLines(citations: Citation[]): string {
  if (citations.length === 0) return '';
  return citations
    .map(
      (citation) =>
        `[${citation.index}] 《${citation.title}》${citation.sectionTitle ? ` · ${citation.sectionTitle}` : ''}`,
    )
    .join('\n');
}
