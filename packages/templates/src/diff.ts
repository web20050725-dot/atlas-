import type { AtomicOp } from '@atlas/changeset';
import type { TemplateConflict, TemplateMergeResult } from './types';

export interface TemplateObjectSnapshot {
  code: string;
  name: string;
  schema: Record<string, unknown>;
  flowCode: string | null;
}

export interface TemplateFlowSnapshot {
  code: string;
  name: string;
  objectCode: string;
  definition: Record<string, unknown>;
}

export interface TemplateAutomationSnapshot {
  code: string;
  name: string;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  conditionAst: Record<string, unknown> | null;
  actions: Array<Record<string, unknown>>;
  enabled: boolean;
}

export interface TemplateDashboardSnapshot {
  code: string;
  name: string;
  isScreen: boolean;
  roleCodes: string[];
  layout: Record<string, unknown>;
}

export interface TemplateSnapshot {
  objects: Record<string, TemplateObjectSnapshot>;
  flows: Record<string, TemplateFlowSnapshot>;
  automations: Record<string, TemplateAutomationSnapshot>;
  dashboards: Record<string, TemplateDashboardSnapshot>;
  roles: Set<string>;
  orgUnits: Set<string>;
}

/**
 * 三方合并升级：
 * - 旧模板基准（oldOps）与当前客户配置（snapshot）比较，判断客户是否改过；
 * - 客户没改过的字段/流程/自动化/看板随新模板更新；
 * - 客户改过的保留客户配置，并返回冲突清单，由管理员在变更集预览中确认。
 */
