import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';
import { MetaService } from '../meta/meta.service';
import { AgentRepository } from './agent.repository';
import { AgentRunService } from './agent-run.service';
import {
  AgentToolExecutorService,
  type ToolCitation,
  type ToolExecutionContext,
  type ToolImage,
} from './agent-tool-executor.service';
import {
  buildModelUnavailableFallback,
  buildSystemPrompt,
  buildToolsForSession,
  type AgentToolMode,
} from './agent-tools.catalog';
import { ModelService } from './model.service';
import type { ModelChatMessage, ModelUsage } from './model.types';
import { ToolTurnBuffer } from './tool-turn-buffer';

export const MAX_TOOL_LOOP_STEPS = 6;

export interface ToolLoopResult {
  messageId: string;
  answer: string;
  citations: ToolCitation[];
  images?: ToolImage[];
  usage: ModelUsage | null;
  degraded: boolean;
  guardHits: { invalidCitations: number[]; redactedTitles: string[] };
  card?: Record<string, unknown>;
  executedTools: Array<{ name: string; args: Record<string, unknown>; ok: boolean }>;
}

/**
 * WP-40 全量大模型工具调用循环（ADR-009 方案 C）。
 *
 * - 单次对话最多执行 MAX_TOOL_LOOP_STEPS（6）轮 ReAct 工具调用；
 * - 携带最近 10 条历史对话，支持跨轮指代（如「金额写错了，是 96」「改成 3000」）；
 * - 工具轮旁白经 ToolTurnBuffer 暂扣，仅对外释放最终答复；
 * - 模型不可用/超时/熔断时返回友好可点击引导卡片（守住 D8，绝不抛 500 或暴露技术术语）。
 */
@Injectable()
export class AgentToolLoopService {
  private readonly logger = new Logger(AgentToolLoopService.name);

  constructor(
    @Inject(ModelService) private readonly model: ModelService,
    @Inject(AgentRepository) private readonly repository: AgentRepository,
    @Inject(MetaService) private readonly meta: MetaService,
    @Inject(AgentToolExecutorService) private readonly executor: AgentToolExecutorService,
    @Inject(AgentRunService) private readonly runs: AgentRunService,
  ) {}

  async run(input: {
    auth: AuthContext;
    conversationId: string;
    mode: AgentToolMode;
    content: string;
    focus?: Record<string, unknown> | null;
    channel?: string;
    /** 调用方是否已持久化当前 user 消息（避免重复写入）。 */
    userMessageSaved?: boolean;
  }): Promise<ToolLoopResult> {
    const { auth, conversationId, mode, content } = input;
    const isConfigAdmin = Boolean(auth.currentUser.isConfigAdmin);
    if (!input.userMessageSaved) {
      await this.repository.appendMessage({ conversationId, role: 'user', content });
    }

    const tools = buildToolsForSession({ mode, isConfigAdmin });
    let availableObjects: Array<{ code: string; name: string }> | undefined;
    try {
      const listed = await this.meta.listObjects(auth, false);
      availableObjects = (listed.items as Array<{ code: string; name: string }>)
        .slice(0, 20)
        .map((item) => ({ code: item.code, name: item.name }));
    } catch {
      availableObjects = undefined;
    }

    const systemPrompt = buildSystemPrompt({
      mode,
      isConfigAdmin,
      userName: auth.currentUser.name,
      focus: input.focus ?? null,
      availableObjects,
      channel: input.channel,
    });

    // 加载最近 12 条最新消息支持跨轮指代（倒序取最新后恢复正序，避免长会话截断停留在远古消息）
    const repo = this.repository as AgentRepository & {
      listRecentMessages?: (conversationId: string, limit?: number) => Promise<
        Array<{ role: string; content: string | null; cardJson?: unknown }>
      >;
    };
    const history =
      typeof repo.listRecentMessages === 'function'
        ? await repo.listRecentMessages(conversationId, 16)
        : await this.repository.listMessages(conversationId, 100);
    // 排除刚刚持久化进库的当前 user 消息本身
    const trimmedHistory =
      history.length > 0 &&
      history[history.length - 1]?.role === 'user' &&
      String(history[history.length - 1]?.content ?? '').trim() === content.trim()
        ? history.slice(0, -1)
        : history;
    const recentHistory: ModelChatMessage[] = trimmedHistory
      .slice(-10)
      .filter((msg) => (msg.role === 'user' || msg.role === 'assistant') && Boolean(msg.content))
      .map((msg) => {
        let text = String(msg.content ?? '').slice(0, 700);
        if (msg.role === 'assistant' && msg.cardJson && typeof msg.cardJson === 'object') {
          const card = msg.cardJson as Record<string, unknown>;
          const cardType = typeof card.type === 'string' ? card.type : '';
          if (cardType === 'action_draft') {
            const summary = typeof card.summary === 'string' ? card.summary : '';
            const objectCode = typeof card.objectCode === 'string' ? card.objectCode : '';
            const intent = typeof card.intent === 'string' ? card.intent : '';
            text += `\n[上轮待确认草稿: intent=${intent}, objectCode=${objectCode}, summary=${summary.slice(0, 120)}]`;
          } else if (cardType === 'config_changeset') {
            const title = typeof card.title === 'string' ? card.title : '';
            const csId = typeof card.changesetId === 'string' ? card.changesetId : '';
            text += `\n[上轮已生成变更集草稿: id=${csId}, title=${title}]`;
          } else if (cardType === 'record_choices' && Array.isArray(card.items)) {
            const list = (card.items as Array<Record<string, unknown>>)
              .slice(0, 5)
              .map((it, i) => `${i + 1}.${String(it.recordTitle ?? it.title ?? '')}(taskId=${String(it.taskId ?? '')})`)
              .join('；');
            text += `\n[上轮待办选项: ${list}]`;
          }
        }
        return {
          role: msg.role === 'user' ? 'user' : 'assistant',
          content: text,
        };
      });

    const messages: ModelChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...recentHistory,
      { role: 'user', content },
    ];

