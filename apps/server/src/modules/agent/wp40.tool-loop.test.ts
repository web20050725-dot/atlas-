import { describe, expect, it, vi } from 'vitest';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';
import { AgentToolExecutorService, type ToolExecutionContext } from './agent-tool-executor.service';
import { AgentToolLoopService, MAX_TOOL_LOOP_STEPS } from './agent-tool-loop.service';
import {
  buildModelUnavailableFallback,
  buildToolsForSession,
  CONFIG_TOOL_NAMES,
  FORBIDDEN_TOOL_NAMES,
} from './agent-tools.catalog';
import { ModelService } from './model.service';
import type { ModelHttp } from './model.types';

function makeAuth(isConfigAdmin: boolean): AuthContext {
  return {
    tenant: { id: 't1', timezone: 'Asia/Shanghai' },
    user: { id: 'u1' },
    session: { id: 's1', ip: '127.0.0.1' },
    via: 'web',
    currentUser: {
      id: 'u1',
      name: isConfigAdmin ? '王总' : '小陈',
      isConfigAdmin,
      permissions: isConfigAdmin ? ['*'] : ['workspace:dashboard:read'],
    },
  } as unknown as AuthContext;
}

describe('WP-40 全量大模型工具调用安全与契约门禁（ADR-009 方案 C / UX-T05）', () => {
  it('角色工具硬隔离：普通员工绝不挂载任何 config 工具，且永不暴露直接写/发布工具', () => {
    const modes = ['qa', 'action', 'config', 'unified'] as const;
    for (const mode of modes) {
      const empTools = buildToolsForSession({ mode, isConfigAdmin: false }).map(
        (t) => t.function.name,
      );
      const adminTools = buildToolsForSession({ mode, isConfigAdmin: true }).map(
        (t) => t.function.name,
      );

      for (const forbidden of FORBIDDEN_TOOL_NAMES) {
        expect(empTools).not.toContain(forbidden);
        expect(adminTools).not.toContain(forbidden);
      }
      for (const cfgTool of CONFIG_TOOL_NAMES) {
        expect(empTools).not.toContain(cfgTool);
      }
    }

    const adminConfigTools = buildToolsForSession({ mode: 'config', isConfigAdmin: true }).map(
      (t) => t.function.name,
    );
    expect(adminConfigTools).toEqual(expect.arrayContaining([...CONFIG_TOOL_NAMES]));
  });

  it('ModelService 支持 OpenAI tools / tool_calls（允许 content 为 null 且保留 reasoning_content）', async () => {
    let capturedBody: Record<string, unknown> = {};
    const fakeHttp: ModelHttp = {
      request: vi.fn(async (req) => {
        capturedBody = JSON.parse(req.body) as Record<string, unknown>;
        return {
          status: 200,
          text: JSON.stringify({
            model: 'mock-tool-llm',
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  reasoning_content: '识别为报销草稿',
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: {
                        name: 'create_record_draft',
                        arguments: '{"objectCode":"office_expense","amount":86}',
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
        };
      }),
    };
    const repo = {
      getGateway: vi.fn(async () => ({
        value: { baseUrl: 'https://llm.test/v1', chatModel: 'mock-tool-llm', timeoutMs: 5000 },
        encryptedApiKey: null,
      })),
      recordUsage: vi.fn(async () => undefined),
    };
    const runs = { recordStep: vi.fn(), recordModelSuccess: vi.fn() };
    const model = new ModelService(repo as never, {} as never, fakeHttp, runs as never);
    const tools = buildToolsForSession({ mode: 'action', isConfigAdmin: false });
    const res = await model.chat('t1', 'u1', 'action', [{ role: 'user', content: '打车钱86帮我报了' }], {
      tools,
      toolChoice: 'auto',
    });

    expect(Array.isArray(capturedBody.tools)).toBe(true);
    expect(capturedBody.tool_choice).toBe('auto');
    expect(res.content).toBe('');
    expect(res.reasoningContent).toBe('识别为报销草稿');
    expect(res.toolCalls?.[0]?.function.name).toBe('create_record_draft');
  });

  it('执行器纵深防御：禁止直接审批/发布，非管理员调 config 工具被拒绝，propose_changeset 强制 source=agent 且 autoApply=false', async () => {
    const flow = {
      listTasks: vi.fn(async () => ({
        total: 1,
        items: [
          {
            task: { id: 't-1', nodeName: '财务复核' },
            instance: { objectCode: 'office_expense' },
            recordTitle: '差旅报销',
            recordSerialNo: 'BX-01',
          },
        ],
      })),
      approve: vi.fn(),
      reject: vi.fn(),
    };
    const drafts = { create: vi.fn(async () => ({ id: 'd-1' })) };
    const config = {
      create: vi.fn(async () => ({
        changeset: { id: 'cs-1', title: '新增喷涂车间' },
        impact: { warnings: [] },
      })),
    };
    const runs = { recordStep: vi.fn(), recordToolCall: vi.fn() };
    const executor = new AgentToolExecutorService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      flow as never,
      {} as never,
      config as never,
      {} as never,
      {} as never,
      {} as never,
      drafts as never,
      {} as never,
      {} as never,
      runs as never,
    );

    // 1. 禁止工具被拦截
    const empCtx: ToolExecutionContext = {
      auth: makeAuth(false),
      conversationId: 'c1',
      citations: [],
      images: [],
      executedTools: [],
    };
    const forbiddenRes = JSON.parse(await executor.execute(empCtx, 'apply_changeset', '{}'));
    expect(forbiddenRes.ok).toBe(false);

    // 2. 普通员工调 config 工具被拦截
    const overreachRes = JSON.parse(
      await executor.execute(empCtx, 'propose_changeset', '{"kind":"org_unit_create","title":"加车间"}'),
    );
    expect(overreachRes.ok).toBe(false);
    expect(empCtx.card?.type).toBe('permission_denied');

    // 3. prepare_task_decision 只建草稿、绝不直接调用 flow.approve
    const approveRes = JSON.parse(
      await executor.execute(empCtx, 'prepare_task_decision', '{"decision":"approve"}'),
    );
    expect(approveRes.ok).toBe(true);
    expect(flow.approve).not.toHaveBeenCalled();
    expect(drafts.create).toHaveBeenCalledTimes(1);
    expect(empCtx.card?.type).toBe('action_draft');

    // 4. 配置管理员 propose_changeset 强制 source='agent' 且 autoApply=false
    const adminCtx: ToolExecutionContext = {
      auth: makeAuth(true),
      conversationId: 'c2',
      citations: [],
      images: [],
      executedTools: [],
    };
    const csRes = JSON.parse(
      await executor.execute(
        adminCtx,
        'propose_changeset',
        '{"kind":"org_unit_create","title":"新增喷涂车间","orgUnitName":"喷涂车间"}',
      ),
    );
    expect(csRes.ok).toBe(true);
    expect(config.create).toHaveBeenCalledWith(
      adminCtx.auth,
      expect.objectContaining({ autoApply: false, title: '新增喷涂车间' }),
      'agent',
    );
    expect(adminCtx.card?.type).toBe('config_changeset');
  });

  it('ReAct 循环：多轮工具调用受 MAX_TOOL_LOOP_STEPS(6) 限制、暂扣旁白、模型不可用时降级为可点击引导卡片（D8）', async () => {
    const repo = {
      appendMessage: vi.fn(async () => ({ id: 'm-1' })),
      listMessages: vi.fn(async () => []),
    };
    const meta = { listObjects: vi.fn(async () => ({ items: [] })) };
    const runs = { recordStep: vi.fn(), recordToolCall: vi.fn() };

    // 场景 A：2 轮 ReAct（第 1 轮旁白+tool_call，第 2 轮最终答复），验证暂扣旁白不泄露
    const modelA = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: '我先帮你查一下草稿…',
          usage: { promptTokens: 10, completionTokens: 5, latencyMs: 50, model: 'test' },
          toolCalls: [
            {
              id: 'call_a',
              type: 'function',
              function: {
                name: 'suggest_next_actions',
                arguments: JSON.stringify({
                  reason: 'greeting',
                  title: '常用办理',
                  message: '你好',
                  options: [{ label: '发起报销', prompt: '报销86元' }],
                }),
              },
            },
          ],
        })
        .mockResolvedValueOnce({
          content: '你好！请点击下方按钮快速开始。',
          usage: { promptTokens: 20, completionTokens: 10, latencyMs: 60, model: 'test' },
        }),
    };
    const executorA = {
      execute: vi.fn(async (ctx: { card?: Record<string, unknown> }) => {
        ctx.card = {
          type: 'suggestion_card',
          reason: 'greeting',
          title: '常用办理',
          options: [{ label: '发起报销', prompt: '报销86元' }],
        };
        return '{"ok":true}';
      }),
    };
    const loopA = new AgentToolLoopService(
      modelA as never,
      repo as never,
      meta as never,
      executorA as never,
      runs as never,
    );
    const resA = await loopA.run({
      auth: makeAuth(false),
      conversationId: 'c1',
      mode: 'action',
      content: '你好',
    });
    expect(resA.degraded).toBe(false);
    expect(resA.answer).toBe('你好！请点击下方按钮快速开始。');
    expect(resA.answer).not.toContain('我先帮你查一下');
    expect(resA.card?.type).toBe('suggestion_card');
    expect(MAX_TOOL_LOOP_STEPS).toBe(6);

    // 场景 B：模型 503 熔断降级（守住 D8，不抛异常、无技术术语、返回可点击卡片）
    const modelB = {
      chat: vi.fn(async () => {
        throw new AppException(ERROR_CODES.AI_MODEL_UNAVAILABLE, '熔断', 503);
      }),
    };
    const loopB = new AgentToolLoopService(
      modelB as never,
      repo as never,
      meta as never,
      executorA as never,
      runs as never,
    );
    const resB = await loopB.run({
      auth: makeAuth(false),
      conversationId: 'c1',
      mode: 'action',
      content: '打车钱86帮我报了',
    });
    expect(resB.degraded).toBe(true);
    expect(resB.answer).not.toMatch(/503|熔断|OpenAI/i);
    expect(resB.card?.type).toBe('suggestion_card');
    expect(buildModelUnavailableFallback({ mode: 'config', isConfigAdmin: true }).card.options.length).toBeGreaterThanOrEqual(3);
  });
});
