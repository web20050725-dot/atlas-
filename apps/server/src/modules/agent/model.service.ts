import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { AesGcmService } from '../../common/security/aes-gcm.service';
import { ModelRepository } from './model.repository';
import {
  MODEL_HTTP,
  type ModelChatMessage,
  type ModelChatResult,
  type ModelHttp,
} from './model.types';
import type { ModelConfig, ModelSettings } from './model.types';

const BREAKER_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_DIMENSION = 4_000;

export interface SaveModelConfigInput {
  baseUrl: string;
  chatModel: string;
  embeddingModel?: string | null;
  embeddingDim?: number | null;
  timeoutMs?: number;
  apiKey?: string | null;
}

export interface ModelConfigSaveResult {
  settings: ModelSettings;
  embeddingChanged: boolean;
}

interface CompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: string;
}

interface EmbeddingResponse {
  data?: Array<{ embedding?: number[] }>;
  usage?: { prompt_tokens?: number };
  model?: string;
}

function normalizeBaseUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '模型网关 baseUrl 不合法', 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '模型网关仅支持 HTTP(S)', 400);
  }
  if (url.username || url.password) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, 'baseUrl 不得包含账号密码', 400);
  }
  return trimmed;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function asDimension(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_DIMENSION
    ? value
    : undefined;
}

/**
 * OpenAI 兼容模型网关。
 * - API Key 只以 AES-256-GCM 密文落库，读取时解密且不写日志；
 * - 聊天 / 嵌入分开熔断，任一失败 60 秒内快速失败，由上层走抽取式或全文检索降级；
 * - 每次调用（含失败）写入 ai_usage_logs，供成本核算与 OPS 验收。
 */
@Injectable()
export class ModelService {
  private readonly logger = new Logger(ModelService.name);
  private readonly breakerUntil = new Map<string, number>();

  constructor(
    @Inject(ModelRepository) private readonly repository: ModelRepository,
    @Inject(AesGcmService) private readonly crypto: AesGcmService,
    @Inject(MODEL_HTTP) private readonly http: ModelHttp,
  ) {}

  async getSettings(tenantId: string): Promise<ModelSettings> {
    const config = await this.getConfig(tenantId);
    if (!config) {
      return {
        baseUrl: '',
        chatModel: '',
        timeoutMs: DEFAULT_TIMEOUT_MS,
        hasApiKey: false,
      };
    }
    const { apiKey, ...safe } = config;
    return {
      ...safe,
      hasApiKey: Boolean(apiKey),
      apiKeyMasked: apiKey ? '******' : undefined,
    };
  }

  async getConfig(tenantId: string): Promise<ModelConfig | null> {
    const stored = await this.repository.getGateway(tenantId);
    if (!stored) return null;
    const value = stored.value;
    const baseUrl = asString(value.baseUrl);
    const chatModel = asString(value.chatModel);
    if (!baseUrl || !chatModel) return null;

    let apiKey: string | undefined;
    if (stored.encryptedApiKey) {
      try {
        apiKey = this.crypto.decrypt(stored.encryptedApiKey);
      } catch (error) {
        this.logger.error(
          { error: error instanceof Error ? error.message : String(error) },
          '模型 API Key 解密失败',
        );
        throw new AppException(
          ERROR_CODES.AI_MODEL_UNAVAILABLE,
          '模型网关密钥不可用，请管理员重新保存配置',
          503,
        );
      }
    }

    return {
      baseUrl: normalizeBaseUrl(baseUrl),
      chatModel,
      ...(asString(value.embeddingModel) ? { embeddingModel: asString(value.embeddingModel) } : {}),
      ...(asDimension(value.embeddingDim) ? { embeddingDim: asDimension(value.embeddingDim) } : {}),
      ...(asDimension(value.activeEmbeddingDim)
        ? { activeEmbeddingDim: asDimension(value.activeEmbeddingDim) }
        : {}),
      timeoutMs: Math.min(
        Math.max(typeof value.timeoutMs === 'number' ? value.timeoutMs : DEFAULT_TIMEOUT_MS, 1_000),
        MAX_TIMEOUT_MS,
      ),
      ...(apiKey ? { apiKey } : {}),
    };
  }

