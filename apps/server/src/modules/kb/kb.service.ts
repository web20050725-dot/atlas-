import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { FileService } from '../file/file.service';
import { ModelService } from '../agent/model.service';
import { AgentRuntimeRepository } from '../agent/agent-runtime.repository';
import { chunkDocument } from './kb.chunker';
import { parseDocument } from './kb.parser';
import {
  KB_OCR_RUNNER,
  KB_SETTINGS_CATEGORY,
  KB_SETTINGS_KEY,
  buildImageChunk,
  detectScannedPdfPages,
  extractMarkdownImages,
  isScreenshotImage,
  parseImageDataUri,
  sanitizeKbRetrievalSettings,
  stripMarkdownImages,
  type KbOcrRunner,
  type KbRetrievalSettings,
  type OcrImageResult,
  type OcrPdfPageResult,
} from './kb.ocr';
import { KbOcrQueue, KbQueue, type KbJob, type KbOcrJob } from './kb.queue';
import { rerankHits } from './kb.retrieval';
import {
  KbRepository,
  type KbDocumentRow,
  type KbMissedRow,
  type RetrievedChunk,
} from './kb.repository';

const EMBED_BATCH = 16;
const RRF_K = 60;
const VECTOR_LIMIT = 20;
const FULLTEXT_LIMIT = 20;
const CONTEXT_TOP = 6;
const CATEGORY_PATTERN = /^[a-z0-9][a-z0-9_-]{1,31}$/;

export interface KbRetrieval {
  hits: RetrievedChunk[];
  restricted: Array<{ docId: string; title: string; category: string }>;
  restrictedCategories: string[];
  keywordHitCount: number;
}

export function allowedKbCategories(
  user: Pick<AuthContext['currentUser'], 'permissions'>,
): string[] | 'all' {
  if (user.permissions.includes('*') || user.permissions.includes('kb:read:*')) return 'all';
  return user.permissions
    .map((permission) => /^kb:read:([a-z0-9][a-z0-9_-]{1,31})$/.exec(permission)?.[1])
    .filter((category): category is string => Boolean(category));
}

/** 倒数排名融合；同分按标题与 chunkId 稳定排序，保证测试可复现。 */
export function rrfMerge(lists: RetrievedChunk[][], limit = CONTEXT_TOP): RetrievedChunk[] {
  const merged = new Map<string, RetrievedChunk>();
  for (const list of lists) {
    list.forEach((hit, index) => {
      const existing = merged.get(hit.chunkId);
      // WP-30：截图/图片分片按折减系数降低 RRF 贡献，避免演示数字压过正文。
      const score = (1 / (RRF_K + index + 1)) * (hit.scoreFactor ?? 1);
      if (existing) {
        existing.score += score;
      } else {
        merged.set(hit.chunkId, { ...hit, score });
      }
    });
  }
  return [...merged.values()]
    .sort((left, right) => right.score - left.score || left.title.localeCompare(right.title))
    .slice(0, limit);
}

@Injectable()
export class KbService {
  private readonly logger = new Logger(KbService.name);
  private readonly reembedding = new Set<string>();
  private readonly ocrTasks = new Map<string, Promise<void>>();

