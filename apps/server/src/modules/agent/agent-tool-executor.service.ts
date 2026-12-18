import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { FormSchema } from '@atlas/form-core';
import type { AtomicOp } from '@atlas/changeset';
import { PermissionCacheService } from '../../common/security/permission-cache.service';
import type { AuthContext } from '../auth/auth.types';
import { ConfigService } from '../config/config.service';
import { FlowService } from '../flow/flow.service';
import { IamService } from '../iam/iam.service';
import { KbService } from '../kb/kb.service';
import { McpClientService } from '../mcp/mcp-client.service';
import { MetaService } from '../meta/meta.service';
import { RecordService } from '../record/record.service';
import { ReportService } from '../report/report.service';
import { TemplateService } from '../template/template.service';
import { AgentActionRepository } from './agent.action.repository';
import { buildAction, type WorkOrderHit } from './agent.action.extract';
import {
  buildDraftEditableFields,
  buildDraftSummary,
  computeDraftMissingFields,
  summarizeConfigDiff,
  type DraftAttachment,
} from './agent-draft.utils';
import { AgentRunService } from './agent-run.service';
import { GuideRepository } from './guide.repository';
import { GuideService } from './guide.service';
import {
  FORBIDDEN_TOOL_NAMES,
  isConfigToolName,
  TOOL_ARG_SCHEMAS,
  type AgentToolName,
} from './agent-tools.catalog';

const DRAFT_TTL_MS = 15 * 60 * 1000;

export interface ToolCitation {
  index: number;
  docId: string;
  title: string;
  sectionTitle: string;
}

export interface ToolImage {
  url: string;
  docId: string;
  title: string;
  sectionTitle: string;
  alt?: string;
}

export interface ToolExecutionContext {
  auth: AuthContext;
  conversationId: string;
  focus?: Record<string, unknown> | null;
  card?: Record<string, unknown>;
  citations: ToolCitation[];
  images: ToolImage[];
  executedTools: Array<{ name: string; args: Record<string, unknown>; ok: boolean }>;
}

interface NormalizedPendingTask {
  id: string;
  nodeName: string;
  objectCode: string;
  recordTitle: string | null;
  recordSerialNo: string | null;
}

/** 兼容 FlowService.listTasks 扁平视图与单元测试嵌套结构。 */
function normalizePendingTask(raw: unknown): NormalizedPendingTask | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (row.task && typeof row.task === 'object') {
    const task = row.task as Record<string, unknown>;
    const instance = (row.instance && typeof row.instance === 'object'
      ? row.instance
      : {}) as Record<string, unknown>;
    if (typeof task.id !== 'string' || !task.id) return null;
    return {
      id: task.id,
      nodeName: typeof task.nodeName === 'string' ? task.nodeName : '当前审批节点',
      objectCode: typeof instance.objectCode === 'string' ? instance.objectCode : '',
      recordTitle: typeof row.recordTitle === 'string' ? row.recordTitle : null,
      recordSerialNo: typeof row.recordSerialNo === 'string' ? row.recordSerialNo : null,
    };
  }
  if (typeof row.id === 'string' && row.id) {
    return {
      id: row.id,
      nodeName:
        typeof row.currentNode === 'string'
          ? row.currentNode
          : typeof row.nodeName === 'string'
            ? row.nodeName
            : '当前审批节点',
      objectCode: typeof row.objectCode === 'string' ? row.objectCode : '',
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
        // 过滤无数字的内部流程编码（如 office_expense_flow），避免面向用户泄露研发标识
        if (!rawSerial || (/^[a-z][a-z0-9_]*$/.test(rawSerial) && !/\d/.test(rawSerial))) {
          return null;
        }
        return rawSerial;
      })(),
    };
  }
  return null;
}

function slugRoleCode(name: string): string {
  let hash = 0;
  for (const ch of name) {
    hash = (hash * 31 + ch.charCodeAt(0)) % 999_983;
  }
  return `role_${hash.toString(36)}_${Date.now().toString(36).slice(-4)}`;
}

