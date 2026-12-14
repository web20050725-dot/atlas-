import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AtomicOp } from '@atlas/changeset';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { getTemplatePack, templateClosureCodes } from '@atlas/templates';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { ConfigService } from '../config/config.service';
import { TemplateService } from '../template/template.service';
import { AgentRepository, type AgentConversationRow } from './agent.repository';
import { ModelService } from './model.service';
import type { ModelUsage } from './model.types';
import {
  guessObjectCode,
  parseDepartments,
  parseFieldChange,
  parseIndustry,
  parsePriorities,
  parsePurchaseThreshold,
  parseScale,
  wantsGuideMap,
  wantsRollback,
  wantsTemplateList,
  type FieldChangeIntent,
  type GuidePriority,
  type Industry,
  type OnboardingAnswers,
  type OnboardingState,
} from './config.intent';
import { assertConfigAdmin } from './config.guard';
import { GuideRepository } from './guide.repository';
import { GuideService } from './guide.service';

export interface ConfigAgentCard {
  type: string;
  [key: string]: unknown;
}

export interface ConfigChatResult {
  messageId: string;
  answer: string;
  citations: [];
  usage: ModelUsage | null;
  degraded: false;
  guardHits: { invalidCitations: number[]; redactedTitles: string[] };
  card?: ConfigAgentCard;
}

/** 单轮回答；usage 只在自由问答走了大模型时存在。 */
type ConfigTurnResult = { answer: string; card: ConfigAgentCard; usage?: ModelUsage };

interface ProfilePatch {
  industry?: Industry;
  size?: string;
  departments?: string[];
  priorities?: GuidePriority[];
  note?: string;
}

interface FlowDefinitionNode {
  id?: string;
  type?: string;
  name?: string;
  next?: FlowDefinitionNode;
  branches?: Array<{
    id?: string;
    name?: string;
    next?: FlowDefinitionNode;
    conditionAst?: Record<string, unknown>;
    isDefault?: boolean;
  }>;
  assigneeStrategy?: { roleCodes?: string[] };
}

const INDUSTRY_LABEL: Record<Industry, string> = {
  manufacturing: '生产制造',
  trading: '贸易销售',
  service: '服务项目',
  general: '综合企业',
};

const PRIORITY_LABEL: Record<GuidePriority, string> = {
  expense_purchase: '报销采购',
  production: '生产报工',
  workorder: '工单工时',
  kb: '制度问答',
};

const TEMPLATE_BY_INDUSTRY: Record<Industry, string> = {
  manufacturing: 'preset_factory_assembly',
  trading: 'preset_trading',
  service: 'preset_sme_general',
  general: 'preset_sme_general',
};

@Injectable()
export class ConfigAgentService {
  private readonly logger = new Logger(ConfigAgentService.name);

