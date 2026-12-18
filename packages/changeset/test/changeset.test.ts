import { describe, expect, it } from 'vitest';
import {
  canAutoApply,
  changesetDraftSchema,
  isHighRiskChangeset,
  validateChangeset,
  type AtomicOp,
} from '../src';

const uuid = (suffix: string): string => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`;

const allOps: AtomicOp[] = [
  { op: 'org.type.upsert', code: 'workshop', name: '车间', allowedParents: ['factory'] },
  {
    op: 'org.unit.create',
    code: 'unit-new',
    name: '新车间',
    typeCode: 'workshop',
    parentCode: 'factory',
    leaderId: uuid('1'),
    sort: 1,
  },
  { op: 'org.unit.update', code: 'unit-1', patch: { name: '改名' } },
  { op: 'org.unit.move', code: 'unit-1', newParentCode: 'factory' },
  { op: 'org.unit.archive', code: 'unit-old' },
  { op: 'position.upsert', code: 'pos-1', name: '岗位', gradeCode: 'g1' },
  { op: 'grade.upsert', code: 'g2', name: '职级', level: 2 },
  { op: 'role.create', code: 'role-new', name: '新角色' },
  { op: 'role.update', code: 'role-1', patch: { name: '改名' } },
  { op: 'role.archive', code: 'role-old' },
  { op: 'role.perm.set', roleCode: 'role-1', grant: ['form:read'] },
  { op: 'role.data_scope.set', roleCode: 'role-1', objectCode: 'obj-1', scopeType: 'dept' },
  {
    op: 'role.field_perm.set',
    roleCode: 'role-1',
    objectCode: 'obj-1',
    fieldCode: 'title',
    access: 'read',
  },
  {
    op: 'object.create',
    code: 'obj-new',
    name: '新对象',
    schema: { fields: [{ code: 'title', name: '标题', type: 'text' }] },
  },
  { op: 'object.update', code: 'obj-1', patch: { name: '新名字' } },
  { op: 'object.archive', code: 'obj-old' },
  { op: 'field.update', objectCode: 'obj-1', fieldCode: 'title', patch: { required: true } },
  { op: 'field.hide', objectCode: 'obj-1', fieldCode: 'title' },
  { op: 'field.restore', objectCode: 'obj-1', fieldCode: 'title' },
  {
    op: 'field.add',
    objectCode: 'obj-1',
    field: { code: 'newField', name: '新字段', type: 'text' },
    afterFieldCode: 'title',
  },
  {
    op: 'subtable.upsert',
    objectCode: 'obj-1',
    subtable: {
      code: 'lines',
      name: '明细',
      fields: [{ code: 'qty', name: '数量', type: 'number' }],
    },
  },
  { op: 'layout.update', objectCode: 'obj-1', layout: { groups: [] } },
  { op: 'rule.upsert', objectCode: 'obj-1', rule: { id: 'r1' } },
  { op: 'rule.remove', objectCode: 'obj-1', ruleId: 'r1' },
  { op: 'state_machine.set', objectCode: 'obj-1', stateMachine: { initial: 'draft' } },
  { op: 'view.upsert', objectCode: 'obj-1', view: { code: 'v1', name: '视图' } },
  { op: 'view.remove', objectCode: 'obj-1', viewCode: 'v1' },
  { op: 'print_template.upsert', objectCode: 'obj-1', template: { code: 't1', name: '模板' } },
  { op: 'print_template.remove', objectCode: 'obj-1', templateCode: 't1' },
  {
    op: 'flow.upsert',
    code: 'flow-new',
    name: '流程',
    objectCode: 'obj-new',
    definition: { root: { id: 'start', type: 'start' } },
  },
  { op: 'flow.node.add', flowCode: 'flow-1', afterNodeId: 'start', node: { id: 'a' } },
  { op: 'flow.node.update', flowCode: 'flow-1', nodeId: 'a', patch: { name: 'x' } },
  { op: 'flow.node.remove', flowCode: 'flow-1', nodeId: 'a' },
  {
    op: 'flow.branch.set',
    flowCode: 'flow-1',
    gatewayId: 'gw',
    branches: [{ id: 'b1', name: 'B1', priority: 1 }],
  },
  { op: 'flow.settings.update', flowCode: 'flow-1', patch: {} },
  {
    op: 'automation.upsert',
    code: 'auto-1',
    name: '自动化',
    triggerType: 'record.create',
    triggerConfig: {},
    actions: [{}],
    enabled: true,
  },
  { op: 'automation.toggle', code: 'auto-1', enabled: true },
  { op: 'automation.remove', code: 'auto-1' },
  { op: 'dashboard.upsert', code: 'dash-1', name: '看板', layout: {} },
  { op: 'template.install', templateCode: 'tpl-1', params: {} },
];

const context = {
  objectCodes: ['obj-1', 'obj-old'],
  roleCodes: ['role-1', 'role-old'],
  flowCodes: ['flow-1'],
  orgUnitCodes: ['unit-1', 'unit-old', 'factory'],
  fieldCodesByObject: { 'obj-1': ['title'] },
};

describe('changeset schema', () => {
  it('接受全部原子操作类型', () => {
    const parsed = changesetDraftSchema.parse({ ops: allOps, baseVersion: 3, autoApply: true });
    expect(parsed.ops).toHaveLength(40);
  });

  it('拒绝空操作、过多操作与未知操作', () => {
    expect(changesetDraftSchema.safeParse({ ops: [] }).success).toBe(false);
    expect(
      changesetDraftSchema.safeParse({ ops: Array.from({ length: 501 }, () => allOps[0]) }).success,
    ).toBe(false);
    expect(changesetDraftSchema.safeParse({ ops: [{ op: 'unknown' }] }).success).toBe(false);
    expect(
      changesetDraftSchema.safeParse({
        ops: [
          { op: 'field.add', objectCode: 'obj', field: { code: '1bad', name: 'x', type: 'text' } },
        ],
      }).success,
    ).toBe(false);
  });

  it('接受补充可选字段并拒绝错误策略', () => {
    expect(
      changesetDraftSchema.safeParse({
        ops: [
          { op: 'org.type.upsert', code: 't', name: '类型', icon: 'factory' },
          { op: 'role.update', code: 'r', patch: { description: '说明', isConfigAdmin: false } },
          { op: 'object.update', code: 'o', patch: { any: 1 } },
        ],
        comment: '说明',
      }).success,
    ).toBe(true);
    expect(
      changesetDraftSchema.safeParse({
        ops: [{ op: 'role.data_scope.set', roleCode: 'r', objectCode: 'o', scopeType: 'bad' }],
      }).success,
    ).toBe(false);
  });
});

describe('changeset validation', () => {
  it('接受全部操作并标记高风险', () => {
    const result = validateChangeset({ ops: allOps }, context);
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.highRisk).toBe(true);
    expect(result.highRiskReasons.length).toBeGreaterThan(3);
  });

  it('在无上下文时只做结构校验', () => {
    const result = validateChangeset({ ops: allOps });
    expect(result.valid).toBe(true);
  });

  it('报告重复编码与字段重复', () => {
    const result = validateChangeset(
      {
        ops: [
          {
            op: 'object.create',
            code: 'obj-1',
            name: '重复',
            schema: { fields: [{ code: 'a', name: 'A', type: 'text' }] },
          },
          {
            op: 'object.create',
            code: 'obj-2',
            name: '对象2',
            schema: { fields: [{ code: 'a', name: 'A', type: 'text' }] },
          },
          {
            op: 'object.create',
            code: 'obj-2',
            name: '对象2重复',
            schema: { fields: [{ code: 'b', name: 'B', type: 'text' }] },
          },
          { op: 'role.create', code: 'role-1', name: '角色' },
          { op: 'role.create', code: 'role-1', name: '角色重复' },
          { op: 'org.unit.create', code: 'unit-1', name: '组织', typeCode: 'workshop' },
          { op: 'org.unit.create', code: 'unit-1', name: '组织重复', typeCode: 'workshop' },
          {
            op: 'flow.upsert',
            code: 'flow-1',
            name: '流程',
            objectCode: 'obj-1',
            definition: { root: {} },
          },
          {
            op: 'flow.upsert',
            code: 'flow-1',
            name: '流程重复',
            objectCode: 'obj-1',
            definition: { root: {} },
          },
          {
            op: 'field.add',
            objectCode: 'obj-1',
            field: { code: 'title', name: '标题', type: 'text' },
          },
        ],
      },
      context,
    );
    expect(
      result.issues.filter((issue) => issue.code === 'CFG_DUPLICATE_CODE').length,
    ).toBeGreaterThan(5);
  });

  it('报告对象、角色、流程、组织与字段引用不存在', () => {
    const result = validateChangeset(
      {
        ops: [
          { op: 'object.update', code: 'missing', patch: {} },
          { op: 'field.update', objectCode: 'obj-1', fieldCode: 'missing', patch: {} },
          { op: 'role.perm.set', roleCode: 'missing', grant: ['x'] },
          {
            op: 'role.field_perm.set',
            roleCode: 'role-1',
            objectCode: 'obj-1',
            fieldCode: 'missing',
            access: 'read',
          },
          { op: 'org.unit.update', code: 'missing', patch: {} },
          { op: 'org.unit.move', code: 'unit-1', newParentCode: 'missing' },
          { op: 'flow.node.remove', flowCode: 'missing', nodeId: 'n' },
          {
            op: 'flow.upsert',
            code: 'flow-new',
            name: '流程',
            objectCode: 'missing',
            definition: { root: {} },
          },
          {
            op: 'field.add',
            objectCode: 'obj-1',
            field: { code: 'new', name: '新', type: 'text' },
            afterFieldCode: 'missing',
          },
        ],
      },
      context,
    );
    expect(
      result.issues.filter((issue) => issue.code === 'CFG_REFERENCE_NOT_FOUND').length,
    ).toBeGreaterThan(4);
    expect(result.issues.some((issue) => issue.code === 'CFG_INVALID_FIELD')).toBe(true);
  });

  it('禁止归档 super_admin 并保留 opIndex', () => {
    const result = validateChangeset(
      { ops: [{ op: 'role.archive', code: 'super_admin' }] },
      { roleCodes: ['super_admin'] },
    );
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toMatchObject({ code: 'CFG_INVALID_ARCHIVE', opIndex: 0 });
  });

  it('对结构错误返回校验问题与操作索引', () => {
    const result = validateChangeset({
      ops: [{ op: 'field.add', objectCode: 'o', field: { code: '1bad', name: 'x', type: 'text' } }],
    });
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toMatchObject({ code: 'CFG_VALIDATION_FAILED', opIndex: 0 });
  });

  it('flow.upsert 允许对线上已存在的流程编码原地升版更新', () => {
    const result = validateChangeset(
      {
        ops: [
          {
            op: 'flow.upsert',
            code: 'office_leave_flow',
            name: '请假审批流 v2',
            objectCode: 'office_leave',
            definition: { root: { id: 'start', type: 'start' } },
          },
        ],
      },
      { objectCodes: ['office_leave'], flowCodes: ['office_leave_flow'] },
    );
    expect(result.valid).toBe(true);
  });
});

describe('high risk and auto apply', () => {
  it('识别每种高风险操作', () => {
    const ops: AtomicOp[] = [
      { op: 'role.data_scope.set', roleCode: 'role-1', objectCode: 'obj-1', scopeType: 'dept_sub' },
      {
        op: 'role.data_scope.set',
        roleCode: 'role-1',
        objectCode: 'obj-1',
        scopeType: 'orgs',
        orgUnitCodes: ['unit-1'],
      },
      { op: 'role.data_scope.set', roleCode: 'role-1', objectCode: 'obj-1', scopeType: 'all' },
      { op: 'role.create', code: 'admin', name: '管理员', isConfigAdmin: true },
      { op: 'role.update', code: 'admin', patch: { isConfigAdmin: true } },
      { op: 'role.perm.set', roleCode: 'role-1', grant: ['*'] },
      { op: 'role.perm.set', roleCode: 'role-1', grant: ['form:delete'] },
      { op: 'role.perm.set', roleCode: 'role-1', grant: ['form:manage'] },
      { op: 'role.perm.set', roleCode: 'role-1', grant: ['form:admin'] },
      { op: 'field.hide', objectCode: 'obj-1', fieldCode: 'title' },
      { op: 'object.archive', code: 'obj-1' },
      { op: 'org.unit.archive', code: 'unit-1' },
      { op: 'flow.node.remove', flowCode: 'flow-1', nodeId: 'a' },
      {
        op: 'flow.branch.set',
        flowCode: 'flow-1',
        branches: [{ id: 'b', name: 'B', priority: 1 }],
      },
      { op: 'automation.toggle', code: 'auto-1', enabled: false },
      { op: 'automation.remove', code: 'auto-1' },
    ];
    const result = isHighRiskChangeset(ops);
    expect(result.highRisk).toBe(true);
    expect(result.reasons).toHaveLength(13);
    expect(new Set(result.reasons).size).toBe(result.reasons.length);
  });

  it('普通操作不触发高风险且仅 UI 可自动应用', () => {
    const safe: AtomicOp[] = [
      { op: 'object.update', code: 'obj-1', patch: { name: '新名字' } },
      { op: 'role.data_scope.set', roleCode: 'role-1', objectCode: 'obj-1', scopeType: 'dept' },
      { op: 'role.perm.set', roleCode: 'role-1', grant: ['form:read'] },
      { op: 'automation.toggle', code: 'auto-1', enabled: true },
    ];
    expect(isHighRiskChangeset(safe).highRisk).toBe(false);
    expect(canAutoApply('ui', safe)).toBe(true);
    expect(canAutoApply('agent', safe)).toBe(false);
    expect(
      canAutoApply('ui', [{ op: 'field.hide', objectCode: 'obj-1', fieldCode: 'title' }]),
    ).toBe(false);
  });
});
