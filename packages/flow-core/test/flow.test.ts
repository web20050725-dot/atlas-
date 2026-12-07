import { describe, expect, it } from 'vitest';
import {
  flowDefinitionSchema,
  simulateFlow,
  validateFlowDefinition,
  type FlowDefinition,
  type FlowNode,
} from '../src';

const end = (id = 'end'): FlowNode => ({ id, type: 'end', name: '结束' });
const approve = (id: string, next?: FlowNode): FlowNode => ({
  id,
  type: 'approve',
  name: id,
  assigneeStrategy: { type: 'role', roleCodes: ['manager'] },
  ...(next ? { next } : {}),
});
const cc = (id: string, next?: FlowNode): FlowNode => ({
  id,
  type: 'cc',
  name: id,
  assigneeStrategy: { type: 'starter_self' },
  ...(next ? { next } : {}),
});

const simpleFlow = (): FlowDefinition => ({
  root: {
    id: 'start',
    type: 'start',
    name: '开始',
    next: {
      id: 'approve',
      type: 'approve',
      name: '主管审批',
      assigneeStrategy: { type: 'role', roleCodes: ['manager'] },
      next: {
        id: 'cc',
        type: 'cc',
        name: '抄送',
        assigneeStrategy: { type: 'starter_self' },
        next: {
          id: 'auto',
          type: 'auto_action',
          name: '自动动作',
          action: { type: 'notify' },
          next: end(),
        },
      },
    },
  },
  settings: { notifyStarterOnApprove: true },
});

const branchFlow = (): FlowDefinition => ({
  root: {
    id: 'start',
    type: 'start',
    name: '开始',
    next: {
      id: 'gateway',
      type: 'condition_gateway',
      name: '金额分支',
      branches: [
        {
          id: 'high',
          name: '大额',
          priority: 1,
          conditionAst: { field: 'amount', op: 'gt', value: 100 },
          next: {
            id: 'high-approve',
            type: 'approve',
            name: '大额审批',
            assigneeStrategy: { type: 'role', roleCodes: ['manager'] },
            next: {
              id: 'high-cc',
              type: 'cc',
              name: '大额抄送',
              assigneeStrategy: { type: 'starter_self' },
            },
          },
        },
        {
          id: 'default',
          name: '默认',
          priority: 2,
          isDefault: true,
          next: {
            id: 'default-approve',
            type: 'approve',
            name: '默认审批',
            assigneeStrategy: { type: 'starter_self' },
            next: end(),
          },
        },
      ],
    },
  },
});

const handleFlow = (requiredFields = ['comment']): FlowDefinition => ({
  root: {
    id: 'start',
    type: 'start',
    name: '开始',
    next: {
      id: 'handle',
      type: 'handle',
      name: '办理',
      assigneeStrategy: { type: 'users', userIds: ['00000000-0000-4000-8000-000000000001'] },
      requiredFields,
      emptyStrategy: 'block',
      next: end(),
    },
  },
});

describe('flow schema', () => {
  it('解析完整流程并保留可选 next', () => {
    const parsed = flowDefinitionSchema.parse(simpleFlow());
    expect(parsed.root.type).toBe('start');
    expect(parsed.settings?.notifyStarterOnApprove).toBe(true);

    const leaf = flowDefinitionSchema.parse({
      root: {
        id: 'start',
        type: 'start',
        name: '开始',
        next: {
          id: 'approve',
          type: 'approve',
          name: '审批',
          assigneeStrategy: { type: 'starter_self' },
        },
      },
    });
    expect(leaf.root.type).toBe('start');
  });

  it('拒绝未知节点、错误分支和错误策略', () => {
    expect(
      flowDefinitionSchema.safeParse({
        root: { id: 'x', type: 'unknown', name: 'X' },
      }).success,
    ).toBe(false);
    expect(
      flowDefinitionSchema.safeParse({
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: { id: 'gw', type: 'condition_gateway', name: 'GW', branches: [] },
        },
      }).success,
    ).toBe(false);
    expect(
      flowDefinitionSchema.safeParse({
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'approve',
            type: 'approve',
            name: '审批',
            assigneeStrategy: { type: 'role', roleCodes: [] },
          },
        },
      }).success,
    ).toBe(false);
  });
});