  async saveConfig(
    tenantId: string,
    userId: string,
    input: SaveModelConfigInput,
  ): Promise<ModelConfigSaveResult> {
    const existing = await this.getConfig(tenantId);
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const embeddingModel = input.embeddingModel?.trim() || undefined;
    const embeddingDim =
      input.embeddingDim === null || input.embeddingDim === undefined
        ? undefined
        : input.embeddingDim;
    if (
      embeddingDim !== undefined &&
      (!Number.isInteger(embeddingDim) || embeddingDim < 1 || embeddingDim > MAX_DIMENSION)
    ) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '嵌入维度必须为 1–4000 的整数', 400);
    }
    if (embeddingDim && !embeddingModel) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '设置嵌入维度前必须配置嵌入模型', 400);
    }

    const apiKey =
      input.apiKey === null
        ? undefined
        : input.apiKey !== undefined
          ? input.apiKey.trim() || undefined
          : existing?.apiKey;
    const encryptedApiKey = apiKey ? this.crypto.encrypt(apiKey) : null;

    const embeddingChanged =
      Boolean(existing) &&
      (existing?.embeddingModel !== embeddingModel || existing?.embeddingDim !== embeddingDim);
    const activeEmbeddingDim =
      existing?.activeEmbeddingDim ??
      (embeddingChanged && existing?.embeddingDim ? existing.embeddingDim : embeddingDim);

    const value = {
      baseUrl,
      chatModel: input.chatModel.trim(),
      ...(embeddingModel ? { embeddingModel } : {}),
      ...(embeddingDim ? { embeddingDim } : {}),
      ...(activeEmbeddingDim ? { activeEmbeddingDim } : {}),
      timeoutMs: Math.min(Math.max(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000), MAX_TIMEOUT_MS),
    };
    await this.repository.upsertGateway({ tenantId, value, encryptedApiKey, updatedBy: userId });
    this.clearBreaker(tenantId);

    return {
      settings: {
        baseUrl,
        chatModel: input.chatModel.trim(),
        ...(embeddingModel ? { embeddingModel } : {}),
        ...(embeddingDim ? { embeddingDim } : {}),
        ...(activeEmbeddingDim ? { activeEmbeddingDim } : {}),
        timeoutMs: value.timeoutMs,
        hasApiKey: Boolean(apiKey),
        apiKeyMasked: apiKey ? '******' : undefined,
      },
      embeddingChanged,
    };
  }

  async activateEmbeddingDim(tenantId: string, dim: number): Promise<void> {
    if (!Number.isInteger(dim) || dim < 1 || dim > MAX_DIMENSION) return;
    const stored = await this.repository.getGateway(tenantId);
    if (!stored) return;
    await this.repository.upsertGateway({
      tenantId,
      value: { ...stored.value, activeEmbeddingDim: dim },
      encryptedApiKey: stored.encryptedApiKey,
      updatedBy: null,
    });
  }

  async testConnection(
    tenantId: string,
    userId: string,
    override?: SaveModelConfigInput,
  ): Promise<{ ok: boolean; latencyMs: number; model?: string; message: string }> {
    let config: ModelConfig | null;
    if (override) {
      const saved = await this.getConfig(tenantId);
      const embeddingModel = override.embeddingModel?.trim() || saved?.embeddingModel;
      const embeddingDim = override.embeddingDim ?? saved?.embeddingDim;
      config = {
        baseUrl: normalizeBaseUrl(override.baseUrl),
        chatModel: override.chatModel.trim(),
        timeoutMs: Math.min(
          Math.max(override.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000),
          MAX_TIMEOUT_MS,
        ),
        ...(embeddingModel ? { embeddingModel } : {}),
        ...(embeddingDim ? { embeddingDim } : {}),
        ...(override.apiKey
          ? { apiKey: override.apiKey }
          : saved?.apiKey
            ? { apiKey: saved.apiKey }
            : {}),
      };
    } else {
      config = await this.getConfig(tenantId);
    }
    if (!config) {
      return { ok: false, latencyMs: 0, message: '尚未配置模型网关' };
    }

    const started = Date.now();
    try {
      const response = await this.complete(config, [{ role: 'user', content: 'ping' }], {
        maxTokens: 1,
        temperature: 0,
      });
      if (config.embeddingModel) {
        await this.embed(tenantId, userId, ['ping']);
      }
      const latencyMs = Date.now() - started;
      await this.recordUsage({
        tenantId,
        userId,
        mode: 'model_test',
        model: response.model || config.chatModel,
        promptTokens: response.usage?.prompt_tokens ?? 0,
        completionTokens: response.usage?.completion_tokens ?? 0,
        latencyMs,
        success: true,
      });
      return {
        ok: true,
        latencyMs,
        model: config.chatModel,
        message: config.embeddingModel ? '模型与嵌入连通正常' : '模型连通正常',
      };
    } catch (error) {
      const latencyMs = Date.now() - started;
      await this.recordUsage({
        tenantId,
        userId,
        mode: 'model_test',
        model: config.chatModel,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs,
        success: false,
      });
      return {
        ok: false,
        latencyMs,
        model: config.chatModel,
        message: error instanceof Error ? error.message.slice(0, 200) : '模型连通测试失败',
      };
    }
  }

  async usage(
    tenantId: string,
    filters: { from?: Date; to?: Date; mode?: string },
  ): Promise<Awaited<ReturnType<ModelRepository['usageSummary']>>> {
    return this.repository.usageSummary({ tenantId, ...filters });
  }

  async chat(
    tenantId: string,
    userId: string | null,
    mode: string,
    messages: ModelChatMessage[],
    options: { temperature?: number; maxTokens?: number } = {},
  ): Promise<ModelChatResult> {
    const config = await this.requireConfig(tenantId);
    this.assertBreaker(tenantId, 'chat', config.chatModel);
    const started = Date.now();
    try {
      const response = await this.complete(config, messages, options);
      const content = response.choices?.[0]?.message?.content?.trim();
      if (!content) {
        throw new Error('模型返回空内容');
      }
      const usage = {
        promptTokens: response.usage?.prompt_tokens ?? 0,
        completionTokens: response.usage?.completion_tokens ?? 0,
        latencyMs: Date.now() - started,
        model: response.model || config.chatModel,
      };
      this.clearBreakerKey(tenantId, 'chat');
      await this.recordUsage({
        tenantId,
        userId,
        mode,
        model: usage.model,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        latencyMs: usage.latencyMs,
        success: true,
      });
      return { content, usage };
    } catch {
      this.openBreaker(tenantId, 'chat');
      await this.recordUsage({
        tenantId,
        userId,
        mode,
        model: config.chatModel,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: Date.now() - started,
        success: false,
      });
      throw new AppException(
        ERROR_CODES.AI_MODEL_UNAVAILABLE,
        '模型服务暂不可用，已切换为原文摘要',
        503,
      );
    }
  }

  async embed(
    tenantId: string,
    userId: string | null,
    texts: string[],
  ): Promise<{ vectors: number[][]; model: string; dim: number }> {
    const config = await this.requireConfig(tenantId);
    if (!config.embeddingModel) {
      throw new AppException(ERROR_CODES.AI_MODEL_UNAVAILABLE, '未配置嵌入模型', 503);
    }
    this.assertBreaker(tenantId, 'embedding', config.embeddingModel);
    const started = Date.now();
    try {
      const response = await this.embeddings(config, texts);
      const vectors = (response.data ?? []).map((item) => item.embedding ?? []);
      if (vectors.length !== texts.length || vectors.some((vector) => vector.length === 0)) {
        throw new Error('嵌入返回数量或向量为空');
      }
      const dim = vectors[0]?.length ?? 0;
      if (
        dim < 1 ||
        dim > MAX_DIMENSION ||
        vectors.some(
          (vector) =>
            vector.length !== dim ||
            vector.some((value) => typeof value !== 'number' || !Number.isFinite(value)),
        )
      ) {
        throw new Error('嵌入维度不一致、包含非数值或超出 1–4000');
      }
      if (config.embeddingDim && dim !== config.embeddingDim) {
        throw new Error(`嵌入维度 ${dim} 与配置 ${config.embeddingDim} 不一致`);
      }
      this.clearBreakerKey(tenantId, 'embedding');
      await this.recordUsage({
        tenantId,
        userId,
        mode: 'embedding',
        model: response.model || config.embeddingModel,
        promptTokens: response.usage?.prompt_tokens ?? 0,
        completionTokens: 0,
        latencyMs: Date.now() - started,
        success: true,
      });
      return { vectors, model: response.model || config.embeddingModel, dim };
    } catch (error) {
      this.openBreaker(tenantId, 'embedding');
      await this.recordUsage({
        tenantId,
        userId,
        mode: 'embedding',
        model: config.embeddingModel,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: Date.now() - started,
        success: false,
      });
      throw new AppException(
        ERROR_CODES.AI_MODEL_UNAVAILABLE,
        error instanceof Error ? error.message.slice(0, 200) : '嵌入模型不可用',
        503,
      );
    }
  }

  private async requireConfig(tenantId: string): Promise<ModelConfig> {
    const config = await this.getConfig(tenantId);
    if (!config) {
      throw new AppException(ERROR_CODES.AI_MODEL_UNAVAILABLE, '尚未配置模型网关', 503);
    }
    return config;
  }

  private async complete(
    config: ModelConfig,
    messages: ModelChatMessage[],
    options: { temperature?: number; maxTokens?: number },
  ): Promise<CompletionResponse> {
    const body = JSON.stringify({
      model: config.chatModel,
      messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 1_200,
      stream: false,
    });
    const response = await this.http.request({
      url: `${config.baseUrl}/chat/completions`,
      headers: this.headers(config),
      body,
      timeoutMs: config.timeoutMs,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`模型返回 HTTP ${response.status}`);
    }
    let parsed: CompletionResponse;
    try {
      parsed = JSON.parse(response.text) as CompletionResponse;
    } catch {
      throw new Error('模型返回非 JSON');
    }
    return parsed;
  }

  private async embeddings(config: ModelConfig, texts: string[]): Promise<EmbeddingResponse> {
    const body = JSON.stringify({
      model: config.embeddingModel,
      input: texts,
      encoding_format: 'float',
    });
    const response = await this.http.request({
      url: `${config.baseUrl}/embeddings`,
      headers: this.headers(config),
      body,
      timeoutMs: config.timeoutMs,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`嵌入模型返回 HTTP ${response.status}`);
    }
    try {
      return JSON.parse(response.text) as EmbeddingResponse;
    } catch {
      throw new Error('嵌入模型返回非 JSON');
    }
  }

  private headers(config: ModelConfig): Record<string, string> {
    return {
      'content-type': 'application/json',
      ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
    };
  }

  private breakerKey(tenantId: string, scope: 'chat' | 'embedding'): string {
    return `${tenantId}:${scope}`;
  }

  private assertBreaker(tenantId: string, scope: 'chat' | 'embedding', model: string): void {
    const until = this.breakerUntil.get(this.breakerKey(tenantId, scope)) ?? 0;
    if (until > Date.now()) {
      throw new AppException(
        ERROR_CODES.AI_MODEL_UNAVAILABLE,
        `模型 ${model} 触发熔断，${Math.ceil((until - Date.now()) / 1000)} 秒后重试`,
        503,
      );
    }
  }

  private openBreaker(tenantId: string, scope: 'chat' | 'embedding'): void {
    this.breakerUntil.set(this.breakerKey(tenantId, scope), Date.now() + BREAKER_MS);
  }

  private clearBreaker(tenantId: string): void {
    this.breakerUntil.delete(this.breakerKey(tenantId, 'chat'));
    this.breakerUntil.delete(this.breakerKey(tenantId, 'embedding'));
  }

  private clearBreakerKey(tenantId: string, scope: 'chat' | 'embedding'): void {
    this.breakerUntil.delete(this.breakerKey(tenantId, scope));
  }

  private async recordUsage(input: {
    tenantId: string;
    userId: string | null;
    mode: string;
    model: string;
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    success: boolean;
  }): Promise<void> {
    try {
      await this.repository.recordUsage(input);
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'AI 用量日志写入失败',
      );
    }
  }
}

export { MAX_DIMENSION };