export function mergeTemplateUpgrade(
  oldOps: readonly AtomicOp[],
  newOps: readonly AtomicOp[],
  snapshot: TemplateSnapshot,
): TemplateMergeResult {
  const conflicts: TemplateConflict[] = [];
  const output: AtomicOp[] = [];
  const stats = { added: 0, updated: 0, skipped: 0, conflicts: 0 };

  const oldObjects = collectObjects(oldOps);
  const oldFlows = collectFlows(oldOps);
  const oldAutomations = collectAutomations(oldOps);
  const oldDashboards = collectDashboards(oldOps);

  const seenFields = new Set<string>();
  const seenObjects = new Set<string>();

  for (const op of newOps) {
    switch (op.op) {
      case 'role.create': {
        if (snapshot.roles.has(op.code)) {
          stats.skipped += 1;
          continue;
        }
        stats.added += 1;
        output.push(op);
        break;
      }
      case 'org.unit.create': {
        if (snapshot.orgUnits.has(op.code)) {
          stats.skipped += 1;
          continue;
        }
        stats.added += 1;
        output.push(op);
        break;
      }
      case 'object.create': {
        if (seenObjects.has(op.code)) continue;
        seenObjects.add(op.code);
        const current = snapshot.objects[op.code];
        if (!current) {
          stats.added += 1;
          output.push(op);
          break;
        }
        const old = oldObjects.get(op.code);
        if (!old) {
          stats.skipped += 1;
          break;
        }
        const diff = diffObject(op, old, current);
        output.push(...diff.ops);
        conflicts.push(...diff.conflicts);
        stats.updated += diff.ops.length;
        stats.conflicts += diff.conflicts.length;
        for (const field of getFields(op.schema)) seenFields.add(`${op.code}.${field.code}`);
        break;
      }
      case 'field.add': {
        const key = `${op.objectCode}.${op.field.code}`;
        if (seenFields.has(key)) continue;
        seenFields.add(key);
        if (hasField(snapshot.objects[op.objectCode]?.schema, op.field.code)) {
          stats.skipped += 1;
          continue;
        }
        stats.added += 1;
        output.push(op);
        break;
      }
      case 'flow.upsert': {
        const current = snapshot.flows[op.code];
        if (!current) {
          stats.added += 1;
          output.push(op);
          break;
        }
        const old = oldFlows.get(op.code);
        if (!old) {
          stats.skipped += 1;
          break;
        }
        if (deepEqual(old.definition, op.definition)) {
          stats.skipped += 1;
          break;
        }
        if (deepEqual(current.definition, old.definition)) {
          stats.updated += 1;
          output.push(op);
          break;
        }
        conflicts.push({
          path: `flow:${op.code}`,
          code: op.code,
          kind: 'flow',
          message: '客户已修改流程，新模板流程未自动覆盖；请人工合并',
          customerValue: current.definition,
          templateValue: op.definition,
        });
        stats.conflicts += 1;
        break;
      }
      case 'automation.upsert': {
        const current = snapshot.automations[op.code];
        if (!current) {
          stats.added += 1;
          output.push(op);
          break;
        }
        const old = oldAutomations.get(op.code);
        if (!old || deepEqual(automationShape(current), automationShape(op))) {
          stats.skipped += 1;
          break;
        }
        if (
          deepEqual(automationShape(current), {
            name: old.name,
            triggerType: old.triggerType,
            triggerConfig: old.triggerConfig,
            conditionAst: old.conditionAst,
            actions: old.actions,
            enabled: old.enabled,
          })
        ) {
          stats.updated += 1;
          output.push(op);
          break;
        }
        conflicts.push({
          path: `automation:${op.code}`,
          code: op.code,
          kind: 'automation',
          message: '客户已修改自动化规则，新模板规则未自动覆盖；请人工合并',
          customerValue: automationShape(current),
          templateValue: automationShape(op),
        });
        stats.conflicts += 1;
        break;
      }
      case 'dashboard.upsert': {
        const current = snapshot.dashboards[op.code];
        if (!current) {
          stats.added += 1;
          output.push(op);
          break;
        }
        const old = oldDashboards.get(op.code);
        if (!old || deepEqual(dashboardShape(current), dashboardShape(op))) {
          stats.skipped += 1;
          break;
        }
        if (
          deepEqual(dashboardShape(current), {
            name: old.name,
            isScreen: old.isScreen,
            layout: old.layout,
            roleCodes: old.roleCodes,
          })
        ) {
          stats.updated += 1;
          output.push(op);
          break;
        }
        conflicts.push({
          path: `dashboard:${op.code}`,
          code: op.code,
          kind: 'dashboard',
          message: '客户已修改看板，新模板看板未自动覆盖；请人工合并',
          customerValue: dashboardShape(current),
          templateValue: dashboardShape(op),
        });
        stats.conflicts += 1;
        break;
      }
      case 'role.perm.set':
      case 'role.data_scope.set':
      case 'role.field_perm.set':
      case 'org.type.upsert':
        output.push(op);
        break;
      default:
        output.push(op);
        break;
    }
  }

  return {
    ops: output,
    conflicts,
    summary: {
      ...stats,
      conflicts: conflicts.length,
    },
    guideTasks: [],
  };
}

interface DiffResult {
  ops: AtomicOp[];
  conflicts: TemplateConflict[];
}

