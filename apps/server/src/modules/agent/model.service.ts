import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { AesGcmService } from '../../common/security/aes-gcm.service';
import { AgentRunService } from './agent-run.service';
import { ModelRepository } from './model.repository';
import {
  MODEL_HTTP,
  MODEL_PRESETS,
  type BackupModelConfig,
  type ModelChatMessage,
  type ModelChatOptions,
  type ModelChatResult,
  type ModelConfig,
  type ModelHttp,
  type ModelSettings,
  type ModelToolCall,
} from './model.types';

const BREAKER_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_DIMENSION = 4_000;
const DEFAULT_MAX_RETRIES = 1;
const MAX_RETRIES_LIMIT = 3;
const RETRY_BASE_MS = 100;

export interface SaveModelConfigInput {
  baseUrl: string;
  chatModel: string;
  embeddingModel?: string | null;
  embeddingDim?: number | null;
  timeoutMs?: number;
  apiKey?: string | null;
  preset?: string | null;
  maxRetries?: number;
  backupBaseUrl?: string | null;
  backupChatModel?: string | null;
  backupTimeoutMs?: number;
  backupApiKey?: string | null;
}

export interface ModelConfigSaveResult {
  settings: ModelSettings;
  embeddingChanged: boolean;
}

interface CompletionResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: ModelToolCall[];
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: string;
}

interface EmbeddingResponse {
  data?: Array<{ embedding?: number[] }>;
  usage?: { prompt_tokens?: number };
  model?: string;
}

/** 携带 HTTP 状态与可重试语义的模型调用错误。 */
class ModelCallError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ModelCallError';
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asDimension(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_DIMENSION
    ? value
    : undefined;
}

function clampTimeout(value: number | undefined): number {
  return Math.min(Math.max(value ?? DEFAULT_TIMEOUT_MS, 1_000), MAX_TIMEOUT_MS);
}

function clampRetries(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_RETRIES;
  return Math.min(Math.max(Math.round(value), 0), MAX_RETRIES_LIMIT);
}

/**
 * OpenAI 兼容模型网关。
 * - API Key 只以 AES-256-GCM 密文落库，读取时解密且不写日志；
 * - 聊天 / 嵌入分开熔断，任一失败 60 秒内快速失败，由上层走抽取式或全文检索降级；
 * - WP-29：支持主流模型预设、主备 Provider Failover（429/5xx/超时无正文自动指数退避切流）；
 * - 每次调用（含失败）写入 ai_usage_logs，并把每次尝试/退避/切流写入 agent_runs 追踪。
 */
@Injectable()
export class ModelService {
  private readonly logger = new Logger(ModelService.name);
  private readonly breakerUntil = new Map<string, number>();

  constructor(
    @Inject(ModelRepository) private readonly repository: ModelRepository,
    @Inject(AesGcmService) private readonly crypto: AesGcmService,
    @Inject(MODEL_HTTP) private readonly http: ModelHttp,
    @Inject(AgentRunService) private readonly runs: AgentRunService,
  ) {}