    const execCtx: ToolExecutionContext = {
      auth,
      conversationId,
      focus: input.focus ?? null,
      citations: [],
      images: [],
      executedTools: [],
    };

    const buffer = new ToolTurnBuffer();
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let lastModel = '';
    let failoverUsed = false;
    const started = Date.now();

    try {
      for (let step = 0; step < MAX_TOOL_LOOP_STEPS; step += 1) {
        const result = await this.model.chat(auth.tenant.id, auth.user.id, mode, messages, {
          tools,
          toolChoice: 'auto',
          temperature: 0.1,
        });
        totalPromptTokens += result.usage.promptTokens;
        totalCompletionTokens += result.usage.completionTokens;
        lastModel = result.usage.model;
        if (result.usage.failoverUsed) failoverUsed = true;

        const hasTools = Boolean(result.toolCalls && result.toolCalls.length > 0);
        if (hasTools) {
          if (result.content) buffer.holdNarration(result.content);
        } else if (result.content) {
          buffer.setFinal(result.content);
        }

        if (!hasTools) {
          break;
        }

        messages.push({
          role: 'assistant',
          content: result.content || null,
          tool_calls: result.toolCalls,
          ...(typeof result.reasoningContent === 'string' && result.reasoningContent.length > 0
            ? { reasoning_content: result.reasoningContent }
            : {}),
        });

        for (const call of result.toolCalls ?? []) {
          const toolOutput = await this.executor.execute(
            execCtx,
            call.function.name,
            call.function.arguments,
          );
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            name: call.function.name,
            content: toolOutput,
          });
        }
      }

      let finalAnswer = buffer.flush().trim();
      if (!finalAnswer) {
        // 达到最大步数但模型未收尾文本，补一次禁止调工具的总结调用
        const summaryCall = await this.model.chat(auth.tenant.id, auth.user.id, mode, messages, {
          tools,
          toolChoice: 'none',
          temperature: 0.1,
        });
        totalPromptTokens += summaryCall.usage.promptTokens;
        totalCompletionTokens += summaryCall.usage.completionTokens;
        lastModel = summaryCall.usage.model;
        finalAnswer = summaryCall.content.trim();
      }
      if (!finalAnswer) {
        finalAnswer = '已为你处理完成，请查看下方卡片并确认下一步操作。';
      }

      // 若本轮既没有生成卡片也没调用任何业务工具，补一张快捷建议卡片避免纯文字死胡同
      if (!execCtx.card && execCtx.executedTools.length === 0) {
        const fallback = buildModelUnavailableFallback({ mode, isConfigAdmin });
        execCtx.card = { ...fallback.card, reason: 'clarify', title: '你也可以直接点击试试' };
      }

      const usage: ModelUsage | null = lastModel
        ? {
            promptTokens: totalPromptTokens,
            completionTokens: totalCompletionTokens,
            latencyMs: Date.now() - started,
            model: lastModel,
            failoverUsed,
          }
        : null;

      const saved = await this.repository.appendMessage({
        conversationId,
        role: 'assistant',
        content: finalAnswer,
        cardJson: execCtx.card ?? null,
        toolCalls: execCtx.executedTools.length > 0 ? execCtx.executedTools : null,
        tokenUsage: usage,
      });

      return {
        messageId: saved.id,
        answer: finalAnswer,
        citations: execCtx.citations,
        ...(execCtx.images.length > 0 ? { images: execCtx.images } : {}),
        usage,
        degraded: false,
        guardHits: { invalidCitations: [], redactedTitles: [] },
        ...(execCtx.card ? { card: execCtx.card } : {}),
        executedTools: execCtx.executedTools,
      };
    } catch (error) {
      if (
        error instanceof AppException &&
        error.code === ERROR_CODES.AI_MODEL_UNAVAILABLE
      ) {
        this.runs.recordStep({ type: 'tool_loop_degraded', mode, reason: 'model_unavailable' });
        const fallback = buildModelUnavailableFallback({ mode, isConfigAdmin });
        const saved = await this.repository.appendMessage({
          conversationId,
          role: 'assistant',
          content: fallback.answer,
          cardJson: fallback.card,
        });
        return {
          messageId: saved.id,
          answer: fallback.answer,
          citations: [],
          usage: null,
          degraded: true,
          guardHits: { invalidCitations: [], redactedTitles: [] },
          card: fallback.card,
          executedTools: execCtx.executedTools,
        };
      }
      this.logger.error(
        { error: error instanceof Error ? error.message : String(error), mode },
        '智能体工具调用循环异常',
      );
      throw error;
    }
  }
}