  constructor(
    @Inject(KbRepository) private readonly repository: KbRepository,
    @Inject(ModelService) private readonly model: ModelService,
    @Inject(FileService) private readonly files: FileService,
    @Inject(KbQueue) private readonly queue: KbQueue,
    @Inject(KbOcrQueue) private readonly ocrQueue: KbOcrQueue,
    @Inject(KB_OCR_RUNNER) private readonly ocrRunner: KbOcrRunner,
    @Inject(AgentRuntimeRepository) private readonly runtimeRepo: AgentRuntimeRepository,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async uploadAndCreate(
    auth: AuthContext,
    filename: string,
    buffer: Buffer,
    input: { title?: string; category?: string; deptOrgId?: string },
  ): Promise<KbDocumentRow> {
    const file = await this.files.upload(auth, filename, buffer);
    return this.createDocument(auth, {
      fileId: file.fileId,
      title: input.title,
      category: input.category,
      deptOrgId: input.deptOrgId,
    });
  }

  async createDocument(
    auth: AuthContext,
    input: {
      fileId: string;
      title?: string;
      category?: string;
      deptOrgId?: string | null;
    },
  ): Promise<KbDocumentRow> {
    assertPermission(auth.currentUser, 'kb:manage');
    const category = (input.category ?? 'public').trim();
    if (!CATEGORY_PATTERN.test(category)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '知识库分类只能使用 2–32 位小写字母、数字、下划线或短横线',
        400,
      );
    }

    const file = await this.files.downloadForTenant(auth.tenant.id, input.fileId);
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const title = input.title?.trim() || file.filename.replace(/\.[^.]+$/, '');
    if (title.length < 1 || title.length > 200) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '知识库标题长度应为 1–200', 400);
    }

    const document = await this.repository.createDocument({
      tenantId: auth.tenant.id,
      title,
      fileId: input.fileId,
      category,
      deptOrgId: input.deptOrgId ?? null,
      checksum,
      uploadedBy: auth.user.id,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'kb.document.create',
      targetType: 'kb_document',
      targetId: document.id,
      detail: { title, category, fileId: input.fileId },
      result: 'ok',
      ip: auth.session.ip,
    });
    await this.requestParse(auth.tenant.id, document.id);
    return document;
  }

  async requestParse(tenantId: string, docId: string): Promise<void> {
    const queued = await this.queue.enqueue({ type: 'parse', tenantId, docId });
    if (!queued) {
      void this.processDocument(tenantId, docId).catch((error: unknown) => {
        this.logger.error(
          { docId, error: error instanceof Error ? error.message : String(error) },
          '知识库内联解析失败',
        );
      });
    }
  }

  async requestReembed(tenantId: string): Promise<boolean> {
    const queued = await this.queue.enqueue({ type: 'reembed', tenantId });
    if (!queued) {
      void this.reembedTenant(tenantId).catch((error: unknown) => {
        this.logger.error(
          { tenantId, error: error instanceof Error ? error.message : String(error) },
          '知识库内联重嵌入失败',
        );
      });
    }
    return queued;
  }

  async processJob(job: KbJob): Promise<void> {
    if (job.type === 'parse') {
      await this.processDocument(job.tenantId, job.docId);
      return;
    }
    await this.reembedTenant(job.tenantId, job.docId);
  }

  /** WP-30：OCR 独立队列消费者（`kb-ocr`）。 */
  async processOcrJob(job: KbOcrJob): Promise<void> {
    await this.processOcrDocument(job.tenantId, job.docId);
  }

  async requestOcr(tenantId: string, docId: string): Promise<void> {
    const queued = await this.ocrQueue.enqueue({ type: 'ocr', tenantId, docId });
    if (!queued) {
      const key = `${tenantId}:${docId}`;
      const task = this.processOcrDocument(tenantId, docId)
        .catch(async (error: unknown) => {
          this.logger.warn(
            { docId, error: error instanceof Error ? error.message : String(error) },
            '知识库 OCR 内联执行失败，已跳过图片 OCR 且不标文档失败',
          );
          await this.repository
            .updateOcrState({
              tenantId,
              id: docId,
              ocrStatus: 'skipped',
              metadataPatch: {
                ocr_error: error instanceof Error ? error.message.slice(0, 200) : 'ocr failed',
              },
            })
            .catch(() => undefined);
        })
        .finally(() => {
          if (this.ocrTasks.get(key) === task) this.ocrTasks.delete(key);
        });
      this.ocrTasks.set(key, task);
    }
  }

  async waitForOcr(tenantId: string, docId: string): Promise<void> {
    const task = this.ocrTasks.get(`${tenantId}:${docId}`);
    if (task) await task;
  }

  /** 解析 → 切块 → 尽量写入向量；嵌入失败不拖垮文档入库，检索自动退化全文。 */
  async processDocument(tenantId: string, docId: string): Promise<void> {
    const document = await this.repository.findDocument(tenantId, docId);
    if (!document || document.status === 'archived') return;
    await this.repository.markParsing(tenantId, docId);
    try {
      const file = await this.files.downloadForTenant(tenantId, document.fileId);
      const parsed = await parseDocument(file.filename, file.buffer);
      const extension = extname(file.filename).toLowerCase();
      const markdownLike = extension === '.md' || extension === '.txt';
      const images = markdownLike ? extractMarkdownImages(parsed.text) : [];
      const scanPages =
        extension === '.pdf' ? detectScannedPdfPages(parsed.sectionCount, parsed.text) : [];
      const bodyText = markdownLike ? stripMarkdownImages(parsed.text) : parsed.text;
      let chunks = chunkDocument(bodyText);
      if (chunks.length === 0) {
        if (images.length > 0 || scanPages.length > 0) {
          chunks = [{ seq: 0, sectionTitle: '', content: document.title }];
        } else {
          throw new AppException(ERROR_CODES.KB_PARSE_FAILED, '文档切块结果为空', 400);
        }
      }
      const vectors = await this.embedTexts(
        tenantId,
        document.uploadedBy,
        chunks.map((chunk) => chunk.content),
      );
      await this.repository.replaceChunks({
        tenantId,
        docId,
        chunks: chunks.map((chunk, index) => ({
          ...chunk,
          kind: 'text',
          metadata: {},
          ...(vectors?.[index] ? { embedding: vectors[index] } : {}),
        })),
      });
      const hasOcrCandidates = images.length > 0 || scanPages.length > 0;
      await this.repository.markParseResult({
        tenantId,
        id: docId,
        chunkCount: chunks.length,
        ocrStatus: hasOcrCandidates ? 'pending' : 'none',
        metadataJson: {
          imageCount: images.length,
          scannedPageCount: scanPages.length,
          ...(hasOcrCandidates ? { ocrQueuedAt: new Date().toISOString() } : {}),
        },
      });
      if (vectors?.[0]) {
        await this.ensureIndex(vectors[0].length);
        await this.activateIfMissing(tenantId, vectors[0].length);
      }
      // 主正文已 ready，再异步投递独立 OCR 队列；OCR 耗时/失败不阻塞入库。
      if (hasOcrCandidates) {
        await this.requestOcr(tenantId, docId);
      }
    } catch (error) {
      await this.repository.markParseResult({
        tenantId,
        id: docId,
        chunkCount: 0,
        error: error instanceof Error ? error.message : '文档解析失败',
      });
    }
  }

  /**
   * OCR 异步回填：按 auto / caption_only / full 策略处理截图与扫描页。
   * 未安装 tesseract/pdftoppm、单图超时或源不可读只跳过，不让文档解析失败。
   */
  async processOcrDocument(tenantId: string, docId: string): Promise<void> {
    const document = await this.repository.findDocument(tenantId, docId);
    if (!document || document.status === 'archived') return;
    const settings = await this.getRetrievalSettings(tenantId);
    const file = await this.files.downloadForTenant(tenantId, document.fileId);
    const parsed = await parseDocument(file.filename, file.buffer);
    const extension = extname(file.filename).toLowerCase();
    const markdownLike = extension === '.md' || extension === '.txt';
    const images = markdownLike ? extractMarkdownImages(parsed.text) : [];
    const scanPages =
      extension === '.pdf' ? detectScannedPdfPages(parsed.sectionCount, parsed.text) : [];
    if (images.length === 0 && scanPages.length === 0) {
      await this.repository.updateOcrState({
        tenantId,
        id: docId,
        ocrStatus: 'none',
        metadataPatch: { ocrProcessedAt: new Date().toISOString() },
      });
      return;
    }

    const drafts: Array<{
      sectionTitle: string;
      content: string;
      kind: string;
      metadata: Record<string, unknown>;
      embedContent: boolean;
    }> = [];
    let skippedCount = 0;
    let doneCount = 0;

    for (const image of images.slice(0, 20)) {
      const isScreenshot = isScreenshotImage(image.alt, image.src);
      let buffer: Buffer | null = null;
      let imageUrl: string | undefined;
      const dataUri = parseImageDataUri(image.src);
      if (dataUri) {
        buffer = dataUri.buffer;
        const stored = await this.files
          .storeForTenant({
            tenantId,
            userId: document.uploadedBy,
            filename: `ocr-image-${docId}-${image.index}${dataUri.extension}`,
            buffer: dataUri.buffer,
            mimeType: dataUri.mimeType,
          })
          .catch(() => null);
        imageUrl = stored?.url;
      } else {
        const fileRef = /^\/api\/v1\/files\/([0-9a-f-]{36})$/i.exec(image.src);
        if (fileRef?.[1]) {
          imageUrl = image.src;
          try {
            const storedFile = await this.files.downloadForTenant(tenantId, fileRef[1]);
            buffer = storedFile.buffer;
          } catch {
            buffer = null;
          }
        } else if (/^https?:\/\//i.test(image.src)) {
          imageUrl = image.src;
        }
      }

      let ocrText = '';
      let ocrStatus = 'done';
      if (settings.ocrPolicy === 'caption_only') {
        ocrStatus = 'policy_caption_only';
        skippedCount += 1;
      } else if (buffer) {
        const result: OcrImageResult = await this.ocrRunner.ocrImage(buffer, {
          timeoutMs: settings.ocrTimeoutMs,
        });
        if (result.skipped) {
          ocrStatus = result.skipped;
          skippedCount += 1;
        } else {
          ocrText = result.text;
          doneCount += 1;
        }
      } else {
        ocrStatus = 'unsupported_src';
        skippedCount += 1;
      }
      const draft = buildImageChunk({
        title: document.title,
        alt: image.alt,
        ...(imageUrl ? { imageUrl } : {}),
        isScreenshot,
        ocrText,
        ocrStatus,
        policy: settings.ocrPolicy,
      });
      drafts.push(draft);
    }

    if (extension === '.pdf' && scanPages.length > 0) {
      if (settings.ocrPolicy === 'caption_only') {
        skippedCount += scanPages.length;
      } else {
        const results: OcrPdfPageResult[] = await this.ocrRunner.ocrPdfPages(
          file.buffer,
          scanPages,
          { timeoutMs: settings.ocrTimeoutMs },
        );
        for (const result of results) {
          if (result.skipped || !result.text.trim()) {
            skippedCount += 1;
            continue;
          }
          doneCount += 1;
          drafts.push({
            sectionTitle: `扫描页 ${result.page}`,
            content: result.text.trim(),
            kind: 'ocr',
            metadata: {
              kind: 'ocr',
              page: result.page,
              is_screenshot: false,
              ocr_policy: settings.ocrPolicy,
            },
            embedContent: true,
          });
        }
      }
    }

    const embedIndexes: number[] = [];
    for (let index = 0; index < drafts.length; index += 1) {
      if (drafts[index]?.embedContent) embedIndexes.push(index);
    }
    const vectors =
      embedIndexes.length > 0
        ? await this.embedTexts(
            tenantId,
            document.uploadedBy,
            embedIndexes.map((index) => drafts[index]?.content ?? ''),
          )
        : null;
    const chunksWithEmbedding = drafts.map((draft, index) => {
      const embedIndex = embedIndexes.indexOf(index);
      const vector = embedIndex >= 0 ? vectors?.[embedIndex] : undefined;
      return {
        sectionTitle: draft.sectionTitle,
        content: draft.content,
        kind: draft.kind,
        metadata: draft.metadata,
        ...(vector ? { embedding: vector } : {}),
      };
    });
    await this.repository.appendChunks({ tenantId, docId, chunks: chunksWithEmbedding });
    if (vectors?.[0]) {
      await this.ensureIndex(vectors[0].length);
      await this.activateIfMissing(tenantId, vectors[0].length);
    }
    const finalStatus = doneCount > 0 ? 'done' : 'skipped';
    await this.repository.updateOcrState({
      tenantId,
      id: docId,
      ocrStatus: finalStatus,
      metadataPatch: {
        ocrPolicy: settings.ocrPolicy,
        ocrDoneCount: doneCount,
        ocrSkippedCount: skippedCount,
        ocrProcessedAt: new Date().toISOString(),
      },
    });
  }

  async getRetrievalSettings(tenantId: string): Promise<KbRetrievalSettings> {
    const stored = await this.runtimeRepo.getSetting(
      tenantId,
      KB_SETTINGS_CATEGORY,
      KB_SETTINGS_KEY,
    );
    return sanitizeKbRetrievalSettings(stored);
  }

  async updateRetrievalSettings(
    auth: AuthContext,
    input: Partial<KbRetrievalSettings>,
  ): Promise<KbRetrievalSettings> {
    assertPermission(auth.currentUser, 'kb:manage');
    const current = await this.getRetrievalSettings(auth.tenant.id);
    const next = sanitizeKbRetrievalSettings({ ...current, ...input });
    await this.runtimeRepo.upsertSetting(
      auth.tenant.id,
      KB_SETTINGS_CATEGORY,
      KB_SETTINGS_KEY,
      { ...next },
      auth.user.id,
    );
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'kb.retrieval_settings.update',
      targetType: 'kb_settings',
      targetId: 'kb:retrieval',
      detail: { ...next },
      result: 'ok',
      ip: auth.session.ip,
    });
    return next;
  }

  /** 全量重嵌入；全部成功后才切换 activeEmbeddingDim，失败保持全文检索。 */
  async reembedTenant(tenantId: string, docId?: string): Promise<number> {
    if (this.reembedding.has(tenantId)) return 0;
    this.reembedding.add(tenantId);
    try {
      const config = await this.model.getConfig(tenantId);
      if (!config?.embeddingModel || !config.embeddingDim) return 0;
      const chunks = (await this.repository.listChunksForReembed(tenantId, docId)).filter(
        (chunk) => !(chunk.kind === 'image' && chunk.content.startsWith('[图片]')),
      );
      if (chunks.length === 0) {
        if (!docId) await this.model.activateEmbeddingDim(tenantId, config.embeddingDim);
        return 0;
      }

      let dimension = 0;
      for (let offset = 0; offset < chunks.length; offset += EMBED_BATCH) {
        const batch = chunks.slice(offset, offset + EMBED_BATCH);
        const result = await this.model.embed(
          tenantId,
          null,
          batch.map((chunk) => chunk.content),
        );
        dimension = result.dim;
        for (let index = 0; index < batch.length; index += 1) {
          const vector = result.vectors[index];
          const chunk = batch[index];
          if (!vector || !chunk) continue;
          await this.repository.updateChunkEmbedding(tenantId, chunk.id, vector);
        }
      }

      if (dimension > 0) {
        await this.ensureIndex(dimension);
        if (!docId) await this.model.activateEmbeddingDim(tenantId, dimension);
      }
      return chunks.length;
    } finally {
      this.reembedding.delete(tenantId);
    }
  }

  async retrieve(auth: AuthContext, question: string): Promise<KbRetrieval> {
    const normalized = question.trim().slice(0, 1_000);
    if (!normalized) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '问题不能为空', 400);
    }
    const settings = await this.getRetrievalSettings(auth.tenant.id);
    const searchQuestion = await this.maybeRewriteQuestion(
      auth.tenant.id,
      auth.user.id,
      normalized,
      settings,
    );
    const rawAllowed = allowedKbCategories(auth.currentUser);
    // WP-29：对内问答与对外访客客服严格隔离，内部检索永不命中 public_external 空间。
    const allowed = rawAllowed === 'all' ? 'all' : rawAllowed.filter((category) => category !== 'public_external');
    const lists: RetrievedChunk[][] = [];
    let keywordHitCount = 0;

    if (allowed === 'all' || allowed.length > 0) {
      const fulltext = await this.repository.fulltextSearch({
        tenantId: auth.tenant.id,
        question: searchQuestion,
        categories: allowed,
        limit: FULLTEXT_LIMIT,
        screenshotScoreFactor: settings.screenshotScoreFactor,
      });
      lists.push(fulltext);
      keywordHitCount = fulltext.length;
    }

    if (allowed === 'all' || allowed.length > 0) {
      const config = await this.model.getConfig(auth.tenant.id).catch(() => null);
      const activeDim = config?.activeEmbeddingDim;
      if (config?.embeddingModel && activeDim) {
        try {
          const embedded = await this.model.embed(auth.tenant.id, auth.user.id, [searchQuestion]);
          if (embedded.dim === activeDim) {
            lists.push(
              await this.vectorSearch(
                auth.tenant.id,
                allowed,
                embedded.vectors[0] ?? [],
                activeDim,
                settings.screenshotScoreFactor,
              ),
            );
          }
        } catch {
          // 向量不可用时只保留全文检索，不阻断问答。
        }
      }
    }

    let hits = rrfMerge(lists);
    if (settings.rerankEnabled) {
      hits = rerankHits(searchQuestion, hits);
    }
    const restricted =
      allowed === 'all'
        ? []
        : await this.repository.restrictedMatches({
            tenantId: auth.tenant.id,
            question: normalized,
            allowedCategories: allowed,
            limit: 5,
          });
    return {
      hits,
      restricted,
      restrictedCategories: [...new Set(restricted.map((item) => item.category))],
      keywordHitCount,
    };
  }

  private async maybeRewriteQuestion(
    tenantId: string,
    userId: string | null,
    question: string,
    settings: KbRetrievalSettings,
  ): Promise<string> {
    if (!settings.queryRewriteEnabled) return question;
    try {
      const result = await this.model.chat(
        tenantId,
        userId,
        'kb_rewrite',
        [
          {
            role: 'system',
            content:
              '你是企业知识库检索查询改写器。把用户问题改写成简洁、关键词明确的检索查询，保留专有名词与数字，只输出一行查询文本，不要解释，不超过 120 字。',
          },
          { role: 'user', content: question },
        ],
        { temperature: 0, maxTokens: 120 },
      );
      const rewritten = result.content.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
      return rewritten || question;
    } catch {
      // Query Rewrite 可选增强，失败时回退原始问题，不影响检索可用性。
      return question;
    }
  }

  /**
   * WP-29：对外访客客服专用检索。
   * 仅检索 category = 'public_external' 的文档，不返回受限命中与内部标题，不做 restrictedMatches。
   */
  async retrievePublicExternal(
    tenantId: string,
    question: string,
    userId: string | null = null,
  ): Promise<RetrievedChunk[]> {
    const normalized = question.trim().slice(0, 1_000);
    if (!normalized) return [];
    const settings = await this.getRetrievalSettings(tenantId);
    const searchQuestion = await this.maybeRewriteQuestion(tenantId, userId, normalized, settings);
    const lists: RetrievedChunk[][] = [];
    lists.push(
      await this.repository.fulltextSearch({
        tenantId,
        question: searchQuestion,
        categories: ['public_external'],
        limit: FULLTEXT_LIMIT,
        screenshotScoreFactor: settings.screenshotScoreFactor,
      }),
    );
    const config = await this.model.getConfig(tenantId).catch(() => null);
    const activeDim = config?.activeEmbeddingDim;
    if (config?.embeddingModel && activeDim) {
      try {
        const embedded = await this.model.embed(tenantId, userId, [searchQuestion]);
        if (embedded.dim === activeDim) {
          lists.push(
            await this.vectorSearch(
              tenantId,
              ['public_external'],
              embedded.vectors[0] ?? [],
              activeDim,
              settings.screenshotScoreFactor,
            ),
          );
        }
      } catch {
        // 向量不可用时退化为纯全文检索。
      }
    }
    let hits = rrfMerge(lists);
    if (settings.rerankEnabled) {
      hits = rerankHits(searchQuestion, hits);
    }
    return hits;
  }

  async listDocuments(
    auth: AuthContext,
    query: { page: number; pageSize: number; status?: string; category?: string },
  ) {
    assertPermission(auth.currentUser, 'kb:manage');
    return this.repository.listDocuments({ tenantId: auth.tenant.id, ...query });
  }

  async archiveDocument(auth: AuthContext, id: string): Promise<{ archived: true }> {
    assertPermission(auth.currentUser, 'kb:manage');
    const archived = await this.repository.archiveDocument(auth.tenant.id, id);
    if (!archived) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '知识库文档不存在', 404);
    }
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'kb.document.archive',
      targetType: 'kb_document',
      targetId: id,
      result: 'ok',
      ip: auth.session.ip,
    });
    return { archived: true };
  }

  async listMissed(
    auth: AuthContext,
    query: { resolved?: boolean; page: number; pageSize: number },
  ) {
    assertPermission(auth.currentUser, 'kb:manage');
    return this.repository.listMissed({ tenantId: auth.tenant.id, ...query });
  }

  async resolveMissed(auth: AuthContext, id: string): Promise<{ resolved: true }> {
    assertPermission(auth.currentUser, 'kb:manage');
    const resolved = await this.repository.resolveMissed(auth.tenant.id, id);
    if (!resolved) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '未命中问题不存在', 404);
    }
    return { resolved: true };
  }

  async recordMissed(auth: AuthContext, question: string, channel: string): Promise<void> {
    await this.repository.recordMissed({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      question: question.slice(0, 500),
      channel,
    });
  }

  private async vectorSearch(
    tenantId: string,
    categories: string[] | 'all',
    embedding: number[],
    dim: number,
    screenshotScoreFactor = 1,
  ): Promise<RetrievedChunk[]> {
    try {
      return await this.repository.vectorSearch({
        tenantId,
        categories,
        embedding,
        dim,
        limit: VECTOR_LIMIT,
        screenshotScoreFactor,
      });
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'pgvector 查询不可用，降级为应用层余弦相似度',
      );
      return this.repository.vectorSearchFallback({
        tenantId,
        categories,
        embedding,
        dim,
        limit: VECTOR_LIMIT,
        screenshotScoreFactor,
      });
    }
  }

  private async embedTexts(
    tenantId: string,
    userId: string | null,
    texts: string[],
  ): Promise<number[][] | null> {
    const config = await this.model.getConfig(tenantId).catch(() => null);
    if (!config?.embeddingModel) return null;
    const vectors: number[][] = [];
    try {
      for (let offset = 0; offset < texts.length; offset += EMBED_BATCH) {
        const batch = texts.slice(offset, offset + EMBED_BATCH);
        const result = await this.model.embed(tenantId, userId, batch);
        vectors.push(...result.vectors);
      }
      return vectors;
    } catch (error) {
      this.logger.warn(
        { tenantId, error: error instanceof Error ? error.message : String(error) },
        '知识库向量化失败，已退化为全文检索',
      );
      return null;
    }
  }

  private async ensureIndex(dim: number): Promise<void> {
    try {
      await this.repository.ensureEmbeddingIndex(dim);
    } catch (error) {
      this.logger.warn(
        { dim, error: error instanceof Error ? error.message : String(error) },
        '创建向量表达式索引失败，查询仍可用但可能较慢',
      );
    }
  }

  private async activateIfMissing(tenantId: string, dim: number): Promise<void> {
    const config = await this.model.getConfig(tenantId);
    if (config && !config.activeEmbeddingDim) {
      await this.model.activateEmbeddingDim(tenantId, dim);
    }
  }

  async listMissedRaw(tenantId: string): Promise<KbMissedRow[]> {
    const result = await this.repository.listMissed({
      tenantId,
      resolved: false,
      page: 1,
      pageSize: 100,
    });
    return result.items;
  }
}
