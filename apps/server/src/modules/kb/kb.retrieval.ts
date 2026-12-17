import type { RetrievedChunk } from './kb.repository';
import { searchTerms } from './kb.search';

export interface RetrievedImage {
  url: string;
  docId: string;
  title: string;
  sectionTitle: string;
  alt?: string;
}

/** 从检索命中中收集可回传图片（去重、最多 limit 张，仅返回公开可拼装的图片 URL）。 */
export function collectImages(hits: RetrievedChunk[], limit = 3): RetrievedImage[] {
  const images: RetrievedImage[] = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    if (!hit.imageUrl || seen.has(hit.imageUrl)) continue;
    seen.add(hit.imageUrl);
    images.push({
      url: hit.imageUrl,
      docId: hit.docId,
      title: hit.title,
      sectionTitle: hit.sectionTitle,
      ...(hit.imageAlt ? { alt: hit.imageAlt } : {}),
    });
    if (images.length >= limit) break;
  }
  return images;
}

/**
 * 可选 Rerank 精排：不依赖额外模型，基于查询词覆盖率与原始融合分做可复现重排。
 * 关闭时检索管线保持原 RRF 顺序。
 */
export function rerankHits(question: string, hits: RetrievedChunk[]): RetrievedChunk[] {
  if (hits.length <= 1) return hits;
  const terms = searchTerms(question, 30);
  if (terms.length === 0) return hits;
  const maxScore = Math.max(...hits.map((hit) => hit.score), 0.0001);
  return hits
    .map((hit) => {
      const haystack = `${hit.title} ${hit.sectionTitle} ${hit.content} ${hit.ocrText ?? ''}`.toLowerCase();
      const matched = terms.filter((term) => haystack.includes(term)).length;
      const coverage = matched / terms.length;
      const normalizedScore = hit.score / maxScore;
      return {
        ...hit,
        score: Math.round((normalizedScore * 0.4 + coverage * 0.6) * 1_000_000) / 1_000_000,
      };
    })
    .sort(
      (left, right) =>
        right.score - left.score || left.chunkId.localeCompare(right.chunkId),
    );
}