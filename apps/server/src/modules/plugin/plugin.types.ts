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
}
