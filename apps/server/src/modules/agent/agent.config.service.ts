import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { AtomicOp } from '@atlas/changeset';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { getTemplatePack } from '@atlas/templates';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { ConfigService } from '../config/config.service';
import { TemplateService } from '../template/template.service';
import { AgentRepository, type AgentConversationRow } from './agent.repository';
import { AgentToolLoopService } from './agent-tool-loop.service';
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
  citations: Array<{ index: number; docId: string; title: string; sectionTitle: string }>;
  images?: Array<{ url: string; docId: string; title: string; sectionTitle: string; alt?: string }>;
  usage: ModelUsage | null;
  degraded: boolean;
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

const PRIORITY_OPTIONS = [
  { value: '1', label: '报销采购' },
  { value: '2', label: '生产报工' },
  { value: '3', label: '工单工时' },
  { value: '4', label: '制度问答' },
];

const ORG_TYPE_LABEL: Record<string, string> = {
  group: '集团',
  company: '公司',
  factory: '工厂',
  workshop: '车间',
  dept: '部门',
  line: '产线',
  team: '班组',
  station: '工位',
  warehouse: '仓库',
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
    @Optional() @Inject(AgentToolLoopService) private readonly toolLoop?: AgentToolLoopService,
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
    // WP-40 / ADR-009 方案 C：引导完成后且已配置模型网关，配置对话全量交由大模型工具调用循环处理
    if (
      onboarding.status === 'completed' &&
      !/重新引导|重新开始引导|重新配置企业|从头再来|重新走一遍/.test(input.content) &&
      this.toolLoop &&
      (await this.model.isConfigured(auth.tenant.id))
    ) {
      const looped = await this.toolLoop.run({
        auth,
        conversationId,
        mode: 'config',
        content: input.content,
        focus: focus ?? null,
        channel: conversation.channel,
        userMessageSaved: true,
      });
      const latestProfile =
        (await this.guideRepository.getProfile(auth.tenant.id))?.profileJson ?? profile;
      await this.guideRepository.updateConversation(conversationId, {
        summary: buildSummary(latestProfile, readOnboarding(latestProfile), looped.answer),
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
        detail: {
          intent: typeof looped.card?.type === 'string' ? looped.card.type : 'tool_loop',
          question: input.content.slice(0, 200),
          tools: looped.executedTools.map((t) => t.name),
        },
        ip: auth.session.ip,
      });
      return {
        messageId: looped.messageId,
        answer: looped.answer,
        citations: [],
        usage: looped.usage,
        degraded: looped.degraded,
        guardHits: looped.guardHits,
        ...(looped.card ? { card: looped.card as ConfigAgentCard } : {}),
      };
    }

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
    let step = Math.max(0, Math.min(4, onboarding.step));
    if (step === 0 && answers.industry) step = 1;
    // 已经进入「架构确认」但没有部门信息时，回到部门问题重新收集
    if (step === 2 && (answers.departments?.length ?? 0) === 0) step = 1;

    // 规模既可能在 answers 里，也可能只写进了画像，两处都取
    const currentScale: string | null =
      answers.scale ?? (typeof profile.size === 'string' ? profile.size : null);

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
      if ((answers.departments?.length ?? 0) === 0) {
        return this.guideAnswer(
          auth,
          content,
          '公司规模与主要部门/车间',
          '还没识别到具体部门。直接说部门或车间名即可，例如「生产部、品质部、仓储部」。',
          {
            type: 'config_questions',
            step: 2,
            question: '人员规模与主要部门/车间',
            hint: '一句话即可，例如「80人，生产部、品质部、冲压车间」。',
            inputMode: 'text',
            profile: savedProfile,
          },
        );
      }
      return {
        answer: `先核对一下组织架构：${answers.scale ? `规模 ${answers.scale}，` : ''}部门/车间：${(answers.departments ?? [])
          .map((name) => `${name}${isWorkshopName(name) ? '（车间）' : ''}`)
          .join('、')}。需要补充的直接说，没问题回复「确认」，我再生成初版组织架构。`,
        card: {
          type: 'config_org_confirm',
          step: 2,
          scale: answers.scale ?? currentScale,
          departments: (answers.departments ?? []).map((name) => ({
            name,
            type: isWorkshopName(name) ? '车间' : '部门',
          })),
          profile: savedProfile,
        },
      };
    }

    // —— 先核对组织架构，确认后才生成变更集 ——
    if (step === 2) {
      const confirmWords = /(确认|没问题|可以|就这样|对|是的|继续|下一步|开始|好了)/;
      if (!confirmWords.test(content)) {
        const extra = parseDepartments(content);
        if (extra.length > 0) {
          const merged = Array.from(new Set([...(answers.departments ?? []), ...extra]));
          const state: OnboardingState = {
            status: 'in_progress',
            step: 2,
            answers: { ...answers, departments: merged },
          };
          const savedProfile = await this.saveOnboarding(auth, profile, state);
          return {
            answer: `已补充：${extra.join('、')}。当前组织架构：${merged
              .map((name) => `${name}${isWorkshopName(name) ? '（车间）' : ''}`)
              .join('、')}。还有要加的吗？没问题回复「确认」。`,
            card: {
              type: 'config_org_confirm',
              step: 2,
              scale: currentScale,
              departments: merged.map((name) => ({
                name,
                type: isWorkshopName(name) ? '车间' : '部门',
              })),
              profile: savedProfile,
            },
          };
        }
        return this.guideAnswer(
          auth,
          content,
          '核对初版组织架构（公司 / 部门 / 车间）',
          '需要补充的直接说部门或车间名；没问题回复「确认」，我再生成初版组织架构。',
          {
            type: 'config_org_confirm',
            step: 2,
            scale: currentScale,
            departments: (answers.departments ?? []).map((name) => ({
              name,
              type: isWorkshopName(name) ? '车间' : '部门',
            })),
          },
        );
      }

      const industryCode = answers.industry ?? 'general';
      const orgTemplate = TEMPLATE_BY_INDUSTRY[industryCode];
      const orgOps = this.buildOrgOps(orgTemplate, answers.departments ?? []);
      if (orgOps.length === 0) {
        await this.saveOnboarding(auth, profile, { status: 'in_progress', step: 4, answers });
        return {
          answer: '组织架构里没有需要新建的单位。第三问：最先想管好的 1–2 件事？回复序号，可多选：1 报销采购 / 2 生产报工 / 3 工单工时 / 4 制度问答。',
          card: priorityCard(),
        };
      }
      try {
        const created = await this.config.create(
          auth,
          { title: '初版组织架构', ops: orgOps },
          'ui',
        );
        const id = created.changeset.id;
        await this.saveOnboarding(auth, profile, {
          status: 'in_progress',
          step: 3,
          answers,
          orgChangesetId: id,
        });
        return {
          answer: `初版组织架构已生成变更集（共 ${orgOps.length} 个组织单位）。发布前不生效：先到「配置版本」预览并发布，然后回复「继续」，我再接着配业务对象和审批。`,
          card: {
            type: 'config_org_changeset',
            changesetId: id,
            title: '初版组织架构',
            unitCount: orgOps.length,
            previewPath: `/system/changesets`,
          },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          answer: `组织架构变更集没有生成成功：${message}。可以修正后回复「确认」重试。`,
          card: { type: 'config_error', step: 2, retry: true, message, answers },
        };
      }
    }

    // —— 组织架构变更集已生成，等用户继续 ——
    if (step === 3) {
      if (/(继续|下一步|发布了|已发布|好了|可以|接着|业务)/.test(content)) {
        const orgChangesetId = onboarding.orgChangesetId;
        if (orgChangesetId) {
          let orgStatus = 'applied';
          try {
            const orgChangeset = await this.config.getChangeset(auth, orgChangesetId);
            orgStatus = (orgChangeset as { status?: string }).status ?? 'applied';
          } catch {
            // 读不到状态就按已发布往下走，避免卡住用户
          }
          if (orgStatus !== 'applied') {
            return {
              answer:
                '初版组织架构还没发布。业务对象和审批流要挂在真实存在的部门上，先点下面的按钮到「配置版本」发布这份组织架构变更集，发布后回复「继续」。',
              card: {
                type: 'config_org_changeset',
                changesetId: orgChangesetId,
                title: '初版组织架构',
                previewPath: `/system/changesets`,
              },
            };
          }
        }
        await this.saveOnboarding(auth, profile, { status: 'in_progress', step: 4, answers });
        const org = await this.describeOrgTree(auth);
        const orgText =
          org.units.length > 0
            ? org.units
                .map((unit) => `${'　'.repeat(unit.depth)}${unit.type}：${unit.name}`)
                .join('\n')
            : '（还没有组织单位）';
        return {
          answer:
            `这是你当前的组织架构，共 ${org.count} 个单位：\n${orgText}\n\n` +
            '组织架构已经落地，在组织架构页面可以直接核对、补人或调整。\n' +
            '要开始配业务，回复 1–4 选最先想管好的事（可多选）：1 报销采购 / 2 生产报工 / 3 工单工时 / 4 制度问答。',
          card: {
            type: 'config_org_summary',
            unitCount: org.count,
            units: org.units,
            orgPath: '/org',
            changesetPath: '/system/changesets',
            question: '最先想管好的 1–2 件事',
            options: PRIORITY_OPTIONS,
          },
        };
      }
      return this.guideAnswer(
        auth,
        content,
        '组织架构变更集已生成，等待你在「配置版本」里发布',
        '组织架构变更集已生成。点下面的按钮到「配置版本」预览并发布，发布后回复「继续」，我再配业务；想先调整架构也可以直接说。',
        {
          type: 'config_org_changeset',
          changesetId: onboarding.orgChangesetId,
          title: '初版组织架构',
          previewPath: '/system/changesets',
        },
      );
    }

    // —— 业务重点 → 初版业务体系 ——
    const priorities = parsePriorityChoice(content);
    if (priorities.length === 0) {
      return this.guideAnswer(
        auth,
        content,
        '最先想管好的 1–2 件事（1 报销采购 / 2 生产报工 / 3 工单工时 / 4 制度问答）',
        '第三问需要至少选一项：报销采购、生产报工、工单工时、制度问答。回复 1–4 即可。',
        priorityCard(),
      );
    }
    answers.priorities = priorities;
    const businessIndustry = answers.industry ?? 'general';
    const businessTemplate = TEMPLATE_BY_INDUSTRY[businessIndustry];
    const state: OnboardingState = { status: 'in_progress', step: 4, answers };
    await this.saveOnboarding(auth, profile, state);
    try {
      const installed = await this.templates.installWithExtraOps(
        auth,
        businessTemplate,
        { params: {} },
        [],
      );
      const changeset = installed.changeset as { id: string };
      const completed: OnboardingState = {
        status: 'completed',
        step: 4,
        answers,
        changesetId: changeset.id,
        completedAt: new Date().toISOString(),
      };
      await this.saveOnboarding(auth, profile, completed, businessIndustry);
      await this.guides.syncTemplateTasks(auth, installed.guideTasks ?? []);
      const counts = await this.guideRepository.counts(auth.tenant.id);
      return {
        answer: '初版业务体系已生成变更集：业务对象、审批流程与看板都按你选的方向准备好了。发布前不生效，到「配置版本」预览并发布即可。',
        card: {
          type: 'config_changeset',
          changesetId: changeset.id,
          title: '初版业务体系',
          source: 'template',
          publishPath: `/api/v1/config/changesets/${changeset.id}/apply`,
          previewPath: `/system/changesets`,
          impact: installed.impact,
          validation: installed.validation,
          diagnosis: `按行业与业务重点生成初版业务对象与审批，同步 ${installed.guideTasks.length} 个上手任务。`,
          simulation: {
            affectedRecords: installed.impact.affectedRecords,
            runningFlows: installed.impact.runningFlows,
            affectedUsers: installed.impact.affectedUsers,
          },
          steps: fiveSteps('确认架构', '发布组织架构', false),
          counts,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        answer: `业务变更集没有生成成功：${message}。答案已保留，可以修正后回复「重试生成」。`,
        card: { type: 'config_error', step: 4, retry: true, message, answers },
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
    if (/重新引导|重新开始引导|重新配置企业|从头再来|重新走一遍/.test(content)) {
      const state: OnboardingState = { status: 'in_progress', step: 0, answers: {} };
      await this.saveOnboarding(auth, profile, state);
      const intro = this.askIndustry('好，我们重新走一遍首次引导。');
      return { ...intro, answer: `${intro.answer}（行业决定后面推荐的组织架构和单据模板）` };
    }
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
    // 只给模型业务语言，不传内部编码、焦点标识与原始 JSON
    const industryLabel = INDUSTRY_LABEL[industry as Industry] ?? '未填写';
    const scale = typeof profile.size === 'string' ? profile.size : '';
    const departments = Array.isArray(profile.departments)
      ? (profile.departments as string[]).filter((item) => typeof item === 'string')
      : [];
    const profileText = [
      `行业：${industryLabel}`,
      scale ? `规模：${scale}` : '',
      departments.length > 0 ? `已建部门/车间：${departments.join('、')}` : '部门尚未建立',
    ]
      .filter(Boolean)
      .join('；');
    const focusNote = focus ? '用户是从某个具体配置页面过来提问的。' : '';
    const card: ConfigAgentCard = {
      type: 'config_help',
      counts,
      suggestions: ['采购 5000 以下别给总经理批', '把付款凭证号字段隐藏', '看完善度地图'],
    };
    const ruleAnswer = `我可以帮你解释当前配置、按你的目标生成变更集草稿、模拟影响或生成回滚草稿。当前有 ${counts.objects} 个业务对象、${counts.flows} 条流程、${counts.runningFlows} 张在途审批；企业画像：${profileText}。你可以直接说「采购 5000 以下别给总经理批」「把付款凭证号隐藏」或「看完善度地图」。`;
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
              '严禁输出任何英文编码、下划线标识、字段名、JSON 键名、UUID、接口路径或模板编号；' +
              '一律用业务语言（公司、部门、车间、单据、审批、角色）表达。' +
              '回答控制在 300 字以内，必要时给 1–2 条可以直接照抄的中文指令示例。',
          },
          {
            role: 'user',
            content:
              `企业画像：${profileText}\n` +
              `当前配置规模：业务对象 ${counts.objects} 个、流程 ${counts.flows} 条、在途审批 ${counts.runningFlows} 张。\n` +
              `${focusNote}用户问题：${content}`,
          },
        ],
        { temperature: 0.4, maxTokens: 700 },
      );
      const answer = humanizeModelText(result.content);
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
              '严禁输出英文编码、下划线标识、字段名、JSON 键名、UUID、接口路径；' +
              '最后用一句话把话题带回当前需要确认的问题。回答控制在 150 字以内。',
          },
          {
            role: 'user',
            content: `当前引导问题：${question}\n用户输入：${content}`,
          },
        ],
        { temperature: 0.3, maxTokens: 400 },
      );
      const answer = humanizeModelText(result.content);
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
        previewPath: `/system/changesets`,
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
        previewPath: `/system/changesets`,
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
        previewPath: `/system/changesets`,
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

  /**
   * 读取当前已落地的组织单位，按父子关系展开成「层级 + 名称」清单，
   * 供引导第三问把组织架构直接列给用户看。
   */
  private async describeOrgTree(auth: AuthContext): Promise<{
    count: number;
    units: Array<{ name: string; type: string; depth: number }>;
  }> {
    const { snapshot } = await this.config.exportConfig(auth);
    const rows = (snapshot.orgUnits ?? []) as Array<{
      id: string;
      name: string;
      typeCode: string;
      parentId?: string | null;
      sort?: number | null;
    }>;
    const children = new Map<string | null, typeof rows>();
    for (const row of rows) {
      const key = row.parentId ?? null;
      const list = children.get(key) ?? [];
      list.push(row);
      children.set(key, list);
    }
    for (const list of children.values()) {
      list.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
    }
    const units: Array<{ name: string; type: string; depth: number }> = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const row of children.get(parentId) ?? []) {
        units.push({
          name: row.name,
          type: ORG_TYPE_LABEL[row.typeCode] ?? '单位',
          depth,
        });
        walk(row.id, depth + 1);
      }
    };
    walk(null, 0);
    return { count: units.length, units };
  }

  /**
   * 只生成组织单位（公司/工厂、部门、车间），作为「先搭企业架构」的独立变更集。
   * 组织编码与模板预置保持一致，后续安装业务模板时这些单位会被自动跳过。
   */
  private buildOrgOps(templateCode: string, departments: string[]): AtomicOp[] {
    const pack = getTemplatePack(templateCode);
    const packOrg = (pack?.orgUnits ?? []) as Array<{
      code: string;
      name: string;
      typeCode: string;
      parentCode?: string | null;
      sort?: number;
    }>;
    const ops: AtomicOp[] = [];
    for (const unit of packOrg) {
      ops.push({
        op: 'org.unit.create',
        code: unit.code,
        name: unit.name,
        typeCode: normalizeOrgType(unit.typeCode),
        ...(unit.parentCode ? { parentCode: unit.parentCode } : {}),
        sort: unit.sort ?? 0,
      });
    }
    const companyCode = packOrg.find((unit) => unit.typeCode === 'company')?.code;
    if (!companyCode) {
      ops.push({
        op: 'org.unit.create',
        code: 'auto_company',
        name: '公司总部',
        typeCode: 'company',
        sort: 0,
      });
    }
    const baseCode = companyCode ?? 'auto_company';
    const plantCode = packOrg.find((unit) => unit.typeCode === 'factory')?.code;
    const existingNames = new Set(packOrg.map((unit) => unit.name));
    let index = 0;
    for (const name of departments) {
      if (existingNames.has(name)) continue;
      index += 1;
      const isWorkshop = isWorkshopName(name);
      ops.push({
        op: 'org.unit.create',
        code: `auto_dept_${index}`,
        name,
        typeCode: isWorkshop ? 'workshop' : 'dept',
        parentCode: isWorkshop ? (plantCode ?? baseCode) : baseCode,
        sort: 100 + index,
      });
    }
    return ops;
  }
}

