import type { AtomicOp } from '@atlas/changeset';
import type {
  CompiledTemplate,
  TemplateField,
  TemplateGuideTask,
  TemplateInclude,
  TemplateObject,
  TemplateObjectSchema,
  TemplatePack,
  TemplateParams,
  TemplateSubtable,
  TemplateWhen,
} from './types';

interface ResolvedPack {
  pack: TemplatePack;
  params: TemplateParams;
}

export interface CompileTemplateOptions {
  params?: TemplateParams;
  /** 已安装的模板编码；依赖已安装时不再重复展开。 */
  installedCodes?: Iterable<string>;
  /** 依赖/预设包含项的查找表；服务端从 `packages/templates` 注册表注入。 */
  registry?: Map<string, TemplatePack>;
}

/**
 * 把一个模板（含 requires / includes）展开为可直接提交给变更集管线的原子操作。
 *
 * 该函数不访问数据库，纯函数；模板结构错误会抛出 `TemplateCompileError`。
 */
export function compileTemplate(
  root: TemplatePack,
  options: CompileTemplateOptions = {},
): CompiledTemplate {
  const installed = new Set(options.installedCodes ?? []);
  const resolved = resolveClosure(root, options.params ?? {}, installed, options.registry);
  const effectiveParams = new Map<string, TemplateParams>();
  for (const item of resolved) effectiveParams.set(item.pack.code, item.params);

  const includedFlowCodes = new Set<string>();
  for (const item of resolved) {
    for (const flow of item.pack.flows ?? []) {
      if (matchesWhen(flow.when, item.params)) includedFlowCodes.add(flow.code);
    }
  }

  const ops: AtomicOp[] = [];
  const guideTasks: Array<TemplateGuideTask & { templateCode: string }> = [];
  const seen = {
    orgTypes: new Set<string>(),
    orgUnits: new Set<string>(),
    roles: new Set<string>(),
    objects: new Set<string>(),
    fields: new Set<string>(),
    flows: new Set<string>(),
    automations: new Set<string>(),
    dashboards: new Set<string>(),
    permissions: new Set<string>(),
    dataScopes: new Set<string>(),
    fieldPermissions: new Set<string>(),
  };

  for (const item of resolved) {
    const pack = item.pack;
    const params = item.params;

    for (const orgType of pack.orgTypes ?? []) {
      if (!matchesWhen(orgType.when, params) || seen.orgTypes.has(orgType.code)) continue;
      seen.orgTypes.add(orgType.code);
      ops.push({
        op: 'org.type.upsert',
        code: orgType.code,
        name: orgType.name,
        ...(orgType.allowedParents ? { allowedParents: orgType.allowedParents } : {}),
        ...(orgType.icon ? { icon: orgType.icon } : {}),
      });
    }

    for (const unit of pack.orgUnits ?? []) {
      if (!matchesWhen(unit.when, params) || seen.orgUnits.has(unit.code)) continue;
      seen.orgUnits.add(unit.code);
      ops.push({
        op: 'org.unit.create',
        code: unit.code,
        name: unit.name,
        typeCode: unit.typeCode,
        ...(unit.parentCode ? { parentCode: unit.parentCode } : {}),
        ...(unit.sort !== undefined ? { sort: unit.sort } : {}),
      });
    }

    for (const role of pack.roles ?? []) {
      if (!matchesWhen(role.when, params) || seen.roles.has(role.code)) continue;
      seen.roles.add(role.code);
      ops.push({
        op: 'role.create',
        code: role.code,
        name: role.name,
        description: role.description,
        isConfigAdmin: role.isConfigAdmin,
      });
    }

    for (const object of pack.objects ?? []) {
      if (!matchesWhen(object.when, params) || seen.objects.has(object.code)) continue;
      seen.objects.add(object.code);
      const schema = filterObjectSchema(object.schema, params);
      for (const field of schema.fields) {
        seen.fields.add(`${object.code}.${field.code}`);
      }
      for (const subtable of schema.subtables ?? []) {
        for (const field of subtable.fields) {
          seen.fields.add(`${object.code}.${subtable.code}.${field.code}`);
        }
      }
      const flowCode =
        object.flowCode && includedFlowCodes.has(object.flowCode) ? object.flowCode : undefined;
      ops.push({
        op: 'object.create',
        code: object.code,
        name: object.name,
        groupName: object.groupName,
        icon: object.icon,
        schema: schema as unknown as {
          fields: Array<{ code: string; name: string; type: string }>;
        },
        flowCode,
      });
    }

    for (const addition of pack.fieldAdditions ?? []) {
      if (!matchesWhen(addition.when, params)) continue;
      const object = findObject(resolved, addition.objectCode);
      if (!object) continue;
      for (const field of addition.fields) {
        if (!matchesWhen(field.when, params)) continue;
        const key = `${addition.objectCode}.${field.code}`;
        if (seen.fields.has(key)) continue;
        seen.fields.add(key);
        ops.push({
          op: 'field.add',
          objectCode: addition.objectCode,
          field: filterField(field, params) as { code: string; name: string; type: string },
        });
      }
    }

    for (const flow of pack.flows ?? []) {
      if (!matchesWhen(flow.when, params) || seen.flows.has(flow.code)) continue;
      seen.flows.add(flow.code);
      ops.push({
        op: 'flow.upsert',
        code: flow.code,
        name: flow.name,
        objectCode: flow.objectCode,
        definition: substitute(flow.definition, params) as { root: Record<string, unknown> },
      });
    }

    for (const automation of pack.automations ?? []) {
      if (!matchesWhen(automation.when, params) || seen.automations.has(automation.code)) continue;
      seen.automations.add(automation.code);
      ops.push({
        op: 'automation.upsert',
        code: automation.code,
        name: automation.name,
        triggerType: automation.triggerType,
        triggerConfig: substitute(automation.triggerConfig, params) as Record<string, unknown>,
        conditionAst: automation.conditionAst
          ? (substitute(automation.conditionAst, params) as Record<string, unknown>)
          : undefined,
        actions: substitute(automation.actions, params) as Array<Record<string, unknown>>,
        enabled: automation.enabled ?? true,
      });
    }

    for (const dashboard of pack.dashboards ?? []) {
      if (!matchesWhen(dashboard.when, params) || seen.dashboards.has(dashboard.code)) continue;
      seen.dashboards.add(dashboard.code);
      ops.push({
        op: 'dashboard.upsert',
        code: dashboard.code,
        name: dashboard.name,
        isScreen: dashboard.isScreen ?? false,
        roleCodes: dashboard.roleCodes,
        layout: substitute(dashboard.layout, params) as Record<string, unknown>,
      });
    }

    for (const grant of pack.permissions ?? []) {
      if (!matchesWhen(grant.when, params)) continue;
      const expanded = grant.actions.flatMap((action) =>
        action === 'write' ? ['create', 'update', 'delete'] : [action],
      );
      const codes = expanded.map((action) => `obj:${grant.objectCode}:${action}`);
      const fresh = codes.filter((code) => {
        const key = `${grant.roleCode}:${code}`;
        if (seen.permissions.has(key)) return false;
        seen.permissions.add(key);
        return true;
      });
      if (fresh.length > 0) {
        ops.push({ op: 'role.perm.set', roleCode: grant.roleCode, grant: fresh });
      }
    }

    for (const scope of pack.dataScopes ?? []) {
      if (!matchesWhen(scope.when, params)) continue;
      const key = `${scope.roleCode}:${scope.objectCode}`;
      if (seen.dataScopes.has(key)) continue;
      seen.dataScopes.add(key);
      ops.push({
        op: 'role.data_scope.set',
        roleCode: scope.roleCode,
        objectCode: scope.objectCode,
        scopeType: scope.scopeType,
        orgUnitCodes: scope.orgUnitCodes,
        conditionAst: scope.conditionAst,
      });
    }

    for (const fieldPermission of pack.fieldPermissions ?? []) {
      if (!matchesWhen(fieldPermission.when, params)) continue;
      const key = `${fieldPermission.roleCode}:${fieldPermission.objectCode}.${fieldPermission.fieldCode}`;
      if (seen.fieldPermissions.has(key)) continue;
      seen.fieldPermissions.add(key);
      ops.push({
        op: 'role.field_perm.set',
        roleCode: fieldPermission.roleCode,
        objectCode: fieldPermission.objectCode,
        fieldCode: fieldPermission.fieldCode,
        access: fieldPermission.access,
      });
    }

    for (const guideTask of pack.guideTasks ?? []) {
      if (!matchesWhen(guideTask.when, params)) continue;
      guideTasks.push({ ...guideTask, templateCode: pack.code });
    }
  }

  return {
    codes: resolved.map((item) => item.pack.code),
    paramsByCode: Object.fromEntries(effectiveParams),
    ops,
    guideTasks,
  };
}