  constructor(
    @Inject(AgentRepository) private readonly conversations: AgentRepository,
    @Inject(GuideRepository) private readonly guideRepository: GuideRepository,
    @Inject(GuideService) private readonly guides: GuideService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(TemplateService) private readonly templates: TemplateService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ModelService) private readonly model: ModelService,
  ) {}

  async getProfile(auth: AuthContext): Promise<{
    profile: Record<string, unknown>;
    onboarding: OnboardingState;
  }> {
    assertConfigAdmin(auth);
    const row = await this.guideRepository.getProfile(auth.tenant.id);
    const profile = row?.profileJson ?? {};
    return { profile, onboarding: readOnboarding(profile) };
  }

  async updateProfile(
    auth: AuthContext,
    input: ProfilePatch,
  ): Promise<{ profile: Record<string, unknown>; onboarding: OnboardingState }> {
    assertConfigAdmin(auth);
    const row = await this.guideRepository.getProfile(auth.tenant.id);
    const current = row?.profileJson ?? {};
    const merged: Record<string, unknown> = {
      ...current,
      ...(input.industry ? { industry: input.industry } : {}),
      ...(input.size ? { size: input.size } : {}),
      ...(input.departments ? { departments: input.departments } : {}),
      ...(input.priorities ? { priorities: input.priorities } : {}),
      ...(input.note ? { note: input.note } : {}),
      updatedAt: new Date().toISOString(),
    };
    merged.departments = Array.isArray(merged.departments) ? merged.departments : [];
    merged.priorities = Array.isArray(merged.priorities) ? merged.priorities : [];
    const saved = await this.guideRepository.saveProfile(auth.tenant.id, merged);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action: 'agent.profile.update',
      targetType: 'tenant_profile',
      targetId: auth.tenant.id,
      result: 'ok',
      detail: { fields: Object.keys(input) },
      ip: auth.session.ip,
    });
    return {
      profile: saved.profileJson,
      onboarding: readOnboarding(saved.profileJson),
    };
  }

  async chat(
    auth: AuthContext,
    conversationId: string,
    input: { content: string; focus?: Record<string, unknown> },
  ): Promise<ConfigChatResult> {
    assertConfigAdmin(auth);
    const conversation = await this.conversations.findConversation(
      auth.tenant.id,
      auth.user.id,
      conversationId,
    );
    if (!conversation) throw new AppException(ERROR_CODES.NOT_FOUND, '会话不存在', 404);
    if (conversation.mode !== 'config') {
      throw new AppException(ERROR_CODES.AI_TOOL_FORBIDDEN, '当前会话不是配置智能体会话', 403);
    }
    await this.conversations.appendMessage({
      conversationId,
      role: 'user',
      content: input.content,
    });
    const profileRow = await this.guideRepository.getProfile(auth.tenant.id);
    const profile = profileRow?.profileJson ?? {};
    const onboarding = readOnboarding(profile);
    const focus = input.focus ?? readFocus(conversation);
    // 「跳过引导」交给 onboardingTurn 处理（它内部会把状态置为 completed 并回执）；
    // 旧写法在这里直接排除该指令，导致跳过分支永远不执行，引导状态卡在 not_started。
    const result =
      onboarding.status !== 'completed'
        ? await this.onboardingTurn(auth, conversationId, profile, onboarding, input.content)
        : await this.optimizationTurn(auth, conversationId, profile, input.content, focus);
    const latestProfile =
      (await this.guideRepository.getProfile(auth.tenant.id))?.profileJson ?? profile;
    await this.guideRepository.updateConversation(conversationId, {
      summary: buildSummary(latestProfile, readOnboarding(latestProfile), result.answer),
      ...(focus ? { focus } : {}),
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action: 'agent.config.chat',
      targetType: 'agent_conversation',
      targetId: conversationId,
      result: 'ok',
      detail: { intent: result.card?.type ?? 'answer', question: input.content.slice(0, 200) },
      ip: auth.session.ip,
    });
    const usage = result.usage ?? null;
    const message = await this.conversations.appendMessage({
      conversationId,
      role: 'assistant',
      content: result.answer,
      cardJson: result.card ?? null,
      tokenUsage: usage,
    });
    return {
      messageId: message.id,
      answer: result.answer,
      citations: [],
      usage,
      degraded: false,
      guardHits: { invalidCitations: [], redactedTitles: [] },
      ...(result.card ? { card: result.card } : {}),
    };
  }

  private async onboardingTurn(
    auth: AuthContext,
    _conversationId: string,
    profile: Record<string, unknown>,
    onboarding: OnboardingState,
    content: string,
  ): Promise<ConfigTurnResult> {
    if (/跳过引导|先跳过|跳过配置/.test(content)) {
      const state: OnboardingState = {
        ...onboarding,
        status: 'completed',
        step: 3,
        completedAt: new Date().toISOString(),
      };
      await this.saveOnboarding(auth, profile, state);
      return {
        answer: '已跳过首次引导。需要时随时说「完善度地图」查看还缺什么。',
        card: { type: 'config_onboarding_skipped' },
      };
    }
    const answers: OnboardingAnswers = { ...onboarding.answers };
    let step = Math.max(0, Math.min(2, onboarding.step));
    if (step === 0 && answers.industry) step = 1;
    if (step === 1 && answers.departments && answers.departments.length > 0) step = 2;

    if (step === 0) {
      const industry = parseIndustry(content);
      if (!industry) {
        // 用户说的不是行业选项时，先让模型回应用户本身的话，再附上行业问卷，
        // 避免引导阶段无论问什么都只重复同一句话术。
        return this.guideAnswer(
          auth,
          content,
          '行业形态（1 生产制造 / 2 贸易销售 / 3 服务项目 / 4 综合企业）',
          '先确认行业形态：回复 1–4 或直接说行业。你们更接近哪一类？回复序号即可。',
          this.askIndustry('').card,
        );
      }
      answers.industry = industry;
      const state: OnboardingState = {
        status: 'in_progress',
        step: 1,
        answers,
      };
      const savedProfile = await this.saveOnboarding(auth, profile, state, industry);
      return {
        answer: `已记录：${INDUSTRY_LABEL[industry]}。第二问：公司大概多少人、有哪些部门或车间？例如「80人，生产部、品质部、冲压车间」。`,
        card: {
          type: 'config_questions',
          step: 2,
          question: '人员规模与主要部门/车间',
          hint: '一句话即可，我会把部门/车间直接建进初版组织架构。',
          inputMode: 'text',
          profile: savedProfile,
        },
      };
    }

    if (step === 1) {
      answers.scale = parseScale(content) ?? answers.scale;
      const departments = parseDepartments(content);
      if (departments.length > 0) answers.departments = departments;
      const state: OnboardingState = { status: 'in_progress', step: 2, answers };
      const savedProfile = await this.saveOnboarding(auth, profile, state);
      return {
        answer: `已记录${answers.scale ? ` ${answers.scale}` : ''}${answers.departments?.length ? `、${answers.departments.join('、')}` : ''}。第三问：最先想管好的 1–2 件事？回复序号，可多选：1 报销采购 / 2 生产报工 / 3 工单工时 / 4 制度问答。`,
        card: {
          type: 'config_questions',
          step: 3,
          question: '最先想管好的 1–2 件事',
          multiple: true,
          options: [
            { value: '1', label: '报销采购' },
            { value: '2', label: '生产报工' },
            { value: '3', label: '工单工时' },
            { value: '4', label: '制度问答' },
          ],
          profile: savedProfile,
        },
      };
    }

    // 只有短指令（「1」「2 3」「报销采购」）才算选定了优先事项：
    // 带问号或整句咨询不能当成选项，否则会误触发模板安装与变更集生成。
    const trimmedInput = content.trim();
    const looksLikeChoice = trimmedInput.length <= 16 && !/[?？吗呢吧]/.test(trimmedInput);
    const priorities = looksLikeChoice ? parsePriorities(trimmedInput) : [];
    if (priorities.length === 0) {
      return this.guideAnswer(
        auth,
        content,
        '最先想管好的 1–2 件事（1 报销采购 / 2 生产报工 / 3 工单工时 / 4 制度问答）',
        '第三问需要至少选一项：报销采购、生产报工、工单工时、制度问答。回复 1–4 即可。',
        {
          type: 'config_questions',
          step: 3,
          question: '最先想管好的 1–2 件事',
          multiple: true,
          options: [
            { value: '1', label: '报销采购' },
            { value: '2', label: '生产报工' },
            { value: '3', label: '工单工时' },
            { value: '4', label: '制度问答' },
          ],
        },
      );
    }
    answers.priorities = priorities;
    const industry = answers.industry ?? 'general';
    const templateCode = TEMPLATE_BY_INDUSTRY[industry];
    const extraOps = await this.buildDepartmentOps(
      templateCode,
      industry,
      answers.departments ?? [],
    );
    const state: OnboardingState = {
      status: 'in_progress',
      step: 2,
      answers,
    };
    await this.saveOnboarding(auth, profile, state);
    try {
      const installed = await this.templates.installWithExtraOps(
        auth,
        templateCode,
        { params: {} },
        extraOps,
      );
      const changeset = installed.changeset as { id: string; title?: string; status?: string };
      const completed: OnboardingState = {
        status: 'completed',
        step: 3,
        answers,
        changesetId: changeset.id,
        completedAt: new Date().toISOString(),
      };
      await this.saveOnboarding(auth, profile, completed, industry);
      await this.guides.syncTemplateTasks(auth, installed.guideTasks ?? []);
      const counts = await this.guideRepository.counts(auth.tenant.id);
      return {
        answer: `初版体系已生成变更集「${changeset.title ?? templateCode}」，包含组织、角色、业务对象、审批与看板${extraOps.length > 0 ? '，以及你口述的部门/车间' : ''}。当前配置版本 v${auth.tenant.configVersion}，发布前不会生效；确认预览后点「发布」即可。`,
        card: {
          type: 'config_changeset',
          changesetId: changeset.id,
          title: changeset.title ?? templateCode,
          templateCode,
          source: 'template',
          ...(extraOps.length > 0 ? { extraDepartments: extraOps.length } : {}),
          publishPath: `/api/v1/config/changesets/${changeset.id}/apply`,
          previewPath: `/studio/changesets/${changeset.id}`,
          impact: installed.impact,
          validation: installed.validation,
          diagnosis: `空白企业从 0 到 1：先生成 ${templateCode}，并同步 ${installed.guideTasks.length} 个引导任务。`,
          simulation: {
            affectedRecords: installed.impact.affectedRecords,
            runningFlows: installed.impact.runningFlows,
            affectedUsers: installed.impact.affectedUsers,
          },
          steps: fiveSteps('定位', '按 3 问答案选择行业预设', false),
          counts,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        answer: `初版变更集没有生成成功：${message}。答案已保留，可以修正后回复「重试生成」。`,
        card: {
          type: 'config_error',
          step: 3,
          retry: true,
          message,
          answers,
        },
      };
    }
  }

  private async optimizationTurn(
    auth: AuthContext,
    conversationId: string,
    profile: Record<string, unknown>,
    content: string,
    focus: Record<string, unknown> | null,
  ): Promise<ConfigTurnResult> {
    if (wantsGuideMap(content)) {
      const map = await this.guides.getMap(auth);
      return {
        answer: `完善度地图：${map.modules.map((item) => `${item.name} ${item.percent}%`).join('，')}。下一步建议：${map.next.map((item) => item.title).join('；') || '暂无待办。'}`,
        card: { type: 'config_guide_map', map },
      };
    }
    if (wantsRollback(content)) return this.rollbackTurn(auth, content);
    if (wantsTemplateList(content) && !/采购|报销/.test(content)) {
      const list = await this.templates.list(auth);
      return {
        answer: `当前可选 ${list.items.length} 个模板，已安装 ${list.installed.length} 个。可以回复模板名让我生成安装变更集（不会自动发布）。`,
        card: {
          type: 'config_templates',
          installed: list.installed.map((item) => item.templateCode),
          items: list.items.map((item) => ({
            code: item.code,
            name: item.name,
            category: item.category,
            installed: item.installed,
          })),
        },
      };
    }
    const threshold = parsePurchaseThreshold(content);
    if (threshold !== null) return this.thresholdTurn(auth, threshold, content);
    const fieldIntent = parseFieldChange(content);
    if (fieldIntent) return this.fieldTurn(auth, content, focus, fieldIntent);

    void conversationId;
    return this.fallbackTurn(auth, profile, content, focus);
  }

  /**
   * 规则未命中的自由问答：把企业画像与配置规模交给大模型作答，失败则回退规则话术。
   * 模型只解释与建议，不产生任何写操作。
   */
  private async fallbackTurn(
    auth: AuthContext,
    profile: Record<string, unknown>,
    content: string,
    focus: Record<string, unknown> | null,
  ): Promise<ConfigTurnResult> {
    const counts = await this.guideRepository.counts(auth.tenant.id);
    const industry = typeof profile.industry === 'string' ? profile.industry : 'not_set';
    const focusText = focus
      ? `当前焦点：${String(focus.type ?? '未知')}/${String(focus.code ?? '')}。`
      : '';
    const card: ConfigAgentCard = {
      type: 'config_help',
      counts,
      suggestions: ['采购 5000 以下别给总经理批', '把付款凭证号字段隐藏', '看完善度地图'],
    };
    const ruleAnswer = `${focusText}我可以做四类事：解释当前配置、按你的目标生成变更集草稿、模拟影响、生成回滚草稿。当前有 ${counts.objects} 个业务对象、${counts.flows} 条流程、${counts.runningFlows} 张在途审批；企业画像行业=${industry}。你可以直接说「采购 5000 以下别给总经理批」「把付款凭证号字段隐藏」或「看完善度地图」。`;
    try {
      const result = await this.model.chat(
        auth.tenant.id,
        auth.currentUser.id,
        'config',
        [
          {
            role: 'system',
            content:
              '你是 Atlas 的配置助手，服务对象是企业配置管理员，用简洁中文回答。' +
              '你只能解释现有配置、给出操作建议、说明可以怎么改；不得声称已经修改或发布任何配置，' +
              '写操作必须由用户明确说出具体目标后，由系统生成变更集草稿并经人工发布。' +
              '不得编造不存在的业务对象、字段、流程或数字，数字只能来自给定的上下文。' +
              '回答控制在 300 字以内，必要时给 1–2 条可以直接照抄执行的指令示例。',
          },
          {
            role: 'user',
            content:
              `企业画像（JSON，可能不完整）：${JSON.stringify(profile).slice(0, 800)}\n` +
              `当前配置规模：业务对象 ${counts.objects} 个、流程 ${counts.flows} 条、在途审批 ${counts.runningFlows} 张。\n` +
              `${focusText}用户问题：${content}`,
          },
        ],
        { temperature: 0.4, maxTokens: 700 },
      );
      const answer = result.content.trim();
      if (answer) return { answer, card, usage: result.usage };
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        '配置助手模型不可用，回退规则话术',
      );
    }
    return { answer: ruleAnswer, card };
  }

  /**
   * 引导环节里用户没按问题作答时的回答：先让模型正面回应用户的话，再附上待确认的问卷卡片。
   * 模型不可用时退回原来的固定话术，引导流程不受影响。
   */
  private async guideAnswer(
    auth: AuthContext,
    content: string,
    question: string,
    fallbackAnswer: string,
    card: ConfigAgentCard,
  ): Promise<ConfigTurnResult> {
    try {
      const result = await this.model.chat(
        auth.tenant.id,
        auth.currentUser.id,
        'config',
        [
          {
            role: 'system',
            content:
              '你是 Atlas 的配置助手，正在做企业首次上手的快速引导。' +
              '用户这句话不是对当前引导问题的回答：先用两三句话正面回应他的疑问，' +
              '不要编造本系统里不存在的对象、字段、流程或数字，也不要声称已经改过配置；' +
              '最后用一句话把话题带回当前需要确认的问题。回答控制在 150 字以内。',
          },
          {
            role: 'user',
            content: `当前引导问题：${question}\n用户输入：${content}`,
          },
        ],
        { temperature: 0.3, maxTokens: 400 },
      );
      const answer = result.content.trim();
      if (answer) return { answer, card, usage: result.usage };
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        '引导环节模型不可用，回退固定话术',
      );
    }
    return { answer: fallbackAnswer, card };
  }

  private async thresholdTurn(
    auth: AuthContext,
    threshold: number,
    content: string,
  ): Promise<{ answer: string; card: ConfigAgentCard }> {
    const snapshot = await this.config.exportConfig(auth);
    const flow = snapshot.snapshot.flows.find((item) => {
      const definition = item.definitionJson as { root?: FlowDefinitionNode };
      return item.objectCode === 'office_purchase_req' && definition.root !== undefined;
    });
    if (!flow) {
      return {
        answer: '还没有采购申请审批流。先安装采购申请模板或生成初版体系，再调整金额门槛。',
        card: { type: 'config_missing_flow', objectCode: 'office_purchase_req' },
      };
    }
    const definition = cloneJson(flow.definitionJson) as { root: FlowDefinitionNode };
    const hit = findGmGateway(definition.root);
    if (!hit) {
      return {
        answer: `我在「${flow.name}」里没有找到总经理审批节点。可以给我更具体的节点名，或先去流程设计器确认当前流程。`,
        card: {
          type: 'config_flow_choices',
          flowCode: flow.code,
          flowName: flow.name,
          targetPath: `/studio/flows`,
        },
      };
    }
    hit.branch.conditionAst = { op: 'gt', field: 'total_amount', value: String(threshold) };
    hit.branch.name = `金额大于 ${threshold}`;
    if (hit.sibling) {
      hit.sibling.conditionAst = { op: 'lte', field: 'total_amount', value: String(threshold) };
      hit.sibling.name = `金额不超过 ${threshold}`;
    }
    if (!hit.gateway.id) {
      return {
        answer: `「${flow.name}」的金额分级节点缺少节点 ID，请先在流程设计器打开并保存一次。`,
        card: { type: 'config_flow_choices', flowCode: flow.code, flowName: flow.name },
      };
    }
    const ops: AtomicOp[] = [
      {
        op: 'flow.node.update',
        flowCode: flow.code,
        nodeId: hit.gateway.id,
        patch: { branches: hit.gateway.branches },
      },
    ];
    const result = await this.propose(
      auth,
      `调整采购审批：${threshold} 元以下不经过总经理`,
      content,
      ops,
    );
    const counts = await this.guideRepository.counts(auth.tenant.id);
    const changeset = result.changeset as { id: string; title?: string };
    return {
      answer: `已定位「${flow.name}」金额分级，把总经理审批条件改为「大于 ${threshold} 元」。变更集已生成，未发布；在途审批 ${counts.runningFlows} 张，发布前请先预览影响。`,
      card: {
        type: 'config_changeset',
        changesetId: changeset.id,
        title: changeset.title ?? `调整采购审批：${threshold} 元以下不经过总经理`,
        source: 'agent',
        flowCode: flow.code,
        publishPath: `/api/v1/config/changesets/${changeset.id}/apply`,
        previewPath: `/studio/changesets/${changeset.id}`,
        impact: result.impact,
        validation: result.validation,
        diagnosis: `定位到「${flow.name}」；当前有 ${counts.runningFlows} 张在途审批、${counts.records} 条业务记录。`,
        before: hit.before,
        after: { threshold, condition: hit.branch.conditionAst },
        simulation: {
          affectedRecords: result.impact.affectedRecords,
          runningFlows: result.impact.runningFlows,
          affectedUsers: result.impact.affectedUsers,
          warnings: result.impact.warnings,
        },
        steps: fiveSteps('流程金额分级', '命中采购金额条件分支', true),
      },
    };
  }

  private async fieldTurn(
    auth: AuthContext,
    content: string,
    focus: Record<string, unknown> | null,
    intent: FieldChangeIntent,
  ): Promise<{ answer: string; card: ConfigAgentCard }> {
    const objectCode = guessObjectCode(content, focus ?? undefined);
    if (!objectCode) {
      return {
        answer: '请先告诉我要改哪个业务对象，或从页面侧边抽屉打开对象后再问我。',
        card: { type: 'config_object_choices', suggestions: ['报销', '采购申请', '报工'] },
      };
    }
    const snapshot = await this.config.exportConfig(auth);
    const object = snapshot.snapshot.objects.find((item) => item.code === objectCode);
    if (!object) {
      return {
        answer: `没有找到业务对象「${objectCode}」，先安装对应模板或确认编码。`,
        card: { type: 'config_missing_object', objectCode },
      };
    }
    const schema = object.schemaJson as {
      fields?: Array<{ code?: string; name?: string; required?: boolean; hidden?: boolean }>;
    };
    const fields = Array.isArray(schema.fields) ? schema.fields : [];
    const field = intent.fieldName
      ? fields.find(
          (item) =>
            item.name === intent.fieldName ||
            item.code === intent.fieldName ||
            item.name?.includes(intent.fieldName ?? ''),
        )
      : undefined;
    if (!field?.code) {
      return {
        answer: `「${object.name}」里没有匹配到「${intent.fieldName ?? '目标'}」。可选字段：${fields
          .slice(0, 8)
          .map((item) => `${item.name ?? item.code}（${item.code}）`)
          .join('、')}。`,
        card: {
          type: 'config_field_choices',
          objectCode,
          options: fields.slice(0, 12).map((item) => ({
            code: item.code,
            name: item.name,
            required: item.required === true,
            hidden: item.hidden === true,
          })),
        },
      };
    }
    const ops: AtomicOp[] =
      intent.action === 'hide'
        ? [{ op: 'field.hide', objectCode, fieldCode: field.code }]
        : intent.action === 'required'
          ? [{ op: 'field.update', objectCode, fieldCode: field.code, patch: { required: true } }]
          : [
              {
                op: 'field.update',
                objectCode,
                fieldCode: field.code,
                patch: { name: intent.newName ?? field.name },
              },
            ];
    const actionLabel =
      intent.action === 'hide'
        ? '隐藏字段'
        : intent.action === 'required'
          ? '设为必填'
          : '修改名称';
    const title = `${object.name}：${actionLabel}「${field.name ?? field.code}」`;
    const result = await this.propose(auth, title, content, ops);
    const changeset = result.changeset as { id: string; title?: string };
    return {
      answer: `已生成变更集「${title}」，未发布。发布后「${object.name}」的表单会立即按新规则渲染。`,
      card: {
        type: 'config_changeset',
        changesetId: changeset.id,
        title: changeset.title ?? title,
        source: 'agent',
        objectCode,
        fieldCode: field.code,
        publishPath: `/api/v1/config/changesets/${changeset.id}/apply`,
        previewPath: `/studio/changesets/${changeset.id}`,
        impact: result.impact,
        validation: result.validation,
        diagnosis: `对象「${object.name}」现有 ${fields.length} 个字段；本次只改「${field.name ?? field.code}」，不新增列、不迁移历史值。`,
        before: { name: field.name, required: field.required, hidden: field.hidden },
        after: {
          name: intent.action === 'rename' ? (intent.newName ?? field.name) : field.name,
          required: intent.action === 'required' ? true : field.required,
          hidden: intent.action === 'hide' ? true : field.hidden,
        },
        simulation: {
          affectedRecords: result.impact.affectedRecords,
          runningFlows: result.impact.runningFlows,
          affectedUsers: result.impact.affectedUsers,
        },
        steps: fiveSteps(`${object.name}`, '按页面焦点定位对象与字段', true),
      },
    };
  }

  private async rollbackTurn(
    auth: AuthContext,
    content: string,
  ): Promise<{ answer: string; card: ConfigAgentCard }> {
    const match = /(?:v|版本)\s*(\d+)/i.exec(content);
    const target = match?.[1] ? Number(match[1]) : Math.max(1, auth.tenant.configVersion - 1);
    const created = await this.config.rollback(auth, target);
    const changeset = created.changeset as { id: string; title?: string };
    return {
      answer: `已生成回滚到 v${target} 的变更集草稿，未发布。发布前会再校验配置版本冲突。`,
      card: {
        type: 'config_changeset',
        changesetId: changeset.id,
        title: changeset.title ?? `回滚到配置版本 v${target}`,
        source: 'rollback',
        publishPath: `/api/v1/config/changesets/${changeset.id}/apply`,
        previewPath: `/studio/changesets/${changeset.id}`,
        impact: created.impact,
        validation: created.validation,
        steps: fiveSteps('回滚', `目标版本 v${target}`, true),
      },
    };
  }

  private async propose(
    auth: AuthContext,
    title: string,
    reason: string,
    ops: AtomicOp[],
  ): Promise<{
    changeset: unknown;
    validation: unknown;
    impact: {
      affectedRecords: number;
      runningFlows: number;
      affectedUsers: number;
      warnings: string[];
    };
    autoApplied: boolean;
  }> {
    const result = await this.config.create(
      auth,
      { title, reason: reason.slice(0, 1000), ops, autoApply: false },
      'agent',
    );
    if (result.autoApplied) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '配置智能体不允许自动发布', 500);
    }
    return result;
  }

  private askIndustry(prefix: string): { answer: string; card: ConfigAgentCard } {
    return {
      answer: `${prefix}你们更接近哪一类？回复序号即可。`,
      card: {
        type: 'config_questions',
        step: 1,
        question: '行业与形态',
        options: [
          { value: '1', label: '生产制造', description: '工厂、车间、报工、质检' },
          { value: '2', label: '贸易销售', description: '采购、销售、仓储' },
          { value: '3', label: '服务项目', description: '项目、工时、费用' },
          { value: '4', label: '综合企业', description: '多业务混合' },
        ],
      },
    };
  }

  private async saveOnboarding(
    auth: AuthContext,
    profile: Record<string, unknown>,
    onboarding: OnboardingState,
    industry?: Industry,
  ): Promise<Record<string, unknown>> {
    const merged: Record<string, unknown> = {
      ...profile,
      onboarding,
      industry: industry ?? onboarding.answers.industry ?? profile.industry ?? null,
      size: onboarding.answers.scale ?? profile.size ?? null,
      departments: onboarding.answers.departments ?? profile.departments ?? [],
      priorities: onboarding.answers.priorities ?? profile.priorities ?? [],
      updatedAt: new Date().toISOString(),
    };
    const saved = await this.guideRepository.saveProfile(auth.tenant.id, merged);
    return saved.profileJson;
  }

  private async buildDepartmentOps(
    templateCode: string,
    industry: Industry,
    departments: string[],
  ): Promise<AtomicOp[]> {
    if (departments.length === 0) return [];
    const defaults = new Set<string>();
    for (const code of templateClosureCodes(templateCode)) {
      const pack = getTemplatePack(code);
      for (const unit of pack?.orgUnits ?? []) defaults.add(unit.name);
    }
    const ops: AtomicOp[] = [];
    let index = 0;
    for (const name of departments) {
      if (defaults.has(name)) continue;
      index += 1;
      const isWorkshop = industry === 'manufacturing' && /车间|线$/.test(name);
      ops.push({
        op: 'org.unit.create',
        code: `auto_dept_${index}`,
        name,
        typeCode: isWorkshop ? 'workshop' : 'department',
        parentCode: isWorkshop ? 'plant_1' : 'hq',
        sort: 100 + index,
      });
    }
    return ops;
  }
}