describe('flow validation', () => {
  it('接受合法顺序流、条件分支、并行网关和办理节点', () => {
    expect(validateFlowDefinition(simpleFlow()).valid).toBe(true);
    expect(
      validateFlowDefinition(branchFlow(), {
        fieldCodes: ['amount'],
      }).valid,
    ).toBe(true);
    expect(validateFlowDefinition(handleFlow()).valid).toBe(true);

    const parallel: FlowDefinition = {
      root: {
        id: 'start',
        type: 'start',
        name: '开始',
        next: {
          id: 'parallel',
          type: 'parallel_gateway',
          name: '并行',
          branches: [
            { id: 'p1', name: 'P1', priority: 1, next: approve('a1') },
            { id: 'p2', name: 'P2', priority: 2, next: approve('a2') },
          ],
          next: end(),
        },
      },
    };
    expect(validateFlowDefinition(parallel).valid).toBe(true);
  });

  it('报告根节点、起止节点、重复节点与深度问题', () => {
    const noStart = validateFlowDefinition({ root: approve('a') });
    expect(noStart.issues.some((issue) => issue.code === 'FLOW_NO_START')).toBe(true);
    expect(noStart.issues.some((issue) => issue.code === 'FLOW_NO_END')).toBe(true);

    let chain: FlowNode = end('end');
    for (let index = 0; index < 205; index += 1) {
      chain = approve(`a${index}`, chain);
    }
    const deep = validateFlowDefinition({
      root: { id: 'start', type: 'start', name: '开始', next: chain },
    });
    expect(deep.issues.some((issue) => issue.code === 'FLOW_DEPTH_LIMIT')).toBe(true);

    const duplicate = validateFlowDefinition({
      root: {
        id: 'start',
        type: 'start',
        name: '开始',
        next: {
          id: 'gw',
          type: 'condition_gateway',
          name: 'GW',
          branches: [
            {
              id: 'b1',
              name: 'B1',
              priority: 1,
              conditionAst: { field: 'amount', op: 'gt', value: 1 },
              next: end('e1'),
            },
            { id: 'b2', name: 'B2', priority: 1, isDefault: true, next: end('e1') },
            { id: 'b3', name: 'B3', priority: 2, next: approve('a3') },
          ],
        },
      },
    });
    expect(duplicate.issues.some((issue) => issue.code === 'FLOW_DUPLICATE_NODE')).toBe(true);
    expect(duplicate.issues.some((issue) => issue.code === 'FLOW_INVALID_STRUCTURE')).toBe(true);
    expect(duplicate.issues.some((issue) => issue.code === 'FLOW_INVALID_BRANCH')).toBe(true);
  });

  it('报告分支条件、默认分支与引用错误', () => {
    const result = validateFlowDefinition(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          allowedStarters: { mode: 'roles', roleCodes: ['missing-role'] },
          next: {
            id: 'gw',
            type: 'condition_gateway',
            name: 'GW',
            branches: [
              {
                id: 'b1',
                name: 'B1',
                priority: 1,
                conditionAst: { field: 'missing', op: 'eq', value: 1 },
                next: {
                  id: 'a1',
                  type: 'approve',
                  name: 'A1',
                  assigneeStrategy: { type: 'form_user_field', fieldCode: 'missing' },
                },
              },
              { id: 'b2', name: 'B2', priority: 1, isDefault: true, next: end() },
            ],
          },
        },
      },
      {
        fieldCodes: ['amount', 'computed'],
        computedFieldCodes: ['computed'],
        roleCodes: ['manager'],
      },
    );
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain('FLOW_UNKNOWN_ROLE');
    expect(codes).toContain('FLOW_UNKNOWN_FIELD');
    expect(codes).toContain('FLOW_INVALID_STRUCTURE');
  });

  it('检查审批人策略引用与办理必填字段', () => {
    const result = validateFlowDefinition(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'h',
            type: 'handle',
            name: '办理',
            assigneeStrategy: {
              type: 'position',
              positionId: '00000000-0000-4000-8000-000000000099',
              scope: 'all',
            },
            requiredFields: ['missing', 'computed'],
            emptyStrategy: 'fallback_user',
            next: end(),
          },
        },
      },
      {
        fieldCodes: ['computed'],
        computedFieldCodes: ['computed'],
        positionIds: [],
        gradeCodes: [],
        orgTypeCodes: [],
      },
    );
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain('FLOW_UNKNOWN_POSITION');
    expect(codes).toContain('FLOW_UNKNOWN_FIELD');
    expect(codes).toContain('FLOW_REQUIRED_FIELD_INVALID');
    expect(codes).toContain('FLOW_INVALID_STRUCTURE');
  });

  it('检查角色、职级、组织类型和默认发起人引用', () => {
    const result = validateFlowDefinition(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'a',
            type: 'approve',
            name: '审批',
            assigneeStrategy: { type: 'manager_until_grade', targetGradeCode: 'missing-grade' },
            next: {
              id: 'a2',
              type: 'approve',
              name: '审批2',
              assigneeStrategy: { type: 'org_leader', orgTypeCode: 'missing-org' },
              next: {
                id: 'a3',
                type: 'approve',
                name: '审批3',
                assigneeStrategy: { type: 'role', roleCodes: ['missing-role'] },
                next: end(),
              },
            },
          },
        },
      },
      { gradeCodes: ['g1'], orgTypeCodes: ['factory'], roleCodes: ['manager'] },
    );
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain('FLOW_UNKNOWN_GRADE');
    expect(codes).toContain('FLOW_UNKNOWN_ORG_TYPE');
    expect(codes).toContain('FLOW_UNKNOWN_ROLE');
  });

  it('覆盖表单字段策略对计算字段的拦截', () => {
    const result = validateFlowDefinition(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'a',
            type: 'approve',
            name: '审批',
            assigneeStrategy: { type: 'form_org_leader', fieldCode: 'computed' },
            next: end(),
          },
        },
      },
      { fieldCodes: ['computed'], computedFieldCodes: ['computed'] },
    );
    expect(result.issues.some((issue) => issue.code === 'FLOW_REQUIRED_FIELD_INVALID')).toBe(true);
  });
});