export class TemplateCompileError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = 'TemplateCompileError';
  }
}

function resolveClosure(
  root: TemplatePack,
  rootParams: TemplateParams,
  installed: Set<string>,
  registry: Map<string, TemplatePack> | undefined,
): ResolvedPack[] {
  const output: ResolvedPack[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const visit = (pack: TemplatePack, params: TemplateParams): void => {
    if (visited.has(pack.code)) return;
    if (installed.has(pack.code)) return;
    if (visiting.has(pack.code)) {
      throw new TemplateCompileError(`模板依赖出现循环：${pack.code}`, pack.code);
    }
    visiting.add(pack.code);
    const effective = resolveParams(pack, params);
    for (const required of pack.requires ?? []) {
      const child = registry?.get(required);
      if (!child) throw new TemplateCompileError(`模板依赖不存在：${required}`, pack.code);
      visit(child, {});
    }
    for (const include of normalizeIncludes(pack)) {
      if (!matchesWhen(include.when, effective)) continue;
      const child = registry?.get(include.code);
      if (!child) throw new TemplateCompileError(`模板包含项不存在：${include.code}`, pack.code);
      visit(child, include.params ?? {});
    }
    visiting.delete(pack.code);
    visited.add(pack.code);
    output.push({ pack, params: effective });
  };

  visit(root, rootParams);
  return output;
}

function normalizeIncludes(pack: TemplatePack): TemplateInclude[] {
  return (pack.includes ?? []).map((item) =>
    typeof item === 'string' ? { code: item } : { ...item, params: item.params ?? {} },
  );
}

export function resolveParams(pack: TemplatePack, input: TemplateParams = {}): TemplateParams {
  const output: TemplateParams = { ...input };
  for (const param of pack.params ?? []) {
    if (output[param.code] !== undefined) continue;
    if (param.default !== undefined) output[param.code] = param.default;
    else if (param.required) {
      throw new TemplateCompileError(`缺少模板参数：${pack.code}.${param.code}`, pack.code);
    }
  }
  for (const param of pack.params ?? []) {
    const value = output[param.code];
    if (value === undefined) continue;
    if (param.type === 'number' && typeof value === 'string') {
      const number = Number(value);
      if (!Number.isFinite(number)) {
        throw new TemplateCompileError(`模板参数 ${param.code} 必须是数字`, pack.code);
      }
      output[param.code] = number;
    }
    if (param.type === 'boolean' && typeof value === 'string') {
      output[param.code] = value === 'true' || value === '1';
    }
    if (param.type === 'select' && param.options) {
      const allowed = param.options.map((option) =>
        typeof option === 'string' ? option : option.value,
      );
      if (!allowed.includes(String(value))) {
        throw new TemplateCompileError(
          `模板参数 ${param.code} 只能取：${allowed.join(', ')}`,
          pack.code,
        );
      }
    }
  }
  return output;
}

export function matchesWhen(when: TemplateWhen | undefined, params: TemplateParams): boolean {
  if (!when) return true;
  if ('all' in when) return when.all.every((item) => matchesWhen(item, params));
  if ('any' in when) return when.any.some((item) => matchesWhen(item, params));
  if ('not' in when) return !matchesWhen(when.not, params);
  const value = params[when.param];
  if ('equals' in when && !Object.is(value, when.equals)) return false;
  if ('notEquals' in when && Object.is(value, when.notEquals)) return false;
  if ('in' in when && !(when.in ?? []).some((item) => Object.is(value, item))) return false;
  return true;
}

function filterObjectSchema(
  schema: TemplateObjectSchema,
  params: TemplateParams,
): TemplateObjectSchema {
  const fields = schema.fields
    .filter((field) => matchesWhen(field.when, params))
    .map((field) => stripWhen(filterField(field, params)));
  const fieldCodes = new Set(fields.map((field) => field.code));
  const subtables = (schema.subtables ?? [])
    .filter((subtable) => matchesWhen(subtable.when, params))
    .map((subtable) => filterSubtable(subtable, params));
  for (const subtable of subtables) {
    for (const field of subtable.fields) fieldCodes.add(field.code);
  }
  const layout = schema.layout
    ? {
        ...schema.layout,
        groups: (schema.layout.groups ?? [])
          .map((group) => ({
            ...group,
            items: group.items.filter((item) => fieldCodes.has(item)),
          }))
          .filter((group) => group.items.length > 0),
      }
    : undefined;
  const rules = (schema.rules ?? [])
    .filter((rule) => matchesWhen(rule.when as TemplateWhen | undefined, params))
    .map((rule) => {
      const { when, ...rest } = rule;
      const compiled = substitute(rest, params) as Record<string, unknown>;
      // 模板规则的 when 既可能是模板参数门控（param/all/any/not），也可能是
      // 运行时条件 AST（field/op/value）。后者必须原样保留，否则表单规则会失效。
      if (when && typeof when === 'object' && 'field' in when) {
        compiled.when = substitute(when, params);
      }
      return compiled;
    })
    .filter((rule) => rule.when !== undefined);
  return {
    ...(substitute(schema, params) as TemplateObjectSchema),
    fields,
    subtables,
    layout,
    rules,
  } as TemplateObjectSchema;
}

function filterSubtable(subtable: TemplateSubtable, params: TemplateParams): TemplateSubtable {
  const { when: _when, ...rest } = subtable;
  return {
    ...(substitute(rest, params) as TemplateSubtable),
    fields: subtable.fields
      .filter((field) => matchesWhen(field.when, params))
      .map((field) => stripWhen(filterField(field, params))),
  };
}

function filterField(field: TemplateField, params: TemplateParams): TemplateField {
  const { when: _when, ...rest } = field;
  return substitute(rest, params) as unknown as TemplateField;
}

function stripWhen(field: TemplateField): TemplateField {
  const { when: _when, ...rest } = field;
  return rest as TemplateField;
}

function findObject(resolved: ResolvedPack[], code: string): TemplateObject | undefined {
  for (const item of resolved) {
    const object = (item.pack.objects ?? []).find((candidate) => candidate.code === code);
    if (object) return object;
  }
  return undefined;
}

export function substitute(value: unknown, params: TemplateParams): unknown {
  if (typeof value === 'string') {
    const whole = /^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/.exec(value);
    if (whole?.[1] !== undefined && Object.prototype.hasOwnProperty.call(params, whole[1])) {
      return params[whole[1]];
    }
    return value.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (match, key: string) => {
      if (!Object.prototype.hasOwnProperty.call(params, key)) return match;
      return String(params[key]);
    });
  }
  if (Array.isArray(value)) return value.map((item) => substitute(item, params));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        substitute(item, params),
      ]),
    );
  }
  return value;
}
