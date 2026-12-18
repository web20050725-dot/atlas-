import { Inject, Injectable, Optional } from '@nestjs/common';
import { AppException } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';
import { ConfigService } from '../config/config.service';
import { ActionService } from './action.service';
import { AgentRepository } from './agent.repository';
import { AgentToolLoopService } from './agent-tool-loop.service';
import { routeChannelAgent, type ChannelAgentMode } from './agent.channel.router';
import { ConfigAgentService } from './agent.config.service';
import { assertConfigAdmin } from './config.guard';
import { ModelService } from './model.service';
import { QaService } from './qa.service';

export interface ChannelAgentResult {
  mode: ChannelAgentMode;
  conversationId: string;
  answer: string;
  card?: Record<string, unknown>;
}

interface LatestCard {
  type?: string;
  [key: string]: unknown;
}

const CONFIRM_DRAFT = /^(确认|确认提交|提交|好的|可以|没问题|就这样)[。！!]?$/;
const CANCEL_DRAFT = /^(取消|放弃|不要了|作废|算了)[。！!]?$/;
const CONFIRM_PUBLISH = /^(确认发布|发布|确认并发布)[。！!]?$/;

function asCard(value: unknown): LatestCard | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as LatestCard) : null;
}

function asItems(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object' && !Array.isArray(item),
      )
    : [];
}

function withChannelHint(answer: string, card: LatestCard | null): string {
  if (!card) return answer;
  if (card.type === 'config_changeset') {
    const id = typeof card.changesetId === 'string' ? card.changesetId : '';
    const title = typeof card.title === 'string' ? card.title : '配置变更';
    return `${answer}\n\n变更集：${title}${id ? `（${id}）` : ''}\n回复「确认发布」发布；发布前不会生效。`;
  }
  if (card.type === 'action_draft') {
    return `${answer}\n\n回复「确认」提交草稿，回复「取消」放弃。`;
  }
  if (card.type === 'record_choices') {
    const items = asItems(card.items);
    const lines = items.map(
      (item, index) =>
        `${index + 1}. ${String(item.recordTitle ?? item.title ?? '未命名记录')}${item.recordSerialNo ? `（${String(item.recordSerialNo)}）` : ''}`,
    );
    return `${answer}${lines.length > 0 ? `\n\n${lines.join('\n')}\n回复序号选择。` : ''}`;
  }
  if (card.type === 'config_questions') {
    const options = asItems(card.options);
    if (options.length > 0) {
      return `${answer}\n\n${options.map((item) => `${String(item.value)} ${String(item.label)}`).join(' / ')}`;
    }
  }
  if (card.type === 'suggestion_card') {
    const options = asItems(card.options);
    if (options.length > 0) {
      const lines = options.map(
        (item, idx) => `${idx + 1}. ${String(item.label)}${item.prompt ? `（可说：${String(item.prompt)}）` : ''}`,
      );
      return `${answer}\n\n${lines.join('\n')}`;
    }
  }
  return answer;
}

/**
 * OpenClaw 微信侧的智能体统一入口。
 *
 * 只做三件事：按确定性规则选择 qa/action/config、复用会话、把最近一张助手卡片
 * 支持的快捷回复落到明确动作。配置发布必须由用户显式回复「确认发布」。
 */
@Injectable()
export class AgentChannelService {
  constructor(
    @Inject(AgentRepository) private readonly repository: AgentRepository,
    @Inject(QaService) private readonly qa: QaService,
    @Inject(ActionService) private readonly action: ActionService,
    @Inject(ConfigAgentService) private readonly configAgent: ConfigAgentService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Optional() @Inject(AgentToolLoopService) private readonly toolLoop?: AgentToolLoopService,
    @Optional() @Inject(ModelService) private readonly model?: ModelService,
  ) {}

