/** 代码插件注册的业务对象种子；安装时以 object.create + plugin 标记写入。 */
export interface PluginObjectSeed {
  code: string;
  name: string;
  groupName?: string;
  icon?: string;
  schema: Record<string, unknown>;
  /** 该对象默认授予仓库角色的动作，默认 read/write。 */
  permissions?: string[];
}

export interface PluginActionDef {
  code: string;
  name: string;
  description?: string;
}

/** 插件安装时自动补齐的角色种子。 */
export interface PluginRoleSeed {
  code: string;
  name: string;
  description?: string;
  /** 除插件对象默认动作外，额外授予的平台权限码（如 report:dashboard:read）。 */
  permissions?: string[];
}

/**
 * Atlas 代码插件接口（docs/13 §5）。
 *
 * 插件只注册对象与动作，不直接写配置；安装由 PluginService 生成变更集，
 * 发布仍由配置管理员走统一 apply 边界。
 */
export interface AtlasPlugin {
  readonly code: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  objects(): PluginObjectSeed[];
  actions(): PluginActionDef[];
  /** 可选：安装时需要创建/授能的角色；未声明时由 PluginService 走默认仓库角色。 */
  roles?(): PluginRoleSeed[];
  /** 可选：安装时写入插件默认设置。 */
  defaultSettings?(): Record<string, unknown>;
  /** 可选：依赖的业务模板编码；安装前需已存在关键角色（避免顺序错误）。 */
  requiresTemplateRoles?: string[];
  /** 可选：依赖模板缺失时的安装提示；未声明时使用通用提示。 */
  requiresTemplateHint?: string;
}