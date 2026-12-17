import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import {
  NO_HIT_ANSWER,
  citationsFromHits,
  extractiveAnswer,
  guardAnswer,
} from '../agent/qa.guard';
import { KbService } from './kb.service';
import {
  buildRunComparison,
  evaluateCitations,
  evaluateRetrievalCase,
  type KbEvalCaseResult,
  type KbEvalRunMetrics,
  type KbEvalComparison,
} from './kb.eval';
import { KbEvalRepository, type KbEvalRunRow } from './kb-eval.repository';

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

@Injectable()
export class KbEvalService {
  constructor(
    @Inject(KbEvalRepository) private readonly repository: KbEvalRepository,
    @Inject(KbService) private readonly kb: KbService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async listCases(auth: AuthContext, page: number, pageSize: number) {
    assertPermission(auth.currentUser, 'kb:manage');
    return this.repository.listCases(auth.tenant.id, page, pageSize);
  }

  async createCase(
    auth: AuthContext,
    input: {
      question: string;
      expectedDocIds?: string[];
      expectedKeywords?: string[];
      topK?: number;
    },
  ) {
    assertPermission(auth.currentUser, 'kb:manage');
    const question = input.question.trim();
    if (!question) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '评测问题不能为空', 400);
    }
    const expectedKeywords = [
      ...new Set((input.expectedKeywords ?? []).map((word) => word.trim()).filter(Boolean)),
    ].slice(0, 20);
    const expectedDocIds = [...new Set(input.expectedDocIds ?? [])].slice(0, 20);
    const row = await this.repository.createCase({
      tenantId: auth.tenant.id,
      question,
      expectedDocIds,
      expectedKeywords,
      topK: input.topK ?? 6,
      createdBy: auth.user.id,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'kb.eval_case.create',
      targetType: 'kb_eval_case',
      targetId: row.id,
      detail: { question: question.slice(0, 200), expectedDocIdCount: expectedDocIds.length },
      result: 'ok',
      ip: auth.session.ip,
    });
    return row;
  }

  async deleteCase(auth: AuthContext, id: string): Promise<{ deleted: true }> {
    assertPermission(auth.currentUser, 'kb:manage');
    const deleted = await this.repository.deleteCase(auth.tenant.id, id);
    if (!deleted) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '评测用例不存在', 404);
    }
    return { deleted: true };
  }

  async run(
    auth: AuthContext,
    input: { caseIds?: string[]; topK?: number } = {},
  ) {
    assertPermission(auth.currentUser, 'kb:manage');
    const cases = await this.repository.listCasesForRun(auth.tenant.id, input.caseIds);
    if (cases.length === 0) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '请先创建评测用例', 400);
    }

    const results: KbEvalCaseResult[] = [];
    let hitCount = 0;
    let compliantCount = 0;
    let recallSum = 0;
    let latencySum = 0;

    for (const evalCase of cases) {
      const started = Date.now();
      const topK = Math.min(20, Math.max(1, input.topK ?? evalCase.topK));
      try {
        const retrieval = await this.kb.retrieve(auth, evalCase.question);
        const limitedHits = retrieval.hits.slice(0, topK);
        const evaluated = evaluateRetrievalCase({
          evalCase: {
            id: evalCase.id,
            question: evalCase.question,
            expectedDocIds: evalCase.expectedDocIds,
            expectedKeywords: evalCase.expectedKeywords,
            topK,
          },
          hits: retrieval.hits,
          topK,
          latencyMs: Date.now() - started,
          restrictedTitles: retrieval.restricted.map((item) => item.title),
        });
        const citations = citationsFromHits(limitedHits);
        const draftAnswer =
          limitedHits.length > 0 ? extractiveAnswer(limitedHits) : NO_HIT_ANSWER;
        const guarded = guardAnswer({
          answer: draftAnswer,
          maxCitation: citations.length,
          restrictedTitles: retrieval.restricted.map((item) => item.title),
        });
        const citationCompliant = evaluateCitations({
          hits: limitedHits,
          answer: guarded.answer,
          invalidCitations: guarded.invalidCitations,
          redactedTitles: guarded.redactedTitles,
        });
        const result: KbEvalCaseResult = {
          caseId: evalCase.id,
          question: evalCase.question,
          expectedDocIds: evalCase.expectedDocIds,
          expectedKeywords: evalCase.expectedKeywords,
          ...evaluated,
          citationCompliant,
        };
        results.push(result);
        if (result.hit) hitCount += 1;
        if (result.citationCompliant) compliantCount += 1;
        recallSum += result.recallAtK;
        latencySum += result.latencyMs;
      } catch (error) {
        const result: KbEvalCaseResult = {
          caseId: evalCase.id,
          question: evalCase.question,
          expectedDocIds: evalCase.expectedDocIds,
          expectedKeywords: evalCase.expectedKeywords,
          hit: false,
          recallAtK: 0,
          citationCompliant: false,
          latencyMs: Date.now() - started,
          hits: [],
          error: error instanceof Error ? error.message.slice(0, 300) : '评测执行失败',
        };
        results.push(result);
        latencySum += result.latencyMs;
      }
    }

    const total = cases.length;
    const failedCount = results.filter((item) => Boolean(item.error)).length;
    const metrics: KbEvalRunMetrics = {
      hitRate: round4(total > 0 ? hitCount / total : 0),
      recallAtK: round4(total > 0 ? recallSum / total : 0),
      citationComplianceRate: round4(total > 0 ? compliantCount / total : 0),
      avgLatencyMs: Math.round(total > 0 ? latencySum / total : 0),
    };
    const report = {
      metrics,
      cases: results,
    };
    const run = await this.repository.createRun({
      tenantId: auth.tenant.id,
      status: failedCount === 0 ? 'succeeded' : failedCount === total ? 'failed' : 'degraded',
      totalCases: total,
      hitCount,
      recallAtK: String(metrics.recallAtK),
      citationComplianceRate: String(metrics.citationComplianceRate),
      avgLatencyMs: metrics.avgLatencyMs,
      reportJson: report,
      createdBy: auth.user.id,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'kb.eval.run',
      targetType: 'kb_eval_run',
      targetId: run.id,
      detail: {
        totalCases: total,
        hitRate: metrics.hitRate,
        recallAtK: metrics.recallAtK,
        citationComplianceRate: metrics.citationComplianceRate,
      },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.buildRunView(auth.tenant.id, run);
  }

  async listRuns(auth: AuthContext, page: number, pageSize: number) {
    assertPermission(auth.currentUser, 'kb:manage');
    const result = await this.repository.listRuns(auth.tenant.id, page, pageSize);
    return {
      items: result.items.map((run) => this.toRunSummary(run)),
      total: result.total,
    };
  }

  async getRun(auth: AuthContext, id: string) {
    assertPermission(auth.currentUser, 'kb:manage');
    const run = await this.repository.findRun(auth.tenant.id, id);
    if (!run) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '评测运行不存在', 404);
    }
    return this.buildRunView(auth.tenant.id, run);
  }

  private async buildRunView(tenantId: string, run: KbEvalRunRow) {
    const metrics = this.metricsOf(run);
    const previous = await this.repository.findPreviousRun(tenantId, run.createdAt, run.id);
    const comparison: KbEvalComparison = buildRunComparison({
      current: metrics,
      previous: previous
        ? {
            ...this.metricsOf(previous),
            id: previous.id,
            createdAt: previous.createdAt.toISOString(),
          }
        : null,
    });
    return {
      ...this.toRunSummary(run),
      report: run.reportJson,
      comparison,
    };
  }

  private metricsOf(run: KbEvalRunRow): KbEvalRunMetrics {
    const total = run.totalCases;
    return {
      hitRate: total > 0 ? round4(run.hitCount / total) : 0,
      recallAtK: Number(run.recallAtK) || 0,
      citationComplianceRate: Number(run.citationComplianceRate) || 0,
      avgLatencyMs: run.avgLatencyMs,
    };
  }

  private toRunSummary(run: KbEvalRunRow) {
    const metrics = this.metricsOf(run);
    return {
      id: run.id,
      status: run.status,
      totalCases: run.totalCases,
      hitCount: run.hitCount,
      hitRate: metrics.hitRate,
      recallAtK: metrics.recallAtK,
      citationComplianceRate: metrics.citationComplianceRate,
      avgLatencyMs: metrics.avgLatencyMs,
      createdBy: run.createdBy,
      createdAt: run.createdAt,
    };
  }
}