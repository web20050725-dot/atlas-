import type { AtlasPlugin, PluginActionDef } from '../../modules/plugin/plugin.types';

function actionSeeds(): PluginActionDef[] {
  return [
    {
      code: 'hr.leave.on_approved',
      name: '请假审批通过扣减余额',
      description: '请假审批通过后扣减假期余额、写入只追加流水账本并回写当月考勤统计',
    },
    {
      code: 'hr.overtime.on_approved',
      name: '加班审批通过回写统计',
      description: '加班审批通过后回写当月加班时长汇总',
    },
    {
      code: 'hr.makeup.on_approved',
      name: '补卡审批通过回写考勤',
      description: '补卡审批通过后生成补卡打卡记录并重算当月考勤统计',
    },
    {
      code: 'hr.attendance.monthly.recalculate',
      name: '月度考勤统计重算',
      description: '按员工与月份重算排班、打卡、假期与加班汇总并回写月度统计记录',
    },
    {
      code: 'hr.performance.distribution',
      name: '部门绩效分布统计',
      description: '按当前用户数据范围聚合已归档考核单的部门绩效等级分布',
    },
  ];
}

export const hrPlugin: AtlasPlugin = {
  code: 'plugin_hr',
  name: 'HR 考勤与假期',
  version: '1.0.0',
  description:
    '考勤组/班次定位与 WiFi 打卡校验、排班周期、假期余额只追加账本、审批流联动与月度考勤统计，以及绩效考核流程与部门分布插件动作；需先安装 hr_attendance / hr_performance 业务模板。',
  objects: () => [],
  actions: actionSeeds,
  roles: () => [
    {
      code: 'hr_admin',
      name: '人事管理员',
      description: 'HR 插件默认人事角色，维护考勤组、排班、假期余额与绩效考核计划。',
      permissions: ['report:dashboard:read', 'org:user:read', 'org:tree:read'],
    },
    {
      code: 'hr_supervisor',
      name: '部门主管（考评人）',
      description: '查看本部门及下级考勤与假期数据，审批请假/加班/补卡并完成绩效终评。',
      permissions: ['report:dashboard:read', 'org:user:read', 'org:tree:read'],
    },
    {
      code: 'hr_employee',
      name: 'HR 普通员工',
      description: '查看本人排班、考勤、假期余额与考核单，提交请假/加班/补卡与绩效自评。',
      permissions: ['report:dashboard:read'],
    },
  ],
  defaultSettings: () => ({
    defaultGeofenceRadiusM: 200,
    defaultLateToleranceMinutes: 5,
    defaultEarlyToleranceMinutes: 5,
    allowOutsideAsFieldDefault: true,
    performanceDistributionEnabled: true,
  }),
  requiresTemplateRoles: ['hr_admin', 'hr_supervisor', 'hr_employee'],
  requiresTemplateHint:
    '请先安装 HR 考勤绩效业务模板（hr_attendance / hr_performance），再安装 plugin_hr 插件',
};