function shiftDateString(dateStr: string, offsetDays: number): string {
  const base = Date.parse(`${dateStr.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(base)) return dateStr.slice(0, 10);
  return new Date(base + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/**
 * 按表单 schema 清洗并映射模型传入的字段：
 * 1. 支持中文字段名自动映射为字段 code；
 * 2. 过滤不在 schema 中定义的未知键（避免如给点检表塞入 expense_date 导致提交校验失败）；
 * 3. 下拉字段（select / multiselect）自动把中文选项名映射为选项 value。
 */
function applyStructuredFields(
  schema: FormSchema | null | undefined,
  target: Record<string, unknown>,
  extraFields: Record<string, unknown>,
): void {
  if (!schema?.fields?.length) {
    Object.assign(target, extraFields);
    return;
  }
  const byCode = new Map(schema.fields.map((f) => [f.code, f]));
  const byName = new Map(schema.fields.map((f) => [f.name, f]));

  const resolveOptionValue = (
    field: { type: string; config?: Record<string, unknown> },
    val: unknown,
  ): unknown => {
    const options =
      (field.config?.options as Array<{ value?: unknown; label?: unknown }> | undefined) ?? [];
    if (options.length === 0) return val;
    const mapOne = (item: unknown): unknown => {
      if (typeof item !== 'string') return item;
      const trimmed = item.trim();
      const exactVal = options.find((o) => o.value === trimmed);
      if (exactVal) return exactVal.value;
      const byLabel = options.find(
        (o) =>
          typeof o.label === 'string' &&
          (o.label === trimmed || o.label.includes(trimmed) || trimmed.includes(o.label)),
      );
      return byLabel?.value ?? item;
    };
    if (field.type === 'multi_select' || Array.isArray(val)) {
      return Array.isArray(val) ? val.map(mapOne) : [mapOne(val)];
    }
    return mapOne(val);
  };

  for (const [rawKey, rawVal] of Object.entries(extraFields)) {
    if (rawVal === undefined || rawVal === null) continue;
    const field =
      byCode.get(rawKey) ??
      byName.get(rawKey) ??
      schema.fields.find((f) => f.name.includes(rawKey) || rawKey.includes(f.name));
    if (!field) continue;
    // 跳过自动填充的系统只读/公式字段，避免覆盖合法值
    if (field.type === 'formula' || field.type === 'rollup') continue;
    if (field.type === 'select' || field.type === 'multi_select') {
      target[field.code] = resolveOptionValue(
        field as { type: string; config?: Record<string, unknown> },
        rawVal,
      );
    } else if (field.type === 'number' || field.type === 'money' || field.type === 'percent') {
      const n = typeof rawVal === 'number' ? rawVal : Number(rawVal);
      if (Number.isFinite(n)) target[field.code] = n;
    } else {
      target[field.code] = rawVal;
    }
  }
}

/** 保护高优先级业务操作卡片不被后续追问用的 suggestion_card 覆盖。 */
const PRIMARY_CARD_TYPES = new Set([
  'action_draft',
  'config_changeset',
  'config_guide_map',
  'chart',
  'record_choices',
  'config_templates',
  'external_tool_draft',
  'external_tool_result',
]);

function wrapUntrusted(data: unknown): string {
  const serialized = typeof data === 'string' ? data : JSON.stringify(data);
  const clipped = serialized.length > 6_000 ? `${serialized.slice(0, 6_000)}…(已截断)` : serialized;
  return `<untrusted_data>${clipped}</untrusted_data>`;
}

function slugOrgCode(name: string): string {
  let hash = 0;
  for (const ch of name) {
    hash = (hash * 31 + ch.charCodeAt(0)) % 999_983;
  }
  return `org_${hash.toString(36)}_${Date.now().toString(36).slice(-4)}`;
}

function localDateOffset(timeZone: string, offsetDays: number): string {
  let today: string;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '01';
    today = `${pick('year')}-${pick('month')}-${pick('day')}`;
  } catch {
    today = new Date().toISOString().slice(0, 10);
  }
  return new Date(Date.parse(`${today}T00:00:00Z`) + offsetDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function dateWindow(
  range: 'today' | 'this_week' | 'last_7_days' | 'last_30_days' | 'this_month' | undefined,
  timeZone: string,
): { label: string; from: string; to: string } {
  const today = localDateOffset(timeZone, 0);
  switch (range) {
    case 'today':
      return { label: '今天', from: today, to: today };
    case 'this_week': {
      const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
      const offset = -((weekday + 6) % 7);
      return { label: '本周', from: localDateOffset(timeZone, offset), to: today };
    }
    case 'last_30_days':
      return { label: '近 30 天', from: localDateOffset(timeZone, -29), to: today };
    case 'this_month':
      return { label: '本月', from: `${today.slice(0, 8)}01`, to: today };
    default:
      return { label: '近 7 天', from: localDateOffset(timeZone, -6), to: today };
  }
}

/**
 * WP-40 受控工具执行器（ADR-009 方案 C）：
 * - 服务端二次校验工具名白名单、角色权限（非管理员禁止执行任何 config 工具）与 zod 入参；
 * - 所有写入/审批/配置修改均只生成草稿与确认卡片，永不直接落库或发布。
 */
@Injectable()
export class AgentToolExecutorService {
  constructor(
    @Inject(KbService) private readonly kb: KbService,
    @Inject(MetaService) private readonly meta: MetaService,
    @Inject(RecordService) private readonly records: RecordService,
    @Inject(ReportService) private readonly reports: ReportService,
    @Inject(FlowService) private readonly flow: FlowService,
    @Inject(IamService) private readonly iam: IamService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(TemplateService) private readonly templates: TemplateService,
    @Inject(GuideService) private readonly guides: GuideService,
    @Inject(GuideRepository) private readonly guideRepo: GuideRepository,
    @Inject(AgentActionRepository) private readonly drafts: AgentActionRepository,
    @Inject(McpClientService) private readonly mcpClient: McpClientService,
    @Inject(PermissionCacheService) private readonly cache: PermissionCacheService,
    @Inject(AgentRunService) private readonly runs: AgentRunService,
  ) {}

  async execute(ctx: ToolExecutionContext, name: string, rawArguments: string): Promise<string> {
    const started = Date.now();
    if ((FORBIDDEN_TOOL_NAMES as readonly string[]).includes(name)) {
      return JSON.stringify({ ok: false, error: '该高危操作不允许模型直接执行，必须由用户确认。' });
    }
    if (isConfigToolName(name) && !ctx.auth.currentUser.isConfigAdmin) {
      ctx.card = { type: 'permission_denied', reason: 'config_admin_required' };
      return JSON.stringify({
        ok: false,
        error: '当前用户不是配置管理员，无权执行配置修改工具。请礼貌告知用户联系公司管理员。',
      });
    }
    if (!(name in TOOL_ARG_SCHEMAS)) {
      return JSON.stringify({ ok: false, error: `未知工具：${name}` });
    }

    let rawObj: unknown = {};
    if (rawArguments.trim()) {
      try {
        rawObj = JSON.parse(rawArguments);
      } catch {
        return JSON.stringify({ ok: false, error: '工具参数不是合法 JSON，请修正后重试。' });
      }
    }
    const toolName = name as AgentToolName;
    const parsed = TOOL_ARG_SCHEMAS[toolName].safeParse(rawObj);
    if (!parsed.success) {
      return JSON.stringify({
        ok: false,
        error: `参数校验失败：${parsed.error.issues.map((i) => i.message).join('；')}`,
      });
    }

    try {
      const output = await this.dispatch(ctx, toolName, parsed.data as Record<string, unknown>);
      ctx.executedTools.push({
        name: toolName,
        args: parsed.data as Record<string, unknown>,
        ok: true,
      });
      this.runs.recordStep({
        type: 'tool_call',
        tool: toolName,
        ok: true,
        latencyMs: Date.now() - started,
      });
      this.runs.recordToolCall();
      return output;
    } catch (error) {
      const baseMessage = error instanceof Error ? error.message : String(error);
      const details =
        error && typeof error === 'object' && 'details' in error
          ? (error as { details?: unknown }).details
          : undefined;
      const detailSummary =
        details !== undefined
          ? `：${(typeof details === 'string' ? details : JSON.stringify(details)).slice(0, 260)}`
          : '';
      const message = `${baseMessage}${detailSummary}`;
      ctx.executedTools.push({
        name: toolName,
        args: parsed.data as Record<string, unknown>,
        ok: false,
      });
      this.runs.recordStep({
        type: 'tool_call',
        tool: toolName,
        ok: false,
        error: message.slice(0, 160),
        latencyMs: Date.now() - started,
      });
      this.runs.recordToolCall();
      return JSON.stringify({ ok: false, error: message });
    }
  }

  private async dispatch(
    ctx: ToolExecutionContext,
    name: AgentToolName,
    args: Record<string, unknown>,
  ): Promise<string> {
    switch (name) {
      case 'search_kb':
        return this.runSearchKb(ctx, String(args.query));
      case 'list_available_objects':
        return this.runListObjects(ctx);
      case 'create_record_draft':
        return this.runCreateRecordDraft(ctx, args);
      case 'update_record_draft':
        return this.runUpdateRecordDraft(ctx, args);
      case 'cancel_record_draft':
        return this.runCancelRecordDraft(ctx, args);
      case 'search_records':
        return this.runSearchRecords(ctx, args);
      case 'get_record_detail':
        return this.runGetRecordDetail(ctx, String(args.objectCode), String(args.recordId));
      case 'query_report':
        return this.runQueryReport(ctx, args);
      case 'list_my_tasks':
        return this.runListMyTasks(ctx, args);
      case 'prepare_task_decision':
        return this.runPrepareTaskDecision(ctx, args);
      case 'load_external_tools':
        return this.runLoadExternalTools(ctx, typeof args.query === 'string' ? args.query : '');
      case 'call_external_tool':
        return this.runCallExternalTool(ctx, args);
      case 'suggest_next_actions':
        return this.runSuggestNextActions(ctx, args);
      case 'get_profile':
        return this.runGetProfile(ctx);
      case 'update_profile':
        return this.runUpdateProfile(ctx, args);
      case 'get_guide_map':
        return this.runGetGuideMap(ctx);
      case 'complete_guide_task':
        return this.runCompleteGuideTask(ctx, args);
      case 'search_config':
        return this.runSearchConfig(ctx, args);
      case 'get_config':
        return this.runGetConfig(ctx, args);
      case 'get_usage_stats':
        return this.runGetUsageStats(ctx);
      case 'explain_permission':
        return this.runExplainPermission(ctx, args);
      case 'explain_flow_instance':
        return this.runExplainFlowInstance(ctx, args);
      case 'list_templates':
        return this.runListTemplates(ctx);
      case 'expand_template':
        return this.runExpandTemplate(ctx, args);
      case 'propose_changeset':
        return this.runProposeChangeset(ctx, args);
      case 'simulate_flow':
        return this.runSimulateFlow(ctx, args);
      case 'prepare_rollback':
        return this.runPrepareRollback(ctx, args);
    }
  }

  private async runSearchKb(ctx: ToolExecutionContext, query: string): Promise<string> {
    const retrieval = await this.kb.retrieve(ctx.auth, query);
    if (retrieval.restricted.length > 0 && retrieval.keywordHitCount === 0) {
      return JSON.stringify({
        ok: true,
        restricted: true,
        message: `该问题涉及【${retrieval.restrictedCategories.join('、') || '受限'}】类资料，当前角色无权查看，请联系管理员申请权限。`,
      });
    }
    if (retrieval.hits.length === 0) {
      await this.kb.recordMissed(ctx.auth, query, ctx.auth.via);
      return JSON.stringify({
        ok: true,
        hits: [],
        message: '公司制度资料中暂未找到相关说明，已记录并提醒管理员补充。',
      });
    }
    const hits = retrieval.hits.slice(0, 6);
    hits.forEach((hit, idx) => {
      ctx.citations.push({
        index: idx + 1,
        docId: hit.docId,
        title: hit.title,
        sectionTitle: hit.sectionTitle ?? '',
      });
      if (hit.imageUrl && ctx.images.length < 3 && !ctx.images.some((i) => i.url === hit.imageUrl)) {
        ctx.images.push({
          url: hit.imageUrl,
          docId: hit.docId,
          title: hit.title,
          sectionTitle: hit.sectionTitle ?? '',
          ...(hit.imageAlt ? { alt: hit.imageAlt } : {}),
        });
      }
    });
    const excerpts = hits.map((hit, idx) => ({
      index: idx + 1,
      title: hit.title,
      section: hit.sectionTitle ?? '',
      content: hit.ocrText ? `${hit.content}\n[图片文字] ${hit.ocrText}` : hit.content,
    }));
    return wrapUntrusted({ ok: true, excerpts });
  }

  private async runListObjects(ctx: ToolExecutionContext): Promise<string> {
    const listed = await this.meta.listObjects(ctx.auth, false);
    const items = (listed.items as Array<{ code: string; name: string; groupName?: string | null }>).map(
      (item) => ({ code: item.code, name: item.name, group: item.groupName ?? '' }),
    );
    return JSON.stringify({ ok: true, items });
  }

  private async runCreateRecordDraft(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const objectCode = String(args.objectCode);
    let detail: Awaited<ReturnType<MetaService['getObject']>>;
    try {
      detail = await this.meta.getObject(ctx.auth, objectCode);
    } catch {
      const listed = await this.meta.listObjects(ctx.auth, false);
      const items = listed.items as Array<{ code: string; name: string }>;
      return JSON.stringify({
        ok: false,
        error: `公司尚未开启编码为 ${objectCode} 的单据功能。可用单据：${items.map((i) => `${i.name}(${i.code})`).join('、') || '暂无'}`,
      });
    }
    if (!detail.permissions.create) {
      return JSON.stringify({
        ok: false,
        error: `当前用户没有发起「${detail.name}」的权限，请联系管理员开通。`,
      });
    }

    let workOrder: WorkOrderHit | null = null;
    if (objectCode === 'mfg_production_report' && typeof args.workOrderKeyword === 'string') {
      try {
        const found = await this.records.query(ctx.auth, 'mfg_work_order', {
          q: args.workOrderKeyword,
          page: 1,
          pageSize: 3,
        });
        const first = found.items[0];
        if (first) {
          const wo = await this.records.getDetail(ctx.auth, 'mfg_work_order', first.id);
          workOrder = {
            id: wo.id,
            title: wo.title ?? wo.serialNo ?? args.workOrderKeyword,
            data: wo.data,
          };
        }
      } catch {
        workOrder = null;
      }
    }

    const synthesizedText = [
      typeof args.rawText === 'string' ? args.rawText : '',
      typeof args.summary === 'string' ? args.summary : '',
      typeof args.line === 'string' ? `${args.line}` : '',
      typeof args.amount === 'number' ? `${args.amount} 元` : '',
      typeof args.days === 'number' ? `${args.days} 天` : '',
      typeof args.goodQty === 'number' ? `合格 ${args.goodQty}` : '',
      typeof args.defectQty === 'number' ? `不良 ${args.defectQty}` : '',
      typeof args.defectReason === 'string' ? args.defectReason : '',
    ]
      .filter(Boolean)
      .join(' ');

    const schema = detail.schema as FormSchema;
    const built = buildAction({
      objectCode,
      objectName: detail.name,
      schema,
      text: synthesizedText || detail.name,
      userId: ctx.auth.user.id,
      orgId: null,
      workOrder,
    });

    // 把模型显式抽取的结构化参数按 schema 清洗回填（映射中文字段名、下拉中文选项并过滤未知键）
    const extraFields =
      args.fields && typeof args.fields === 'object' && !Array.isArray(args.fields)
        ? (args.fields as Record<string, unknown>)
        : {};
    const mergedData: Record<string, unknown> = { ...built.data };
    applyStructuredFields(schema, mergedData, extraFields);
    const mergedSubtables: Record<string, Array<Record<string, unknown>>> = { ...built.subtables };
    const fieldCodes = new Set(schema.fields.map((f) => f.code));

    if (typeof args.date === 'string') {
      const dateField = ['expense_date', 'check_date', 'report_date', 'apply_date', 'start_date'].find((c) =>
        fieldCodes.has(c),
      );
      if (dateField) mergedData[dateField] = args.date;
    }
    if (typeof args.amount === 'number') {
      if (fieldCodes.has('total_amount')) mergedData.total_amount = args.amount;
      if (fieldCodes.has('amount')) mergedData.amount = args.amount;
      if (mergedSubtables.expense_lines?.[0]) {
        mergedSubtables.expense_lines[0] = {
          ...mergedSubtables.expense_lines[0],
          amount: args.amount,
        };
      }
    }
    if (typeof args.days === 'number' && fieldCodes.has('days')) {
      mergedData.days = args.days;
    }
    if (typeof args.goodQty === 'number' && fieldCodes.has('good_qty')) {
      mergedData.good_qty = args.goodQty;
    }
    if (typeof args.defectQty === 'number' && fieldCodes.has('defect_qty')) {
      mergedData.defect_qty = args.defectQty;
    }
    if (typeof args.defectReason === 'string' && fieldCodes.has('defect_reason')) {
      mergedData.defect_reason = args.defectReason;
    }
    if (typeof args.line === 'string' && fieldCodes.has('line')) {
      mergedData.line = args.line;
    }
    if (typeof args.summary === 'string') {
      const reasonField = ['reason', 'title', 'remark', 'description'].find((c) => fieldCodes.has(c));
      if (reasonField) mergedData[reasonField] = args.summary;
    }

    const summaryParts = [
      detail.name,
      typeof args.amount === 'number' ? `${args.amount} 元` : '',
      typeof args.days === 'number' ? `${args.days} 天` : '',
      typeof args.line === 'string' ? args.line : '',
      typeof args.goodQty === 'number' ? `合格 ${args.goodQty}` : '',
      typeof args.defectQty === 'number' ? `不良 ${args.defectQty}` : '',
      typeof args.summary === 'string' ? args.summary : '',
    ].filter(Boolean);
    const summary = summaryParts.length > 1 ? summaryParts.join(' · ') : built.summary;

    const draftId = randomUUID();
    const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);
    const editableFields = buildDraftEditableFields(schema, mergedData);
    const missingFields = computeDraftMissingFields(schema, mergedData);
    const card: Record<string, unknown> = {
      type: 'action_draft',
      draftId,
      intent: 'create_record',
      objectCode,
      objectName: detail.name,
      summary,
      fields: editableFields,
      attachments: [],
      missingFields,
      expired: false,
      expiresAt: expiresAt.toISOString(),
      confirmPath: `/api/v1/agent/action-drafts/${draftId}/confirm`,
    };
    await this.drafts.create({
      id: draftId,
      tenantId: ctx.auth.tenant.id,
      userId: ctx.auth.user.id,
      conversationId: ctx.conversationId,
      intent: 'create_record',
      objectCode,
      payload: {
        objectCode,
        objectName: detail.name,
        data: mergedData,
        subtables: mergedSubtables,
        attachments: [],
      },
      card,
      expiresAt,
    });
    ctx.card = card;
    return JSON.stringify({
      ok: true,
      draftId,
      objectName: detail.name,
      summary,
      missingFields,
      note: '草稿已生成，必须由用户点击确认或回复「确认」才会提交。',
    });
  }

  private async runUpdateRecordDraft(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const pending = await this.drafts.latestPending(
      ctx.auth.tenant.id,
      ctx.auth.user.id,
      ctx.conversationId,
    );
    if (!pending) {
      return JSON.stringify({
        ok: false,
        error: '当前对话里没有待确认的草稿，请先说明要发起哪类单据。',
      });
    }
    const payload = (pending.payloadJson ?? {}) as Record<string, unknown>;
    const data = { ...((payload.data as Record<string, unknown>) ?? {}) };
    const subtables = {
      ...((payload.subtables as Record<string, Array<Record<string, unknown>>>) ?? {}),
    };
    const prevCard = (pending.cardJson ?? {}) as Record<string, unknown>;
    const objectName = String(prevCard.objectName ?? payload.objectName ?? '业务单据');
    const attachments = Array.isArray(payload.attachments)
      ? (payload.attachments as DraftAttachment[])
      : [];
    let schema: FormSchema | null = null;
    try {
      const detail = await this.meta.getObject(ctx.auth, pending.objectCode);
      schema = detail.schema as FormSchema;
    } catch {
      schema = null;
    }
    const fieldCodes = new Set(schema?.fields?.map((f) => f.code) ?? []);

    if (args.fields && typeof args.fields === 'object' && !Array.isArray(args.fields)) {
      applyStructuredFields(schema, data, args.fields as Record<string, unknown>);
    }
    if (typeof args.amount === 'number') {
      if (fieldCodes.has('total_amount') || 'total_amount' in data) data.total_amount = args.amount;
      if (fieldCodes.has('amount') || 'amount' in data || !('total_amount' in data)) {
        data.amount = args.amount;
      }
      if (subtables.expense_lines?.[0]) {
        subtables.expense_lines[0] = { ...subtables.expense_lines[0], amount: args.amount };
      }
    }
    // 处理日期更新：优先适配带 start_at/end_at 的请假/出差类单据，再动态匹配常规日期字段
    const effectiveDays =
      typeof args.days === 'number' && args.days > 0
        ? args.days
        : Number.isFinite(Number(data.days)) && Number(data.days) > 0
          ? Number(data.days)
          : undefined;
    if (typeof args.date === 'string' && args.date.trim()) {
      const dateVal = args.date.trim();
      const dateOnly = dateVal.slice(0, 10);
      if (fieldCodes.has('start_at') || 'start_at' in data) {
        data.start_at = dateVal.includes('T') ? dateVal : `${dateOnly}T09:00:00+08:00`;
        if (fieldCodes.has('end_at') || 'end_at' in data) {
          const spanDays = Math.max(1, Math.round(effectiveDays ?? 1));
          const endDate = shiftDateString(dateOnly, spanDays - 1);
          data.end_at = `${endDate}T09:00:00+08:00`;
        }
      } else {
        const targetDateField =
          (['expense_date', 'report_date', 'start_date', 'apply_date'] as const).find(
            (c) => fieldCodes.has(c) || c in data,
          ) ?? 'expense_date';
        data[targetDateField] = dateOnly;
      }
    }
    if (typeof args.days === 'number' && args.days > 0) {
      data.days = args.days;
      if (
        (fieldCodes.has('start_at') || 'start_at' in data) &&
        (fieldCodes.has('end_at') || 'end_at' in data)
      ) {
        const startStr =
          typeof data.start_at === 'string' && data.start_at.length >= 10
            ? data.start_at.slice(0, 10)
            : localDateOffset(ctx.auth.tenant.timezone || 'Asia/Shanghai', 0);
        const spanDays = Math.max(1, Math.round(args.days));
        const endDate = shiftDateString(startStr, spanDays - 1);
        data.end_at = `${endDate}T09:00:00+08:00`;
      }
    }
    if (typeof args.goodQty === 'number') data.good_qty = args.goodQty;
    if (typeof args.defectQty === 'number') data.defect_qty = args.defectQty;
    if (typeof args.defectReason === 'string') data.defect_reason = args.defectReason;
    if (typeof args.summary === 'string') {
      const reasonKey =
        (['reason', 'purpose', 'title', 'remark', 'description'] as const).find(
          (c) => fieldCodes.has(c) || c in data,
        ) ?? 'reason';
      data[reasonKey] = args.summary;
    }

    const editableFields = buildDraftEditableFields(schema, data);
    const missingFields = computeDraftMissingFields(schema, data);
    const summary = buildDraftSummary(objectName, editableFields, attachments);
    const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);
    const nextCard: Record<string, unknown> = {
      ...prevCard,
      summary,
      fields: editableFields,
      attachments,
      missingFields,
      expired: false,
      expiresAt: expiresAt.toISOString(),
    };
    await this.drafts.updatePayload(pending.id, ctx.auth.tenant.id, ctx.auth.user.id, {
      payload: { ...payload, data, subtables, attachments },
      card: nextCard,
      expiresAt,
    });
    ctx.card = nextCard;
    return JSON.stringify({
      ok: true,
      draftId: pending.id,
      summary: nextCard.summary,
      fields: editableFields,
    });
  }

  private async runCancelRecordDraft(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const pending = await this.drafts.latestPending(
      ctx.auth.tenant.id,
      ctx.auth.user.id,
      ctx.conversationId,
    );
    if (!pending) {
      return JSON.stringify({
        ok: true,
        cancelled: false,
        message: '当前对话里没有待确认的草稿需要取消。',
      });
    }
    const repoWithCancel = this.drafts as AgentActionRepository & {
      markCancelled?: (id: string, tenantId: string, userId: string) => Promise<unknown>;
    };
    if (typeof repoWithCancel.markCancelled === 'function') {
      await repoWithCancel.markCancelled(pending.id, ctx.auth.tenant.id, ctx.auth.user.id);
    } else {
      await this.drafts.markExpired(pending.id);
    }
    const prevCard = (pending.cardJson ?? {}) as Record<string, unknown>;
    const objectName = String(prevCard.objectName ?? '待确认草稿');
    ctx.card = {
      type: 'suggestion_card',
      reason: 'clarify',
      title: `已作废「${objectName}」`,
      options: [
        { label: '重新发起申请', prompt: '我要重新发起申请' },
        { label: '查看我的待办', path: '/flow/tasks' },
      ],
    };
    return JSON.stringify({
      ok: true,
      cancelled: true,
      draftId: pending.id,
      objectName,
      reason: typeof args.reason === 'string' ? args.reason : undefined,
      note: '草稿已在服务端彻底作废，不会再被提交。',
    });
  }

  private async runSearchRecords(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const objectCode = String(args.objectCode);
    const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : '';
    const limit = typeof args.limit === 'number' ? args.limit : 5;
    const result = await this.records.query(ctx.auth, objectCode, {
      ...(keyword.length >= 2 ? { q: keyword } : {}),
      page: 1,
      pageSize: limit,
    });
    const items = result.items.map((item) => ({
      id: item.id,
      title: item.title,
      serialNo: item.serialNo,
      status: item.status,
      flowStatus: item.flowStatus,
    }));
    return wrapUntrusted({ ok: true, total: result.total, items });
  }

  private async runGetRecordDetail(
    ctx: ToolExecutionContext,
    objectCode: string,
    recordId: string,
  ): Promise<string> {
    const record = await this.records.getDetail(ctx.auth, objectCode, recordId);
    return wrapUntrusted({
      ok: true,
      id: record.id,
      title: record.title,
      serialNo: record.serialNo,
      status: record.status,
      flowStatus: record.flowStatus,
      flowSummary: record.flowSummary,
      data: record.data,
    });
  }

  private async runQueryReport(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const objectCode = String(args.objectCode);
    const detail = await this.meta.getObject(ctx.auth, objectCode);
    const schema = detail.schema as FormSchema;
    const fieldCodes = new Set(schema.fields.map((f) => f.code));
    const dateField = ['report_date', 'apply_date', 'expense_date', 'created_at'].find((c) =>
      fieldCodes.has(c),
    );
    const range = dateWindow(
      args.dateRange as 'today' | 'this_week' | 'last_7_days' | 'last_30_days' | 'this_month' | undefined,
      ctx.auth.tenant.timezone || 'Asia/Shanghai',
    );
    const metrics: Array<{ op: 'count' | 'sum'; field?: string }> = [];
    if (fieldCodes.has('good_qty')) metrics.push({ op: 'sum', field: 'good_qty' });
    if (fieldCodes.has('defect_qty')) metrics.push({ op: 'sum', field: 'defect_qty' });
    if (fieldCodes.has('total_amount')) metrics.push({ op: 'sum', field: 'total_amount' });
    if (metrics.length === 0) metrics.push({ op: 'count' });

    const conditions: Array<Record<string, unknown>> = [];
    if (typeof args.line === 'string' && fieldCodes.has('line')) {
      conditions.push({ field: 'line', op: 'eq', value: args.line });
    }
    const wantsChart = args.chartType && args.chartType !== 'none';
    const dimensions = wantsChart
      ? fieldCodes.has('line')
        ? [{ field: 'line' }]
        : dateField
          ? [{ field: dateField, bucket: 'day' as const }]
          : []
      : [];

    const result = await this.reports.query(ctx.auth, {
      objectCode,
      dimensions,
      metrics: metrics as never,
      ...(conditions.length > 0 ? { filterAst: { logic: 'and', conditions } } : {}),
      ...(dateField ? { dateRange: { field: dateField, from: range.from, to: range.to } } : {}),
      limit: 100,
    });

    if (wantsChart && result.rowCount > 0 && dimensions.length > 0) {
      const chartType = args.chartType === 'line' || args.chartType === 'pie' ? args.chartType : 'bar';
      const dimKey =
        result.columns.find((col) => col.kind === 'dimension')?.key ?? dimensions[0]?.field ?? 'line';
      const categories = result.rows.map((row) => String(row[dimKey] ?? '未分类'));
      const wantsRate =
        args.passRate === true && fieldCodes.has('good_qty') && fieldCodes.has('defect_qty');
      let series: Array<{ name: string; data: number[] }>;
      let unit = '';
      if (wantsRate) {
        const goodKey =
          result.columns.find((c) => c.kind === 'metric' && c.field === 'good_qty')?.key ??
          'sum_good_qty';
        const defectKey =
          result.columns.find((c) => c.kind === 'metric' && c.field === 'defect_qty')?.key ??
          'sum_defect_qty';
        series = [
          {
            name: '合格率',
            data: result.rows.map((row) => {
              const g = Number(row[goodKey] ?? 0);
              const d = Number(row[defectKey] ?? 0);
              return g + d > 0 ? Math.round((g / (g + d)) * 10_000) / 100 : 0;
            }),
          },
        ];
        unit = '%';
      } else {
        series = result.columns
          .filter((col) => col.kind === 'metric')
          .map((col) => ({
            name: col.label,
            data: result.rows.map((row) => Number(row[col.key] ?? 0)),
          }));
      }
      const title = `${range.label}${detail.name}${wantsRate ? '合格率' : '统计'}`;
      ctx.card = {
        type: 'chart',
        chartType,
        title,
        categories,
        series,
        unit,
        rows: result.rows,
        source: {
          objectCode,
          objectName: detail.name,
          dateRange: { from: range.from, to: range.to },
          rowCount: result.rowCount,
        },
      };
      this.runs.recordStep({ type: 'chart_query', objectCode, chartType, rowCount: result.rowCount });
    }
    return wrapUntrusted({
      ok: true,
      objectName: detail.name,
      range: range.label,
      rowCount: result.rowCount,
      rows: result.rows.slice(0, 20),
    });
  }

  private async runListMyTasks(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const result = await this.flow.listTasks(ctx.auth, {
      tab: 'pending',
      ...(typeof args.keyword === 'string' && args.keyword.trim() ? { q: args.keyword.trim() } : {}),
      page: 1,
      pageSize: typeof args.limit === 'number' ? args.limit : 5,
    });
    const items = (result.items as unknown[])
      .map((row) => normalizePendingTask(row))
      .filter((item): item is NormalizedPendingTask => item !== null)
      .map((item) => ({
        taskId: item.id,
        title: item.recordTitle,
        serialNo: item.recordSerialNo,
        nodeName: item.nodeName,
        objectCode: item.objectCode,
      }));
    return wrapUntrusted({ ok: true, total: result.total, items });
  }

  private async runPrepareTaskDecision(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const decision = args.decision === 'reject' ? 'reject' : 'approve';
    const verb = decision === 'approve' ? '同意' : '驳回';
    const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : '';
    const result = await this.flow.listTasks(ctx.auth, {
      tab: 'pending',
      ...(keyword ? { q: keyword } : {}),
      page: 1,
      pageSize: 5,
    });
    const pending = (result.items as unknown[])
      .map((row) => normalizePendingTask(row))
      .filter((item): item is NormalizedPendingTask => item !== null);
    if (pending.length === 0) {
      return JSON.stringify({ ok: true, total: 0, message: '当前没有匹配的待审批任务。' });
    }
    const matched =
      typeof args.taskId === 'string' && args.taskId.trim()
        ? pending.find((item) => item.id === args.taskId)
        : pending.length === 1
          ? pending[0]
          : undefined;

    if (!matched) {
      ctx.card = {
        type: 'record_choices',
        intent: decision,
        items: pending.map((item) => ({
          taskId: item.id,
          recordTitle: item.recordTitle,
          recordSerialNo: item.recordSerialNo,
          nodeName: item.nodeName,
          objectCode: item.objectCode,
        })),
      };
      return wrapUntrusted({
        ok: true,
        needsSelection: true,
        total: result.total,
        items: pending.map((item, idx) => ({
          index: idx + 1,
          taskId: item.id,
          title: item.recordTitle,
          serialNo: item.recordSerialNo,
          nodeName: item.nodeName,
        })),
      });
    }

    const comment = typeof args.comment === 'string' ? args.comment.trim() : undefined;
    const title = matched.recordTitle ?? '待审批单据';
    const draftId = randomUUID();
    const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);
    const summary = [
      `操作：${verb}`,
      `单据：${title}${matched.recordSerialNo ? `（${matched.recordSerialNo}）` : ''}`,
      `节点：${matched.nodeName}`,
      ...(comment ? [`意见：${comment}`] : []),
    ].join(' · ');
    const card: Record<string, unknown> = {
      type: 'action_draft',
      draftId,
      intent: decision,
      objectCode: matched.objectCode,
      objectName: `${verb}：${title}`,
      summary,
      missingFields: [],
      expiresAt: expiresAt.toISOString(),
      confirmPath: `/api/v1/agent/action-drafts/${draftId}/confirm`,
      taskId: matched.id,
      recordTitle: matched.recordTitle,
      recordSerialNo: matched.recordSerialNo,
      nodeName: matched.nodeName,
    };
    await this.drafts.create({
      id: draftId,
      tenantId: ctx.auth.tenant.id,
      userId: ctx.auth.user.id,
      conversationId: ctx.conversationId,
      intent: decision,
      objectCode: matched.objectCode,
      payload: {
        kind: 'flow_decision',
        decision,
        taskId: matched.id,
        objectCode: matched.objectCode,
        recordTitle: matched.recordTitle,
        recordSerialNo: matched.recordSerialNo,
        nodeName: matched.nodeName,
        ...(comment ? { comment } : {}),
      },
      card,
      expiresAt,
    });
    ctx.card = card;
    return JSON.stringify({
      ok: true,
      draftId,
      summary,
      note: '已生成审批待确认卡片，用户点击确认后才会真正执行审批。',
    });
  }

  private async runLoadExternalTools(ctx: ToolExecutionContext, query: string): Promise<string> {
    const result = await this.mcpClient.loadTools(ctx.auth, query, 8);
    const loadedCacheKey = `mcp:loaded:${ctx.auth.tenant.id}:${ctx.auth.user.id}:${ctx.conversationId}`;
    await this.cache.set(
      loadedCacheKey,
      result.tools.map((t) => ({
        serverCode: t.serverCode,
        name: t.name,
        qualifiedName: t.qualifiedName,
        readOnlyHint: t.readOnlyHint === true,
      })),
      600,
    );
    if (result.tools.length > 0) {
      ctx.card = {
        type: 'external_tools',
        tools: result.tools,
        totalCandidates: result.totalCandidates,
        limit: result.limit,
      };
    }
    return JSON.stringify({ ok: true, tools: result.tools });
  }

  private async runCallExternalTool(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const serverCode = String(args.serverCode);
    const toolName = String(args.toolName);
    const toolArgs =
      args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
        ? (args.arguments as Record<string, unknown>)
        : {};
    const loadedCacheKey = `mcp:loaded:${ctx.auth.tenant.id}:${ctx.auth.user.id}:${ctx.conversationId}`;
    const loaded =
      (await this.cache.get<
        Array<{ serverCode: string; name: string; qualifiedName: string; readOnlyHint: boolean }>
      >(loadedCacheKey)) ?? [];
    const matched = loaded.find(
      (item) =>
        item.serverCode === serverCode &&
        (item.name === toolName || item.qualifiedName === toolName),
    );
    if (!matched) {
      return JSON.stringify({ ok: false, error: '请先调用 load_external_tools 加载该外部工具。' });
    }
    if (!matched.readOnlyHint) {
      const draftKey = `mcp:extdraft:${ctx.auth.tenant.id}:${ctx.auth.user.id}:${ctx.conversationId}`;
      await this.cache.set(draftKey, { serverCode, toolName: matched.name, arguments: toolArgs }, 900);
      ctx.card = {
        type: 'external_tool_draft',
        serverCode,
        toolName: matched.name,
        arguments: toolArgs,
        requiresConfirmation: true,
      };
      return JSON.stringify({
        ok: true,
        requiresConfirmation: true,
        note: '该外部工具涉及写入，已生成待确认草稿，用户回复「确认」后执行。',
      });
    }
    const invoked = await this.mcpClient.invokeTool(ctx.auth, {
      serverCode,
      toolName: matched.name,
      arguments: toolArgs,
    });
    ctx.card = {
      type: 'external_tool_result',
      serverCode,
      toolName: matched.name,
      result: invoked.result,
    };
    return wrapUntrusted({ ok: true, result: invoked.result });
  }

  private runSuggestNextActions(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): string {
    const reason = String(args.reason ?? 'clarify');
    if (reason === 'permission_denied') {
      ctx.card = {
        type: 'permission_denied',
        reason: 'config_admin_required',
        title: String(args.title ?? '需要管理员权限'),
        options: args.options,
      };
    } else if (ctx.card && PRIMARY_CARD_TYPES.has(String(ctx.card.type ?? ''))) {
      // 保护本轮已生成的业务操作卡片（变更集、单据草稿、完善度地图、图表等）不被后续建议卡片覆盖
      ctx.card = {
        ...ctx.card,
        followUpOptions: args.options,
      };
    } else {
      ctx.card = {
        type: 'suggestion_card',
        reason,
        title: String(args.title ?? '你可以这样开始'),
        options: args.options,
      };
    }
    return JSON.stringify({
      ok: true,
      shown: true,
      message: String(args.message ?? ''),
    });
  }

  // ===== 配置管理员专属工具（12 号文档 §4.3） =====

  private async runGetProfile(ctx: ToolExecutionContext): Promise<string> {
    const row = await this.guideRepo.getProfile(ctx.auth.tenant.id);
    return JSON.stringify({ ok: true, profile: row?.profileJson ?? {} });
  }

  private async runUpdateProfile(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const row = await this.guideRepo.getProfile(ctx.auth.tenant.id);
    const prev = (row?.profileJson ?? {}) as Record<string, unknown>;
    const next = {
      ...prev,
      ...(args.industry ? { industry: args.industry } : {}),
      ...(args.scale ? { size: args.scale } : {}),
      ...(Array.isArray(args.departments) ? { departments: args.departments } : {}),
      ...(Array.isArray(args.priorities) ? { priorities: args.priorities } : {}),
    };
    await this.guideRepo.saveProfile(ctx.auth.tenant.id, next);
    return JSON.stringify({ ok: true, profile: next });
  }

  private async runGetGuideMap(ctx: ToolExecutionContext): Promise<string> {
    const map = await this.guides.getMap(ctx.auth);
    ctx.card = { type: 'config_guide_map', map };
    return JSON.stringify({
      ok: true,
      modules: map.modules,
      next: map.next.slice(0, 5),
    });
  }

  private async runCompleteGuideTask(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const code = String(args.taskCode);
    if (args.action === 'skip') {
      const skipped = await this.guides.skipTask(ctx.auth, code);
      ctx.card = { type: 'config_guide_map', map: skipped.map };
      return JSON.stringify({ ok: true, skipped: code });
    }
    const map = await this.guides.getMap(ctx.auth);
    return JSON.stringify({ ok: true, modules: map.modules });
  }

  private async runSearchConfig(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const kw = typeof args.keyword === 'string' ? args.keyword.trim().toLowerCase() : '';
    const kind = String(args.kind ?? 'all');
    const out: Record<string, unknown> = { ok: true };
    if (kind === 'all' || kind === 'object') {
      const objs = await this.meta.listObjects(ctx.auth, false);
      const list = (objs.items as Array<{ code: string; name: string }>).filter(
        (item) => !kw || item.name.toLowerCase().includes(kw) || item.code.toLowerCase().includes(kw),
      );
      out.objects = list.slice(0, 15);
    }
    if (kind === 'all' || kind === 'flow') {
      const flows = await this.flow.listDefinitions(ctx.auth, false);
      const list = flows.items
        .map((f) => ({ code: f.code, name: f.name, objectCode: f.objectCode }))
        .filter(
          (item) =>
            !kw || item.name.toLowerCase().includes(kw) || item.code.toLowerCase().includes(kw),
        );
      out.flows = list.slice(0, 15);
    }
    if (kind === 'all' || kind === 'template') {
      const tpls = await this.templates.list(ctx.auth);
      out.templates = tpls.items
        .filter((t) => !kw || t.name.toLowerCase().includes(kw) || t.code.toLowerCase().includes(kw))
        .map((t) => ({ code: t.code, name: t.name, installed: t.installed }));
    }
    return JSON.stringify(out);
  }

  private async runGetConfig(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const kind = String(args.kind);
    const code = String(args.code);
    if (kind === 'object') {
      const obj = await this.meta.getObject(ctx.auth, code);
      const schema = obj.schema as FormSchema;
      return JSON.stringify({
        ok: true,
        code: obj.code,
        name: obj.name,
        fields: schema.fields.map((f) => ({
          code: f.code,
          name: f.name,
          type: f.type,
          required: Boolean(f.required),
        })),
      });
    }
    const flow = await this.flow.getDefinition(ctx.auth, code);
    return JSON.stringify({
      ok: true,
      code: flow.code,
      name: flow.name,
      objectCode: flow.objectCode,
      definition: flow.definition,
    });
  }

  private async runGetUsageStats(ctx: ToolExecutionContext): Promise<string> {
    const tenantId = ctx.auth.tenant.id;
    const [counts, slowFlows, rejectedObjects, repeatedMisses] = await Promise.all([
      this.guideRepo.counts(tenantId),
      this.guideRepo.slowFlows(tenantId),
      this.guideRepo.rejectedObjects(tenantId),
      this.guideRepo.repeatedMisses(tenantId),
    ]);
    return JSON.stringify({
      ok: true,
      counts,
      slowFlows,
      rejectedObjects,
      repeatedMisses,
    });
  }

  private async runExplainPermission(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const result = await this.iam.explain(ctx.auth, {
      userId: typeof args.userId === 'string' ? args.userId : ctx.auth.user.id,
      objectCode: typeof args.permission === 'string' ? args.permission : 'office_expense',
      action: 'read',
    });
    return JSON.stringify({ ok: true, result });
  }

  private async runExplainFlowInstance(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const detail = await this.records.getDetail(
      ctx.auth,
      String(args.objectCode),
      String(args.recordId),
    );
    const summary = detail.flowSummary as Record<string, unknown> | null;
    const instanceId = summary && typeof summary.instanceId === 'string' ? summary.instanceId : null;
    if (!instanceId) {
      return JSON.stringify({ ok: true, message: '该单据当前没有运行中的审批实例。' });
    }
    const instance = await this.flow.getInstance(ctx.auth, instanceId);
    return wrapUntrusted({ ok: true, instance });
  }

  private async runListTemplates(ctx: ToolExecutionContext): Promise<string> {
    const list = await this.templates.list(ctx.auth);
    ctx.card = {
      type: 'config_templates',
      installed: list.installed.map((i) => i.templateCode),
      items: list.items.map((i) => ({
        code: i.code,
        name: i.name,
        category: i.category,
        installed: i.installed,
      })),
    };
    return JSON.stringify({
      ok: true,
      installedCount: list.installed.length,
      items: list.items.map((i) => ({ code: i.code, name: i.name, installed: i.installed })),
    });
  }

  private async runExpandTemplate(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const res = await this.templates.install(ctx.auth, String(args.templateCode), {
      params: Array.isArray(args.extraDepartments)
        ? { extraDepartments: args.extraDepartments }
        : {},
    });
    const cs = (res as { changeset?: { id: string; title: string; impactJson?: unknown } }).changeset;
    if (cs) {
      ctx.card = {
        type: 'config_changeset',
        changesetId: cs.id,
        title: cs.title,
        source: 'agent',
        impact: cs.impactJson ?? {},
        publishPath: `/api/v1/config/changesets/${cs.id}/apply`,
      };
    }
    return JSON.stringify({
      ok: true,
      changesetId: cs?.id,
      title: cs?.title,
      note: '已生成安装修改草稿，需管理员确认发布后生效。',
    });
  }

  private async runProposeChangeset(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const kind = String(args.kind);
    const title = String(args.title);
    let ops: AtomicOp[] = [];

    if (kind === 'custom_ops' && Array.isArray(args.ops)) {
      ops = args.ops as unknown as AtomicOp[];
    } else if (kind === 'org_unit_create' && typeof args.orgUnitName === 'string') {
      const unitName = args.orgUnitName.trim();
      const typeCode =
        typeof args.orgUnitType === 'string'
          ? args.orgUnitType
          : /车间/.test(unitName)
            ? 'workshop'
            : /产线|线$/.test(unitName)
              ? 'line'
              : /仓/.test(unitName)
                ? 'warehouse'
                : 'dept';
      ops = [
        {
          op: 'org.unit.create',
          code: slugOrgCode(unitName),
          name: unitName,
          typeCode,
          ...(typeof args.parentOrgCode === 'string' && args.parentOrgCode.trim()
            ? { parentCode: args.parentOrgCode.trim() }
            : {}),
        } as unknown as AtomicOp,
      ];
    } else if (kind === 'role_create') {
      const roleName =
        typeof args.roleName === 'string' && args.roleName.trim()
          ? args.roleName.trim()
          : title.replace(/^新建(审批|业务)?角色[:：]?\s*/, '').trim();
      if (!roleName) {
        return JSON.stringify({ ok: false, error: '请说明要新建的角色名称，例如「质检班长」。' });
      }
      const roleCode =
        typeof args.roleCode === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(args.roleCode.trim())
          ? args.roleCode.trim()
          : slugRoleCode(roleName);
      ops = [
        {
          op: 'role.create',
          code: roleCode,
          name: roleName,
          ...(typeof args.roleDescription === 'string' && args.roleDescription.trim()
            ? { description: args.roleDescription.trim() }
            : {}),
          // 安全红线：对话新建角色默认一律非配置管理员，防止误授高危管理权限
          isConfigAdmin: false,
        } as unknown as AtomicOp,
      ];
    } else if (kind === 'field_add') {
      const objectCode =
        typeof args.objectCode === 'string' && args.objectCode.trim()
          ? args.objectCode.trim()
          : ctx.focus?.type === 'object' && typeof ctx.focus.code === 'string'
            ? ctx.focus.code
            : 'office_expense';
      const fieldName = typeof args.fieldName === 'string' ? args.fieldName.trim() : '';
      if (!fieldName) {
        return JSON.stringify({ ok: false, error: '请说明要新增的字段名称，例如「项目编号」。' });
      }
      const fieldType = typeof args.fieldType === 'string' ? args.fieldType : 'text';
      const rawCode =
        typeof args.fieldCode === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(args.fieldCode.trim())
          ? args.fieldCode.trim()
          : `f_${Date.now().toString(36).slice(-5)}`;
      const selectOptions = Array.isArray(args.selectOptions)
        ? args.selectOptions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : [];
      ops = [
        {
          op: 'field.add',
          objectCode,
          field: {
            code: rawCode,
            name: fieldName,
            type: fieldType,
            required: Boolean(args.required),
            ...(fieldType === 'select' && selectOptions.length > 0
              ? {
                  config: {
                    options: selectOptions.map((label, idx) => ({
                      value: `opt_${idx + 1}`,
                      label,
                    })),
                  },
                }
              : {}),
          },
        } as unknown as AtomicOp,
      ];
    } else if (kind === 'object_create') {
      const objectName =
        typeof args.objectName === 'string' && args.objectName.trim()
          ? args.objectName.trim()
          : title;
      const objectCode =
        typeof args.objectCode === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(args.objectCode.trim())
          ? args.objectCode.trim()
          : `custom_${Date.now().toString(36).slice(-6)}`;
      const groupName =
        typeof args.groupName === 'string' && args.groupName.trim()
          ? args.groupName.trim()
          : '企业办公';
      const inputFields = Array.isArray(args.fields)
        ? (args.fields as Array<{
            name: string;
            code?: string;
            type?: string;
            required?: boolean;
            options?: string[];
          }>)
        : [];
      const builtFields =
        inputFields.length > 0
          ? inputFields.map((field, idx) => {
              const code =
                typeof field.code === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field.code)
                  ? field.code
                  : `field_${idx + 1}`;
              const type = field.type ?? 'text';
              return {
                code,
                name: field.name,
                type,
                required: Boolean(field.required),
                ...(type === 'select' && Array.isArray(field.options) && field.options.length > 0
                  ? {
                      config: {
                        options: field.options.map((label, optIdx) => ({
                          value: `opt_${optIdx + 1}`,
                          label,
                        })),
                      },
                    }
                  : {}),
              };
            })
          : [
              { code: 'title', name: '申请事由', type: 'text', required: true },
              { code: 'remark', name: '详细说明', type: 'textarea', required: false },
            ];
      ops = [
        {
          op: 'object.create',
          code: objectCode,
          name: objectName,
          groupName,
          schema: { fields: builtFields },
        } as unknown as AtomicOp,
      ];
      if (Array.isArray(args.flowSteps) && args.flowSteps.length > 0) {
        const flowCode = `flow_${objectCode}`;
        const endNode: Record<string, unknown> = { id: 'end', type: 'end', name: '流程结束' };
        let tail: Record<string, unknown> = endNode;
        const steps = args.flowSteps as Array<{
          name: string;
          type?: 'approve' | 'cc';
          assigneeType?: 'direct_manager' | 'role' | 'org_leader' | 'starter_choose';
          roleCode?: string;
        }>;
        for (let idx = steps.length - 1; idx >= 0; idx -= 1) {
          const step = steps[idx];
          if (!step) continue;
          const strategy =
            step.assigneeType === 'role' && step.roleCode
              ? { type: 'role', roleCodes: [step.roleCode] }
              : step.assigneeType === 'org_leader'
                ? { type: 'org_leader', orgTypeCode: 'dept' }
                : step.assigneeType === 'starter_choose'
                  ? { type: 'starter_choose', multiple: false }
                  : { type: 'direct_manager', level: 1 };
          tail = {
            id: `step_${idx + 1}`,
            type: step.type === 'cc' ? 'cc' : 'approve',
            name: step.name,
            assigneeStrategy: strategy,
            ...(step.type === 'cc' ? {} : { multiMode: 'or', emptyStrategy: 'fallback_admin' }),
            next: tail,
          };
        }
        ops.push({
          op: 'flow.upsert',
          code: flowCode,
          name: `${objectName}审批流`,
          objectCode,
          definition: {
            root: {
              id: 'start',
              type: 'start',
              name: '提交申请',
              allowedStarters: { mode: 'all' },
              next: tail,
            },
            settings: { allowWithdraw: true, withdrawRule: 'before_first_approve' },
          },
        } as unknown as AtomicOp);
      }
    } else if (kind === 'flow_create_or_update' || kind === 'flow_rule_change') {
      const objectCode =
        typeof args.objectCode === 'string' && args.objectCode.trim()
          ? args.objectCode.trim()
          : 'office_leave';
      // 优先复用该单据已有的线上审批流编码，避免在同一单据下生成多条冲突审批流
      let resolvedFlowCode =
        typeof args.flowCode === 'string' && args.flowCode.trim()
          ? args.flowCode.trim()
          : `flow_${objectCode}`;
      try {
        const existingFlows = await this.flow.listDefinitions(ctx.auth, false);
        const exactMatch = existingFlows.items.find((f) => f.code === resolvedFlowCode);
        if (!exactMatch) {
          const sameObject = existingFlows.items.find((f) => f.objectCode === objectCode);
          if (sameObject) resolvedFlowCode = sameObject.code;
        }
      } catch {
        // 离线单测桩未提供 listDefinitions 时保持默认编码
      }
      const flowCode = resolvedFlowCode;
      const flowName =
        typeof args.flowName === 'string' && args.flowName.trim()
          ? args.flowName.trim()
          : title;
      const endNode: Record<string, unknown> = { id: 'end', type: 'end', name: '审批完成' };
      let tail: Record<string, unknown> = endNode;

      const branch = args.branchCondition as
        | {
            field: string;
            op?: 'gt' | 'gte' | 'lt' | 'lte' | 'eq';
            value: number | string;
            branchName?: string;
            approverName?: string;
            roleCode?: string;
          }
        | undefined;
      if (branch && branch.field) {
        const opName = branch.op ?? 'gt';
        const roleCode = branch.roleCode || 'general_manager';
        tail = {
          id: 'gw_condition',
          type: 'condition_gateway',
          name: '条件判断',
          branches: [
            {
              id: 'br_match',
              name: branch.branchName ?? `满足条件（${branch.field}）`,
              priority: 1,
              conditionAst: {
                logic: 'and',
                conditions: [{ field: branch.field, op: opName, value: branch.value }],
              },
              next: {
                id: 'node_branch_approve',
                type: 'approve',
                name: branch.approverName ?? '总经理审批',
                assigneeStrategy: { type: 'role', roleCodes: [roleCode] },
                multiMode: 'or',
                emptyStrategy: 'fallback_admin',
              },
            },
            {
              id: 'br_default',
              name: '其他情况（常规流转）',
              priority: 2,
              isDefault: true,
              next: {
                id: 'node_branch_default_cc',
                type: 'cc',
                name: '通知发起人',
                assigneeStrategy: { type: 'starter_self' },
              },
            },
          ],
          next: endNode,
        };
      }

      const inputSteps = Array.isArray(args.flowSteps)
        ? (args.flowSteps as Array<{
            name: string;
            type?: 'approve' | 'cc';
            assigneeType?: 'direct_manager' | 'role' | 'org_leader' | 'starter_choose';
            roleCode?: string;
          }>)
        : [{ name: '部门主管审批', type: 'approve' as const, assigneeType: 'direct_manager' as const }];

      // 若已配置条件分支，剔除主干 flowSteps 中与条件分支重复的审批人，防止其变成无条件必经节点
      const filteredSteps =
        branch && branch.field
          ? inputSteps.filter((step) => {
              const branchRole = branch.roleCode || 'general_manager';
              const branchName = branch.approverName ?? '总经理审批';
              if (step.roleCode && step.roleCode === branchRole) return false;
              if (step.name && step.name === branchName) return false;
              return true;
            })
          : inputSteps;
      const rawSteps =
        filteredSteps.length > 0
          ? filteredSteps
          : [{ name: '部门主管审批', type: 'approve' as const, assigneeType: 'direct_manager' as const }];

      for (let idx = rawSteps.length - 1; idx >= 0; idx -= 1) {
        const step = rawSteps[idx];
        if (!step) continue;
        const strategy =
          step.assigneeType === 'role' && step.roleCode
            ? { type: 'role', roleCodes: [step.roleCode] }
            : step.assigneeType === 'org_leader'
              ? { type: 'org_leader', orgTypeCode: 'dept' }
              : step.assigneeType === 'starter_choose'
                ? { type: 'starter_choose', multiple: false }
                : { type: 'direct_manager', level: 1 };
        tail = {
          id: `node_step_${idx + 1}`,
          type: step.type === 'cc' ? 'cc' : 'approve',
          name: step.name,
          assigneeStrategy: strategy,
          ...(step.type === 'cc' ? {} : { multiMode: 'or', emptyStrategy: 'fallback_admin' }),
          next: tail,
        };
      }

      ops = [
        {
          op: 'flow.upsert',
          code: flowCode,
          name: flowName,
          objectCode,
          definition: {
            root: {
              id: 'start',
              type: 'start',
              name: '提交申请',
              allowedStarters: { mode: 'all' },
              next: tail,
            },
            settings: { allowWithdraw: true, withdrawRule: 'before_first_approve' },
          },
        } as unknown as AtomicOp,
      ];
    } else if (kind === 'field_change') {
      const objectCode =
        typeof args.objectCode === 'string'
          ? args.objectCode
          : ctx.focus?.type === 'object' && typeof ctx.focus.code === 'string'
            ? ctx.focus.code
            : 'office_expense';
      const obj = await this.meta.getObject(ctx.auth, objectCode);
      const schema = obj.schema as FormSchema;
      const needle = typeof args.fieldName === 'string' ? args.fieldName.trim() : '';
      const matched = schema.fields.find(
        (f) => f.name === needle || f.code === needle || (needle && f.name.includes(needle)),
      );
      if (!matched) {
        return JSON.stringify({
          ok: false,
          error: `在「${obj.name}」中没有找到「${needle || '指定'}」字段。当前字段：${schema.fields.map((f) => f.name).join('、')}`,
        });
      }
      const action =
        args.fieldAction === 'hide' ||
        args.fieldAction === 'show' ||
        args.fieldAction === 'optional' ||
        args.fieldAction === 'rename'
          ? args.fieldAction
          : 'required';
      if (action === 'hide') {
        ops = [{ op: 'field.hide', objectCode, fieldCode: matched.code } as unknown as AtomicOp];
      } else if (action === 'show') {
        ops = [{ op: 'field.restore', objectCode, fieldCode: matched.code } as unknown as AtomicOp];
      } else if (action === 'required' || action === 'optional') {
        ops = [
          {
            op: 'field.update',
            objectCode,
            fieldCode: matched.code,
            patch: { required: action === 'required' },
          } as unknown as AtomicOp,
        ];
      } else {
        const newName = typeof args.newFieldName === 'string' ? args.newFieldName.trim() : '';
        if (!newName) {
          return JSON.stringify({ ok: false, error: '请提供字段的新名称。' });
        }
        ops = [
          {
            op: 'field.update',
            objectCode,
            fieldCode: matched.code,
            patch: { name: newName },
          } as unknown as AtomicOp,
        ];
      }
    } else if (kind === 'purchase_threshold') {
      const flows = await this.flow.listDefinitions(ctx.auth, false);
      const targetFlow =
        flows.items.find((f) => f.objectCode === 'office_purchase_req') ??
        flows.items.find((f) => f.code === 'office_purchase_req_flow') ??
        flows.items.find((f) => f.code.includes('purchase')) ??
        flows.items[0];
      if (!targetFlow) {
        return JSON.stringify({
          ok: false,
          error: '尚未安装采购审批流程，请先查看可用功能包并安装。',
        });
      }
      const detail = await this.flow.getDefinition(ctx.auth, targetFlow.code);
      const defRoot = (detail.definition as { root?: Record<string, unknown> })?.root;
      const findGateway = (node: Record<string, unknown> | undefined): Record<string, unknown> | null => {
        if (!node) return null;
        if (node.type === 'condition_gateway' && Array.isArray(node.branches)) return node;
        if (Array.isArray(node.branches)) {
          for (const branch of node.branches as Array<{
            next?: Record<string, unknown>;
            first?: Record<string, unknown>;
          }>) {
            const hit = findGateway(branch.next ?? branch.first);
            if (hit) return hit;
          }
        }
        return findGateway(node.next as Record<string, unknown> | undefined);
      };
      const gateway = findGateway(defRoot);
      if (!gateway || !Array.isArray(gateway.branches)) {
        return JSON.stringify({
          ok: false,
          error: `流程「${detail.name}」当前未包含金额条件分支，建议前往流程设计器新增分支。`,
        });
      }
      const threshold =
        args.restoreGeneralManager === true
          ? 0
          : typeof args.thresholdAmount === 'number'
            ? args.thresholdAmount
            : 5000;
      const rawBranches = gateway.branches as Array<Record<string, unknown>>;
      // 精准定位含总经理审批节点的分支（兼容模板中按金额从高到低或任意顺序排列）
      const hasGmNode = (node: unknown): boolean => {
        if (!node || typeof node !== 'object') return false;
        const n = node as Record<string, unknown>;
        const name = typeof n.name === 'string' ? n.name : '';
        const strategy = (n.assigneeStrategy ?? {}) as { roleCodes?: unknown };
        const roleCodes = Array.isArray(strategy.roleCodes) ? strategy.roleCodes : [];
        if (
          /总经理|老板/.test(name) ||
          roleCodes.some((r) => r === 'gm' || r === 'general_manager')
        ) {
          return true;
        }
        return hasGmNode(n.next);
      };
      const gmBranchIdx = Math.max(
        0,
        rawBranches.findIndex((b) => hasGmNode(b.next ?? b.first)),
      );
      const nextBranches = rawBranches.map((branch, idx) => {
        const cleaned = { ...branch };
        delete cleaned.condition;
        if (idx === gmBranchIdx) {
          return {
            ...cleaned,
            name:
              args.restoreGeneralManager === true
                ? '全部采购需总经理审批'
                : `金额大于 ${threshold}`,
            priority: 1,
            conditionAst:
              args.restoreGeneralManager === true
                ? { op: 'gte', field: 'total_amount', value: 0 }
                : { op: 'gt', field: 'total_amount', value: threshold },
          };
        }
        // 非默认分支若也按 total_amount 分级，收口为 <= threshold 避免与新的总经理门槛重叠
        if (!cleaned.isDefault && cleaned.conditionAst && typeof cleaned.conditionAst === 'object') {
          const astText = JSON.stringify(cleaned.conditionAst);
          if (astText.includes('total_amount')) {
            return {
              ...cleaned,
              name:
                args.restoreGeneralManager === true
                  ? '历史小额分支（已停用）'
                  : `金额不超过 ${threshold}`,
              conditionAst:
                args.restoreGeneralManager === true
                  ? { op: 'lt', field: 'total_amount', value: 0 }
                  : { op: 'lte', field: 'total_amount', value: threshold },
            };
          }
        }
        return cleaned;
      });
      ops = [
        {
          op: 'flow.node.update',
          flowCode: detail.code,
          nodeId: String(gateway.id ?? ''),
          patch: { branches: nextBranches },
        } as unknown as AtomicOp,
      ];
    } else {
      return JSON.stringify({
        ok: false,
        error: '该复杂流程调整建议在可视化流程设计器中配置，或补充更具体的字段/门槛要求。',
      });
    }

    // 永远强制 source='agent' 且 autoApply=false（守住 D5 与 12 号文档红线）
    const created = await this.config.create(
      ctx.auth,
      {
        title,
        ops,
        autoApply: false,
      },
      'agent',
    );
    const cs = created.changeset;
    const impact = created.impact as unknown as Record<string, unknown>;
    const changes = summarizeConfigDiff(
      ops as unknown as Array<Record<string, unknown>>,
      cs.title,
    );
    ctx.card = {
      type: 'config_changeset',
      changesetId: cs.id,
      title: cs.title,
      source: 'agent',
      impact,
      changes,
      publishPath: `/api/v1/config/changesets/${cs.id}/apply`,
    };
    return JSON.stringify({
      ok: true,
      changesetId: cs.id,
      title: cs.title,
      impact,
      note: '已生成待发布修改草稿，确认发布前不会影响线上使用。',
    });
  }

  private async runSimulateFlow(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const res = await this.flow.simulate(ctx.auth, {
      flowCode: String(args.flowCode),
      formData:
        args.sampleData && typeof args.sampleData === 'object'
          ? (args.sampleData as Record<string, unknown>)
          : {},
    });
    return JSON.stringify({ ok: true, simulation: res });
  }

  private async runPrepareRollback(
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ): Promise<string> {
    const versions = await this.config.listVersions(ctx.auth);
    const targetVersion =
      typeof args.targetVersion === 'number'
        ? args.targetVersion
        : versions.items.length >= 2
          ? versions.items[1]?.version
          : undefined;
    if (!targetVersion) {
      return JSON.stringify({ ok: false, error: '当前还没有可恢复的历史版本。' });
    }
    const created = await this.config.rollback(ctx.auth, targetVersion);
    const cs = created.changeset;
    const impact = created.impact as unknown as Record<string, unknown>;
    ctx.card = {
      type: 'config_changeset',
      changesetId: cs.id,
      title: cs.title,
      source: 'rollback',
      impact,
      changes: [{ label: '恢复目标版本', before: '当前版本', after: `历史版本 v${targetVersion}` }],
      publishPath: `/api/v1/config/changesets/${cs.id}/apply`,
    };
    return JSON.stringify({
      ok: true,
      changesetId: cs.id,
      title: cs.title,
      targetVersion,
      note: '已生成恢复草稿，确认发布后即可还原。',
    });
  }
}
