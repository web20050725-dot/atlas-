import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { FormSchema } from '@atlas/form-core';
import { PermissionCacheService } from '../../common/security/permission-cache.service';
import { McpClientService } from '../mcp/mcp-client.service';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { FlowService } from '../flow/flow.service';
import { IamService } from '../iam/iam.service';
import { MetaService } from '../meta/meta.service';
import { RecordService } from '../record/record.service';
import { ReportService } from '../report/report.service';
import { AgentActionRepository, type AgentActionDraftRow } from './agent.action.repository';
import {
  attachFilesToRecordData,
  buildDraftEditableFields,
  buildDraftSummary,
  computeDraftMissingFields,
  parseInlineDraftCorrection,
  type DraftAttachment,
} from './agent-draft.utils';
import { AgentRunService } from './agent-run.service';
import { AgentToolLoopService } from './agent-tool-loop.service';
import { buildModelUnavailableFallback } from './agent-tools.catalog';
import { ModelService } from './model.service';
import { extractToolKeywords } from './tool-turn-buffer';
import {
  buildAction,
  extractDate,
  extractLine,
  extractWorkOrderKeyword,
  type WorkOrderHit,
} from './agent.action.extract';
import { aliasForObject, routeAction, type ActionRoute } from './agent.action.router';
import { isConfigEditRequest } from './agent.channel.router';
import { AgentRepository } from './agent.repository';

export interface ActionCard {
  type:
    | 'action_draft'
    | 'record_choices'
    | 'task_result'
    | 'chart'
    | 'external_tools'
    | 'external_tool_draft'
    | 'external_tool_result'
    | 'permission_denied'
    | 'suggestion_card';
  [key: string]: unknown;
}

export interface ActionChatResult {
  messageId: string;
  answer: string;
  citations: Array<{ index: number; docId: string; title: string; sectionTitle: string }>;
  images?: Array<{ url: string; docId: string; title: string; sectionTitle: string; alt?: string }>;
  usage: {
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    model: string;
    failoverUsed?: boolean;
  } | null;
  degraded: boolean;
  guardHits: { invalidCitations: number[]; redactedTitles: string[] };
  card?: ActionCard;
}

interface ObjectSummary {
  code: string;
  name: string;
  groupName?: string | null;
  status?: string;
}

interface PendingTaskItem {
  task: { id: string; nodeName: string };
  instance: { objectCode: string };
  recordTitle: string | null;
  recordSerialNo: string | null;
}

/** 兼容 FlowService.listTasks 扁平视图与单元测试嵌套结构。 */
function normalizeActionPendingTask(raw: unknown): PendingTaskItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (row.task && typeof row.task === 'object') {
    const task = row.task as Record<string, unknown>;
    const instance = (row.instance && typeof row.instance === 'object'
      ? row.instance
      : {}) as Record<string, unknown>;
    if (typeof task.id !== 'string' || !task.id) return null;
    return {
      task: {
        id: task.id,
        nodeName: typeof task.nodeName === 'string' ? task.nodeName : '当前审批节点',
      },
      instance: {
        objectCode: typeof instance.objectCode === 'string' ? instance.objectCode : '',
      },
      recordTitle: typeof row.recordTitle === 'string' ? row.recordTitle : null,
      recordSerialNo: typeof row.recordSerialNo === 'string' ? row.recordSerialNo : null,
    };
  }
  if (typeof row.id === 'string' && row.id) {
    return {
      task: {
        id: row.id,
        nodeName:
          typeof row.currentNode === 'string'
            ? row.currentNode
            : typeof row.nodeName === 'string'
              ? row.nodeName
              : '当前审批节点',
      },
      instance: {
        objectCode: typeof row.objectCode === 'string' ? row.objectCode : '',
      },
      recordTitle:
        typeof row.title === 'string'
          ? row.title
          : typeof row.recordTitle === 'string'
            ? row.recordTitle
            : null,
      recordSerialNo: (() => {
        const rawSerial =
          typeof row.code === 'string'
            ? row.code
            : typeof row.recordSerialNo === 'string'
              ? row.recordSerialNo
              : null;
        // 过滤无数字的内部流程编码（如 office_expense_flow），避免审批回执向用户泄露研发标识
        if (!rawSerial || (/^[a-z][a-z0-9_]*$/.test(rawSerial) && !/\d/.test(rawSerial))) {
          return null;
        }
        return rawSerial;
      })(),
    };
  }
  return null;
}

interface RecordDraftPayload {
  kind?: 'create_record';
  objectCode: string;
  objectName: string;
  data: Record<string, unknown>;
  subtables: Record<string, Array<Record<string, unknown>>>;
  attachments?: DraftAttachment[];
}

interface FlowDecisionDraftPayload {
  kind: 'flow_decision';
  decision: 'approve' | 'reject';
  taskId: string;
  objectCode: string;
  recordTitle: string | null;
  recordSerialNo: string | null;
  nodeName: string;
  comment?: string;
}

type DraftPayload = RecordDraftPayload | FlowDecisionDraftPayload;

const DRAFT_TTL_MS = 15 * 60 * 1000;

/** 把字段校验异常 details 提取为大白话中文提示，避免只报“记录字段校验失败”。 */
function formatValidationDetails(details: unknown): string {
  if (!details) return '';
  if (Array.isArray(details)) {
    const msgs = details
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          const msg = typeof obj.message === 'string' ? obj.message : '';
          const field = typeof obj.field === 'string' ? obj.field : '';
          return msg || field;
        }
        return '';
      })
      .filter(Boolean);
    return msgs.slice(0, 4).join('；');
  }
  if (typeof details === 'object') {
    const obj = details as Record<string, unknown>;
    if (Array.isArray(obj.errors)) return formatValidationDetails(obj.errors);
    if (typeof obj.message === 'string') return obj.message;
  }
  return '';
}

