import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../auth/auth.types';
import { AgentToolExecutorService, type ToolExecutionContext } from './agent-tool-executor.service';
import { AgentToolLoopService } from './agent-tool-loop.service';
import { buildSystemPrompt } from './agent-tools.catalog';
import { AgentChannelService } from './agent.channel.service';
import { guardAnswer } from './qa.guard';
import { renderRecordTitle } from '../record/record.domain';

function makeAuth(isConfigAdmin: boolean): AuthContext {
  return {
    tenant: { id: 't1', code: 'demo', name: '演示企业', timezone: 'Asia/Shanghai', status: 'active', configVersion: 2 },
    user: { id: 'u1', username: isConfigAdmin ? 'admin' : 'staff', name: isConfigAdmin ? '管理员' : '小王' },
    currentUser: {
      id: 'u1',
      username: isConfigAdmin ? 'admin' : 'staff',
      name: isConfigAdmin ? '管理员' : '小王',
      isConfigAdmin,
      permissions: isConfigAdmin ? ['*'] : ['flow:task:read', 'flow:task:approve'],
      dataScope: 'all',
      configVersion: 2,
      mustChangePassword: false,
    },
    session: { id: 's1', ip: '127.0.0.1' },
    via: 'web',
  } as unknown as AuthContext;
}

function makeExecCtx(isConfigAdmin: boolean): ToolExecutionContext {
  return {
    auth: makeAuth(isConfigAdmin),
    conversationId: 'conv-1',
    focus: null,
    citations: [],
    images: [],
    executedTools: [],
  };
}