function diffObject(
  next: Extract<AtomicOp, { op: 'object.create' }>,
  old: Extract<AtomicOp, { op: 'object.create' }>,
  current: TemplateObjectSnapshot,
): DiffResult {
  const ops: AtomicOp[] = [];
  const conflicts: TemplateConflict[] = [];
  const currentSchema = (current.schema ?? {}) as { fields?: Array<Record<string, unknown>> };
  const currentFields = new Map(
    (currentSchema.fields ?? []).map((field) => [String(field.code), field]),
  );
  const oldFields = new Map(getFields(old.schema).map((field) => [field.code, field]));
  const nextFields = getFields(next.schema);

  for (const field of nextFields) {
    const existing = currentFields.get(field.code);
    const baseline = oldFields.get(field.code);
    if (!existing) {
      if (baseline) {
        conflicts.push({
          path: `object:${next.code}.field:${field.code}`,
          code: `${next.code}.${field.code}`,
          kind: 'field',
          message: '客户已删除该字段，新模板未自动恢复；请人工确认',
          templateValue: field,
        });
        continue;
      }
      ops.push({
        op: 'field.add',
        objectCode: next.code,
        field: field as { code: string; name: string; type: string },
      });
      continue;
    }
    if (!baseline) {
      conflicts.push({
        path: `object:${next.code}.field:${field.code}`,
        code: `${next.code}.${field.code}`,
        kind: 'field',
        message: '客户已存在同名字段，新模板字段未自动覆盖',
        customerValue: existing,
        templateValue: field,
      });
      continue;
    }
    if (deepEqual(existing, baseline)) {
      if (!deepEqual(baseline, field)) {
        ops.push({
          op: 'field.update',
          objectCode: next.code,
          fieldCode: field.code,
          patch: field as Record<string, unknown>,
        });
      }
      continue;
    }
    if (!deepEqual(baseline, field)) {
      conflicts.push({
        path: `object:${next.code}.field:${field.code}`,
        code: `${next.code}.${field.code}`,
        kind: 'field',
        message: '客户已修改该字段，新模板字段未自动覆盖；请人工合并',
        customerValue: existing,
        templateValue: field,
      });
    }
  }

  for (const field of oldFields.values()) {
    if (nextFields.some((nextField) => nextField.code === field.code)) continue;
    if (currentFields.has(field.code)) {
      conflicts.push({
        path: `object:${next.code}.field:${field.code}`,
        code: `${next.code}.${field.code}`,
        kind: 'field',
        message: '新模板已移除该字段；按“不删除客户数据”原则保留现有字段',
        customerValue: currentFields.get(field.code),
      });
    }
  }

  const patch: Record<string, unknown> = {};
  if (old.name !== next.name && current.name === old.name) patch.name = next.name;
  if (
    (old.flowCode ?? null) !== (next.flowCode ?? null) &&
    current.flowCode === (old.flowCode ?? null)
  ) {
    patch.flowCode = next.flowCode ?? null;
  }
  if (Object.keys(patch).length > 0) {
    ops.push({ op: 'object.update', code: next.code, patch });
  }
  return { ops, conflicts };
}

function collectObjects(ops: readonly AtomicOp[]) {
  const result = new Map<string, Extract<AtomicOp, { op: 'object.create' }>>();
  for (const op of ops) if (op.op === 'object.create') result.set(op.code, op);
  return result;
}

function collectFlows(ops: readonly AtomicOp[]) {
  const result = new Map<string, Extract<AtomicOp, { op: 'flow.upsert' }>>();
  for (const op of ops) if (op.op === 'flow.upsert') result.set(op.code, op);
  return result;
}

function collectAutomations(ops: readonly AtomicOp[]) {
  const result = new Map<string, Extract<AtomicOp, { op: 'automation.upsert' }>>();
  for (const op of ops) if (op.op === 'automation.upsert') result.set(op.code, op);
  return result;
}

function collectDashboards(ops: readonly AtomicOp[]) {
  const result = new Map<string, Extract<AtomicOp, { op: 'dashboard.upsert' }>>();
  for (const op of ops) if (op.op === 'dashboard.upsert') result.set(op.code, op);
  return result;
}

function getFields(schema: unknown): Array<Record<string, unknown> & { code: string }> {
  const fields = (schema as { fields?: unknown })?.fields;
  if (!Array.isArray(fields)) return [];
  return fields
    .filter((field): field is Record<string, unknown> & { code: string } => {
      return (
        !!field &&
        typeof field === 'object' &&
        typeof (field as { code?: unknown }).code === 'string'
      );
    })
    .map((field) => ({ ...field }));
}

function hasField(schema: unknown, code: string): boolean {
  return getFields(schema).some((field) => field.code === code);
}

function automationShape(
  value: Extract<AtomicOp, { op: 'automation.upsert' }> | TemplateAutomationSnapshot,
): Record<string, unknown> {
  return {
    name: value.name,
    triggerType: value.triggerType,
    triggerConfig: value.triggerConfig,
    conditionAst: value.conditionAst ?? null,
    actions: value.actions,
    enabled: value.enabled ?? true,
  };
}

function dashboardShape(
  value: Extract<AtomicOp, { op: 'dashboard.upsert' }> | TemplateDashboardSnapshot,
): Record<string, unknown> {
  return {
    name: value.name,
    isScreen: value.isScreen ?? false,
    layout: value.layout,
    roleCodes: value.roleCodes ?? [],
  };
}

export function deepEqual(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right);
}

function canonical(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