function readFocus(conversation: AgentConversationRow): Record<string, unknown> | null {
  const value = conversation.focusJson;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readOnboarding(profile: Record<string, unknown>): OnboardingState {
  const raw = profile.onboarding;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const value = raw as Partial<OnboardingState>;
    const status =
      value.status === 'completed' || value.status === 'in_progress' ? value.status : 'not_started';
    const answers = value.answers && typeof value.answers === 'object' ? value.answers : {};
    const step = typeof value.step === 'number' ? value.step : 0;
    return {
      status,
      step,
      answers: readAnswers(answers as Record<string, unknown>),
      ...(typeof value.changesetId === 'string' ? { changesetId: value.changesetId } : {}),
      ...(typeof value.completedAt === 'string' ? { completedAt: value.completedAt } : {}),
    };
  }
  const answers = readAnswers(profile);
  if (answers.industry || (answers.departments?.length ?? 0) > 0) {
    return {
      status: 'in_progress',
      step: answers.industry ? (answers.departments?.length ? 2 : 1) : 0,
      answers,
    };
  }
  return { status: 'not_started', step: 0, answers: {} };
}

function readAnswers(value: Record<string, unknown>): OnboardingAnswers {
  const industry =
    value.industry === 'manufacturing' ||
    value.industry === 'trading' ||
    value.industry === 'service' ||
    value.industry === 'general'
      ? value.industry
      : undefined;
  const priorities = Array.isArray(value.priorities)
    ? value.priorities.filter(
        (item): item is GuidePriority =>
          item === 'expense_purchase' ||
          item === 'production' ||
          item === 'workorder' ||
          item === 'kb',
      )
    : undefined;
  return {
    ...(industry ? { industry } : {}),
    ...(typeof value.size === 'string' ? { scale: value.size } : {}),
    ...(Array.isArray(value.departments)
      ? {
          departments: value.departments.filter((item): item is string => typeof item === 'string'),
        }
      : {}),
    ...(priorities ? { priorities } : {}),
  };
}