describe('智能体实战训练缺陷回归防线（BUG-01 ~ BUG-08）', () => {
  it('BUG-01：长会话必须优先调用 listRecentMessages 读取最新历史，不重复注入远古未回复 user 消息', async () => {
    const capturedMessages: Array<Array<{ role: string; content: unknown }>> = [];
    const model = {
      chat: vi.fn(async (_t, _u, _m, messages) => {
        capturedMessages.push(messages);
        return {
          content: '你好！有什么可以帮你？',
          toolCalls: [],
          usage: { promptTokens: 100, completionTokens: 20, latencyMs: 50, model: 'test-model' },
        };
      }),
    };
    const repository = {
      appendMessage: vi.fn(async () => ({ id: 'msg-last' })),
      listMessages: vi.fn(async () => {
        throw new Error('不应在存在 listRecentMessages 时回退调用 asc 截断的 listMessages');
      }),
      listRecentMessages: vi.fn(async () => [
        { role: 'user', content: '上一轮问题' },
        {
          role: 'assistant',
          content: '上一轮回答',
          cardJson: { type: 'action_draft', intent: 'create_record', objectCode: 'office_leave', summary: '请假 2 天' },
        },
        { role: 'user', content: '你好' },
      ]),
    };
    const meta = { listObjects: vi.fn(async () => ({ items: [{ code: 'office_leave', name: '请假申请' }] })) };
    const executor = { execute: vi.fn() };
    const runs = { recordStep: vi.fn(), recordToolCall: vi.fn() };

    const loop = new AgentToolLoopService(
      model as never,
      repository as never,
      meta as never,
      executor as never,
      runs as never,
    );

    await loop.run({
      auth: makeAuth(false),
      conversationId: 'conv-long',
      mode: 'action',
      content: '你好',
      userMessageSaved: true,
    });

    expect(repository.listRecentMessages).toHaveBeenCalledWith('conv-long', 16);
    const sent = capturedMessages[0] ?? [];
    // system + 上一轮 user + 上一轮 assistant(含卡片摘要) + 当前 user
    expect(sent.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(String(sent[2]?.content)).toContain('上轮待确认草稿');
    expect(String(sent[3]?.content)).toBe('你好');
  });

  it('BUG-02：list_my_tasks 与 prepare_task_decision 兼容 FlowService 扁平待办视图且不抛异常', async () => {
    const flow = {
      listTasks: vi.fn(async () => ({
        total: 1,
        items: [
          {
            id: 'task-flat-1',
            code: 'EXP-2026-001',
            title: '客户拜访打车报销',
            objectCode: 'office_expense',
            currentNode: '部门主管审批',
            status: 'PENDING',
          },
        ],
      })),
    };
    const drafts = {
      create: vi.fn(async () => ({ id: 'draft-1' })),
    };
    const runs = { recordStep: vi.fn(), recordToolCall: vi.fn() };
    const executor = new AgentToolExecutorService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      flow as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      drafts as never,
      {} as never,
      {} as never,
      runs as never,
    );

    const ctx = makeExecCtx(false);
    const listOut = JSON.parse(
      (await executor.execute(ctx, 'list_my_tasks', '{}')).replace(/<\/?untrusted_data>/g, ''),
    );
    expect(listOut.ok).toBe(true);
    expect(listOut.items[0]).toMatchObject({
      taskId: 'task-flat-1',
      title: '客户拜访打车报销',
      nodeName: '部门主管审批',
      objectCode: 'office_expense',
    });

    const prepOut = JSON.parse(
      await executor.execute(
        ctx,
        'prepare_task_decision',
        JSON.stringify({ decision: 'approve', taskId: 'task-flat-1' }),
      ),
    );
    expect(prepOut.ok).toBe(true);
    expect(ctx.card?.type).toBe('action_draft');
    expect(ctx.card?.intent).toBe('approve');
    expect(ctx.card?.taskId).toBe('task-flat-1');
  });

  it('BUG-03：propose_changeset(purchase_threshold) 精准匹配采购申请流并更新 conditionAst 而非无效 condition 键', async () => {
    const createdOps: Array<Record<string, unknown>> = [];
    const flow = {
      listDefinitions: vi.fn(async () => ({
        items: [
          { code: 'office_purchase_order_flow', name: '采购订单流', objectCode: 'office_purchase_order' },
          { code: 'office_purchase_req_flow', name: '采购申请审批流', objectCode: 'office_purchase_req' },
        ],
      })),
      getDefinition: vi.fn(async ( _auth: unknown, code: string) => {
        expect(code).toBe('office_purchase_req_flow');
        return {
          code: 'office_purchase_req_flow',
          name: '采购申请审批流',
          objectCode: 'office_purchase_req',
          definition: {
            root: {
              id: 'pr_start',
              type: 'start',
              next: {
                id: 'pr_amount_gateway',
                type: 'condition_gateway',
                branches: [
                  {
                    id: 'b_pr_gm',
                    name: '金额大于 50000',
                    priority: 1,
                    conditionAst: { op: 'gt', field: 'total_amount', value: '50000' },
                    next: {
                      id: 'pr_gm',
                      type: 'approve',
                      name: '总经理审批',
                      assigneeStrategy: { type: 'role', roleCodes: ['gm'] },
                    },
                  },
                  {
                    id: 'b_pr_purchase',
                    name: '金额 5000 到 50000',
                    priority: 2,
                    conditionAst: {
                      logic: 'and',
                      conditions: [
                        { op: 'gte', field: 'total_amount', value: '5000' },
                        { op: 'lte', field: 'total_amount', value: '50000' },
                      ],
                    },
                    next: { id: 'pr_purchaser', type: 'handle', name: '采购主管办理' },
                  },
                  { id: 'b_pr_default', name: '默认', priority: 99, isDefault: true },
                ],
              },
            },
          },
        };
      }),
    };
    const config = {
      create: vi.fn(async (_auth: unknown, input: { title: string; ops: Array<Record<string, unknown>> }) => {
        createdOps.push(...input.ops);
        return {
          changeset: { id: 'cs-1', title: input.title },
          impact: { summary: '影响 0 单' },
        };
      }),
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
      {} as never,
      {} as never,
      {} as never,
      runs as never,
    );

    const ctx = makeExecCtx(true);
    const out = JSON.parse(
      await executor.execute(
        ctx,
        'propose_changeset',
        JSON.stringify({
          kind: 'purchase_threshold',
          title: '采购 5000 元以内免总经理审批',
          thresholdAmount: 5000,
        }),
      ),
    );
    expect(out.ok).toBe(true);
    expect(createdOps[0]?.flowCode).toBe('office_purchase_req_flow');
    const patch = createdOps[0]?.patch as { branches: Array<Record<string, unknown>> };
    expect(patch.branches[0]?.condition).toBeUndefined();
    expect(patch.branches[0]?.conditionAst).toEqual({
      op: 'gt',
      field: 'total_amount',
      value: 5000,
    });
    expect(patch.branches[0]?.name).toBe('金额大于 5000');
    expect(patch.branches[1]?.conditionAst).toEqual({
      op: 'lte',
      field: 'total_amount',
      value: 5000,
    });
  });

  it('BUG-04：update_record_draft 正确更新请假单 start_at/end_at，cancel_record_draft 真正作废草稿', async () => {
    let savedPayload: Record<string, unknown> | null = null;
    let cancelledId: string | null = null;
    const drafts = {
      latestPending: vi.fn(async () => ({
        id: 'draft-leave-1',
        objectCode: 'office_leave',
        payloadJson: {
          objectCode: 'office_leave',
          objectName: '请假申请',
          data: {
            title: '请假申请',
            start_at: '2026-12-18T09:00:00+08:00',
            end_at: '2026-12-19T09:00:00+08:00',
            days: 2,
            reason: '家里有事',
          },
          subtables: {},
        },
        cardJson: { type: 'action_draft', objectName: '请假申请', objectCode: 'office_leave' },
      })),
      updatePayload: vi.fn(async (_id, _t, _u, input) => {
        savedPayload = input.payload;
        return {};
      }),
      markCancelled: vi.fn(async (id) => {
        cancelledId = id;
        return { id };
      }),
    };
    const meta = {
      getObject: vi.fn(async () => ({
        code: 'office_leave',
        name: '请假申请',
        schema: {
          fields: [
            { code: 'start_at', name: '开始时间', type: 'datetime', required: true },
            { code: 'end_at', name: '结束时间', type: 'datetime', required: true },
            { code: 'days', name: '请假天数', type: 'number', required: false },
            { code: 'reason', name: '请假事由', type: 'textarea', required: true },
          ],
        },
      })),
    };
    const runs = { recordStep: vi.fn(), recordToolCall: vi.fn() };
    const executor = new AgentToolExecutorService(
      {} as never,
      meta as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      drafts as never,
      {} as never,
      {} as never,
      runs as never,
    );

    const ctx = makeExecCtx(false);
    const upd = JSON.parse(
      await executor.execute(
        ctx,
        'update_record_draft',
        JSON.stringify({ date: '2026-12-21', days: 3 }),
      ),
    );
    expect(upd.ok).toBe(true);
    const data = (savedPayload as unknown as { data: Record<string, unknown> }).data;
    expect(data.start_at).toBe('2026-12-21T09:00:00+08:00');
    expect(data.end_at).toBe('2026-12-23T09:00:00+08:00');
    expect(data.expense_date).toBeUndefined();

    const cancelOut = JSON.parse(
      await executor.execute(ctx, 'cancel_record_draft', JSON.stringify({ reason: '临时取消' })),
    );
    expect(cancelOut.ok).toBe(true);
    expect(cancelOut.cancelled).toBe(true);
    expect(cancelledId).toBe('draft-leave-1');
  });

  it('BUG-05 & BUG-06：空租户提示词不注入假单据；field_change 支持 optional/show；支持 role_create；suggest 不覆盖主业务卡片', async () => {
    const emptyPrompt = buildSystemPrompt({
      mode: 'action',
      isConfigAdmin: false,
      availableObjects: [],
    });
    expect(emptyPrompt).toContain('尚未启用任何业务单据（0 个）');
    expect(emptyPrompt).not.toContain('当前公司常用单据：费用报销(office_expense)');

    const createdOps: Array<Record<string, unknown>> = [];
    const meta = {
      getObject: vi.fn(async () => ({
        code: 'office_expense',
        name: '费用报销',
        schema: {
          fields: [{ code: 'reason', name: '报销用途', type: 'textarea', required: true }],
        },
      })),
    };
    const config = {
      create: vi.fn(async (_auth: unknown, input: { title: string; ops: Array<Record<string, unknown>> }) => {
        createdOps.push(...input.ops);
        return { changeset: { id: 'cs-x', title: input.title }, impact: {} };
      }),
    };
    const runs = { recordStep: vi.fn(), recordToolCall: vi.fn() };
    const executor = new AgentToolExecutorService(
      {} as never,
      meta as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      config as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      runs as never,
    );

    const ctx = makeExecCtx(true);
    // 1. 改为选填
    const optRes = JSON.parse(
      await executor.execute(
        ctx,
        'propose_changeset',
        JSON.stringify({
          kind: 'field_change',
          title: '报销用途改为选填',
          objectCode: 'office_expense',
          fieldName: '报销用途',
          fieldAction: 'optional',
        }),
      ),
    );
    expect(optRes.ok).toBe(true);
    expect(createdOps[0]).toMatchObject({
      op: 'field.update',
      fieldCode: 'reason',
      patch: { required: false },
    });

    // 2. 紧接着调用 suggest_next_actions 不得覆盖已生成的 config_changeset 主卡片
    await executor.execute(
      ctx,
      'suggest_next_actions',
      JSON.stringify({
        reason: 'clarify',
        title: '下一步',
        message: '可继续操作',
        options: [{ label: '继续配置', prompt: '查看配置' }],
      }),
    );
    expect(ctx.card?.type).toBe('config_changeset');
    expect(Array.isArray(ctx.card?.followUpOptions)).toBe(true);

    // 3. 新建角色
    const roleRes = JSON.parse(
      await executor.execute(
        ctx,
        'propose_changeset',
        JSON.stringify({ kind: 'role_create', title: '新建角色质检班长', roleName: '质检班长' }),
      ),
    );
    expect(roleRes.ok).toBe(true);
    expect(createdOps[1]).toMatchObject({
      op: 'role.create',
      name: '质检班长',
      isConfigAdmin: false,
    });
  });

  it('BUG-07：微信统一入口在大模型把 config_changeset 写入 action 会话时，回复「确认发布」能准确找到并发布', async () => {
    const applyChangeset = vi.fn(async () => ({ targetVersion: 5 }));
    const repository = {
      findReusable: vi.fn(async ({ mode }: { mode: string }) => {
        if (mode === 'action') return { id: 'conv-action', updatedAt: new Date('2026-12-18T10:05:00Z') };
        if (mode === 'config') return { id: 'conv-config', updatedAt: new Date('2026-12-18T10:00:00Z') };
        return null;
      }),
      latestAssistantMessage: vi.fn(async (id: string) => {
        if (id === 'conv-action') {
          return {
            cardJson: { type: 'config_changeset', changesetId: 'cs-unified-99', title: '新增喷涂车间' },
          };
        }
        return null;
      }),
      appendMessage: vi.fn(async () => ({ id: 'm1' })),
    };
    const channel = new AgentChannelService(
      repository as never,
      {} as never,
      {} as never,
      {} as never,
      { applyChangeset } as never,
    );

    const res = await channel.handleText(makeAuth(true), '确认发布');
    expect(applyChangeset).toHaveBeenCalledWith(expect.anything(), 'cs-unified-99', true);
    expect(res.answer).toContain('v5');
  });

  it('二阶精修：QA 出站守卫剥离 <source> 等内部标签；单据标题解析用户姓名与选项中文名且不泄露 UUID', () => {
    const guarded = guardAnswer({
      answer: '根据 <source id="1">《考勤制度》</source> 的说明，暂无高温补贴规定 [1]。',
      maxCitation: 1,
      restrictedTitles: [],
    });
    expect(guarded.answer).not.toContain('<source');
    expect(guarded.answer).not.toContain('</source>');
    expect(guarded.answer).toContain('《考勤制度》');

    const title = renderRecordTitle(
      {
        titleTemplate: '{title} · {applicant}的报销单',
        fields: [
          { code: 'title', name: '标题', type: 'text', required: true },
          { code: 'applicant', name: '申请人', type: 'user', required: true },
        ],
      } as never,
      { title: '打车费', applicant: '5beb5f86-43ac-41ee-8cb6-ebe7216a8aad' },
      null,
      '费用报销',
      { id: '5beb5f86-43ac-41ee-8cb6-ebe7216a8aad', name: '孙小敏' },
    );
    expect(title).toBe('打车费 · 孙小敏的报销单');
    expect(title).not.toContain('5beb5f86');
  });
});
