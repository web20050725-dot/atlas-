import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../auth/auth.types';
import { AgentChannelService } from './agent.channel.service';

const auth = {
  tenant: { id: 't1' },
  user: { id: 'u1' },
  session: { id: 's1', ip: '127.0.0.1' },
  via: 'wechat',
  currentUser: { id: 'u1', isConfigAdmin: true },
} as unknown as AuthContext;

const qaResult = {
  messageId: 'm1',
  answer: 'qa answer',
  citations: [],
  usage: null,
  degraded: false,
  guardHits: { invalidCitations: [], redactedTitles: [] },
};

function conversation(id: string, mode: string, updatedAt = new Date()) {
  return { id, mode, channel: 'wechat_clawbot', updatedAt } as never;
}

function build(options: {
  configCard?: Record<string, unknown>;
  actionCard?: Record<string, unknown>;
}) {
  const qaConversation = conversation('qa', 'qa');
  const actionConversation = conversation('action', 'action');
  const configConversation = conversation('config', 'config');
  const repository = {
    findReusable: vi.fn(async ({ mode }: { mode: string }) =>
      mode === 'qa' ? qaConversation : mode === 'action' ? actionConversation : configConversation,
    ),
    latestAssistantMessage: vi.fn(async (id: string) => {
      if (id === 'config' && options.configCard) return { cardJson: options.configCard };
      if (id === 'action' && options.actionCard) return { cardJson: options.actionCard };
      return null;
    }),
    appendMessage: vi.fn(async () => undefined),
  };
  const qa = {
    createConversation: vi.fn(async () => qaConversation),
    chat: vi.fn(async () => qaResult),
  };
  const action = {
    chat: vi.fn(async () => ({ ...qaResult, answer: 'action answer' })),
    decideTask: vi.fn(async () => ({ ...qaResult, answer: 'action decided' })),
  };
  const configAgent = {
    chat: vi.fn(async () => ({ ...qaResult, answer: 'config answer' })),
  };
  const config = {
    applyChangeset: vi.fn(async () => ({ title: '采购流程', targetVersion: 9 })),
  };
  const service = new AgentChannelService(
    repository as never,
    qa as never,
    action as never,
    configAgent as never,
    config as never,
  );
  return { service, repository, qa, action, configAgent, config };
}

describe('WP-23 OpenClaw 微信智能体状态化路由', () => {
  it('配置引导中的数字回复进入配置智能体', async () => {
    const { service, configAgent } = build({
      configCard: { type: 'config_questions', options: [] },
      actionCard: { type: 'record_choices', items: [] },
    });
    const result = await service.handleText(auth, '1');
    expect(result.mode).toBe('config');
    expect(configAgent.chat).toHaveBeenCalledWith(auth, 'config', { content: '1' });
  });

  it('确认发布只发布最近一张变更集卡片', async () => {
    const { service, config, repository } = build({
      configCard: { type: 'config_changeset', changesetId: 'cs-1', title: '采购流程' },
    });
    const result = await service.handleText(auth, '确认发布');
    expect(config.applyChangeset).toHaveBeenCalledWith(auth, 'cs-1', true);
    expect(result.answer).toContain('v9');
    expect(repository.appendMessage).toHaveBeenCalled();
  });

  it('待办卡片数字按 taskId 精确同意或驳回', async () => {
    const { service, action } = build({
      actionCard: {
        type: 'record_choices',
        intent: 'approve',
        items: [{ taskId: 'task-1', recordTitle: '采购单' }],
      },
    });
    const result = await service.handleText(auth, '1');
    expect(action.decideTask).toHaveBeenCalledWith(auth, 'action', 'task-1', 'approve');
    expect(result.mode).toBe('action');
  });

  it('无状态数字回复不误入知识库', async () => {
    const { service } = build({});
    const result = await service.handleText(auth, '9');
    expect(result.answer).toContain('没有可处理的待办');
  });

  it('配置会话按 7 天复用，微信问答会话按 30 分钟复用', async () => {
    const { service, repository } = build({});
    await service.handleText(auth, '今天食堂几点开饭');
    const calls = repository.findReusable.mock.calls.map(
      ([input]) => input as { mode: string; since: Date },
    );
    const qaSince = calls.find((input) => input.mode === 'qa')?.since as Date;
    const configSince = calls.find((input) => input.mode === 'config')?.since as Date;
    expect(Date.now() - qaSince.getTime()).toBeLessThan(31 * 60 * 1000);
    expect(Date.now() - configSince.getTime()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
  });

  it('普通问题走知识库并复用微信会话', async () => {
    const { service, qa } = build({});
    const result = await service.handleText(auth, '今天食堂几点开饭');
    expect(result.mode).toBe('qa');
    expect(qa.chat).toHaveBeenCalledWith(auth, 'qa', { content: '今天食堂几点开饭' });
  });
});