  async handleText(auth: AuthContext, text: string): Promise<ChannelAgentResult> {
    const raw = text.trim();
    const since = new Date(Date.now() - 30 * 60 * 1000);
    const configSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [qaConversation, actionConversation, configConversation] = await Promise.all([
      this.repository.findReusable({
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        mode: 'qa',
        channel: 'wechat_clawbot',
        since,
      }),
      this.repository.findReusable({
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        mode: 'action',
        since,
      }),
      auth.currentUser.isConfigAdmin
        ? this.repository.findReusable({
            tenantId: auth.tenant.id,
            userId: auth.user.id,
            mode: 'config',
            since: configSince,
          })
        : Promise.resolve(null),
    ]);
    const [actionLatest, configLatest] = await Promise.all([
      actionConversation ? this.repository.latestAssistantMessage(actionConversation.id) : null,
      configConversation ? this.repository.latestAssistantMessage(configConversation.id) : null,
    ]);
    const actionCard = asCard(actionLatest?.cardJson);
    const configCard = asCard(configLatest?.cardJson);

    // 状态化快捷回复优先于文本路由，否则「1」「确认」这类短回复会被默认送到问答。
    if (/^[1-9]$/.test(raw)) {
      const chooseConfig =
        Boolean(configConversation && this.isNumericCard(configCard)) &&
        (!actionConversation ||
          !this.isNumericCard(actionCard) ||
          (configConversation?.updatedAt.getTime() ?? 0) >=
            (actionConversation?.updatedAt.getTime() ?? 0));
      if (chooseConfig && configConversation) {
        const result = await this.configAgent.chat(auth, configConversation.id, { content: raw });
        return this.result('config', configConversation.id, result.answer, result.card);
      }
      if (actionConversation && this.isNumericCard(actionCard)) {
        const selected = await this.selectActionChoice(
          auth,
          actionConversation.id,
          actionCard,
          Number(raw),
        );
        if (selected) return selected;
      }
    }

    if (actionConversation && this.isActionConfirm(raw, actionCard)) {
      const result = await this.action.chat(auth, actionConversation.id, { content: '确认' });
      return this.result('action', actionConversation.id, result.answer, result.card);
    }

    if (actionConversation && actionCard?.type === 'action_draft' && CANCEL_DRAFT.test(raw)) {
      const result = await this.action.chat(auth, actionConversation.id, { content: '取消' });
      return this.result('action', actionConversation.id, result.answer, result.card);
    }

    if (/^[1-9]$/.test(raw)) {
      const target =
        qaConversation ??
        (await this.qa.createConversation(auth, { mode: 'qa', channel: 'wechat_clawbot' }));
      return {
        mode: 'qa',
        conversationId: target.id,
        answer: '没有可处理的待办。回复「待办」查看当前任务，或直接描述要办的事。',
      };
    }

    if (auth.currentUser.isConfigAdmin && CONFIRM_PUBLISH.test(raw)) {
      // 微信统一入口走大模型时变更集卡片可能保存在 actionConversation 中，优先选用最新的 config_changeset 卡片
      const actionHasChangeset = actionCard?.type === 'config_changeset';
      const configHasChangeset = configCard?.type === 'config_changeset';
      const useActionCard =
        actionHasChangeset &&
        (!configHasChangeset ||
          (actionConversation?.updatedAt.getTime() ?? 0) >=
            (configConversation?.updatedAt.getTime() ?? 0));
      if (useActionCard && actionConversation) {
        return this.confirmPublish(auth, actionConversation.id, actionCard);
      }
      const target =
        configConversation ??
        (await this.qa.createConversation(auth, {
          mode: 'config',
          channel: 'wechat_clawbot',
        }));
      return this.confirmPublish(auth, target.id, configCard);
    }

    // WP-40 / ADR-009 方案 C：已配置模型网关时，微信统一入口取消正则分流，直接由大模型工具调用统一决策
    if (this.toolLoop && this.model && (await this.model.isConfigured(auth.tenant.id))) {
      const target =
        actionConversation ??
        (await this.qa.createConversation(auth, {
          mode: 'action',
          channel: 'wechat_clawbot',
        }));
      const looped = await this.toolLoop.run({
        auth,
        conversationId: target.id,
        mode: 'unified',
        content: raw,
        channel: 'wechat_clawbot',
      });
      const resolvedMode: ChannelAgentMode =
        looped.card?.type === 'config_changeset' ||
        looped.card?.type === 'config_guide_map' ||
        looped.card?.type === 'config_templates'
          ? 'config'
          : looped.citations.length > 0 && !looped.card
            ? 'qa'
            : 'action';
      return this.result(resolvedMode, target.id, looped.answer, looped.card);
    }

    const route = routeChannelAgent(raw, auth.currentUser.isConfigAdmin);
    if (route.denied) {
      const target =
        actionConversation ??
        qaConversation ??
        (await this.qa.createConversation(auth, {
          mode: 'action',
          channel: 'wechat_clawbot',
        }));
      return {
        mode: 'action',
        conversationId: target.id,
        answer: '修改审批流程、表单或权限需要管理员权限，你可以联系公司管理员处理。',
      };
    }
    if (route.mode === 'config') assertConfigAdmin(auth);
    const conversation =
      route.mode === 'action'
        ? actionConversation
        : route.mode === 'config'
          ? configConversation
          : qaConversation;
    const target =
      conversation ??
      (await this.qa.createConversation(auth, {
        mode: route.mode,
        channel: 'wechat_clawbot',
      }));
    const latest = await this.repository.latestAssistantMessage(target.id);
    const card = asCard(latest?.cardJson);
    const content = route.content;

    if (route.mode === 'config' && CONFIRM_PUBLISH.test(content)) {
      return this.confirmPublish(auth, target.id, card);
    }
    if (route.mode === 'action' && this.isActionConfirm(content, card)) {
      const result = await this.action.chat(auth, target.id, { content: '确认' });
      return this.result('action', target.id, result.answer, result.card);
    }
    if (route.mode === 'action') {
      const result = await this.action.chat(auth, target.id, { content });
      return this.result('action', target.id, result.answer, result.card);
    }
    if (route.mode === 'config') {
      if (CONFIRM_PUBLISH.test(content) && !card) {
        return {
          mode: 'config',
          conversationId: target.id,
          answer: '当前没有待发布的配置变更集。可以回复「完善度地图」查看下一步。',
        };
      }
      const result = await this.configAgent.chat(auth, target.id, { content });
      return this.result('config', target.id, result.answer, result.card);
    }
    const result = await this.qa.chat(auth, target.id, { content });
    return this.result('qa', target.id, result.answer);
  }

