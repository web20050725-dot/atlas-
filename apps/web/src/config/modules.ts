export interface NavItemConfig {
  path: string;
  name: string;
  label: string;
  icon: string;
  permission: string;
}

export interface ModuleConfig {
  key: string;
  label: string;
  icon: string;
  children: readonly NavItemConfig[];
}

export type PageModule = { default: import('react').ComponentType };

/**
 * 模块、菜单、路由、图标、权限码的单一数据源。
 * 新增页面只改这里，并同步 IMPLEMENTED_PAGES。
 */
export const MODULES: readonly ModuleConfig[] = [
  {
    key: 'workspace',
    label: '工作台',
    icon: 'LayoutDashboard',
    children: [
      {
        path: '/dashboard',
        name: 'dashboard',
        label: '工作台',
        icon: 'LayoutDashboard',
        permission: 'workspace:dashboard:read',
      },
    ],
  },
  {
    key: 'org',
    label: '组织与权限',
    icon: 'Building2',
    children: [
      {
        path: '/org',
        name: 'org',
        label: '组织架构',
        icon: 'Network',
        permission: 'org:unit:read',
      },
      {
        path: '/people',
        name: 'people',
        label: '人员与任职',
        icon: 'Users',
        permission: 'org:user:read',
      },
      {
        path: '/iam',
        name: 'iam',
        label: '角色与权限',
        icon: 'ShieldCheck',
        permission: 'iam:role:read',
      },
    ],
  },
  {
    key: 'meta',
    label: '元数据',
    icon: 'Blocks',
    children: [
      {
        path: '/meta/objects',
        name: 'meta-objects',
        label: '业务对象',
        icon: 'Database',
        permission: 'meta:object:read',
      },
      {
        path: '/meta/forms',
        name: 'meta-forms',
        label: '表单与视图',
        icon: 'FileText',
        permission: 'meta:form:read',
      },
    ],
  },
  {
    key: 'flow',
    label: '流程与自动化',
    icon: 'Workflow',
    children: [
      {
        path: '/flow/definitions',
        name: 'flow-definitions',
        label: '流程定义',
        icon: 'GitBranch',
        permission: 'flow:definition:read',
      },
      {
        path: '/flow/tasks',
        name: 'flow-tasks',
        label: '我的待办',
        icon: 'ClipboardList',
        permission: 'flow:task:read',
      },
    ],
  },
  {
    key: 'agent',
    label: '智能体',
    icon: 'Sparkles',
    children: [
      {
        path: '/agent',
        name: 'agent',
        label: '智能体中心',
        icon: 'Bot',
        permission: 'ai:agent:read',
      },
    ],
  },
  {
    key: 'system',
    label: '系统设置',
    icon: 'Settings',
    children: [
      {
        path: '/system',
        name: 'system',
        label: '系统设置',
        icon: 'Settings',
        permission: 'system:settings:read',
      },
    ],
  },
];

/** 已实现页面映射；未登记的菜单自动降级为 PlaceholderPage。 */
export const IMPLEMENTED_PAGES: Record<string, () => Promise<PageModule>> = {
  dashboard: () => import('@/features/dashboard/pages/DashboardPage'),
};

export function getAllNavItems(): readonly NavItemConfig[] {
  return MODULES.flatMap((module) => module.children);
}

export function findNavItemByPath(pathname: string): NavItemConfig | undefined {
  return getAllNavItems().find((item) => item.path === pathname);
}
