export interface NavItemConfig {
  path: string;
  name: string;
  label: string;
  icon: string;
  permission: string;
}

export type ModuleSection = 'daily' | 'admin';

export interface ModuleConfig {
  key: string;
  label: string;
  icon: string;
  /** daily=日常办公（全员可见）；admin=系统管理与配置（仅管理员/实施可见）。 */
  section: ModuleSection;
  children: readonly NavItemConfig[];
}

export type PageModule = { default: import('react').ComponentType };

/**
 * 模块、菜单、路由、图标、权限码的单一数据源。
 * 新增页面只改这里，并同步 IMPLEMENTED_PAGES。
 */
export const MODULES: readonly ModuleConfig[] = [
  // ===== 日常办公（员工与管理者高频入口） =====
  {
    key: 'workspace',
    label: '工作台',
    icon: 'LayoutDashboard',
    section: 'daily',
    children: [
      {
        path: '/dashboard',
        name: 'dashboard',
        label: '工作台',
        icon: 'LayoutDashboard',
        permission: 'workspace:dashboard:read',
      },
      {
        path: '/workspace/apply',
        name: 'workspace-apply',
        label: '发起申请',
        icon: 'FilePlus2',
        permission: 'workspace:dashboard:read',
      },
      {
        path: '/workspace/applications',
        name: 'workspace-applications',
        label: '我的申请',
        icon: 'FileClock',
        permission: 'workspace:dashboard:read',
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
    key: 'collab',
    label: '协同办公',
    icon: 'Megaphone',
    section: 'daily',
    children: [
      {
        path: '/collab/announcements',
        name: 'collab-announcements',
        label: '公告',
        icon: 'Megaphone',
        permission: 'collab:read',
      },
      {
        path: '/collab/reports',
        name: 'collab-reports',
        label: '汇报',
        icon: 'ClipboardList',
        permission: 'collab:read',
      },
      {
        path: '/collab/schedules',
        name: 'collab-schedules',
        label: '日程',
        icon: 'CalendarDays',
        permission: 'collab:read',
      },
      {
        path: '/collab/projects',
        name: 'collab-projects',
        label: '轻量项目',
        icon: 'FolderKanban',
        permission: 'collab:read',
      },
      {
        path: '/collab/docs',
        name: 'collab-docs',
        label: '文档库',
        icon: 'FileText',
        permission: 'collab:read',
      },
    ],
  },
  {
    key: 'crm',
    label: '轻量 CRM',
    icon: 'Contact',
    section: 'daily',
    children: [
      {
        path: '/crm',
        name: 'crm',
        label: '客户与销售',
        icon: 'Contact',
        permission: 'obj:crm_lead:read',
      },
      {
        path: '/crm/performance',
        name: 'crm-performance',
        label: '业绩看板',
        icon: 'BarChart3',
        permission: 'report:dashboard:read',
      },
    ],
  },
  {
    key: 'hr',
    label: 'HR 考勤绩效',
    icon: 'UserCheck',
    section: 'daily',
    children: [
      {
        path: '/hr/attendance',
        name: 'hr-attendance',
        label: '考勤与假期',
        icon: 'Clock',
        permission: 'obj:hr_attendance_group:read',
      },
      {
        path: '/hr/performance',
        name: 'hr-performance',
        label: '绩效考核',
        icon: 'Award',
        permission: 'obj:hr_perf_plan:read',
      },
    ],
  },
  {
    key: 'inventory',
    label: '库存管理',
    icon: 'Warehouse',
    section: 'daily',
    children: [
      {
        path: '/inventory',
        name: 'inventory',
        label: '库存台账',
        icon: 'Warehouse',
        permission: 'obj:inv_warehouse:read',
      },
    ],
  },

  // ===== 系统管理与配置（仅管理员 / 实施可见） =====
  {
    key: 'agent',
    label: '智能体',
    icon: 'Sparkles',
    section: 'admin',
    children: [
      {
        path: '/agent',
        name: 'agent',
        label: '智能体中心',
        icon: 'Bot',
        permission: 'ai:agent:read',
      },
      {
        path: '/studio/chat',
        name: 'studio-chat',
        label: '配置对话',
        icon: 'Sparkles',
        permission: 'ai:agent:read',
      },
      {
        path: '/agent/guest-support',
        name: 'agent-guest-support',
        label: '访客客服',
        icon: 'Headphones',
        permission: 'ai:agent:read',
      },
      {
        path: '/agent/runs',
        name: 'agent-runs',
        label: '运行观测台',
        icon: 'Activity',
        permission: 'ai:agent:read',
      },
      {
        path: '/agent/kb-eval',
        name: 'agent-kb-eval',
        label: '知识库评测',
        icon: 'FlaskConical',
        permission: 'kb:manage',
      },
    ],
  },
  {
    key: 'org',
    label: '组织与权限',
    icon: 'Building2',
    section: 'admin',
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
    label: '单据与表单',
    icon: 'Blocks',
    section: 'admin',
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
    label: '审批流程',
    icon: 'Workflow',
    section: 'admin',
    children: [
      {
        path: '/flow/definitions',
        name: 'flow-definitions',
        label: '流程定义',
        icon: 'GitBranch',
        permission: 'flow:definition:read',
      },
    ],
  },
  {
    key: 'automation',
    label: '功能包与自动化',
    icon: 'Zap',
    section: 'admin',
    children: [
      {
        path: '/templates',
        name: 'templates',
        label: '模板中心',
        icon: 'Package',
        permission: 'template:read',
      },
      {
        path: '/automation',
        name: 'automation',
        label: '自动化规则',
        icon: 'Zap',
        permission: 'automation:rule:read',
      },
    ],
  },
  {
    key: 'system',
    label: '系统与运维',
    icon: 'Settings',
    section: 'admin',
    children: [
      {
        path: '/system',
        name: 'system',
        label: '系统设置',
        icon: 'Settings',
        permission: 'system:settings:read',
      },
      {
        path: '/system/changesets',
        name: 'system-changesets',
        label: '配置版本',
        icon: 'History',
        permission: 'system:changeset:read',
      },
      {
        path: '/system/channels',
        name: 'system-channels',
        label: '通道与绑定',
        icon: 'QrCode',
        permission: 'system:channel:read',
      },
      {
        path: '/system/ops',
        name: 'system-ops',
        label: '运行监控',
        icon: 'Activity',
        permission: 'system:settings:read',
      },
      {
        path: '/system/mcp',
        name: 'system-mcp',
        label: 'MCP 网关',
        icon: 'Plug',
        permission: 'mcp:key:read',
      },
    ],
  },
];

/** 已实现页面映射；未登记的菜单自动降级为 PlaceholderPage。 */
export const IMPLEMENTED_PAGES: Record<string, () => Promise<PageModule>> = {
  dashboard: () => import('@/features/dashboard/pages/DashboardPage'),
  'workspace-apply': () => import('@/features/workspace/pages/ApplyPage'),
  'workspace-applications': () => import('@/features/workspace/pages/MyApplicationsPage'),
  'flow-tasks': () => import('@/features/workspace/pages/TaskListPage'),
  org: () => import('@/features/org/pages/OrgPage'),
  people: () => import('@/features/org/pages/PeoplePage'),
  iam: () => import('@/features/org/pages/IamPage'),
  'meta-objects': () => import('@/features/config/pages/MetaObjectsPage'),
  'meta-forms': () => import('@/features/config/pages/FormDesignerPage'),
  'flow-definitions': () => import('@/features/config/pages/FlowDesignerPage'),
  automation: () => import('@/features/config/pages/AutomationPage'),
  templates: () => import('@/features/config/pages/TemplateCenterPage'),
  agent: () => import('@/features/system/pages/AgentCenterPage'),
  'studio-chat': () => import('@/features/agent/pages/StudioChatPage'),
  'agent-runs': () => import('@/features/agent/pages/AgentOpsPage'),
  'agent-guest-support': () => import('@/features/agent/pages/GuestSupportPage'),
  'agent-kb-eval': () => import('@/features/agent/pages/KbEvalPage'),
  inventory: () => import('@/features/inventory/pages/InventoryPage'),
  crm: () => import('@/features/crm/pages/CrmPage'),
  'crm-performance': () => import('@/features/crm/pages/CrmPerformancePage'),
  'hr-attendance': () => import('@/features/hr/pages/HrPage'),
  'hr-performance': () => import('@/features/hr/pages/HrPerformancePage'),
  system: () => import('@/features/system/pages/SettingsPage'),
  'system-ops': () => import('@/features/system/pages/SystemOpsPage'),
  'system-changesets': () => import('@/features/system/pages/ChangesetPage'),
  'system-channels': () => import('@/features/system/pages/ChannelsPage'),
  'system-mcp': () => import('@/features/system/pages/McpGatewayPage'),
  'collab-announcements': () => import('@/features/collab/pages/AnnouncementsPage'),
  'collab-reports': () => import('@/features/collab/pages/ReportsPage'),
  'collab-schedules': () => import('@/features/collab/pages/SchedulePage'),
  'collab-projects': () => import('@/features/collab/pages/ProjectsPage'),
  'collab-docs': () => import('@/features/collab/pages/DocsPage'),
};

export function getAllNavItems(): readonly NavItemConfig[] {
  return MODULES.flatMap((module) => module.children);
}

export function findNavItemByPath(pathname: string): NavItemConfig | undefined {
  return getAllNavItems().find((item) => item.path === pathname);
}
