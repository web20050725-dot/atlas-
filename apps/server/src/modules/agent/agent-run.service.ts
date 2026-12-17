import { AsyncLocalStorage } from 'node:async_hooks';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';
import { AgentRuntimeRepository, type AgentRunRow } from './agent-runtime.repository';

export interface AgentRunStep {
  type: string;
  at?: string;
  [key: string]: unknown;
}

export interface AgentRunContext {
  runId: string | null;
  tenantId: string;
  userId: string | null;
  conversationId: string | null;
  mode: string;
  channel: string;
  startedAt: number;
  steps: AgentRunStep[];
  model?: string;
  failoverUsed: boolean;
  toolCallCount: number;
  promptTokens: number;
  completionTokens: number;
}

export interface AgentRunTraceInput {
  tenantId: string;
  userId: string | null;
  conversationId?: string | null;
  mode: string;
  channel: string;
  input: string;
  traceId?: string | null;
}

const MAX_STORED_STEPS = 120;

/**
 * Agent 全链路运行追踪（WP-29）。
 * 通过 AsyncLocalStorage 在同一请求内收集模型尝试、Failover、工具调用与守卫步骤，
 * 对调用方完全透明；追踪写入失败绝不阻断主流程。
 */
@Injectable()
export class AgentRunService {
  private readonly logger = new Logger(AgentRunService.name);
  private readonly als = new AsyncLocalStorage<AgentRunContext>();

  constructor(@Inject(AgentRuntimeRepository) private readonly repository: AgentRuntimeRepository) {}

  async trace<T>(
    input: AgentRunTraceInput,
    fn: (context: AgentRunContext) => Promise<T>,
  ): Promise<T> {
    const startedAt = Date.now();
    let runId: string | null = null;
    try {
      const row = await this.repository.createRun({
        tenantId: input.tenantId,
        userId: input.userId,
        conversationId: input.conversationId ?? null,
        mode: input.mode,
        channel: input.channel,
        inputSummary: input.input.slice(0, 200),
        traceId: input.traceId ?? null,
      });
      runId = row.id;
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'Agent 运行记录创建失败，继续执行主流程',
      );
    }
    const context: AgentRunContext = {
      runId,
      tenantId: input.tenantId,
      userId: input.userId,
      conversationId: input.conversationId ?? null,
      mode: input.mode,
      channel: input.channel,
      startedAt,
      steps: [],
      failoverUsed: false,
      toolCallCount: 0,
      promptTokens: 0,
      completionTokens: 0,
    };
    return this.als.run(context, async () => {
      try {
        const result = await fn(context);
        const degraded =
          Boolean(result && typeof result === 'object' && (result as { degraded?: unknown }).degraded);
        const usage = (result as { usage?: unknown } | null)?.usage as
          | { promptTokens?: number; completionTokens?: number; model?: string; failoverUsed?: boolean }
          | null
          | undefined;
        if (usage) {
          if (!context.model && usage.model) context.model = usage.model;
          if (!context.promptTokens && usage.promptTokens) context.promptTokens = usage.promptTokens;
          if (!context.completionTokens && usage.completionTokens) {
            context.completionTokens = usage.completionTokens;
          }
          if (usage.failoverUsed) context.failoverUsed = true;
        }
        const messageId =
          result && typeof result === 'object'
            ? ((result as { messageId?: unknown }).messageId as string | undefined) ?? null
            : null;
        await this.finish(context, {
          status: degraded ? 'degraded' : 'succeeded',
          messageId,
        });
        return result;
      } catch (error) {
        await this.finish(context, {
          status: 'failed',
          errorCode: error instanceof AppException ? error.code : ERROR_CODES.INTERNAL_ERROR,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    });
  }

  recordStep(step: AgentRunStep): void {
    const context = this.als.getStore();
    if (!context) return;
    if (context.steps.length >= MAX_STORED_STEPS) return;
    context.steps.push({ ...step, at: new Date().toISOString() });
  }

  /** 模型最终成功时由 ModelService 回填 Token、模型与是否切流。 */
  recordModelSuccess(input: {
    model: string;
    promptTokens: number;
    completionTokens: number;
    failoverUsed: boolean;
  }): void {
    const context = this.als.getStore();
    if (!context) return;
    context.model = input.model;
    context.promptTokens += Math.max(0, input.promptTokens);
    context.completionTokens += Math.max(0, input.completionTokens);
    if (input.failoverUsed) context.failoverUsed = true;
  }

  recordToolCall(): void {
    const context = this.als.getStore();
    if (!context) return;
    context.toolCallCount += 1;
  }

  get activeContext(): AgentRunContext | undefined {
    return this.als.getStore();
  }

  async listRuns(
    auth: AuthContext,
    query: { page: number; pageSize: number; mode?: string; status?: string; from?: string; to?: string },
  ) {
    this.assertReadable(auth);
    return this.repository.listRuns({
      tenantId: auth.tenant.id,
      page: query.page,
      pageSize: query.pageSize,
      ...(query.mode ? { mode: query.mode } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
    });
  }

  async getRun(auth: AuthContext, id: string): Promise<AgentRunRow> {
    this.assertReadable(auth);
    const row = await this.repository.findRun(auth.tenant.id, id);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '运行记录不存在', 404);
    return row;
  }

  private assertReadable(auth: AuthContext): void {
    if (!auth.currentUser.isConfigAdmin && !auth.currentUser.permissions.includes('*')) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅配置管理员可查看 Agent 运行观测数据', 403);
    }
  }

  private async finish(
    context: AgentRunContext,
    result: {
      status: 'succeeded' | 'degraded' | 'failed';
      messageId?: string | null;
      errorCode?: string;
      errorMessage?: string;
    },
  ): Promise<void> {
    if (!context.runId) return;
    try {
      await this.repository.finishRun(context.runId, {
        status: result.status,
        messageId: result.messageId ?? null,
        steps: context.steps,
        model: context.model ?? null,
        failoverUsed: context.failoverUsed,
        toolCallCount: context.toolCallCount,
        promptTokens: context.promptTokens,
        completionTokens: context.completionTokens,
        latencyMs: Date.now() - context.startedAt,
        errorCode: result.errorCode ?? null,
        errorMessage: result.errorMessage ?? null,
      });
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'Agent 运行记录收尾失败',
      );
    }
  }
}