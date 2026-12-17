import type { RetrievedChunk } from './kb.repository';

export interface KbEvalCaseLike {
  id: string;
  question: string;
  expectedDocIds: string[];
  expectedKeywords: string[];
  topK: number;
}

export interface KbEvalCaseResult {
  caseId: string;
  question: string;
  hit: boolean;
  recallAtK: number;
  citationCompliant: boolean;
  latencyMs: number;
  expectedDocIds: string[];
  expectedKeywords: string[];
  hits: Array<{
    docId: string;
    title: string;
    sectionTitle: string;
    score: number;
    kind?: string;
  }>;
  error?: string;
}

function haystackOf(hit: RetrievedChunk): string {
  return `${hit.title} ${hit.sectionTitle} ${hit.content} ${hit.ocrText ?? ''}`.toLowerCase();
}

export function evaluateRetrievalCase(input: {
  evalCase: KbEvalCaseLike;
  hits: RetrievedChunk[];
  topK?: number;
  latencyMs: number;
  restrictedTitles?: string[];
}): Omit<
  KbEvalCaseResult,
  'caseId' | 'question' | 'expectedDocIds' | 'expectedKeywords' | 'citationCompliant'
> {
  const topK = Math.min(20, Math.max(1, input.topK ?? input.evalCase.topK));
  const hits = input.hits.slice(0, topK);
  const expectedDocIds = input.evalCase.expectedDocIds;
  const expectedKeywords = input.evalCase.expectedKeywords.map((word) => word.trim()).filter(Boolean);

  const docHit =
    expectedDocIds.length > 0 ? hits.some((hit) => expectedDocIds.includes(hit.docId)) : null;
  const keywordHit =
    expectedKeywords.length > 0
      ? hits.some((hit) => {
          const haystack = haystackOf(hit);
          return expectedKeywords.some((word) => haystack.includes(word.toLowerCase()));
        })
      : null;
  const hit = docHit ?? keywordHit ?? hits.length > 0;
  const recallAtK =
    expectedDocIds.length > 0
      ? expectedDocIds.filter((docId) => hits.some((hitItem) => hitItem.docId === docId)).length /
        expectedDocIds.length
      : hit
        ? 1
        : 0;

  // 引用合规校验由调用方结合 Qa 出站守卫结果计算（见 evaluateCitations）。
  return {
    hit,
    recallAtK: Math.round(recallAtK * 10_000) / 10_000,
    latencyMs: input.latencyMs,
    hits: hits.map((hitItem) => ({
      docId: hitItem.docId,
      title: hitItem.title,
      sectionTitle: hitItem.sectionTitle,
      score: Math.round(hitItem.score * 1_000_000) / 1_000_000,
      ...(hitItem.kind ? { kind: hitItem.kind } : {}),
    })),
  };
}

export function evaluateCitations(input: {
  hits: RetrievedChunk[];
  answer: string;
  invalidCitations: number[];
  redactedTitles: string[];
}): boolean {
  if (input.invalidCitations.length > 0 || input.redactedTitles.length > 0) return false;
  if (input.hits.length === 0) {
    return !/\[\d{1,3}\]/.test(input.answer);
  }
  return /\[\d{1,3}\]/.test(input.answer);
}

export interface KbEvalRunMetrics {
  hitRate: number;
  recallAtK: number;
  citationComplianceRate: number;
  avgLatencyMs: number;
}

export interface KbEvalComparison {
  previousRunId: string | null;
  previousCreatedAt: string | null;
  previous: KbEvalRunMetrics | null;
  delta: KbEvalRunMetrics | null;
}

export function buildRunComparison(input: {
  current: KbEvalRunMetrics;
  previous: (KbEvalRunMetrics & { id: string; createdAt: string }) | null;
}): KbEvalComparison {
  if (!input.previous) {
    return {
      previousRunId: null,
      previousCreatedAt: null,
      previous: null,
      delta: null,
    };
  }
  const round = (value: number) => Math.round(value * 10_000) / 10_000;
  return {
    previousRunId: input.previous.id,
    previousCreatedAt: input.previous.createdAt,
    previous: {
      hitRate: round(input.previous.hitRate),
      recallAtK: round(input.previous.recallAtK),
      citationComplianceRate: round(input.previous.citationComplianceRate),
      avgLatencyMs: Math.round(input.previous.avgLatencyMs),
    },
    delta: {
      hitRate: round(input.current.hitRate - input.previous.hitRate),
      recallAtK: round(input.current.recallAtK - input.previous.recallAtK),
      citationComplianceRate: round(
        input.current.citationComplianceRate - input.previous.citationComplianceRate,
      ),
      avgLatencyMs: Math.round(input.current.avgLatencyMs - input.previous.avgLatencyMs),
    },
  };
}