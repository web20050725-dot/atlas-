import { describe, expect, it, vi } from 'vitest';
import { atomicOpSchema } from '@atlas/changeset';
import { validateFlowDefinition, type FlowDefinition } from '@atlas/flow-core';
import type { AuthContext } from '../auth/auth.types';
import { AgentToolExecutorService, type ToolExecutionContext } from './agent-tool-executor.service';

function makeAdminAuth(): AuthContext {
  return {
    tenant: { id: 't-1', code: 'demo', name: '演示工厂', timezone: 'Asia/Shanghai' } as AuthContext['tenant'],
    user: { id: 'u-admin', name: '管理员', status: 'active' } as AuthContext['user'],
    session: { id: 's-1', ip: '127.0.0.1' } as AuthContext['session'],
    via: 'web',
    currentUser: {
      id: 'u-admin',
      name: '管理员',
      isConfigAdmin: true,
      permissions: ['*'],
      roles: ['super_admin'],
    },
  } as unknown as AuthContext;
}

describe('WP-43 配置智能体建表、加字段与编排审批流（UX-020 / UX-021 / UX-T09）', () => {
  function buildExecutor() {
    const config = {
      create: vi.fn().mockImplementation(async (_auth: unknown, input: { title: string; ops: unknown[] }) => ({
        changeset: { id: 'cs-wp43', title: input.title },
        impact: { affectedRecords: 0, runningFlows: 0, affectedUsers: 0, warnings: [] },
      })),
    };
    const executor = new AgentToolExecutorService(
      {} as never,
      {} as never,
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
      { get: vi.fn(), set: vi.fn() } as never,
      { recordStep: vi.fn(), recordToolCall: vi.fn() } as never,
    );
    return { executor, config };
  }

  it('field_add 生成合法 field.add 原子操作，强制 autoApply=false 并输出前后对比', async () => {
    const { executor, config } = buildExecutor();
    const ctx: ToolExecutionContext = {
      auth: makeAdminAuth(),
      conversationId: 'c-wp43-1',
      citations: [],
      images: [],
      executedTools: [],
    };

    const res = JSON.parse(
      await executor.execute(
        ctx,
        'propose_changeset',
        JSON.stringify({
          kind: 'field_add',
          title: '费用报销单新增项目编号必填字段',
          objectCode: 'office_expense',
          fieldName: '项目编号',
          fieldCode: 'project_code',
          fieldType: 'text',
          required: true,
        }),
      ),
    );
    expect(res.ok).toBe(true);
    const callInput = config.create.mock.calls[0]?.[1] as { ops: unknown[]; autoApply: boolean };
    expect(callInput.autoApply).toBe(false);
    expect(callInput.ops).toHaveLength(1);
    const parsedOp = atomicOpSchema.safeParse(callInput.ops[0]);
    expect(parsedOp.success).toBe(true);
    expect(ctx.card?.type).toBe('config_changeset');
    expect(Array.isArray(ctx.card?.changes)).toBe(true);
  });

  it('object_create 生成自定义业务单据与配套审批流，全部通过变更集与流程引擎校验', async () => {
    const { executor, config } = buildExecutor();
    const ctx: ToolExecutionContext = {
      auth: makeAdminAuth(),
      conversationId: 'c-wp43-2',
      citations: [],
      images: [],
      executedTools: [],
    };

    const res = JSON.parse(
      await executor.execute(
        ctx,
        'propose_changeset',
        JSON.stringify({
          kind: 'object_create',
          title: '新建出差申请单及审批流',
          objectName: '出差申请',
          objectCode: 'business_trip',
          groupName: '企业办公',
          fields: [
            { name: '出差城市', code: 'city', type: 'text', required: true },
            { name: '出差天数', code: 'days', type: 'number', required: true },
            { name: '交通方式', code: 'transport', type: 'select', options: ['高铁', '飞机', '自驾'] },
          ],
          flowSteps: [
            { name: '部门主管审批', type: 'approve', assigneeType: 'direct_manager' },
            { name: '财务复核', type: 'approve', assigneeType: 'role', roleCode: 'finance_manager' },
          ],
        }),
      ),
    );
    expect(res.ok).toBe(true);
    const callInput = config.create.mock.calls[0]?.[1] as { ops: Array<Record<string, unknown>> };
    expect(callInput.ops).toHaveLength(2);
    for (const op of callInput.ops) {
      expect(atomicOpSchema.safeParse(op).success).toBe(true);
    }
    const flowOp = callInput.ops[1] as { definition: FlowDefinition };
    const flowCheck = validateFlowDefinition(flowOp.definition);
    expect(flowCheck.valid).toBe(true);
  });

  it('flow_create_or_update 支持多节点审批 + 条件分支，并通过流程引擎强校验', async () => {
    const { executor, config } = buildExecutor();
    const ctx: ToolExecutionContext = {
      auth: makeAdminAuth(),
      conversationId: 'c-wp43-3',
      citations: [],
      images: [],
      executedTools: [],
    };

    const res = JSON.parse(
      await executor.execute(
        ctx,
        'propose_changeset',
        JSON.stringify({
          kind: 'flow_create_or_update',
          title: '请假审批流：部门主管→超3天总经理审批',
          objectCode: 'office_leave',
          flowCode: 'flow_office_leave',
          flowName: '请假审批流',
          flowSteps: [
            { name: '部门主管审批', type: 'approve', assigneeType: 'direct_manager' },
          ],
          branchCondition: {
            field: 'days',
            op: 'gt',
            value: 3,
            branchName: '请假超过 3 天',
            approverName: '总经理审批',
            roleCode: 'general_manager',
          },
        }),
      ),
    );
    expect(res.ok).toBe(true);
    const callInput = config.create.mock.calls[0]?.[1] as { ops: Array<Record<string, unknown>> };
    expect(callInput.ops).toHaveLength(1);
    expect(atomicOpSchema.safeParse(callInput.ops[0]).success).toBe(true);
    const flowCheck = validateFlowDefinition(callInput.ops[0]?.definition as FlowDefinition);
    expect(flowCheck.valid).toBe(true);
  });
});