function buildSummary(
  profile: Record<string, unknown>,
  onboarding: OnboardingState,
  answer: string,
): string {
  const industry =
    typeof profile.industry === 'string'
      ? (INDUSTRY_LABEL[profile.industry as Industry] ?? profile.industry)
      : '未设置';
  const departments = Array.isArray(profile.departments)
    ? profile.departments.filter((item): item is string => typeof item === 'string').slice(0, 6)
    : [];
  const priorities = Array.isArray(profile.priorities)
    ? profile.priorities
        .filter((item): item is GuidePriority => typeof item === 'string' && item in PRIORITY_LABEL)
        .map((item) => PRIORITY_LABEL[item])
    : [];
  const summary = `行业=${industry}；规模=${String(profile.size ?? '未设置')}；部门=${departments.join('、') || '未设置'}；重点=${priorities.join('、') || '未设置'}；引导=${onboarding.status}/${onboarding.step}；最近=${answer.replace(/\s+/g, ' ').slice(0, 180)}`;
  return summary.slice(0, 800);
}

function cloneJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function subtreeHasGm(node: FlowDefinitionNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'approve') {
    const roles = node.assigneeStrategy?.roleCodes ?? [];
    if (roles.includes('gm') || /总经理|老板/.test(node.name ?? '')) return true;
  }
  if (node.next && subtreeHasGm(node.next)) return true;
  for (const branch of node.branches ?? []) {
    if (subtreeHasGm(branch.next)) return true;
  }
  return false;
}

