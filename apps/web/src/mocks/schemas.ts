import type { FlowDefinition } from '@atlas/flow-core';
import type { FormSchema } from '@atlas/form-core';

export const reimbursementFormSchema: FormSchema = {
  fields: [
    {
      code: 'title',
      name: '报销事由',
      type: 'text',
      required: true,
      placeholder: '例如：12 月客户拜访差旅',
    },
    { code: 'amount', name: '报销金额', type: 'number', required: true, placeholder: '0.00' },
    {
      code: 'category',
      name: '费用类型',
      type: 'select',
      required: true,
      config: {
        options: [
          { value: 'TRAVEL', label: '差旅费' },
          { value: 'MEAL', label: '业务招待' },
          { value: 'OFFICE', label: '办公用品' },
        ],
      },
    },
    { code: 'expenseDate', name: '发生日期', type: 'date', required: true },
    { code: 'invoiceNo', name: '发票号码', type: 'text' },
    { code: 'reason', name: '大额说明', type: 'textarea', helpText: '金额超过 5000 元时必填' },
  ],
  rules: [
    {
      id: 'require-reason',
      when: { field: 'amount', op: 'gt', value: 5000 },
      effects: [{ type: 'require', fields: ['reason'] }],
    },
  ],
  subtables: [
    {
      code: 'items',
      name: '费用明细',
      minRows: 1,
      fields: [
        { code: 'itemName', name: '费用项目', type: 'text', required: true },
        { code: 'itemAmount', name: '金额', type: 'number', required: true },
      ],
    },
  ],
  layout: {
    groups: [
      {
        id: 'basic',
        title: '基本信息',
        columns: 2,
        items: ['title', 'amount', 'category', 'expenseDate', 'invoiceNo', 'reason'],
      },
    ],
  },
};

export const reimbursementFlowDefinition: FlowDefinition = {
  root: {
    id: 'start',
    type: 'start',
    name: '员工发起',
    allowedStarters: { mode: 'all' },
    next: {
      id: 'approve_manager',
      type: 'approve',
      name: '直属主管审批',
      assigneeStrategy: { type: 'direct_manager', level: 1 },
      timeout: { hours: 24, action: 'remind' },
      next: {
        id: 'gateway_amount',
        type: 'condition_gateway',
        name: '金额判断',
        branches: [
          {
            id: 'branch_large',
            name: '金额 > 5000',
            priority: 1,
            conditionAst: { field: 'amount', op: 'gt', value: 5000 },
            next: {
              id: 'approve_gm',
              type: 'approve',
              name: '总经理审批',
              assigneeStrategy: { type: 'role', roleCodes: ['general_manager'] },
              next: { id: 'end', type: 'end', name: '结束' },
            },
          },
          {
            id: 'branch_default',
            name: '其他',
            priority: 2,
            isDefault: true,
            next: {
              id: 'cc_finance',
              type: 'cc',
              name: '抄送财务',
              assigneeStrategy: { type: 'role', roleCodes: ['finance_manager'] },
              next: { id: 'end', type: 'end', name: '结束' },
            },
          },
        ],
      },
    },
  },
  settings: { allowWithdraw: true, withdrawRule: 'before_first_approve' },
};

export const reimbursementFlowDraft: FlowDefinition = {
  root: {
    id: 'start',
    type: 'start',
    name: '员工发起',
    allowedStarters: { mode: 'all' },
    next: {
      id: 'approve_manager',
      type: 'approve',
      name: '主管 + 部门负责人审批',
      assigneeStrategy: { type: 'manager_until_grade', targetGradeCode: 'G7' },
      multiMode: 'sequential',
      next: {
        id: 'gateway_amount',
        type: 'condition_gateway',
        name: '金额判断',
        branches: [
          {
            id: 'branch_large',
            name: '金额 > 3000',
            priority: 1,
            conditionAst: { field: 'amount', op: 'gt', value: 3000 },
            next: {
              id: 'approve_gm',
              type: 'approve',
              name: '总经理审批',
              assigneeStrategy: { type: 'role', roleCodes: ['general_manager'] },
              next: { id: 'end', type: 'end', name: '结束' },
            },
          },
          {
            id: 'branch_default',
            name: '其他',
            priority: 2,
            isDefault: true,
            next: {
              id: 'cc_finance',
              type: 'cc',
              name: '抄送财务',
              assigneeStrategy: { type: 'role', roleCodes: ['finance_manager'] },
              next: { id: 'end', type: 'end', name: '结束' },
            },
          },
        ],
      },
    },
  },
  settings: reimbursementFlowDefinition.settings,
};
