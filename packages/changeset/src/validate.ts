import {
  changesetDraftSchema,
  type AtomicOp,
  type ChangesetDraft,
  type ChangesetSource,
} from './schemas';

export interface ChangesetValidationContext {
  objectCodes?: Iterable<string>;
  roleCodes?: Iterable<string>;
  flowCodes?: Iterable<string>;
  orgUnitCodes?: Iterable<string>;
  fieldCodesByObject?: Record<string, Iterable<string>>;
}

export type ChangesetIssueCode =
  | 'CFG_VALIDATION_FAILED'
  | 'CFG_DUPLICATE_CODE'
  | 'CFG_REFERENCE_NOT_FOUND'
  | 'CFG_INVALID_ARCHIVE'
  | 'CFG_INVALID_FIELD'
  | 'CFG_HIGH_RISK_CONFIRM_REQUIRED';

export interface ChangesetIssue {
  code: ChangesetIssueCode;
  message: string;
  opIndex?: number;
  path?: string;
}

export interface ChangesetValidationResult {
  valid: boolean;
  issues: ChangesetIssue[];
  highRisk: boolean;
  highRiskReasons: string[];
}

export interface HighRiskResult {
  highRisk: boolean;
  reasons: string[];
}

export function validateChangeset(
  input: unknown,
  context: ChangesetValidationContext = {},
): ChangesetValidationResult {
  const parsed = changesetDraftSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      issues: parsed.error.issues.map((issue) => {
        const opIndex = issue.path.find(
          (segment): segment is number => typeof segment === 'number',
        );
        return {
          code: 'CFG_VALIDATION_FAILED' as const,
          message: issue.message,
          path: issue.path.join('.'),
          ...(opIndex !== undefined ? { opIndex } : {}),
        };
      }),
      highRisk: false,
      highRiskReasons: [],
    };
  }

  const draft = parsed.data as ChangesetDraft;
  const issues: ChangesetIssue[] = [];
  const objects = context.objectCodes ? new Set(context.objectCodes) : null;
  const roles = context.roleCodes ? new Set(context.roleCodes) : null;
  const flows = context.flowCodes ? new Set(context.flowCodes) : null;
  const orgUnits = context.orgUnitCodes ? new Set(context.orgUnitCodes) : null;
  const createdObjects = new Set<string>();
  const createdRoles = new Set<string>();
  const createdFlows = new Set<string>();
  const createdOrgUnits = new Set<string>();
  const fieldsByObject = new Map<string, Set<string>>();
  if (context.fieldCodesByObject) {
    for (const [objectCode, fields] of Object.entries(context.fieldCodesByObject)) {
      fieldsByObject.set(objectCode, new Set(fields));
    }
  }

  const report = (
    code: ChangesetIssueCode,
    message: string,
    opIndex?: number,
    path?: string,
  ): void => {
    issues.push({ code, message, opIndex, path });
  };

  const requireObject = (code: string, index: number, path: string): void => {
    if (objects && !objects.has(code)) {
      report('CFG_REFERENCE_NOT_FOUND', `业务对象不存在：${code}`, index, path);
    }
  };
  const requireRole = (code: string, index: number, path: string): void => {
    if (roles && !roles.has(code)) {
      report('CFG_REFERENCE_NOT_FOUND', `角色不存在：${code}`, index, path);
    }
  };
  const requireFlow = (code: string, index: number, path: string): void => {
    if (flows && !flows.has(code)) {
      report('CFG_REFERENCE_NOT_FOUND', `流程不存在：${code}`, index, path);
    }
  };
  const requireOrgUnit = (code: string, index: number, path: string): void => {
    if (orgUnits && !orgUnits.has(code)) {
      report('CFG_REFERENCE_NOT_FOUND', `组织节点不存在：${code}`, index, path);
    }
  };
  const requireField = (
    objectCode: string,
    fieldCode: string,
    index: number,
    path: string,
  ): void => {
    const fields = fieldsByObject.get(objectCode);
    if (fields && !fields.has(fieldCode)) {
      report('CFG_INVALID_FIELD', `字段不存在：${objectCode}.${fieldCode}`, index, path);
    }
  };
  const addObject = (code: string, index: number): void => {
    if (createdObjects.has(code) || objects?.has(code)) {
      report('CFG_DUPLICATE_CODE', `业务对象编码重复：${code}`, index, 'code');
    }
    createdObjects.add(code);
    objects?.add(code);
  };
  const addRole = (code: string, index: number): void => {
    if (createdRoles.has(code) || roles?.has(code)) {
      report('CFG_DUPLICATE_CODE', `角色编码重复：${code}`, index, 'code');
    }
    createdRoles.add(code);
    roles?.add(code);
  };
  const addFlow = (code: string, index: number): void => {
    // flow.upsert 语义允许升级线上已有流程（归档旧版并递增版本号），仅拦截同一变更集内重复写入同一流程编码
    if (createdFlows.has(code)) {
      report('CFG_DUPLICATE_CODE', `流程编码重复：${code}`, index, 'code');
    }
    createdFlows.add(code);
    flows?.add(code);
  };
  const addOrgUnit = (code: string, index: number): void => {
    if (createdOrgUnits.has(code) || orgUnits?.has(code)) {
      report('CFG_DUPLICATE_CODE', `组织编码重复：${code}`, index, 'code');
    }
    createdOrgUnits.add(code);
    orgUnits?.add(code);
  };
  const addField = (objectCode: string, fieldCode: string, index: number): void => {
    let fields = fieldsByObject.get(objectCode);
    if (!fields) {
      fields = new Set();
      fieldsByObject.set(objectCode, fields);
    }
    if (fields.has(fieldCode)) {
      report('CFG_DUPLICATE_CODE', `字段编码重复：${objectCode}.${fieldCode}`, index, 'field.code');
    }
    fields.add(fieldCode);
  };

  for (const [index, op] of draft.ops.entries()) {
    switch (op.op) {
      case 'org.unit.create':
        addOrgUnit(op.code, index);
        if (op.parentCode) requireOrgUnit(op.parentCode, index, 'parentCode');
        break;
      case 'org.unit.update':
      case 'org.unit.move':
      case 'org.unit.archive':
        requireOrgUnit(op.code, index, 'code');
        if (op.op === 'org.unit.move' && op.newParentCode) {
          requireOrgUnit(op.newParentCode, index, 'newParentCode');
        }
        break;
      case 'role.create':
        addRole(op.code, index);
        break;
      case 'role.update':
      case 'role.archive':
        requireRole(op.code, index, 'code');
        if (op.op === 'role.archive' && op.code === 'super_admin') {
          report('CFG_INVALID_ARCHIVE', '不能归档 super_admin 角色', index, 'code');
        }
        break;
      case 'role.perm.set':
        requireRole(op.roleCode, index, 'roleCode');
        break;
      case 'role.data_scope.set':
        requireRole(op.roleCode, index, 'roleCode');
        requireObject(op.objectCode, index, 'objectCode');
        break;
      case 'role.field_perm.set':
        requireRole(op.roleCode, index, 'roleCode');
        requireObject(op.objectCode, index, 'objectCode');
        requireField(op.objectCode, op.fieldCode, index, 'fieldCode');
        break;
      case 'object.create':
        addObject(op.code, index);
        for (const field of op.schema.fields) {
          addField(op.code, field.code, index);
        }
        break;
      case 'object.update':
      case 'object.archive':
        requireObject(op.code, index, 'code');
        break;
      case 'field.add':
        requireObject(op.objectCode, index, 'objectCode');
        if (op.afterFieldCode)
          requireField(op.objectCode, op.afterFieldCode, index, 'afterFieldCode');
        addField(op.objectCode, op.field.code, index);
        break;
      case 'field.update':
      case 'field.hide':
      case 'field.restore':
        requireObject(op.objectCode, index, 'objectCode');
        requireField(op.objectCode, op.fieldCode, index, 'fieldCode');
        break;
      case 'subtable.upsert':
        requireObject(op.objectCode, index, 'objectCode');
        break;
      case 'layout.update':
      case 'rule.upsert':
      case 'rule.remove':
      case 'state_machine.set':
      case 'view.upsert':
      case 'view.remove':
      case 'print_template.upsert':
      case 'print_template.remove':
        requireObject(op.objectCode, index, 'objectCode');
        break;
      case 'flow.upsert':
        addFlow(op.code, index);
        requireObject(op.objectCode, index, 'objectCode');
        break;
      case 'flow.node.add':
      case 'flow.node.update':
      case 'flow.node.remove':
      case 'flow.branch.set':
      case 'flow.settings.update':
        requireFlow(op.flowCode, index, 'flowCode');
        break;
      case 'flow.archive':
        requireFlow(op.code, index, 'code');
        break;
      case 'automation.upsert':
      case 'automation.toggle':
      case 'automation.remove':
      case 'dashboard.upsert':
      case 'template.install':
      case 'mcp.server.upsert':
        break;
      case 'mcp.server.remove':
        break;
      case 'public_form.upsert':
        requireObject(op.objectCode, index, 'objectCode');
        for (const field of op.fields) {
          requireField(op.objectCode, field, index, 'fields');
        }
        break;
      case 'public_form.remove':
        break;
      case 'notify.robot.upsert':
      case 'notify.robot.remove':
        break;
      default:
        break;
    }
  }

  const highRisk = isHighRiskChangeset(draft.ops);

  return {
    valid: issues.length === 0,
    issues,
    highRisk: highRisk.highRisk,
    highRiskReasons: highRisk.reasons,
  };
}

