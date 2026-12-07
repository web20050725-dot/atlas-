import { describe, expect, it } from 'vitest';
import { validateChangeset } from '@atlas/changeset';
import {
  compileTemplate,
  compileTemplateUninstall,
  getTemplatePack,
  listTemplatePacks,
  mergeTemplateUpgrade,
  templateRegistry,
  type TemplateSnapshot,
} from '../src';

function flowNodes(definition: Record<string, unknown>): Array<Record<string, unknown>> {
  const nodes: Array<Record<string, unknown>> = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const item = node as Record<string, unknown>;
    nodes.push(item);
    walk(item.next);
    if (Array.isArray(item.branches)) {
      for (const branch of item.branches) walk(branch);
    }
  };
  walk(definition.root);
  return nodes;
}

describe('模板编译与三方合并', () => {
  it('全部模板包可编译，并通过变更集 schema 校验', () => {
    const registry = templateRegistry();
    for (const pack of listTemplatePacks()) {
      const compiled = compileTemplate(pack, { registry });
      expect(compiled.ops.length, pack.code).toBeGreaterThan(0);
      const validated = validateChangeset({ ops: compiled.ops });
      expect(validated.valid, `${pack.code}: ${JSON.stringify(validated.issues)}`).toBe(true);
    }
  });

  it('每个流程只有唯一 start/end 且节点编码不重复', () => {
    const registry = templateRegistry();
    for (const pack of listTemplatePacks()) {
      const compiled = compileTemplate(pack, { registry });
      for (const op of compiled.ops) {
        if (op.op !== 'flow.upsert') continue;
        const nodes = flowNodes(op.definition as Record<string, unknown>);
        const ids = nodes.map((node) => String(node.id));
        expect(new Set(ids).size, `${pack.code}/${op.code} 节点重复`).toBe(ids.length);
        expect(nodes.filter((node) => node.type === 'start').length, op.code).toBe(1);
        expect(nodes.filter((node) => node.type === 'end').length, op.code).toBe(1);
      }
    }
  });

  it('工厂模板按报工精细度与班组长确认参数展开流程', () => {
    const pack = getTemplatePack('factory_production');
    expect(pack).toBeTruthy();
    const simple = compileTemplate(pack!, {
      params: { report_level: 'simple', need_leader_approve: true },
      registry: templateRegistry(),
    });
    const simpleCodes = simple.ops
      .filter((op) => op.op === 'flow.upsert' || op.op === 'automation.upsert')
      .map((op) => op.code);
    expect(simpleCodes).not.toContain('mfg_report_flow');
    expect(simpleCodes).toContain('mfg_report_rollup_direct');
    expect(simpleCodes).not.toContain('mfg_report_rollup_flow');

    const detailed = compileTemplate(pack!, {
      params: { report_level: 'detailed', need_leader_approve: true },
      registry: templateRegistry(),
    });
    const detailedCodes = detailed.ops
      .filter((op) => op.op === 'flow.upsert' || op.op === 'automation.upsert')
      .map((op) => op.code);
    expect(detailedCodes).toContain('mfg_report_flow');
    expect(detailedCodes).toContain('mfg_report_rollup_flow');
    expect(detailedCodes).not.toContain('mfg_report_rollup_direct');

    const noApprove = compileTemplate(pack!, {
      params: { report_level: 'standard', need_leader_approve: false },
      registry: templateRegistry(),
    });
    const noApproveCodes = noApprove.ops
      .filter((op) => op.op === 'flow.upsert' || op.op === 'automation.upsert')
      .map((op) => op.code);
    expect(noApproveCodes).not.toContain('mfg_report_flow');
    expect(noApproveCodes).toContain('mfg_report_rollup_direct');
  });

  it('食品厂预设带出批次、保质期、留样质检与清洗点检', () => {
    const pack = getTemplatePack('preset_factory_food');
    expect(pack).toBeTruthy();
    const compiled = compileTemplate(pack!, { registry: templateRegistry() });
    const codes = compiled.ops.filter((op) => op.op === 'object.create').map((op) => op.code);
    expect(codes).toContain('mfg_work_order');
    expect(codes).toContain('food_sample_qc');
    expect(codes).toContain('food_cleaning_check');
    const added = compiled.ops.filter(
      (op) => op.op === 'field.add' && op.objectCode === 'mfg_work_order',
    );
    expect(added.map((op) => op.op === 'field.add' && op.field.code)).toContain('batch_no');
    expect(added.map((op) => op.op === 'field.add' && op.field.code)).toContain('shelf_life_days');
  });

  it('三方合并保留客户修改并仅更新未改字段', () => {
    const oldOps = [
      {
        op: 'object.create' as const,
        code: 'demo',
        name: '演示对象',
        schema: {
          primaryField: 'title',
          fields: [
            { code: 'title', name: '标题', type: 'text' },
            { code: 'amount', name: '金额', type: 'number' },
          ],
        },
      },
    ];
    const newOps = [
      {
        op: 'object.create' as const,
        code: 'demo',
        name: '演示对象',
        schema: {
          primaryField: 'title',
          fields: [
            { code: 'title', name: '标题', type: 'text' },
            { code: 'amount', name: '金额（元）', type: 'number' },
            { code: 'status', name: '状态', type: 'select' },
          ],
        },
      },
    ];
    const snapshot: TemplateSnapshot = {
      objects: {
        demo: {
          code: 'demo',
          name: '演示对象',
          flowCode: null,
          schema: {
            primaryField: 'title',
            fields: [
              { code: 'title', name: '标题', type: 'text' },
              { code: 'amount', name: '客户金额', type: 'number' },
            ],
          },
        },
      },
      flows: {},
      automations: {},
      dashboards: {},
      roles: new Set(),
      orgUnits: new Set(),
    };

    const merged = mergeTemplateUpgrade(oldOps, newOps, snapshot);
    expect(merged.ops.some((op) => op.op === 'field.add' && op.field.code === 'status')).toBe(true);
    expect(
      merged.ops.some(
        (op) =>
          op.op === 'field.update' && op.fieldCode === 'amount' && op.patch.name === '金额（元）',
      ),
    ).toBe(false);
    expect(merged.conflicts.some((item) => item.code === 'demo.amount')).toBe(true);
  });

  it('卸载只生成归档/移除操作并保留历史记录', () => {
    const pack = getTemplatePack('office_leave');
    const compiled = compileTemplate(pack!, { registry: templateRegistry() });
    const plan = compileTemplateUninstall(compiled);
    expect(plan.objects).toContain('office_leave');
    expect(plan.flows).toContain('office_leave_flow');
    expect(plan.ops.some((op) => op.op === 'object.archive')).toBe(true);
    expect(plan.ops.some((op) => op.op === 'flow.archive')).toBe(true);
  });
});
