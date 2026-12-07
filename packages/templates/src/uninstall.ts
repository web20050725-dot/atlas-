import type { AtomicOp } from '@atlas/changeset';
import type { CompiledTemplate } from './types';

export interface TemplateUninstallPlan {
  ops: AtomicOp[];
  objects: string[];
  flows: string[];
  automations: string[];
  dashboards: string[];
}

/**
 * 生成卸载变更集：只归档对象/流程、停用自动化、移除模板看板。
 * 历史业务记录不会被删除；对象归档后仍可由配置管理员按只读入口查阅。
 */
export function compileTemplateUninstall(compiled: CompiledTemplate): TemplateUninstallPlan {
  const objects: string[] = [];
  const flows: string[] = [];
  const automations: string[] = [];
  const dashboards: string[] = [];

  for (const op of compiled.ops) {
    if (op.op === 'object.create') objects.push(op.code);
    if (op.op === 'flow.upsert') flows.push(op.code);
    if (op.op === 'automation.upsert') automations.push(op.code);
    if (op.op === 'dashboard.upsert') dashboards.push(op.code);
  }

  const ops: AtomicOp[] = [
    ...automations.map((code): AtomicOp => ({ op: 'automation.remove', code })),
    ...flows.map((code): AtomicOp => ({ op: 'flow.archive', code })),
    ...dashboards.map((code): AtomicOp => ({ op: 'dashboard.remove', code })),
    ...objects.map((code): AtomicOp => ({ op: 'object.archive', code })),
  ];

  return { ops, objects, flows, automations, dashboards };
}
