import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../auth/auth.types';
import { ActionService } from './action.service';
import { AgentChannelService } from './agent.channel.service';

function makeAuth(isConfigAdmin: boolean): AuthContext {
  return {
    tenant: { id: 't1', timezone: 'Asia/Shanghai' },
    user: { id: 'u1' },
    session: { id: 's1', ip: '127.0.0.1' },
    via: 'web',
    currentUser: {
      id: 'u1',
      isConfigAdmin,
      permissions: isConfigAdmin ? ['*'] : ['workspace:dashboard:read'],
    },
  } as unknown as AuthContext;
}

describe('WP-38 智能体安全止血（UX-T01 / UX-T04 / UX-013）', () => {
  it('UX-T01 仅有一条待办时，说「同意」必须先生成确认草稿，用户确认后才执行审批', async () => {
    const storedDrafts = new Map<string, Record<string, unknown>>();
    const repository = {
      findConversation: vi.fn(async () => ({ id: 'conv-1', mode: 'action' })),
      appendMessage: vi.fn(async () => ({ id: 'msg-1' })),
    };
    const drafts = {
      create: vi.fn(async (input: Record<string, unknown>) => {
        const row = {
          id: input.id,
          tenantId: input.tenantId,
          userId: input.userId,
          conversationId: input.conversationId,
          intent: input.intent,
          objectCode: input.objectCode,
          payloadJson: input.payload,
          cardJson: input.card,
          status: 'pending',
          expiresAt: input.expiresAt,
        };
        storedDrafts.set(String(input.id), row);
        return row;
      }),
      latestPending: vi.fn(async () => [...storedDrafts.values()].at(-1) ?? null),
      claimPending: vi.fn(async (id: string) => storedDrafts.get(id) ?? null),
      markConfirmed: vi.fn(async () => undefined),
      markFailed: vi.fn(async () => undefined),
      markExpired: vi.fn(async () => undefined),
    };
    const flow = {
      listTasks: vi.fn(async () => ({
        total: 1,
        items: [
          {
            task: { id: 'task-1', nodeName: '部门负责人审批' },
            instance: { objectCode: 'office_expense' },
            recordTitle: '差旅报销 86 元',
            recordSerialNo: 'BX-2026-0001',
          },
        ],
      })),
      approve: vi.fn(async () => undefined),
      reject: vi.fn(async () => undefined),
    };
    const audit = { record: vi.fn(async () => undefined), tryRecord: vi.fn(async () => undefined) };
    const runs = { recordStep: vi.fn(), recordToolCall: vi.fn() };
    const cache = { get: vi.fn(async () => null), set: vi.fn(), delete: vi.fn() };
    const service = new ActionService(
      repository as never,
      drafts as never,
      {} as never,
      {} as never,
      flow as never,
      {} as never,
      {} as never,
      audit as never,
      {} as never,
      cache as never,
      runs as never,
    );

    const auth = makeAuth(false);
    const first = await service.chat(auth, 'conv-1', { content: '同意' });
    expect(flow.approve).not.toHaveBeenCalled();
    expect(first.card?.type).toBe('action_draft');
    expect(first.answer).toContain('差旅报销 86 元');
    expect(first.answer).toContain('确认');

    const second = await service.chat(auth, 'conv-1', { content: '确认' });
    expect(flow.approve).toHaveBeenCalledTimes(1);
    expect(flow.approve).toHaveBeenCalledWith(auth, 'task-1', {});
    expect(second.card?.type).toBe('task_result');
    expect(second.answer).toContain('已同意');
  });

  it('UX-T04 普通员工在办事对话框发改流程请求被礼貌拦截，不误建单据', async () => {
    const repository = {
      findConversation: vi.fn(async () => ({ id: 'conv-1', mode: 'action' })),
      appendMessage: vi.fn(async () => ({ id: 'msg-1' })),
    };
    const meta = { listObjects: vi.fn() };
    const cache = { get: vi.fn(async () => null), set: vi.fn(), delete: vi.fn() };
    const service = new ActionService(
      repository as never,
      {} as never,
      meta as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      cache as never,
      { recordStep: vi.fn(), recordToolCall: vi.fn() } as never,
    );

    const res = await service.chat(makeAuth(false), 'conv-1', {
      content: '把报销流程的总经理去掉',
    });
    expect(meta.listObjects).not.toHaveBeenCalled();
    expect(res.card?.type).toBe('permission_denied');
    expect(res.answer).toContain('管理员权限');
  });

  it('UX-T04 普通员工在微信通道发改流程请求被礼貌拦截且不加载配置智能体', async () => {
    const conv = { id: 'act-1', mode: 'action', channel: 'wechat_clawbot', updatedAt: new Date() };
    const repository = {
      findReusable: vi.fn(async () => conv),
      latestAssistantMessage: vi.fn(async () => null),
      appendMessage: vi.fn(),
    };
    const qa = { createConversation: vi.fn(async () => conv), chat: vi.fn() };
    const action = { chat: vi.fn(), decideTask: vi.fn() };
    const configAgent = { chat: vi.fn() };
    const config = { applyChangeset: vi.fn() };
    const channel = new AgentChannelService(
      repository as never,
      qa as never,
      action as never,
      configAgent as never,
      config as never,
    );

    const res = await channel.handleText(makeAuth(false), '把报销流程的总经理去掉');
    expect(res.answer).toContain('管理员权限');
    expect(configAgent.chat).not.toHaveBeenCalled();
    expect(action.chat).not.toHaveBeenCalled();
    expect(qa.chat).not.toHaveBeenCalled();
  });
});
