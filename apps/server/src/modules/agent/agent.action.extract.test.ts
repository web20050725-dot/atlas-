import { describe, expect, it } from 'vitest';
import type { FormSchema } from '@atlas/form-core';
import {
  buildAction,
  extractDate,
  extractWorkOrderKeyword,
  parseNumberText,
  todayInCst,
} from './agent.action.extract';

const productionSchema: FormSchema = {
  fields: [
    { code: 'title', name: '报工标题', type: 'text', required: true },
    { code: 'report_date', name: '生产日期', type: 'date', required: true },
    { code: 'shift', name: '班次', type: 'select', required: true },
    { code: 'line', name: '产线', type: 'text', required: true },
    { code: 'good_qty', name: '合格数量', type: 'number' },
    { code: 'defect_qty', name: '不良数量', type: 'number' },
    {
      code: 'defect_reasons',
      name: '不良原因',
      type: 'multi_select',
      config: {
        options: [
          { value: 'process', label: '工艺' },
          { value: 'material', label: '来料' },
          { value: 'other', label: '其他' },
        ],
      },
    },
    { code: 'work_order_id', name: '生产工单', type: 'relation' },
  ],
};

const expenseSchema: FormSchema = {
  fields: [
    { code: 'title', name: '标题', type: 'text', required: true },
    { code: 'applicant', name: '申请人', type: 'user', required: true },
    { code: 'dept', name: '所属部门', type: 'org', required: true },
    { code: 'apply_date', name: '申请日期', type: 'date', required: true },
    {
      code: 'expense_type',
      name: '报销类型',
      type: 'select',
      required: true,
      config: {
        options: [
          { value: 'travel', label: '差旅' },
          { value: 'office', label: '办公' },
          { value: 'other', label: '其他' },
        ],
      },
    },
    { code: 'expense_date', name: '费用发生日期', type: 'date', required: true },
    {
      code: 'biz_status',
      name: '业务状态',
      type: 'select',
      required: true,
      config: { options: [{ value: 'draft', label: '草稿' }] },
    },
  ],
  subtables: [
    {
      code: 'expense_lines',
      name: '费用明细',
      minRows: 1,
      fields: [
        { code: 'line_date', name: '日期', type: 'date', required: true },
        { code: 'account', name: '费用科目', type: 'select', required: true },
        { code: 'amount', name: '金额', type: 'money', required: true },
        { code: 'line_remark', name: '备注', type: 'text' },
      ],
    },
  ],
};

describe('WP-21 办事实体抽取', () => {
  it('解析日期、工单号与中文数字', () => {
    const now = new Date('2026-12-08T02:00:00Z');
    expect(todayInCst(now)).toBe('2026-12-08');
    expect(extractDate('昨天', now)).toBe('2026-12-07');
    expect(extractDate('12月1日', now)).toBe('2026-12-01');
    expect(extractWorkOrderKeyword('A 线工单 0312 今天合格 480')).toBe('0312');
    expect(parseNumberText('四百八十')).toBe(480);
    expect(parseNumberText('1,280')).toBe(1280);
  });

  it('报工句子生成完整草稿数据并关联工单', () => {
    const built = buildAction({
      objectCode: 'mfg_production_report',
      objectName: '产量上报',
      schema: productionSchema,
      text: 'A 线工单 0312 今天合格 480 不良 6 划伤',
      userId: 'user-1',
      orgId: 'org-1',
      now: new Date('2026-12-08T02:00:00Z'),
      workOrder: { id: 'wo-1', title: '工单-0312', data: { line: 'A线' } },
    });
    expect(built.data.title).toContain('产量上报');
    expect(built.data.report_date).toBe('2026-12-08');
    expect(built.data.shift).toBe('day');
    expect(built.data.line).toBe('A线');
    expect(built.data.good_qty).toBe(480);
    expect(built.data.defect_qty).toBe(6);
    expect(built.data.defect_reasons).toEqual(['process']);
    expect(built.data.work_order_id).toBe('wo-1');
    expect(built.missingFields).toEqual([]);
  });

  it('报销句子生成明细行、差旅类型与草稿状态', () => {
    const built = buildAction({
      objectCode: 'office_expense',
      objectName: '报销申请',
      schema: expenseSchema,
      text: '报销昨天打车去机场 86 元',
      userId: 'user-1',
      orgId: 'org-1',
      now: new Date('2026-12-08T02:00:00Z'),
    });
    expect(built.data.expense_type).toBe('other');
    expect(built.data.biz_status).toBe('draft');
    expect(built.data.applicant).toBe('user-1');
    expect(built.data.dept).toBe('org-1');
    expect(built.data.expense_date).toBe('2026-12-07');
    expect(built.subtables.expense_lines?.[0]).toMatchObject({ amount: 86, account: 'other' });
    expect(built.missingFields).toEqual([]);
  });

  it('缺少部门时给出必填字段提示', () => {
    const built = buildAction({
      objectCode: 'office_expense',
      objectName: '报销申请',
      schema: expenseSchema,
      text: '报销办公用品 120 元',
      userId: 'user-1',
      orgId: null,
    });
    expect(built.missingFields).toContain('所属部门');
  });
});