  async getSettings(tenantId: string): Promise<ModelSettings> {
    const config = await this.getConfig(tenantId);
    if (!config) {
      return {
        baseUrl: '',
        chatModel: '',
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxRetries: DEFAULT_MAX_RETRIES,
        hasApiKey: false,
        presets: MODEL_PRESETS,
      };
    }
    const { apiKey, backup, ...safe } = config;
    return {
      ...safe,
      hasApiKey: Boolean(apiKey),
      apiKeyMasked: apiKey ? '******' : undefined,
      ...(backup
        ? {
            backup: {
              baseUrl: backup.baseUrl,
              chatModel: backup.chatModel,
              timeoutMs: backup.timeoutMs,
              hasApiKey: Boolean(backup.apiKey),
              apiKeyMasked: backup.apiKey ? '******' : undefined,
            },
          }
        : {}),
      presets: MODEL_PRESETS,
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

    let backup: BackupModelConfig | undefined;
    const rawBackup = asRecord(value.backup);
    const backupBaseUrl = rawBackup ? asString(rawBackup.baseUrl) : undefined;
    const backupChatModel = rawBackup ? asString(rawBackup.chatModel) : undefined;
    if (rawBackup && backupBaseUrl && backupChatModel) {
      let backupApiKey: string | undefined;
      const encryptedBackupKey = asString(rawBackup.encryptedApiKey);
      if (encryptedBackupKey) {
        try {
          backupApiKey = this.crypto.decrypt(encryptedBackupKey);
        } catch (error) {
          // 备用密钥损坏不应阻断主模型；记录后按无备用密钥（可复用主密钥）处理。
          this.logger.error(
            { error: error instanceof Error ? error.message : String(error) },
            '备用模型 API Key 解密失败，已忽略备用密钥',
          );
        }
      }
      try {
        backup = {
          baseUrl: normalizeBaseUrl(backupBaseUrl),
          chatModel: backupChatModel,
          timeoutMs: clampTimeout(
            typeof rawBackup.timeoutMs === 'number' ? rawBackup.timeoutMs : undefined,
          ),
          ...(backupApiKey ? { apiKey: backupApiKey } : {}),
        };
      } catch {
        this.logger.warn('备用模型 baseUrl 不合法，已忽略备用模型配置');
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
      timeoutMs: clampTimeout(typeof value.timeoutMs === 'number' ? value.timeoutMs : undefined),
      ...(apiKey ? { apiKey } : {}),
      ...(asString(value.preset) ? { preset: asString(value.preset) } : {}),
      maxRetries: clampRetries(typeof value.maxRetries === 'number' ? value.maxRetries : undefined),
      ...(backup ? { backup } : {}),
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
    const timeoutMs = clampTimeout(input.timeoutMs ?? existing?.timeoutMs);

    const apiKey =
      input.apiKey === null
        ? undefined
        : input.apiKey !== undefined
          ? input.apiKey.trim() || undefined
          : existing?.apiKey;
    const encryptedApiKey = apiKey ? this.crypto.encrypt(apiKey) : null;

    const existingBackup = existing?.backup;
    let backup: BackupModelConfig | undefined;
    if (input.backupBaseUrl === null || input.backupBaseUrl?.trim() === '') {
      backup = undefined;
    } else if (input.backupBaseUrl !== undefined) {
      const backupBaseUrl = normalizeBaseUrl(input.backupBaseUrl);
      const backupChatModel = input.backupChatModel?.trim() || existingBackup?.chatModel;
      if (!backupChatModel) {
        throw new AppException(
          ERROR_CODES.VALIDATION_FAILED,
          '配置备用模型时必须同时提供 backupChatModel',
          400,
        );
      }
      const backupApiKey =
        input.backupApiKey === null
          ? undefined
          : input.backupApiKey !== undefined
            ? input.backupApiKey.trim() || undefined
            : existingBackup?.apiKey;
      backup = {
        baseUrl: backupBaseUrl,
        chatModel: backupChatModel,
        timeoutMs: clampTimeout(input.backupTimeoutMs ?? existingBackup?.timeoutMs ?? timeoutMs),
        ...(backupApiKey ? { apiKey: backupApiKey } : {}),
      };
    } else if (existingBackup) {
      if (
        input.backupChatModel !== undefined ||
        input.backupApiKey !== undefined ||
        input.backupTimeoutMs !== undefined
      ) {
        const backupApiKey =
          input.backupApiKey === null
            ? undefined
            : input.backupApiKey !== undefined
              ? input.backupApiKey.trim() || undefined
              : existingBackup.apiKey;
        backup = {
          baseUrl: existingBackup.baseUrl,
          chatModel: input.backupChatModel?.trim() || existingBackup.chatModel,
          timeoutMs: clampTimeout(input.backupTimeoutMs ?? existingBackup.timeoutMs),
          ...(backupApiKey ? { apiKey: backupApiKey } : {}),
        };
      } else {
        backup = existingBackup;
      }
    } else if (input.backupChatModel || input.backupApiKey) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '配置备用模型前必须先提供 backupBaseUrl',
        400,
      );
    }
    const encryptedBackupKey = backup?.apiKey ? this.crypto.encrypt(backup.apiKey) : undefined;
    const maxRetries = clampRetries(input.maxRetries ?? existing?.maxRetries);
    const presetId = input.preset?.trim() || existing?.preset || 'custom';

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
      timeoutMs,
      preset: presetId,
      maxRetries,
      ...(backup
        ? {
            backup: {
              baseUrl: backup.baseUrl,
              chatModel: backup.chatModel,
              timeoutMs: backup.timeoutMs,
              ...(encryptedBackupKey ? { encryptedApiKey: encryptedBackupKey } : {}),
            },
          }
        : {}),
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
        timeoutMs,
        preset: presetId,
        maxRetries,
        ...(backup
          ? {
              backup: {
                baseUrl: backup.baseUrl,
                chatModel: backup.chatModel,
                timeoutMs: backup.timeoutMs,
                hasApiKey: Boolean(backup.apiKey),
                ...(backup.apiKey ? { apiKeyMasked: '******' } : {}),
              },
            }
          : {}),
        hasApiKey: Boolean(apiKey),
        apiKeyMasked: apiKey ? '******' : undefined,
        presets: MODEL_PRESETS,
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
        timeoutMs: clampTimeout(override.timeoutMs),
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

  async isConfigured(tenantId: string): Promise<boolean> {
    try {
      return Boolean(await this.getConfig(tenantId));
    } catch {
      return false;
    }
  }

  async chat(
    tenantId: string,
    userId: string | null,
    mode: string,
    messages: ModelChatMessage[],
    options: ModelChatOptions = {},
  ): Promise<ModelChatResult> {
    const config = await this.requireConfig(tenantId);
    const candidates: Array<{ role: 'primary' | 'backup'; config: ModelConfig }> = [
      { role: 'primary', config },
    ];
    if (config.backup) {
      candidates.push({
        role: 'backup',
        config: {
          baseUrl: config.backup.baseUrl,
          chatModel: config.backup.chatModel,
          timeoutMs: config.backup.timeoutMs,
          ...(config.backup.apiKey ?? config.apiKey
            ? { apiKey: config.backup.apiKey ?? config.apiKey }
            : {}),
        },
      });
    }
    const maxRetries = clampRetries(config.maxRetries);
    const started = Date.now();
    let lastError: ModelCallError | null = null;

    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      if (!candidate) continue;
      const next = candidates[index + 1];
      const breakerKey = this.chatBreakerKey(tenantId, candidate.config.chatModel);
      const breakerUntil = this.breakerUntil.get(breakerKey) ?? 0;
      if (breakerUntil > Date.now()) {
        lastError = new ModelCallError(`模型 ${candidate.config.chatModel} 触发熔断`, undefined, true);
        this.runs.recordStep({
          type: 'breaker_open',
          provider: candidate.role,
          model: candidate.config.chatModel,
          retryAfterMs: breakerUntil - Date.now(),
        });
        if (next) {
          this.runs.recordStep({
            type: 'failover',
            from: candidate.config.chatModel,
            to: next.config.chatModel,
            fromProvider: candidate.role,
            reason: 'breaker_open',
          });
          continue;
        }
        break;
      }

      let switchToBackup = false;
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        const attemptStarted = Date.now();
        try {
          const response = await this.complete(candidate.config, messages, options);
          const choice = response.choices?.[0];
          const message = choice?.message;
          const content = typeof message?.content === 'string' ? message.content.trim() : '';
          const toolCalls = Array.isArray(message?.tool_calls)
            ? message.tool_calls.filter(
                (item): item is ModelToolCall =>
                  Boolean(item) &&
                  typeof item.id === 'string' &&
                  typeof item.function?.name === 'string' &&
                  typeof item.function?.arguments === 'string',
              )
            : [];
          if (!content && toolCalls.length === 0) {
            throw new ModelCallError('模型返回空内容', undefined, true);
          }
          const usage = {
            promptTokens: response.usage?.prompt_tokens ?? 0,
            completionTokens: response.usage?.completion_tokens ?? 0,
            latencyMs: Date.now() - started,
            model: response.model || candidate.config.chatModel,
            failoverUsed: candidate.role === 'backup',
          };
          this.breakerUntil.delete(breakerKey);
          this.runs.recordStep({
            type: 'model_attempt',
            provider: candidate.role,
            model: candidate.config.chatModel,
            attempt: attempt + 1,
            ok: true,
            status: 200,
            toolCallCount: toolCalls.length,
            latencyMs: Date.now() - attemptStarted,
          });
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
          this.runs.recordModelSuccess({
            model: usage.model,
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
            failoverUsed: usage.failoverUsed,
          });
          return {
            content,
            usage,
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
            ...(typeof message?.reasoning_content === 'string'
              ? { reasoningContent: message.reasoning_content }
              : {}),
            ...(choice?.finish_reason ? { finishReason: choice.finish_reason } : {}),
          };
        } catch (error) {
          const failure =
            error instanceof ModelCallError
              ? error
              : new ModelCallError(
                  error instanceof Error ? error.message : String(error),
                  undefined,
                  true,
                );
          lastError = failure;
          await this.recordUsage({
            tenantId,
            userId,
            mode,
            model: candidate.config.chatModel,
            promptTokens: 0,
            completionTokens: 0,
            latencyMs: Date.now() - attemptStarted,
            success: false,
          });
          this.runs.recordStep({
            type: 'model_attempt',
            provider: candidate.role,
            model: candidate.config.chatModel,
            attempt: attempt + 1,
            ok: false,
            status: failure.status ?? null,
            retryable: failure.retryable,
            latencyMs: Date.now() - attemptStarted,
            error: failure.message.slice(0, 200),
          });
          if (failure.retryable && attempt < maxRetries) {
            const delayMs = RETRY_BASE_MS * 2 ** attempt;
            this.runs.recordStep({
              type: 'retry_backoff',
              provider: candidate.role,
              model: candidate.config.chatModel,
              nextAttempt: attempt + 2,
              delayMs,
            });
            await sleep(delayMs);
            continue;
          }
          this.breakerUntil.set(breakerKey, Date.now() + BREAKER_MS);
          if (failure.retryable && next) {
            switchToBackup = true;
            this.runs.recordStep({
              type: 'failover',
              from: candidate.config.chatModel,
              to: next.config.chatModel,
              fromProvider: candidate.role,
              reason: failure.status ? `HTTP ${failure.status}` : failure.message.slice(0, 120),
            });
            break;
          }
          throw new AppException(
            ERROR_CODES.AI_MODEL_UNAVAILABLE,
            '模型服务暂不可用，已切换为原文摘要',
            503,
          );
        }
      }
      if (!switchToBackup && !next) break;
    }

    this.logger.warn(
      { model: config.chatModel, reason: lastError?.message },
      '模型服务暂不可用，已尝试所有候选模型',
    );
    throw new AppException(
      ERROR_CODES.AI_MODEL_UNAVAILABLE,
      '模型服务暂不可用，已切换为原文摘要',
      503,
    );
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
    options: ModelChatOptions,
  ): Promise<CompletionResponse> {
    const body = JSON.stringify({
      model: config.chatModel,
      messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 1_200,
      stream: false,
      ...(options.tools && options.tools.length > 0
        ? { tools: options.tools, tool_choice: options.toolChoice ?? 'auto' }
        : {}),
    });
    const response = await this.http.request({
      url: `${config.baseUrl}/chat/completions`,
      headers: this.headers(config),
      body,
      timeoutMs: config.timeoutMs,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new ModelCallError(
        `模型返回 HTTP ${response.status}`,
        response.status,
        isRetryableStatus(response.status),
      );
    }
    let parsed: CompletionResponse;
    try {
      parsed = JSON.parse(response.text) as CompletionResponse;
    } catch {
      throw new ModelCallError('模型返回非 JSON', undefined, true);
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

  private chatBreakerKey(tenantId: string, model: string): string {
    return `${tenantId}:chat:${model}`;
  }

  private breakerKey(tenantId: string, scope: 'embedding'): string {
    return `${tenantId}:${scope}`;
  }

  private assertBreaker(tenantId: string, scope: 'embedding', model: string): void {
    const until = this.breakerUntil.get(this.breakerKey(tenantId, scope)) ?? 0;
    if (until > Date.now()) {
      throw new AppException(
        ERROR_CODES.AI_MODEL_UNAVAILABLE,
        `模型 ${model} 触发熔断，${Math.ceil((until - Date.now()) / 1000)} 秒后重试`,
        503,
      );
    }
  }

  private openBreaker(tenantId: string, scope: 'embedding'): void {
    this.breakerUntil.set(this.breakerKey(tenantId, scope), Date.now() + BREAKER_MS);
  }

  private clearBreaker(tenantId: string): void {
    this.breakerUntil.delete(this.breakerKey(tenantId, 'embedding'));
    const prefix = `${tenantId}:chat:`;
    for (const key of [...this.breakerUntil.keys()]) {
      if (key.startsWith(prefix)) this.breakerUntil.delete(key);
    }
  }

  private clearBreakerKey(tenantId: string, scope: 'embedding'): void {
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