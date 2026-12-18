/**
 * 业务模板包声明格式（docs/13）。
 *
 * 模板包本身是纯 JSON；服务端只在安装时把它展开为 `AtomicOp[]`，
 * 因此预览、修改、回滚仍复用统一变更集管线。
 */
import type { AtomicOp } from '@atlas/changeset';

export type TemplateParamType = 'text' | 'number' | 'boolean' | 'select' | 'multi_select';

export interface TemplateParam {
  code: string;
  name: string;
  type: TemplateParamType;
  description?: string;
  options?: Array<string | { value: string; label: string }>;
  default?: string | number | boolean | string[];
  required?: boolean;
}

export interface TemplateWhenLeaf {
  param: string;
  equals?: unknown;
  in?: unknown[];
  notEquals?: unknown;
}

export type TemplateWhen =
  TemplateWhenLeaf | { all: TemplateWhen[] } | { any: TemplateWhen[] } | { not: TemplateWhen };

export interface TemplateField {
  code: string;
  name: string;
  type: string;
  required?: boolean;
  unique?: boolean;
  hidden?: boolean;
  defaultValue?: unknown;
  placeholder?: string;
  helpText?: string;
  config?: Record<string, unknown>;
  when?: TemplateWhen;
  [key: string]: unknown;
}

export interface TemplateSubtable {
  code: string;
  name: string;
  fields: TemplateField[];
  when?: TemplateWhen;
  [key: string]: unknown;
}

export interface TemplateObjectSchema {
  titleTemplate?: string;
  primaryField?: string;
  serialRule?: Record<string, unknown>;
  fields: TemplateField[];
  subtables?: TemplateSubtable[];
  layout?: {
    groups?: Array<{
      id: string;
      title: string;
      columns?: number;
      collapsible?: boolean;
      items: string[];
    }>;
    [key: string]: unknown;
  };
  rules?: Array<Record<string, unknown> & { when?: TemplateWhen }>;
  stateMachine?: Record<string, unknown>;
  printTemplates?: Array<Record<string, unknown>>;
  indexes?: string[];
  [key: string]: unknown;
}

export interface TemplateObject {
  code: string;
  name: string;
  groupName?: string;
  icon?: string;
  schema: TemplateObjectSchema;
  flowCode?: string;
  when?: TemplateWhen;
}

export interface TemplateFlow {
  code: string;
  name: string;
  objectCode: string;
  definition: Record<string, unknown>;
  when?: TemplateWhen;
}

export interface TemplateAutomation {
  code: string;
  name: string;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  conditionAst?: Record<string, unknown>;
  actions: Array<Record<string, unknown>>;
  enabled?: boolean;
  when?: TemplateWhen;
}

export interface TemplateDashboard {
  code: string;
  name: string;
  isScreen?: boolean;
  roleCodes?: string[];
  layout: Record<string, unknown>;
  when?: TemplateWhen;
}

export interface TemplateRole {
  code: string;
  name: string;
  description?: string;
  isConfigAdmin?: boolean;
  when?: TemplateWhen;
}

export interface TemplatePermissionGrant {
  roleCode: string;
  objectCode: string;
  actions: Array<'read' | 'write' | 'export' | 'print' | 'delete'>;
  when?: TemplateWhen;
}

export interface TemplateDataScope {
  roleCode: string;
  objectCode: string;
  scopeType: 'self' | 'dept' | 'dept_sub' | 'orgs' | 'all' | 'custom';
  orgUnitCodes?: string[];
  conditionAst?: Record<string, unknown>;
  when?: TemplateWhen;
}

export interface TemplateFieldPermission {
  roleCode: string;
  objectCode: string;
  fieldCode: string;
  access: 'hidden' | 'masked' | 'read' | 'write';
  when?: TemplateWhen;
}

export interface TemplateOrgType {
  code: string;
  name: string;
  allowedParents?: string[];
  icon?: string;
  when?: TemplateWhen;
}

export interface TemplateOrgUnit {
  code: string;
  name: string;
  typeCode: string;
  parentCode?: string;
  sort?: number;
  when?: TemplateWhen;
}

export interface TemplateFieldAddition {
  objectCode: string;
  fields: TemplateField[];
  when?: TemplateWhen;
}

export interface TemplateGuideTask {
  code: string;
  title: string;
  description?: string;
  category?: string;
  targetPath?: string;
  when?: TemplateWhen;
}

export interface TemplateInclude {
  code: string;
  params?: TemplateParams;
  when?: TemplateWhen;
}

export type TemplateParams = Record<string, string | number | boolean | string[]>;

export interface TemplatePack {
  code: string;
  name: string;
  version: string;
  category: 'office' | 'factory' | 'preset' | 'dashboard' | 'base' | 'crm' | 'hr';
  description?: string;
  params?: TemplateParam[];
  requires?: string[];
  includes?: Array<string | TemplateInclude>;
  orgTypes?: TemplateOrgType[];
  orgUnits?: TemplateOrgUnit[];
  roles?: TemplateRole[];
  objects?: TemplateObject[];
  fieldAdditions?: TemplateFieldAddition[];
  flows?: TemplateFlow[];
  automations?: TemplateAutomation[];
  dashboards?: TemplateDashboard[];
  permissions?: TemplatePermissionGrant[];
  dataScopes?: TemplateDataScope[];
  fieldPermissions?: TemplateFieldPermission[];
  guideTasks?: TemplateGuideTask[];
}

export interface CompiledTemplate {
  /** 按安装顺序展开的模板编码（含依赖与行业预设包含项）。 */
  codes: string[];
  /** 每个模板实际采用的参数。 */
  paramsByCode: Record<string, TemplateParams>;
  /** 展开后的原子操作，可直接提交到变更集管线。 */
  ops: AtomicOp[];
  /** 模板带出的引导任务，由 WP-22 消费；不写入配置表。 */
  guideTasks: Array<TemplateGuideTask & { templateCode: string }>;
}

export interface TemplateConflict {
  path: string;
  code: string;
  kind: 'object' | 'field' | 'flow' | 'automation' | 'dashboard';
  message: string;
  customerValue?: unknown;
  templateValue?: unknown;
}

export interface TemplateMergeResult {
  ops: AtomicOp[];
  conflicts: TemplateConflict[];
  summary: {
    added: number;
    updated: number;
    skipped: number;
    conflicts: number;
  };
  guideTasks: Array<TemplateGuideTask & { templateCode: string }>;
}
