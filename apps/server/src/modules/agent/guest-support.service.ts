import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { KbService } from '../kb/kb.service';
import { collectImages, type RetrievedImage } from '../kb/kb.retrieval';
import { McpRateLimiterService } from '../mcp/mcp-rate-limiter.service';
import { AgentRunService } from './agent-run.service';
import { assertConfigAdmin } from './config.guard';
import { GuestSupportRepository, type GuestSupportConfigRow } from './guest-support.repository';
import { ModelService } from './model.service';

const NO_HIT_ANSWER = '抱歉，暂未找到相关信息，请换个问题或联系人工客服。';
const GUEST_SYSTEM_PROMPT =
  '你是企业的对外访客客服。只能依据给出的公开资料简洁作答；资料不足时直接说明不清楚，禁止猜测或编造。不要提及内部制度、内部资料库或未提供的文档。';

export interface GuestCitation {
  index: number;
  docId: string;
  title: string;
  category: 'public_external';
  sectionTitle: string;
  imageUrl?: string;
}

@Injectable()
export class GuestSupportService {
  constructor(
    @Inject(GuestSupportRepository) private readonly repository: GuestSupportRepository,
    @Inject(KbService) private readonly kb: KbService,
    @Inject(ModelService) private readonly model: ModelService,
    @Inject(McpRateLimiterService) private readonly rateLimiter: McpRateLimiterService,
    @Inject(AgentRunService) private readonly runs: AgentRunService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async getAdminConfig(auth: AuthContext) {
    assertConfigAdmin(auth);
    const row = await this.repository.ensure(auth.tenant.id, auth.user.id);
    return this.toAdminView(row);
  }

  async updateAdminConfig(
    auth: AuthContext,
    input: {
      enabled: boolean;
      title: string;
      welcome: string;
      rateLimitRpm: number;
      blockedWords: string[];
    },
  ) {
    assertConfigAdmin(auth);
    const uniqueWords = [...new Set(input.blockedWords.map((word) => word.trim()).filter(Boolean))];
    const row = await this.repository.update(auth.tenant.id, {
      enabled: input.enabled,
      title: input.title.trim(),
      welcome: input.welcome.trim(),
      rateLimitRpm: input.rateLimitRpm,
      blockedWords: uniqueWords,
      updatedBy: auth.user.id,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'agent.guest_support.update',
      targetType: 'guest_support_config',
      targetId: auth.tenant.id,
      detail: {
        enabled: row.enabled,
        rateLimitRpm: row.rateLimitRpm,
        blockedWordCount: row.blockedWords.length,
      },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.toAdminView(row);
  }

  async rotateKey(auth: AuthContext) {
    assertConfigAdmin(auth);
    const row = await this.repository.rotateShareKey(auth.tenant.id, auth.user.id);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'agent.guest_support.rotate_key',
      targetType: 'guest_support_config',
      targetId: auth.tenant.id,
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.toAdminView(row);
  }

  async stats(auth: AuthContext) {
    assertConfigAdmin(auth);
    const row = await this.repository.ensure(auth.tenant.id, auth.user.id);
    const stats = await this.repository.stats(auth.tenant.id);
    return {
      shareKey: row.shareKey,
      enabled: row.enabled,
      total: stats.total,
      blocked: stats.blocked,
      today: stats.today,
      last7Days: stats.last7Days,
      recent: stats.recent.map((log) => ({
        id: log.id,
        visitorId: log.visitorId,
        question: log.question,
        answer: log.answer,
        blocked: log.blocked,
        blockReason: log.blockReason,
        hitCount: log.hitCount,
        createdAt: log.createdAt,
      })),
    };
  }

  /** 公开接口：仅返回启用的对外客服基础信息，不暴露内部配置与敏感词表。 */
  async getPublicConfig(shareKey: string) {
    const row = await this.findEnabled(shareKey);
    return {
      shareKey: row.shareKey,
      title: row.title,
      welcome: row.welcome,
    };
  }

  async ask(
    shareKey: string,
    input: { question: string; visitorId?: string },
    ip: string | null,
  ) {
    const config = await this.findEnabled(shareKey);
    const question = input.question.trim().slice(0, 500);
    const visitorId = input.visitorId?.trim().slice(0, 80) || null;

    // 1) 频控守卫：固定分钟窗口，超限同样落日志用于访客统计。
    const limit = this.rateLimiter.consume(`guest:${shareKey}:${ip ?? 'unknown'}`, config.rateLimitRpm);
    if (!limit.allowed) {
      await this.safeLog({
        tenantId: config.tenantId,
        shareKey,
        visitorId,
        ip,
        question,
        answer: null,
        citations: [],
        blocked: true,
        blockReason: 'rate_limited',
        hitCount: 0,
      });
      throw new AppException(
        ERROR_CODES.AI_GUEST_RATE_LIMITED,
        `提问过于频繁，请 ${limit.retryAfterSec} 秒后再试`,
        429,
      );
    }

    // 2) 敏感词守卫。
    const lowerQuestion = question.toLowerCase();
    const hitWord = config.blockedWords.find((word) =>
      lowerQuestion.includes(word.toLowerCase()),
    );
    if (hitWord) {
      await this.safeLog({
        tenantId: config.tenantId,
        shareKey,
        visitorId,
        ip,
        question,
        answer: null,
        citations: [],
        blocked: true,
        blockReason: 'sensitive_word',
        hitCount: 0,
      });
      throw new AppException(ERROR_CODES.AI_GUEST_BLOCKED, '问题包含不允许的内容，请调整后重试', 400);
    }

    return this.runs.trace(
      {
        tenantId: config.tenantId,
        userId: null,
        mode: 'guest',
        channel: 'guest',
        input: question,
      },
      async () => {
        const hits = await this.kb.retrievePublicExternal(config.tenantId, question, null);
        if (hits.length === 0) {
          await this.safeLog({
            tenantId: config.tenantId,
            shareKey,
            visitorId,
            ip,
            question,
            answer: NO_HIT_ANSWER,
            citations: [],
            blocked: false,
            blockReason: null,
            hitCount: 0,
          });
          return {
            answer: NO_HIT_ANSWER,
            citations: [] as GuestCitation[],
            images: [] as RetrievedImage[],
            hitCount: 0,
            degraded: false,
          };
        }

        const topHits = hits.slice(0, 3);
        const images = collectImages(hits);
        const citations: GuestCitation[] = topHits.map((hit, index) => ({
          index: index + 1,
          docId: hit.docId,
          title: hit.title,
          category: 'public_external' as const,
          sectionTitle: hit.sectionTitle,
          ...(hit.imageUrl ? { imageUrl: hit.imageUrl } : {}),
        }));
        const context = topHits
          .map((hit, index) => {
            const ocr = hit.ocrText ? `\n${hit.ocrText.slice(0, 400)}` : '';
            return `[${index + 1}] ${hit.title}${hit.sectionTitle ? ` / ${hit.sectionTitle}` : ''}\n${hit.content.slice(0, 600)}${ocr}`;
          })
          .join('\n\n');

        let answer: string;
        let degraded = false;
        try {
          const result = await this.model.chat(
            config.tenantId,
            null,
            'guest',
            [
              { role: 'system', content: GUEST_SYSTEM_PROMPT },
              { role: 'user', content: `公开资料：\n${context}\n\n访客问题：${question}` },
            ],
            { temperature: 0.1, maxTokens: 600 },
          );
          answer = result.content;
        } catch (error) {
          if (error instanceof AppException && error.code === ERROR_CODES.AI_MODEL_UNAVAILABLE) {
            degraded = true;
            answer = `根据公开资料：${topHits[0]?.content.slice(0, 300) ?? ''}`;
          } else {
            throw error;
          }
        }

        await this.safeLog({
          tenantId: config.tenantId,
          shareKey,
          visitorId,
          ip,
          question,
          answer,
          citations,
          blocked: false,
          blockReason: null,
          hitCount: hits.length,
        });
        return { answer, citations, images, hitCount: hits.length, degraded };
      },
    );
  }

  private async findEnabled(shareKey: string): Promise<GuestSupportConfigRow> {
    const row = await this.repository.findByShareKey(shareKey);
    if (!row || !row.enabled) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '访客客服不存在或未开启', 404);
    }
    return row;
  }

  private async safeLog(input: Parameters<GuestSupportRepository['insertLog']>[0]): Promise<void> {
    try {
      await this.repository.insertLog(input);
    } catch {
      // 日志写入失败不影响访客主流程。
    }
  }

  private toAdminView(row: GuestSupportConfigRow) {
    return {
      shareKey: row.shareKey,
      enabled: row.enabled,
      title: row.title,
      welcome: row.welcome,
      rateLimitRpm: row.rateLimitRpm,
      blockedWords: row.blockedWords,
      updatedAt: row.updatedAt,
    };
  }
}