  private isNumericCard(card: LatestCard | null): boolean {
    if (!card?.type) return false;
    if (card.type === 'record_choices') return true;
    if (card.type === 'action_draft') return true;
    return card.type.startsWith('config_') && card.type !== 'config_changeset';
  }

  private isActionConfirm(content: string, card: LatestCard | null): boolean {
    if (!card) return false;
    if (card.type === 'action_draft') {
      return CONFIRM_DRAFT.test(content) || content === '1';
    }
    return false;
  }

  private async selectActionChoice(
    auth: AuthContext,
    conversationId: string,
    card: LatestCard | null,
    index: number,
  ): Promise<ChannelAgentResult | null> {
    if (card?.type !== 'record_choices') return null;
    const item = asItems(card.items)[index - 1];
    if (!item) return null;
    const intent =
      card.intent === 'reject' ? 'reject' : card.intent === 'approve' ? 'approve' : null;
    const taskId = typeof item.taskId === 'string' ? item.taskId : '';
    if (intent && taskId) {
      const result = await this.action.decideTask(auth, conversationId, taskId, intent);
      return this.result('action', conversationId, result.answer, result.card);
    }
    const keyword = String(
      item.recordSerialNo ?? item.serialNo ?? item.recordTitle ?? item.title ?? '',
    );
    if (keyword) {
      const result = await this.action.chat(auth, conversationId, {
        content: `同意 ${keyword}`,
      });
      return this.result('action', conversationId, result.answer, result.card);
    }
    return null;
  }

  private async confirmPublish(
    auth: AuthContext,
    conversationId: string,
    card: LatestCard | null,
  ): Promise<ChannelAgentResult> {
    const changesetId =
      card?.type === 'config_changeset' && typeof card.changesetId === 'string'
        ? card.changesetId
        : '';
    if (!changesetId) {
      return {
        mode: 'config',
        conversationId,
        answer: '当前没有待发布的配置变更集。可以回复「完善度地图」查看下一步。',
      };
    }
    try {
      const applied = await this.config.applyChangeset(auth, changesetId, true);
      const targetVersion =
        typeof applied.targetVersion === 'number' ? ` v${applied.targetVersion}` : '';
      const answer = `已发布变更集「${applied.title}」，配置版本推进到${targetVersion || '最新版本'}；新配置已生效。`;
      const card = { type: 'config_published', changesetId, targetVersion: applied.targetVersion };
      await this.repository.appendMessage({
        conversationId,
        role: 'assistant',
        content: answer,
        cardJson: card,
      });
      return { mode: 'config', conversationId, answer, card };
    } catch (error) {
      if (error instanceof AppException) {
        return {
          mode: 'config',
          conversationId,
          answer: `发布没有完成：${error.message}。变更集仍是草稿，可在网页预览后重新确认。`,
          card: { type: 'config_publish_failed', changesetId, message: error.message },
        };
      }
      throw error;
    }
  }

  private result(
    mode: ChannelAgentMode,
    conversationId: string,
    answer: string,
    card?: unknown,
  ): ChannelAgentResult {
    const normalized = asCard(card);
    return {
      mode,
      conversationId,
      answer: withChannelHint(answer, normalized),
      ...(normalized ? { card: normalized } : {}),
    };
  }
}