function isWorkshopName(name: string): boolean {
  return /车间|产线|工段|线$/.test(name);
}

/** 模板数据与租户组织类型命名可能不一致，落库前统一成租户实际类型编码。 */
function normalizeOrgType(typeCode: string): string {
  const aliases: Record<string, string> = { department: 'dept', section: 'dept' };
  return aliases[typeCode] ?? typeCode;
}

/**
 * 业务重点只认「序号」或完整词条，不能靠单字猜：
 * 「生产部」「质量部」这类部门名、车间名一律不当作业务重点，避免误触发模板安装。
 */
function parsePriorityChoice(text: string): GuidePriority[] {
  const value = text.trim();
  if (!value || value.length > 20) return [];
  if (/部$|部门|车间|工厂|公司|班组|产线|中心|团队|科室/.test(value)) return [];
  return parsePriorities(value);
}

/** 引导第三问的固定选项卡片，多处以同一结构复用。 */
function priorityCard(): ConfigAgentCard {
  return {
    type: 'config_questions',
    step: 3,
    question: '最先想管好的 1–2 件事',
    multiple: true,
    options: PRIORITY_OPTIONS,
  };
}

/** 抹掉模型可能带出的内部标识（编码、字段名、UUID、接口路径、卡片类型）。 */
function humanizeModelText(text: string): string {
  return text
    .replace(/`/g, '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '')
    .replace(/\b(flow|object|template|changeset|card)\/[a-z0-9_-]+/gi, '相关配置')
    .replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/gi, '')
    .replace(/changesetId|focusJson|cardJson|profileJson/g, '变更集')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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
      ...(typeof value.orgChangesetId === 'string' ? { orgChangesetId: value.orgChangesetId } : {}),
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