describe('flow simulation', () => {
  const resolve = (): string[] => ['00000000-0000-4000-8000-000000000001'];

  it('模拟顺序流程并识别结束状态', () => {
    const result = simulateFlow(simpleFlow(), {
      starterId: '00000000-0000-4000-8000-000000000002',
      resolveAssignees: resolve,
    });
    expect(result.valid).toBe(true);
    expect(result.ended).toBe(true);
    expect(result.steps.map((step) => step.status)).toEqual([
      'entered',
      'entered',
      'cc',
      'entered',
      'completed',
    ]);
  });

  it('按条件优先级选择分支并处理默认分支', () => {
    const high = simulateFlow(branchFlow(), {
      starterId: '00000000-0000-4000-8000-000000000002',
      formData: { amount: 200 },
      resolveAssignees: resolve,
    });
    expect(high.steps.some((step) => step.branchId === 'high')).toBe(true);
    expect(high.steps.some((step) => step.nodeId === 'high-approve')).toBe(true);
    expect(high.ended).toBe(false);

    const fallback = simulateFlow(branchFlow(), {
      starterId: '00000000-0000-4000-8000-000000000002',
      formData: { amount: 50 },
      resolveAssignees: resolve,
    });
    expect(fallback.steps.some((step) => step.branchId === 'default')).toBe(true);
    expect(fallback.ended).toBe(true);
  });

  it('条件求值失败时给出无分支问题', () => {
    const definition = branchFlow();
    const gateway = definition.root.next;
    if (gateway?.type === 'condition_gateway') {
      const high = gateway.branches[0];
      if (high) high.conditionAst = { field: 'amount', op: 'bad', value: 1 };
    }
    const result = simulateFlow(definition, {
      starterId: '00000000-0000-4000-8000-000000000002',
      formData: { amount: 200 },
      resolveAssignees: resolve,
    });
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'FLOW_NO_BRANCH')).toBe(true);
  });

  it('并行网关遍历所有分支后汇合', () => {
    const definition: FlowDefinition = {
      root: {
        id: 'start',
        type: 'start',
        name: '开始',
        next: {
          id: 'parallel',
          type: 'parallel_gateway',
          name: '并行',
          branches: [
            { id: 'p1', name: 'P1', priority: 2, next: approve('a1') },
            { id: 'p2', name: 'P2', priority: 1, next: approve('a2') },
          ],
          next: end(),
        },
      },
    };
    const result = simulateFlow(definition, {
      starterId: '00000000-0000-4000-8000-000000000002',
      resolveAssignees: resolve,
    });
    expect(result.valid).toBe(true);
    expect(result.ended).toBe(true);
    expect(result.steps.filter((step) => step.branchId === 'p1')).toHaveLength(1);
    expect(result.steps.filter((step) => step.branchId === 'p2')).toHaveLength(1);
  });

  it('审批人解析失败、空审批人跳过与阻塞处理', () => {
    const failed = simulateFlow(simpleFlow(), {
      starterId: '00000000-0000-4000-8000-000000000002',
      resolveAssignees: () => {
        throw new Error('db down');
      },
    });
    expect(failed.issues.some((issue) => issue.code === 'FLOW_ASSIGNEE_RESOLVE_FAILED')).toBe(true);

    const skipped = simulateFlow(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'a',
            type: 'approve',
            name: '审批',
            assigneeStrategy: { type: 'role', roleCodes: ['manager'] },
            emptyStrategy: 'skip',
            next: end(),
          },
        },
      },
      { starterId: '00000000-0000-4000-8000-000000000002', resolveAssignees: () => [] },
    );
    expect(skipped.steps.some((step) => step.status === 'skipped')).toBe(true);
    expect(skipped.ended).toBe(true);

    const blocked = simulateFlow(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'a',
            type: 'approve',
            name: '审批',
            assigneeStrategy: { type: 'role', roleCodes: ['manager'] },
            emptyStrategy: 'block',
            next: end(),
          },
        },
      },
      { starterId: '00000000-0000-4000-8000-000000000002', resolveAssignees: () => [] },
    );
    expect(blocked.issues.some((issue) => issue.code === 'FLOW_NO_APPROVER')).toBe(true);
    expect(blocked.steps.some((step) => step.status === 'blocked')).toBe(true);
  });

  it('管理员与指定用户兜底', () => {
    const admin = simulateFlow(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'a',
            type: 'approve',
            name: '审批',
            assigneeStrategy: { type: 'starter_self' },
            emptyStrategy: 'fallback_admin',
            next: end(),
          },
        },
      },
      {
        starterId: '00000000-0000-4000-8000-000000000002',
        adminUserIds: ['00000000-0000-4000-8000-000000000003'],
        resolveAssignees: () => [],
      },
    );
    expect(admin.valid).toBe(true);
    expect(admin.steps[1]?.assignees).toContain('00000000-0000-4000-8000-000000000003');

    const noAdmin = simulateFlow(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'a',
            type: 'approve',
            name: '审批',
            assigneeStrategy: { type: 'starter_self' },
            emptyStrategy: 'fallback_admin',
            next: end(),
          },
        },
      },
      { starterId: '00000000-0000-4000-8000-000000000002', resolveAssignees: () => [] },
    );
    expect(noAdmin.issues.some((issue) => issue.code === 'FLOW_NO_APPROVER')).toBe(true);

    const fallbackUser = simulateFlow(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'a',
            type: 'approve',
            name: '审批',
            assigneeStrategy: { type: 'starter_self' },
            emptyStrategy: 'fallback_user',
            fallbackUserId: '00000000-0000-4000-8000-000000000004',
            next: end(),
          },
        },
      },
      { starterId: '00000000-0000-4000-8000-000000000002', resolveAssignees: () => [] },
    );
    expect(fallbackUser.steps[1]?.assignees).toEqual(['00000000-0000-4000-8000-000000000004']);
  });

  it('办理必填字段、同人自动审批与连续去重', () => {
    const missing = simulateFlow(handleFlow(), {
      starterId: '00000000-0000-4000-8000-000000000002',
      formData: { comment: '' },
      resolveAssignees: resolve,
    });
    expect(missing.issues.some((issue) => issue.code === 'FLOW_REQUIRED_FIELD_MISSING')).toBe(true);

    const same = simulateFlow(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'a',
            type: 'approve',
            name: '审批',
            assigneeStrategy: { type: 'starter_self' },
            next: end(),
          },
        },
        settings: { autoApproveIfSameAsStarter: true },
      },
      {
        starterId: '00000000-0000-4000-8000-000000000002',
        resolveAssignees: () => ['00000000-0000-4000-8000-000000000002'],
      },
    );
    expect(same.steps.some((step) => step.reason === 'SAME_AS_STARTER')).toBe(true);

    const dedupe = simulateFlow(
      {
        root: {
          id: 'start',
          type: 'start',
          name: '开始',
          next: {
            id: 'a',
            type: 'approve',
            name: 'A',
            assigneeStrategy: { type: 'starter_self' },
            next: {
              id: 'b',
              type: 'approve',
              name: 'B',
              assigneeStrategy: { type: 'starter_self' },
              next: end(),
            },
          },
        },
        settings: { dedupeConsecutiveApprover: true },
      },
      {
        starterId: '00000000-0000-4000-8000-000000000009',
        resolveAssignees: () => ['00000000-0000-4000-8000-000000000002'],
      },
    );
    expect(dedupe.steps.some((step) => step.reason === 'DUPLICATE_APPROVER')).toBe(true);
  });

  it('直接返回结构校验失败结果', () => {
    const result = simulateFlow({ root: approve('a') }, { starterId: 'u1' });
    expect(result.valid).toBe(false);
    expect(result.steps).toEqual([]);
    expect(result.issues.some((issue) => issue.code === 'FLOW_NO_START')).toBe(true);
  });
});