function findGmGateway(node: FlowDefinitionNode): {
  gateway: FlowDefinitionNode;
  branch: NonNullable<FlowDefinitionNode['branches']>[number];
  sibling?: NonNullable<FlowDefinitionNode['branches']>[number];
  before: Record<string, unknown>;
} | null {
  if (node.branches && node.branches.length > 0) {
    const branch = node.branches.find((item) => subtreeHasGm(item.next));
    if (branch && branch.conditionAst) {
      const sibling = node.branches.find(
        (item) => item !== branch && item.conditionAst && isAmountCondition(item.conditionAst),
      );
      return {
        gateway: node,
        branch,
        ...(sibling ? { sibling } : {}),
        before: { ...branch.conditionAst },
      };
    }
  }
  if (node.next) {
    const nested = findGmGateway(node.next);
    if (nested) return nested;
  }
  for (const branch of node.branches ?? []) {
    if (!branch.next) continue;
    const nested = findGmGateway(branch.next);
    if (nested) return nested;
  }
  return null;
}

function isAmountCondition(value: Record<string, unknown>): boolean {
  if (value.field === 'total_amount') return true;
  const conditions = value.conditions;
  return (
    Array.isArray(conditions) &&
    conditions.some(
      (item) =>
        item && typeof item === 'object' && (item as { field?: unknown }).field === 'total_amount',
    )
  );
}

function fiveSteps(
  locate: string,
  diagnosis: string,
  hasChangeset: boolean,
): Array<{ name: string; status: 'done' | 'pending'; detail: string }> {
  return [
    { name: '定位', status: 'done', detail: locate },
    { name: '诊断', status: 'done', detail: diagnosis },
    { name: '方案', status: 'done', detail: '已给出推荐改动与默认假设' },
    {
      name: '变更集 + 预览 + 模拟',
      status: hasChangeset ? 'done' : 'pending',
      detail: '变更集草稿，未发布',
    },
    { name: '确认发布 / 一键撤回', status: 'pending', detail: '等待你在预览页确认发布' },
  ];
}
