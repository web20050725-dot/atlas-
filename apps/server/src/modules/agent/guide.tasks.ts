export interface GuideTaskDefinition {
  code: string;
  module: string;
  title: string;
  kind: 'setup' | 'optimize';
  priority: number;
  estMinutes: number;
  dependsOn?: string[];
  payload?: Record<string, unknown>;
  evidence?: unknown;
  status?: 'pending' | 'in_progress' | 'done' | 'skipped';
}

export const GUIDE_MODULES: Array<{ code: string; name: string }> = [
  { code: 'org', name: '组织架构' },
  { code: 'iam', name: '角色与权限' },
  { code: 'expense', name: '报销费用' },
  { code: 'purchase', name: '采购申请' },
  { code: 'production', name: '生产报工' },
  { code: 'flow', name: '审批流程' },
  { code: 'report', name: '经营看板' },
  { code: 'kb', name: '制度知识库' },
];

export const BASELINE_GUIDE_TASKS: GuideTaskDefinition[] = [
  {
    code: 'setup_org',
    module: 'org',
    title: '搭好公司与部门/车间',
    kind: 'setup',
    priority: 95,
    estMinutes: 3,
    payload: { targetPath: '/studio/org' },
  },
  {
    code: 'setup_roles',
    module: 'iam',
    title: '确认角色与权限边界',
    kind: 'setup',
    priority: 90,
    estMinutes: 3,
    dependsOn: ['setup_org'],
    payload: { targetPath: '/studio/roles' },
  },
  {
    code: 'setup_expense',
    module: 'expense',
    title: '启用报销并提交第一笔',
    kind: 'setup',
    priority: 75,
    estMinutes: 2,
    dependsOn: ['setup_org'],
    payload: { targetPath: '/studio/objects/office_expense' },
  },
  {
    code: 'setup_purchase',
    module: 'purchase',
    title: '启用采购申请与金额分级',
    kind: 'setup',
    priority: 72,
    estMinutes: 3,
    dependsOn: ['setup_roles'],
    payload: { targetPath: '/studio/objects/office_purchase_req' },
  },
  {
    code: 'setup_production',
    module: 'production',
    title: '启用生产报工与工单',
    kind: 'setup',
    priority: 68,
    estMinutes: 3,
    dependsOn: ['setup_org', 'setup_roles'],
    payload: { targetPath: '/studio/objects/mfg_production_report' },
  },
  {
    code: 'setup_flow',
    module: 'flow',
    title: '检查审批流与条件分支',
    kind: 'setup',
    priority: 62,
    estMinutes: 2,
    dependsOn: ['setup_roles'],
    payload: { targetPath: '/studio/flows' },
  },
  {
    code: 'setup_report',
    module: 'report',
    title: '打开经营看板并调整指标',
    kind: 'setup',
    priority: 55,
    estMinutes: 2,
    dependsOn: ['setup_flow'],
    payload: { targetPath: '/studio/dashboards' },
  },
  {
    code: 'setup_kb',
    module: 'kb',
    title: '上传制度文件，启用知识库问答',
    kind: 'setup',
    priority: 45,
    estMinutes: 3,
    payload: { targetPath: '/studio/kb' },
  },
];