export function isHighRiskChangeset(ops: readonly AtomicOp[]): HighRiskResult {
  const reasons: string[] = [];
  for (const op of ops) {
    switch (op.op) {
      case 'role.data_scope.set':
        if (['dept_sub', 'orgs', 'all', 'custom'].includes(op.scopeType)) {
          reasons.push(`扩大角色数据范围：${op.roleCode} → ${op.scopeType}`);
        }
        break;
      case 'role.create':
        if (op.isConfigAdmin === true) reasons.push(`新增配置管理员角色：${op.code}`);
        break;
      case 'role.update':
        if (op.patch.isConfigAdmin === true) reasons.push(`将角色设为配置管理员：${op.code}`);
        break;
      case 'role.perm.set':
        if ((op.grant ?? []).some((permission) => isDangerousPermission(permission))) {
          reasons.push(`授予高风险权限：${op.roleCode}`);
        }
        break;
      case 'field.hide':
        reasons.push(`隐藏已有字段：${op.objectCode}.${op.fieldCode}`);
        break;
      case 'object.archive':
        reasons.push(`归档业务对象：${op.code}`);
        break;
      case 'org.unit.archive':
        reasons.push(`归档组织节点：${op.code}`);
        break;
      case 'flow.node.remove':
        reasons.push(`移除审批节点：${op.flowCode}/${op.nodeId}`);
        break;
      case 'flow.branch.set':
        reasons.push(`调整审批分支：${op.flowCode}`);
        break;
      case 'automation.toggle':
        if (op.enabled === false) reasons.push(`停用自动化规则：${op.code}`);
        break;
      case 'automation.remove':
        reasons.push(`删除自动化规则：${op.code}`);
        break;
      case 'flow.archive':
        reasons.push(`归档审批流程：${op.code}`);
        break;
      case 'dashboard.remove':
        reasons.push(`删除看板：${op.code}`);
        break;
      case 'plugin.disable':
        reasons.push(`停用插件：${op.code}`);
        break;
      case 'mcp.server.upsert':
        reasons.push(`注册或变更外部 MCP 服务（外部数据出口）：${op.code}`);
        break;
      case 'notify.robot.upsert':
        reasons.push(`注册或变更群机器人 Webhook 通道（外部数据出口）：${op.code}`);
        break;
      case 'notify.robot.remove':
        reasons.push(`移除群机器人 Webhook 通道：${op.code}`);
        break;
      default:
        break;
    }
  }
  return { highRisk: reasons.length > 0, reasons: [...new Set(reasons)] };
}

export function canAutoApply(source: ChangesetSource, ops: readonly AtomicOp[]): boolean {
  return source === 'ui' && !isHighRiskChangeset(ops).highRisk;
}

function isDangerousPermission(permission: string): boolean {
  const value = permission.toLowerCase();
  return (
    value === '*' ||
    value.includes(':delete') ||
    value.includes(':manage') ||
    value.includes(':admin')
  );
}
