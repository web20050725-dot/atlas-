import type {
  AtlasPlugin,
  PluginActionDef,
} from '../../modules/plugin/plugin.types';

function actionSeeds(): PluginActionDef[] {
  return [
    {
      code: 'crm.check_duplicate',
      name: '客户查重',
      description: '按手机号、名称或税号在客户与线索中查找重复记录，返回最小匹配信息',
    },
    {
      code: 'crm.claim',
      name: '领取公海客户',
      description: '将公海池客户领取为私有客户，受个人持有上限校验并写流转日志',
    },
    {
      code: 'crm.lead.convert',
      name: '线索转化',
      description: '将线索幂等转化为客户、联系人与初始商机，并回写线索状态',
    },
    {
      code: 'crm.followup.touch',
      name: '更新客户跟进时间',
      description: '跟进记录创建后刷新客户最近跟进时间，避免被自动回收',
    },
    {
      code: 'crm.contract.reconcile',
      name: '合同回款对账',
      description: '按已确认回款聚合回写合同已回款额、待回款余额与回款状态',
    },
    {
      code: 'crm.contract.on_approved',
      name: '合同审批通过初始化',
      description: '合同审批通过后置为生效并按回款记录初始化回款余额',
    },
    {
      code: 'crm.performance.rank',
      name: '业绩排行聚合',
      description: '按当前用户数据范围聚合合同/回款业绩，返回部门与人员排行',
    },
  ];
}

export const crmPlugin: AtlasPlugin = {
  code: 'plugin_crm',
  name: '轻量 CRM',
  version: '1.0.0',
  description:
    '客户公海池自动回收与持有上限、客户查重、线索转化、合同回款对账、销售漏斗与业绩排行插件动作；需先安装 crm_sales 业务模板。',
  objects: () => [],
  actions: actionSeeds,
  roles: () => [
    {
      code: 'sales_rep',
      name: '销售专员',
      description: 'CRM 插件默认销售角色，维护本人名下线索、客户、商机、合同、回款与开票。',
      permissions: ['report:dashboard:read'],
    },
    {
      code: 'sales_manager',
      name: '销售经理',
      description: 'CRM 插件默认销售经理角色，查看本部门及下级 CRM 数据、审批合同与查看看板。',
      permissions: ['report:dashboard:read'],
    },
  ],
  defaultSettings: () => ({
    recycleDays: 30,
    maxHold: 50,
    autoRecycleEnabled: true,
    followupReminderEnabled: true,
  }),
  requiresTemplateRoles: ['sales_rep', 'sales_manager'],
  requiresTemplateHint: '请先安装 CRM 业务模板 crm_sales，再安装 plugin_crm 插件',
};