function localDateInTimeZone(timeZone: string, offsetDays = 0): string {
  let today: string;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '01';
    today = `${pick('year')}-${pick('month')}-${pick('day')}`;
  } catch {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '01';
    today = `${pick('year')}-${pick('month')}-${pick('day')}`;
  }
  const base = Date.parse(`${today}T00:00:00Z`);
  return new Date(base + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function chartDateRange(
  content: string,
  timeZone: string,
): { label: string; from: string; to: string } {
  const today = localDateInTimeZone(timeZone, 0);
  const explicit = extractDate(content);
  if (explicit) return { label: explicit === today ? '今天' : explicit, from: explicit, to: explicit };
  if (/(近|最近)\s*30\s*天|近一个月|最近一个月/.test(content)) {
    return { label: '近 30 天', from: localDateInTimeZone(timeZone, -29), to: today };
  }
  if (/本周|这周/.test(content)) {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const offset = -((weekday + 6) % 7);
    return { label: '本周', from: localDateInTimeZone(timeZone, offset), to: today };
  }
  return { label: '近 7 天', from: localDateInTimeZone(timeZone, -6), to: today };
}

@Injectable()
export class ActionService {
  constructor(
    @Inject(AgentRepository) private readonly repository: AgentRepository,
    @Inject(AgentActionRepository) private readonly drafts: AgentActionRepository,
    @Inject(MetaService) private readonly meta: MetaService,
    @Inject(RecordService) private readonly records: RecordService,
    @Inject(FlowService) private readonly flow: FlowService,
    @Inject(ReportService) private readonly reports: ReportService,
    @Inject(IamService) private readonly iam: IamService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(McpClientService) private readonly mcpClient: McpClientService,
    @Inject(PermissionCacheService) private readonly cache: PermissionCacheService,
    @Inject(AgentRunService) private readonly runs: AgentRunService,
    @Optional() @Inject(AgentToolLoopService) private readonly toolLoop?: AgentToolLoopService,
    @Optional() @Inject(ModelService) private readonly model?: ModelService,
  ) {}

  async chat(
    auth: AuthContext,
    conversationId: string,
    input: { content: string; focus?: Record<string, unknown> },
  ): Promise<ActionChatResult> {
    const conversation = await this.repository.findConversation(
      auth.tenant.id,
      auth.user.id,
      conversationId,
    );
    if (!conversation) throw new AppException(ERROR_CODES.NOT_FOUND, '会话不存在', 404);
    if (conversation.mode !== 'action') {
      throw new AppException(
        ERROR_CODES.AI_TOOL_FORBIDDEN,
        '当前会话不是办事模式，请新建办事会话后再发起操作',
        403,
      );
    }

    const content = input.content.trim();
    await this.repository.appendMessage({ conversationId, role: 'user', content });

    // WP-28：外部 MCP 工具按需加载与调用（load_tools / call_tool 指令）。
    const externalResult = await this.tryExternalToolCommand(auth, conversationId, content);
    if (externalResult) return externalResult;

    if (/^(确认|确认提交|提交|好的|可以|没问题|就这样)[。！!]?$/.test(content)) {
      const pendingExternal = await this.consumeExternalToolDraft(auth, conversationId);
      if (pendingExternal) {
        this.runs.recordStep({
          type: 'tool_call',
          serverCode: pendingExternal.serverCode,
          toolName: pendingExternal.toolName,
        });
        this.runs.recordToolCall();
        const invoked = await this.mcpClient.invokeTool(auth, {
          serverCode: pendingExternal.serverCode,
          toolName: pendingExternal.toolName,
          arguments: pendingExternal.arguments,
        });
        return this.reply(
          conversationId,
          `已确认并调用外部工具 ${pendingExternal.serverCode}/${pendingExternal.toolName}。`,
          {
            type: 'external_tool_result',
            serverCode: pendingExternal.serverCode,
            toolName: pendingExternal.toolName,
            result: invoked.result,
          },
        );
      }
      const pending = await this.drafts.latestPending(auth.tenant.id, auth.user.id, conversationId);
      if (pending) {
        return this.executeDraftAndReply(auth, pending, conversationId);
      }
    }

    if (/^(取消|放弃|不要了|作废|算了|取消草稿|作废草稿)[。！!]?$/.test(content)) {
      const pending = await this.drafts.latestPending(auth.tenant.id, auth.user.id, conversationId);
      if (pending) {
        const repoWithCancel = this.drafts as AgentActionRepository & {
          markCancelled?: (id: string, tenantId: string, userId: string) => Promise<unknown>;
        };
        if (typeof repoWithCancel.markCancelled === 'function') {
          await repoWithCancel.markCancelled(pending.id, auth.tenant.id, auth.user.id);
        } else {
          await this.drafts.markExpired(pending.id);
        }
        const prevCard = (pending.cardJson ?? {}) as Record<string, unknown>;
        const objectName = String(prevCard.objectName ?? '待确认草稿');
        return this.reply(
          conversationId,
          `已为你作废「${objectName}」草稿，不会提交也不会发起审批。需要重新办理随时告诉我。`,
          {
            type: 'suggestion_card',
            reason: 'clarify',
            title: `已取消「${objectName}」`,
            options: [
              { label: '发起报销', prompt: '报销打车费 86 元' },
              { label: '发起请假', prompt: '请假 1 天' },
              { label: '查看我的待办', path: '/flow/tasks' },
            ],
          },
        );
      }
    }

    // WP-40 / ADR-009 方案 C：已配置模型网关时，自然语言全量交由大模型工具调用循环处理（不再走正则路由）
    if (this.toolLoop && this.model && (await this.model.isConfigured(auth.tenant.id))) {
      const looped = await this.toolLoop.run({
        auth,
        conversationId,
        mode: 'action',
        content,
        focus: input.focus ?? null,
        channel: conversation.channel,
        userMessageSaved: true,
      });
      return {
        messageId: looped.messageId,
        answer: looped.answer,
        citations: looped.citations,
        ...(looped.images ? { images: looped.images } : {}),
        usage: looped.usage,
        degraded: looped.degraded,
        guardHits: looped.guardHits,
        ...(looped.card ? { card: looped.card as ActionCard } : {}),
      };
    }

    // UX-011 / UX-T04：普通员工在办事对话框发送修改流程/字段/权限请求时礼貌拦截，绝不误建单据。
    if (!auth.currentUser.isConfigAdmin && isConfigEditRequest(content)) {
      return this.reply(
        conversationId,
        '修改审批流程、表单或权限需要管理员权限，你可以联系公司管理员处理。',
        { type: 'permission_denied', reason: 'config_admin_required' },
      );
    }

    // UX-010 / UX-T06：未接入模型时的口语纠正草稿兜底（如「金额写错了，是 96」）。
    const corrected = await this.tryInlineDraftCorrection(auth, conversationId, content);
    if (corrected) return corrected;

    const route = routeAction(content);
    switch (route.intent) {
      case 'approve':
      case 'reject':
        return this.handleApproval(auth, conversationId, content, route);
      case 'progress':
        return this.handleProgress(auth, conversationId, content, route);
      case 'query':
        return this.handleQuery(auth, conversationId, content);
      case 'create_record':
        return this.handleCreate(auth, conversationId, content, route);
      default:
        {
          const autoTools = await this.tryAutoToolDiscovery(auth, conversationId, content);
          if (autoTools) return autoTools;
        }
        return this.handleHelp(conversationId);
    }
  }

  /** 微信数字快捷选择：按 taskId 精确处理 record_choices，避免标题重名误选。 */
  async decideTask(
    auth: AuthContext,
    conversationId: string,
    taskId: string,
    intent: 'approve' | 'reject',
  ): Promise<ActionChatResult> {
    const result = await this.flow.listTasks(auth, {
      tab: 'pending',
      page: 1,
      pageSize: 50,
    });
    const pending = (result.items as unknown[])
      .map((row) => normalizeActionPendingTask(row))
      .filter((candidate): candidate is PendingTaskItem => candidate !== null);
    const item = pending.find((candidate) => candidate.task.id === taskId);
    if (!item) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '待办不存在或已处理', 404);
    }
    if (intent === 'approve') {
      await this.flow.approve(auth, item.task.id, { comment: '通过微信数字快捷回复同意' });
    } else {
      await this.flow.reject(auth, item.task.id, {
        comment: '通过微信数字快捷回复驳回',
        returnTarget: 'starter',
      });
    }
    const verb = intent === 'approve' ? '同意' : '驳回';
    return this.reply(
      conversationId,
      `已${verb}「${item.recordTitle ?? '待审批记录'}」${item.recordSerialNo ? `（${item.recordSerialNo}）` : ''}的当前节点。`,
      {
        type: 'task_result',
        action: intent,
        taskId: item.task.id,
        recordTitle: item.recordTitle,
        recordSerialNo: item.recordSerialNo,
        nodeName: item.task.nodeName,
      },
    );
  }

  /** 供 HTTP 确认接口调用；确认后真实写入业务记录。 */
  async confirmDraft(auth: AuthContext, draftId: string) {
    const draft = await this.drafts.findById(auth.tenant.id, auth.user.id, draftId);
    if (!draft) throw new AppException(ERROR_CODES.NOT_FOUND, '办事草稿不存在或已失效', 404);
    if (draft.status === 'pending' && draft.expiresAt.getTime() <= Date.now()) {
      await this.drafts.markExpired(draft.id);
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '办事草稿已超过 15 分钟有效期，点击「一键重新生成」即可保留原内容继续提交',
        410,
      );
    }
    if (draft.status !== 'pending') {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        draft.status === 'confirmed'
          ? '该草稿已确认，不能重复提交'
          : draft.status === 'cancelled'
            ? '该草稿已取消，不能提交'
            : '该草稿已失效，不能提交',
        409,
      );
    }
    const claimed = await this.drafts.claimPending(draft.id, auth.tenant.id, auth.user.id);
    if (!claimed) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '草稿正在提交或已失效，请刷新后重试',
        409,
      );
    }
    return this.executeClaimedDraft(auth, claimed);
  }

  /** WP-41 / UX-010：在确认卡片内直接修改字段或补传附件，并自动续期 15 分钟。 */
  async updateDraft(
    auth: AuthContext,
    draftId: string,
    patch: { data?: Record<string, unknown>; attachments?: DraftAttachment[] },
  ) {
    const draft = await this.drafts.findById(auth.tenant.id, auth.user.id, draftId);
    if (!draft) throw new AppException(ERROR_CODES.NOT_FOUND, '办事草稿不存在或已失效', 404);
    if (draft.status === 'pending' && draft.expiresAt.getTime() <= Date.now()) {
      await this.drafts.markExpired(draft.id);
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '办事草稿已超过 15 分钟有效期，请先点击「一键重新生成」后再修改',
        410,
      );
    }
    if (draft.status !== 'pending') {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        draft.status === 'confirmed' ? '该草稿已提交，不能再修改' : '该草稿已失效，请重新生成',
        409,
      );
    }

    const payload = (draft.payloadJson ?? {}) as unknown as DraftPayload;
    if (payload.kind === 'flow_decision') {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '审批确认草稿不支持修改单据字段', 400);
    }

    const nextData: Record<string, unknown> = { ...(payload.data ?? {}) };
    const nextSubtables: Record<string, Array<Record<string, unknown>>> = {
      ...(payload.subtables ?? {}),
    };
    if (patch.data) {
      for (const [key, raw] of Object.entries(patch.data)) {
        if (raw === undefined) continue;
        nextData[key] = raw;
      }
      const nextAmount =
        typeof nextData.total_amount === 'number'
          ? nextData.total_amount
          : typeof nextData.amount === 'number'
            ? nextData.amount
            : undefined;
      if (nextAmount !== undefined && nextSubtables.expense_lines?.[0]) {
        nextSubtables.expense_lines[0] = {
          ...nextSubtables.expense_lines[0],
          amount: nextAmount,
        };
      }
    }
    const nextAttachments: DraftAttachment[] =
      patch.attachments !== undefined ? patch.attachments : (payload.attachments ?? []);

    const schema = await this.tryLoadObjectSchema(auth, payload.objectCode);
    const prevCard = (draft.cardJson ?? {}) as Record<string, unknown>;
    const objectName = String(payload.objectName ?? prevCard.objectName ?? '业务单据');
    const fields = buildDraftEditableFields(schema, nextData);
    const missingFields = computeDraftMissingFields(schema, nextData);
    const summary = buildDraftSummary(objectName, fields, nextAttachments);
    const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);

    const nextCard: ActionCard = {
      ...prevCard,
      type: 'action_draft',
      draftId: draft.id,
      objectCode: payload.objectCode,
      objectName,
      summary,
      fields,
      attachments: nextAttachments,
      missingFields,
      expired: false,
      expiresAt: expiresAt.toISOString(),
      confirmPath: `/api/v1/agent/action-drafts/${draft.id}/confirm`,
    };

    const updated = await this.drafts.updatePayload(draft.id, auth.tenant.id, auth.user.id, {
      payload: {
        ...payload,
        data: nextData,
        subtables: nextSubtables,
        attachments: nextAttachments,
      },
      card: nextCard,
      expiresAt,
    });
    if (!updated) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '草稿已提交或失效，无法保存修改', 409);
    }

    return {
      draftId: draft.id,
      status: 'pending' as const,
      card: nextCard,
    };
  }

  /** WP-41 / UX-010：草稿过期后一键重新生成，完整保留原字段与附件，无需重新输入。 */
  async recreateDraft(auth: AuthContext, draftId: string) {
    const original = await this.drafts.findById(auth.tenant.id, auth.user.id, draftId);
    if (!original) throw new AppException(ERROR_CODES.NOT_FOUND, '原办事草稿不存在', 404);
    if (original.status === 'confirmed') {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '该草稿已成功提交，无需重新生成', 409);
    }

    const payload = (original.payloadJson ?? {}) as Record<string, unknown>;
    const prevCard = (original.cardJson ?? {}) as Record<string, unknown>;
    const nextDraftId = randomUUID();
    const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);

    const nextCard: ActionCard = {
      ...prevCard,
      type: 'action_draft',
      draftId: nextDraftId,
      expired: false,
      recreatedFrom: original.id,
      expiresAt: expiresAt.toISOString(),
      confirmPath: `/api/v1/agent/action-drafts/${nextDraftId}/confirm`,
    };

    await this.drafts.create({
      id: nextDraftId,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      conversationId: original.conversationId,
      intent: original.intent,
      objectCode: original.objectCode,
      payload,
      card: nextCard,
      expiresAt,
    });

    const objectName = String(nextCard.objectName ?? '办事草稿');
    return {
      draftId: nextDraftId,
      status: 'pending' as const,
      answer: `已为你重新生成「${objectName}」草稿，原填写内容和附件均已完整保留，15 分钟内有效。`,
      card: nextCard,
    };
  }

  private async tryInlineDraftCorrection(
    auth: AuthContext,
    conversationId: string,
    content: string,
  ): Promise<ActionChatResult | null> {
    const pending = await this.drafts.latestPending(auth.tenant.id, auth.user.id, conversationId);
    if (!pending) return null;
    if (pending.expiresAt.getTime() <= Date.now()) return null;
    const payload = (pending.payloadJson ?? {}) as unknown as DraftPayload;
    if (payload.kind === 'flow_decision') return null;

    const parsed = parseInlineDraftCorrection(content, payload.data ?? {});
    if (!parsed) return null;

    const updated = await this.updateDraft(auth, pending.id, { data: parsed.patch });
    return this.reply(
      conversationId,
      `已帮你更新草稿（${parsed.changes.join('、')}），请核对确认卡片后点击「确认提交」。`,
      updated.card,
    );
  }

  private async tryLoadObjectSchema(
    auth: AuthContext,
    objectCode: string,
  ): Promise<FormSchema | null> {
    try {
      const detail = await this.meta.getObject(auth, objectCode);
      return detail.schema as FormSchema;
    } catch {
      return null;
    }
  }

  private async executeDraftAndReply(
    auth: AuthContext,
    draft: AgentActionDraftRow,
    conversationId: string,
  ): Promise<ActionChatResult> {
    if (draft.expiresAt.getTime() <= Date.now()) {
      await this.drafts.markExpired(draft.id);
      const prevCard = (draft.cardJson ?? {}) as Record<string, unknown>;
      return this.reply(
        conversationId,
        '这张办事草稿已超过 15 分钟有效期，原填写内容已为你保留，点击下方「一键重新生成」即可继续提交。',
        {
          ...prevCard,
          type: 'action_draft',
          draftId: draft.id,
          expired: true,
        },
      );
    }
    const claimed = await this.drafts.claimPending(draft.id, auth.tenant.id, auth.user.id);
    if (!claimed) {
      return this.reply(conversationId, '草稿正在提交或已失效，请刷新会话后重试。');
    }
    try {
      const result = await this.executeClaimedDraft(auth, claimed);
      if ('decision' in result && result.decision) {
        const decision = result.decision;
        const verb = decision.action === 'approve' ? '同意' : '驳回';
        return this.reply(
          conversationId,
          `已${verb}「${decision.recordTitle ?? '待审批单据'}」${decision.recordSerialNo ? `（${decision.recordSerialNo}）` : ''}的当前节点。`,
          {
            type: 'task_result',
            action: decision.action,
            taskId: decision.taskId,
            recordTitle: decision.recordTitle,
            recordSerialNo: decision.recordSerialNo,
            nodeName: decision.nodeName,
          },
        );
      }
      return this.reply(
        conversationId,
        `已确认并提交「${result.record.title ?? result.record.objectCode}」，单号 ${result.record.serialNo ?? '待生成'}。`,
        {
          type: 'task_result',
          action: 'create_record',
          objectCode: result.record.objectCode,
          recordId: result.record.id,
          serialNo: result.record.serialNo,
        },
      );
    } catch (error) {
      if (error instanceof AppException) {
        const detailText = formatValidationDetails(error.details);
        const card =
          error.code === ERROR_CODES.VALIDATION_FAILED && draft.cardJson
            ? ({ ...(draft.cardJson as Record<string, unknown>), type: 'action_draft' } as ActionCard)
            : undefined;
        return this.reply(
          conversationId,
          `提交失败：${error.message}${detailText ? `（${detailText}）` : ''}。请补充或修正后再次回复「确认」。`,
          card,
        );
      }
      throw error;
    }
  }

  private async executeClaimedDraft(auth: AuthContext, draft: AgentActionDraftRow) {
    const payload = draft.payloadJson as unknown as DraftPayload;
    try {
      if (payload.kind === 'flow_decision') {
        if (payload.decision === 'approve') {
          await this.flow.approve(
            auth,
            payload.taskId,
            payload.comment ? { comment: payload.comment } : {},
          );
        } else {
          await this.flow.reject(auth, payload.taskId, {
            comment: payload.comment ?? '对话驳回',
            returnTarget: 'starter',
          });
        }
        await this.drafts.markConfirmed(draft.id);
        await this.audit.record({
          tenantId: auth.tenant.id,
          userId: auth.user.id,
          channel: auth.via,
          action: 'agent.action.confirm',
          targetType: 'flow_task',
          targetId: payload.taskId,
          detail: { draftId: draft.id, decision: payload.decision, objectCode: payload.objectCode },
          result: 'ok',
          ip: auth.session.ip,
        });
        return {
          draftId: draft.id,
          status: 'confirmed' as const,
          objectCode: payload.objectCode,
          decision: {
            action: payload.decision,
            taskId: payload.taskId,
            recordTitle: payload.recordTitle,
            recordSerialNo: payload.recordSerialNo,
            nodeName: payload.nodeName,
          },
        };
      }
      const schema = await this.tryLoadObjectSchema(auth, payload.objectCode);
      const recordData = attachFilesToRecordData(
        schema,
        payload.data,
        payload.attachments ?? [],
      );
      const record = await this.records.create(auth, payload.objectCode, {
        data: recordData,
        subtables: payload.subtables,
        submit: true,
      });
      await this.drafts.markConfirmed(draft.id);
      await this.audit.record({
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        channel: auth.via,
        action: 'agent.action.confirm',
        targetType: 'record',
        targetId: record.id,
        detail: { draftId: draft.id, objectCode: payload.objectCode },
        result: 'ok',
        ip: auth.session.ip,
      });
      return {
        draftId: draft.id,
        status: 'confirmed' as const,
        objectCode: payload.objectCode,
        record,
      };
    } catch (error) {
      // 字段校验失败（如缺少必填项）时恢复草稿为 pending，允许用户补充字段后直接再次确认提交
      const isRecoverableValidation =
        error instanceof AppException && error.code === ERROR_CODES.VALIDATION_FAILED;
      const repoWithRestore = this.drafts as AgentActionRepository & {
        restorePending?: (id: string) => Promise<void>;
      };
      if (isRecoverableValidation && typeof repoWithRestore.restorePending === 'function') {
        await repoWithRestore.restorePending(draft.id);
      } else {
        await this.drafts.markFailed(draft.id);
      }
      await this.audit.tryRecord({
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        channel: auth.via,
        action: 'agent.action.confirm',
        targetType: 'agent_action_draft',
        targetId: draft.id,
        detail: {
          objectCode: payload.objectCode,
          reason: error instanceof Error ? error.message : String(error),
        },
        result: 'failed',
        ip: auth.session.ip,
      });
      throw error;
    }
  }

  private async handleCreate(
    auth: AuthContext,
    conversationId: string,
    content: string,
    route: ActionRoute,
  ): Promise<ActionChatResult> {
    const object = await this.resolveObject(auth, content, route.preferredObjectCodes);
    if (!object) {
      return this.reply(
        conversationId,
        '我没有匹配到可办理的业务单据。你可以直接说要办的事，例如「报销昨天打车 86 元」「请假 2 天」或「A 线报工 480 件、不良 6 件划伤」；如果公司尚未开启对应功能，请联系管理员开通。',
      );
    }
    const detail = await this.meta.getObject(auth, object.code);
    if (!detail.permissions.create) {
      throw new AppException(
        ERROR_CODES.IAM_FORBIDDEN,
        `你暂时没有发起「${object.name}」的权限，请联系管理员开通`,
        403,
        { permission: `obj:${object.code}:create` },
      );
    }

    let workOrder: WorkOrderHit | null = null;
    if (object.code === 'mfg_production_report') {
      workOrder = await this.findWorkOrder(auth, content);
    }

    const built = buildAction({
      objectCode: object.code,
      objectName: object.name,
      schema: detail.schema as FormSchema,
      text: content,
      userId: auth.user.id,
      orgId: await this.primaryOrgId(auth),
      workOrder,
    });
    if (
      object.code === 'mfg_production_report' &&
      !workOrder &&
      /工单/.test(content) &&
      !built.missingFields.includes('关联工单')
    ) {
      built.missingFields.push('关联工单');
    }

    const draftId = randomUUID();
    const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);
    const editableFields = buildDraftEditableFields(detail.schema as FormSchema, built.data);
    const card: ActionCard = {
      type: 'action_draft',
      draftId,
      intent: 'create_record',
      objectCode: object.code,
      objectName: object.name,
      summary: built.summary,
      fields: editableFields,
      attachments: [],
      missingFields: built.missingFields,
      expired: false,
      expiresAt: expiresAt.toISOString(),
      confirmPath: `/api/v1/agent/action-drafts/${draftId}/confirm`,
    };
    await this.drafts.create({
      id: draftId,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      conversationId,
      intent: 'create_record',
      objectCode: object.code,
      payload: {
        objectCode: object.code,
        objectName: object.name,
        data: built.data,
        subtables: built.subtables,
        attachments: [],
      },
      card,
      expiresAt,
    });

    const answer =
      built.missingFields.length > 0
        ? `我识别到你要发起「${object.name}」，已生成草稿，但还缺：${built.missingFields.join('、')}。请在确认卡片中补齐后再提交，草稿 15 分钟内有效。`
        : `已生成「${object.name}」草稿，请核对后点击确认，确认后才会真正写入。草稿 15 分钟内有效。`;
    return this.reply(conversationId, answer, card);
  }

  private async findWorkOrder(auth: AuthContext, content: string): Promise<WorkOrderHit | null> {
    const keyword = extractWorkOrderKeyword(content);
    if (!keyword) return null;
    try {
      const result = await this.records.query(auth, 'mfg_work_order', {
        q: keyword,
        page: 1,
        pageSize: 5,
      });
      const item = result.items[0];
      if (!item) return null;
      const detail = await this.records.getDetail(auth, 'mfg_work_order', item.id);
      return {
        id: detail.id,
        title: detail.title ?? detail.serialNo ?? keyword,
        data: detail.data,
      };
    } catch {
      // 用户可能只有报工权限、没有工单读权限；此时降级为不关联工单，不泄露工单数据。
      return null;
    }
  }

  private async handleApproval(
    auth: AuthContext,
    conversationId: string,
    content: string,
    route: ActionRoute,
  ): Promise<ActionChatResult> {
    // 只有单号/编号这类可定位文本才用于过滤待办；否则“价格超预算”等驳回理由
    // 会被误当成检索词，导致一个待办都匹配不到。
    const serial = /(?:单号|工单|编号)?\s*[:：#]?\s*([A-Za-z][A-Za-z0-9_-]*\d[A-Za-z0-9_-]*)/.exec(
      content,
    )?.[1];
    const result = await this.flow.listTasks(auth, {
      tab: 'pending',
      ...(serial ? { q: serial } : {}),
      page: 1,
      pageSize: 5,
    });
    if (result.total === 0) {
      return this.reply(conversationId, '当前没有匹配的待审批任务。');
    }
    const pending = (result.items as unknown[])
      .map((row) => normalizeActionPendingTask(row))
      .filter((candidate): candidate is PendingTaskItem => candidate !== null);
    if (pending.length === 0) {
      return this.reply(conversationId, '当前没有匹配的待审批任务。');
    }
    if (pending.length > 1) {
      return this.reply(
        conversationId,
        `你有 ${result.total} 个待审批任务，请回复单号或标题中的关键词，我再执行。`,
        {
          type: 'record_choices',
          intent: route.intent,
          items: pending.map((item) => ({
            taskId: item.task.id,
            recordTitle: item.recordTitle,
            recordSerialNo: item.recordSerialNo,
            nodeName: item.task.nodeName,
            objectCode: item.instance.objectCode,
          })),
        },
      );
    }

    const item = pending[0];
    if (!item) return this.reply(conversationId, '当前没有匹配的待审批任务。');
    const comment =
      content
        .replace(/^(同意|通过|批准|驳回|拒绝|不同意)\s*/g, '')
        .replace(/[，,。！!]/g, '')
        .trim() || undefined;

    // UX-001 / UX-T01：即使仅有一条待办，也先生成 15 分钟待确认草稿，用户明确确认后再执行审批。
    const decision = route.intent === 'approve' ? 'approve' : 'reject';
    const verb = decision === 'approve' ? '同意' : '驳回';
    const title = item.recordTitle ?? '待审批单据';
    const draftId = randomUUID();
    const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);
    const summaryParts = [
      `操作：${verb}`,
      `单据：${title}${item.recordSerialNo ? `（${item.recordSerialNo}）` : ''}`,
      `节点：${item.task.nodeName}`,
      ...(comment ? [`意见：${comment}`] : []),
    ];
    const card: ActionCard = {
      type: 'action_draft',
      draftId,
      intent: decision,
      objectCode: item.instance.objectCode,
      objectName: `${verb}：${title}`,
      summary: summaryParts.join(' · '),
      missingFields: [],
      expiresAt: expiresAt.toISOString(),
      confirmPath: `/api/v1/agent/action-drafts/${draftId}/confirm`,
      taskId: item.task.id,
      recordTitle: item.recordTitle,
      recordSerialNo: item.recordSerialNo,
      nodeName: item.task.nodeName,
    };
    await this.drafts.create({
      id: draftId,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      conversationId,
      intent: decision,
      objectCode: item.instance.objectCode,
      payload: {
        kind: 'flow_decision',
        decision,
        taskId: item.task.id,
        objectCode: item.instance.objectCode,
        recordTitle: item.recordTitle,
        recordSerialNo: item.recordSerialNo,
        nodeName: item.task.nodeName,
        ...(comment ? { comment } : {}),
      },
      card,
      expiresAt,
    });
    return this.reply(
      conversationId,
      `已找到待审批单据「${title}」${item.recordSerialNo ? `（${item.recordSerialNo}）` : ''}，当前节点「${item.task.nodeName}」。确认要「${verb}」吗？请核对后点击确认或回复「确认」，确认后才会生效。`,
      card,
    );
  }

  private async handleProgress(
    auth: AuthContext,
    conversationId: string,
    content: string,
    route: ActionRoute,
  ): Promise<ActionChatResult> {
    const object = await this.resolveObject(auth, content, route.preferredObjectCodes);
    if (!object) {
      return this.reply(
        conversationId,
        '请说明要查哪类单据的进度，例如“我的报销到哪了”或“工单 0312 进度”。',
      );
    }
    const keyword = content
      .replace(/到哪了|到哪|进度|审批到|办到哪|状态如何|走到哪|我的|查一下|看看|查询/g, '')
      .replace(object.name, '')
      .replace(aliasForObject(object.code).join('|'), '')
      .replace(/[，,。！!？?]/g, '')
      .trim();
    const result = await this.records.query(auth, object.code, {
      ...(keyword.length >= 2 ? { q: keyword } : {}),
      page: 1,
      pageSize: 5,
    });
    if (result.total === 0) {
      return this.reply(conversationId, `没有找到你查询的「${object.name}」记录。`);
    }
    if (result.items.length > 1) {
      return this.reply(
        conversationId,
        `找到 ${result.total} 条「${object.name}」，请补充单号或标题关键词。`,
        {
          type: 'record_choices',
          intent: 'progress',
          objectCode: object.code,
          items: result.items.map((item) => ({
            recordId: item.id,
            title: item.title,
            serialNo: item.serialNo,
            status: item.status,
            flowStatus: item.flowStatus,
          })),
        },
      );
    }
    const first = result.items[0];
    if (!first) return this.reply(conversationId, `没有找到你查询的「${object.name}」记录。`);
    const record = await this.records.getDetail(auth, object.code, first.id);
    const flowStatus = this.flowStatusLabel(record);
    return this.reply(
      conversationId,
      `「${record.title ?? record.serialNo ?? object.name}」${record.serialNo ? `（${record.serialNo}）` : ''}当前状态：${flowStatus}。`,
      {
        type: 'task_result',
        action: 'progress',
        objectCode: object.code,
        recordId: record.id,
        serialNo: record.serialNo,
        status: record.status,
        flowStatus: record.flowStatus,
      },
    );
  }

  private flowStatusLabel(record: {
    status: string;
    flowStatus: string;
    flowSummary: Record<string, unknown> | null;
  }): string {
    const labels: Record<string, string> = {
      draft: '草稿',
      running: '审批中',
      approved: '已通过',
      rejected: '已驳回',
      withdrawn: '已撤回',
      cancelled: '已取消',
      completed: '已完成',
    };
    if (record.flowSummary) {
      const status = String(record.flowSummary.status ?? record.flowStatus ?? '');
      return labels[status] ?? (status || '处理中');
    }
    return labels[record.status] ?? record.status;
  }

  private async handleQuery(
    auth: AuthContext,
    conversationId: string,
    content: string,
  ): Promise<ActionChatResult> {
    const object = await this.resolveObject(auth, content, this.queryPreferred(content));
    if (!object) {
      const autoTools = await this.tryAutoToolDiscovery(auth, conversationId, content);
      if (autoTools) return autoTools;
      return this.reply(
        conversationId,
        '请说明要统计哪类数据，例如“今天 A 线合格多少、不良多少”或“本月报销多少笔”。',
      );
    }
    const detail = await this.meta.getObject(auth, object.code);
    const schema = detail.schema as FormSchema;
    const fieldCodes = new Set(schema.fields.map((field) => field.code));
    const metrics: Array<{ op: 'count' | 'sum'; field?: string }> = [];
    if (fieldCodes.has('good_qty')) metrics.push({ op: 'sum', field: 'good_qty' });
    if (fieldCodes.has('defect_qty')) metrics.push({ op: 'sum', field: 'defect_qty' });
    if (metrics.length === 0) metrics.push({ op: 'count' });

    const conditions: Array<Record<string, unknown>> = [];
    const line = extractLine(content);
    if (line && fieldCodes.has('line')) conditions.push({ field: 'line', op: 'eq', value: line });
    const dateField = ['report_date', 'apply_date', 'expense_date', 'created_at'].find((code) =>
      fieldCodes.has(code),
    );
    const date = extractDate(content);
    const dateRange = date && dateField ? { field: dateField, from: date, to: date } : undefined;

    // WP-29：对话内嵌图表（复用受数据权限约束的聚合查询，无数据不生成空图表）。
    const wantsChart = /柱状图|条形图|折线图|饼图|趋势图|图表/.test(content);
    if (wantsChart) {
      const chartType: 'bar' | 'line' | 'pie' = /折线图|趋势图/.test(content)
        ? 'line'
        : /饼图/.test(content)
          ? 'pie'
          : 'bar';
      const wantsRate = /合格率|合格比例/.test(content) && fieldCodes.has('good_qty') && fieldCodes.has('defect_qty');
      const dimensions = fieldCodes.has('line')
        ? [{ field: 'line' }]
        : dateField
          ? [{ field: dateField, bucket: 'day' as const }]
          : [];
      if (dimensions.length > 0) {
        const chartMetrics = wantsRate
          ? ([
              { op: 'sum', field: 'good_qty' },
              { op: 'sum', field: 'defect_qty' },
            ] as never)
          : (metrics as never);
        const range = chartDateRange(content, auth.tenant.timezone || 'Asia/Shanghai');
        const chartResult = await this.reports.query(auth, {
          objectCode: object.code,
          dimensions,
          metrics: chartMetrics,
          ...(conditions.length > 0 ? { filterAst: { logic: 'and', conditions } } : {}),
          ...(dateField && range.from && range.to
            ? { dateRange: { field: dateField, from: range.from, to: range.to } }
            : {}),
          limit: 100,
        });
        this.runs.recordStep({
          type: 'chart_query',
          objectCode: object.code,
          chartType,
          rowCount: chartResult.rowCount,
        });
        if (chartResult.rowCount === 0 || !chartResult.rows[0]) {
          return this.reply(
            conversationId,
            `${range.label}没有查到符合条件「${object.name}」数据，未生成图表。`,
          );
        }
        const dimensionKey =
          chartResult.columns.find((column) => column.kind === 'dimension')?.key ??
          dimensions[0]?.field ??
          'line';
        const categories = chartResult.rows.map((row) => String(row[dimensionKey] ?? '未分类'));
        let series: Array<{ name: string; data: number[] }>;
        let unit = '';
        if (wantsRate) {
          const goodKey =
            chartResult.columns.find((column) => column.kind === 'metric' && column.field === 'good_qty')
              ?.key ?? 'sum_good_qty';
          const defectKey =
            chartResult.columns.find((column) => column.kind === 'metric' && column.field === 'defect_qty')
              ?.key ?? 'sum_defect_qty';
          series = [
            {
              name: '合格率',
              data: chartResult.rows.map((row) => {
                const good = Number(row[goodKey] ?? 0);
                const defect = Number(row[defectKey] ?? 0);
                const total = good + defect;
                return total > 0 ? Math.round((good / total) * 10_000) / 100 : 0;
              }),
            },
          ];
          unit = '%';
        } else {
          const metricColumns = chartResult.columns.filter((column) => column.kind === 'metric');
          series = metricColumns.map((column) => ({
            name: column.label,
            data: chartResult.rows.map((row) => Number(row[column.key] ?? 0)),
          }));
        }
        const scopeLabel = fieldCodes.has('line') ? (line ? `${line} ` : '各产线') : '';
        const title = `${range.label}${scopeLabel}${wantsRate ? '合格率' : object.name}`;
        const summary = series
          .map(
            (item) =>
              `${item.name}：${categories
                .map((category, index) => `${category} ${item.data[index] ?? 0}${unit}`)
                .join('、')}`,
          )
          .join('；');
        return this.reply(conversationId, `${title}：${summary}。`, {
          type: 'chart',
          chartType,
          title,
          categories,
          series,
          unit,
          rows: chartResult.rows,
          source: {
            objectCode: object.code,
            objectName: object.name,
            dateRange: { from: range.from, to: range.to },
            rowCount: chartResult.rowCount,
          },
        });
      }
    }

    const result = await this.reports.query(auth, {
      objectCode: object.code,
      dimensions: [],
      metrics: metrics as never,
      ...(conditions.length > 0 ? { filterAst: { logic: 'and', conditions } } : {}),
      ...(dateRange ? { dateRange } : {}),
      limit: 100,
    });
    if (result.rowCount === 0 || !result.rows[0]) {
      return this.reply(conversationId, `没有查到符合条件「${object.name}」数据。`);
    }
    const row = result.rows[0];
    const parts = result.columns
      .filter((column) => column.kind === 'metric')
      .map((column) => `${column.label} ${String(row[column.key] ?? 0)}`);
    return this.reply(
      conversationId,
      `${date ? `${date} ` : ''}${line ? `${line} ` : ''}「${object.name}」${parts.join('，')}。`,
      {
        type: 'task_result',
        action: 'query',
        objectCode: object.code,
        metrics: result.columns.filter((column) => column.kind === 'metric'),
        row,
      },
    );
  }

  private queryPreferred(content: string): string[] {
    if (/合格|不良|产量|报工/.test(content)) return ['mfg_production_report'];
    if (/工单/.test(content)) return ['mfg_work_order'];
    if (/报销/.test(content)) return ['office_expense'];
    return [];
  }

  /**
   * 外部 MCP 工具接入（WP-28 T04）：
   * - `load_tools <关键词>`：按需加载相关工具子集（单轮上限 8 个），按租户+用户+会话隔离缓存；
   * - `call_tool <serverCode> <toolName> [JSON 参数]`：仅允许调用当前会话已加载工具；
   *   非只读外部工具先生成待确认草稿，用户回复「确认」后再真正发起出站调用。
   */
  private async tryExternalToolCommand(
    auth: AuthContext,
    conversationId: string,
    content: string,
  ): Promise<ActionChatResult | null> {
    const loadedCacheKey = `mcp:loaded:${auth.tenant.id}:${auth.user.id}:${conversationId}`;
    const loadMatch = /^(?:load_tools|\/load_tools|加载(?:外部)?工具)\s*([\s\S]*)$/i.exec(content);
    if (loadMatch) {
      const query = (loadMatch[1] ?? '').trim();
      const result = await this.mcpClient.loadTools(auth, query);
      this.runs.recordStep({
        type: 'tool_load',
        mode: 'explicit',
        query,
        toolCount: result.tools.length,
        totalCandidates: result.totalCandidates,
      });
      this.runs.recordToolCall();
      await this.cache.set(
        loadedCacheKey,
        result.tools.map((tool) => ({
          serverCode: tool.serverCode,
          name: tool.name,
          qualifiedName: tool.qualifiedName,
          readOnlyHint: tool.readOnlyHint === true,
        })),
        600,
      );
      const answer =
        result.tools.length === 0
          ? `未找到与「${query || '全部'}」匹配的外部工具（候选 ${result.totalCandidates} 个，单轮上限 ${result.limit} 个）。`
          : [
              `已按需加载 ${result.tools.length} 个外部工具（候选 ${result.totalCandidates} 个，单轮上限 ${result.limit} 个）：`,
              ...result.tools.map(
                (tool) =>
                  `- ${tool.serverCode}/${tool.name}（${tool.qualifiedName}）：${tool.description || '无描述'}`,
              ),
              '如需调用，请发送：call_tool <serverCode> <toolName> <JSON 参数>。',
            ].join('\n');
      return this.reply(conversationId, answer, {
        type: 'external_tools',
        tools: result.tools,
        totalCandidates: result.totalCandidates,
        limit: result.limit,
        rateLimitCount: result.rateLimitCount,
      });
    }

    const callMatch =
      /^(?:call_tool|\/call_tool|调用外部工具)\s+([a-z][a-z0-9_]*)\s+([A-Za-z0-9_.:-]+)(?:\s+([\s\S]+))?$/i.exec(
        content,
      );
    if (callMatch) {
      const serverCode = callMatch[1] ?? '';
      const toolName = callMatch[2] ?? '';
      const rawArgs = (callMatch[3] ?? '').trim();
      const loaded =
        (await this.cache.get<
          Array<{ serverCode: string; name: string; qualifiedName: string; readOnlyHint: boolean }>
        >(loadedCacheKey)) ?? [];
      const matched = loaded.find(
        (item) =>
          item.serverCode === serverCode &&
          (item.name === toolName ||
            item.qualifiedName === toolName ||
            `${item.serverCode}__${item.name}` === toolName),
      );
      if (!matched) {
        return this.reply(
          conversationId,
          `工具 ${serverCode}/${toolName} 尚未加载：请先发送「load_tools <关键词>」按需加载后再调用。`,
        );
      }
      let args: Record<string, unknown> = {};
      if (rawArgs) {
        try {
          const parsed: unknown = JSON.parse(rawArgs);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('arguments must be an object');
          }
          args = parsed as Record<string, unknown>;
        } catch {
          throw new AppException(
            ERROR_CODES.VALIDATION_FAILED,
            '调用外部工具的 JSON 参数格式不合法',
            400,
          );
        }
      }
      if (!matched.readOnlyHint) {
        const draftKey = `mcp:extdraft:${auth.tenant.id}:${auth.user.id}:${conversationId}`;
        await this.cache.set(
          draftKey,
          { serverCode, toolName: matched.name, arguments: args },
          900,
        );
        return this.reply(
          conversationId,
          `外部工具 ${serverCode}/${matched.name} 未声明只读，已生成待确认草稿（15 分钟内有效）；请核对参数后回复「确认」执行。`,
          {
            type: 'external_tool_draft',
            serverCode,
            toolName: matched.name,
            arguments: args,
            requiresConfirmation: true,
          },
        );
      }
      this.runs.recordStep({ type: 'tool_call', serverCode, toolName: matched.name });
      this.runs.recordToolCall();
      const invoked = await this.mcpClient.invokeTool(auth, {
        serverCode,
        toolName: matched.name,
        arguments: args,
      });
      return this.reply(
        conversationId,
        `已调用外部工具 ${serverCode}/${matched.name} 并返回结果。`,
        {
          type: 'external_tool_result',
          serverCode,
          toolName: matched.name,
          result: invoked.result,
        },
      );
    }
    return null;
  }

  private async consumeExternalToolDraft(
    auth: AuthContext,
    conversationId: string,
  ): Promise<{ serverCode: string; toolName: string; arguments: Record<string, unknown> } | null> {
    const draftKey = `mcp:extdraft:${auth.tenant.id}:${auth.user.id}:${conversationId}`;
    const draft = await this.cache.get<{
      serverCode: string;
      toolName: string;
      arguments: Record<string, unknown>;
    }>(draftKey);
    if (!draft) return null;
    await this.cache.delete(draftKey);
    return draft;
  }

  /**
   * WP-29 Thin ReAct：未匹配内置路由时按内容关键词自动渐进发现外部工具。
   * 仅在用户具备 mcp:server:read 时触发，命中后与显式 load_tools 共用会话缓存。
   */
  private async tryAutoToolDiscovery(
    auth: AuthContext,
    conversationId: string,
    content: string,
  ): Promise<ActionChatResult | null> {
    const permissions = auth.currentUser.permissions;
    if (!permissions.includes('*') && !permissions.includes('mcp:server:read')) return null;
    const query = extractToolKeywords(content);
    if (!query) return null;
    let result: Awaited<ReturnType<McpClientService['loadTools']>>;
    try {
      result = await this.mcpClient.loadTools(auth, query, 8);
    } catch {
      return null;
    }
    this.runs.recordStep({
      type: 'tool_load',
      mode: 'auto',
      query,
      toolCount: result.tools.length,
      totalCandidates: result.totalCandidates,
    });
    this.runs.recordToolCall();
    if (result.tools.length === 0) return null;
    const loadedCacheKey = `mcp:loaded:${auth.tenant.id}:${auth.user.id}:${conversationId}`;
    await this.cache.set(
      loadedCacheKey,
      result.tools.map((tool) => ({
        serverCode: tool.serverCode,
        name: tool.name,
        qualifiedName: tool.qualifiedName,
        readOnlyHint: tool.readOnlyHint === true,
      })),
      600,
    );
    const answer = [
      `已为你找到 ${result.tools.length} 个与「${query}」相关的外部扩展工具：`,
      ...result.tools.map((tool) => `- ${tool.name}：${tool.description || '外部扩展能力'}`),
      '请直接点击下方工具卡片上的「使用此工具」按钮即可调用。',
    ].join('\n');
    return this.reply(conversationId, answer, {
      type: 'external_tools',
      tools: result.tools,
      totalCandidates: result.totalCandidates,
      limit: result.limit,
      rateLimitCount: result.rateLimitCount,
      autoDiscovered: true,
    });
  }

  private async handleHelp(conversationId: string): Promise<ActionChatResult> {
    const fallback = buildModelUnavailableFallback({ mode: 'action', isConfigAdmin: false });
    return this.reply(
      conversationId,
      [
        '我是办事助手，可以直接帮你报工、发单、查进度、查数据出图或审批待办。你可以直接点击下方快捷按钮，或按示例说一句话：',
        '1. 报销：报销昨天打车去机场 86 元',
        '2. 请假：请假 2 天',
        '3. 报工：A 线工单 0312 今天合格 480 不良 6 划伤',
        '所有提交和审批都会先生成确认卡片，经过你确认后才会生效。',
      ].join('\n'),
      { ...fallback.card, reason: 'greeting', title: '你可以直接点击试试' },
    );
  }

  private async reply(
    conversationId: string,
    answer: string,
    card?: ActionCard,
  ): Promise<ActionChatResult> {
    const message = await this.repository.appendMessage({
      conversationId,
      role: 'assistant',
      content: answer,
      cardJson: card ?? null,
    });
    return {
      messageId: message.id,
      answer,
      citations: [],
      usage: null,
      degraded: false,
      guardHits: { invalidCitations: [], redactedTitles: [] },
      ...(card ? { card } : {}),
    };
  }

  private async resolveObject(
    auth: AuthContext,
    content: string,
    preferred: string[],
  ): Promise<ObjectSummary | null> {
    const listed = await this.meta.listObjects(auth, false);
    const objects = listed.items as ObjectSummary[];
    const scored = objects
      .map((object) => {
        let score = 0;
        if (preferred.includes(object.code)) score += 100;
        if (content.includes(object.name)) score += 40;
        if (content.includes(object.code)) score += 30;
        for (const alias of aliasForObject(object.code)) {
          if (content.includes(alias)) score += 50;
        }
        return { object, score };
      })
      .filter((item) => item.score > 0)
      .sort((left, right) => right.score - left.score);
    return scored[0]?.object ?? null;
  }

  private async primaryOrgId(auth: AuthContext): Promise<string | null> {
    const plan = await this.iam.getDataScopePlan(auth.tenant.id, auth.user.id, '*');
    return (
      plan.access.employments.find((employment) => employment.isPrimary)?.orgUnitId ??
      plan.access.employments[0]?.orgUnitId ??
      null
    );
  }
}
