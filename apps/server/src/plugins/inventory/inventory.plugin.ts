import type {
  AtlasPlugin,
  PluginActionDef,
  PluginObjectSeed,
} from '../../modules/plugin/plugin.types';

const field = (code: string, name: string, type: string, extra: Record<string, unknown> = {}) => ({
  code,
  name,
  type,
  ...extra,
});

const select = (...options: string[]) => ({
  options: options.map((value) => ({ value, label: value })),
});

function objectSeeds(): PluginObjectSeed[] {
  return [
    {
      code: 'inv_warehouse',
      name: '仓库档案',
      groupName: '库存插件',
      icon: 'warehouse',
      schema: {
        titleTemplate: '{title}',
        primaryField: 'title',
        fields: [
          field('title', '仓库名称', 'text', { required: true }),
          field('warehouse_code', '仓库编码', 'text', { required: true, unique: true }),
          field('status', '状态', 'select', {
            defaultValue: 'active',
            config: select('active', 'inactive'),
          }),
          field('note', '备注', 'textarea'),
        ],
      },
    },
    {
      code: 'inv_inbound',
      name: '入库单',
      groupName: '库存插件',
      icon: 'arrow-down-to-line',
      schema: {
        titleTemplate: '入库 {title}',
        primaryField: 'title',
        fields: [
          field('title', '入库单号', 'text', { required: true }),
          field('warehouse_id', '仓库', 'relation', {
            required: true,
            config: { targetObject: 'inv_warehouse', displayField: 'title' },
          }),
          field('material_id', '物料', 'relation', {
            required: true,
            config: { targetObject: 'mfg_material', displayField: 'title' },
          }),
          field('qty', '入库数量', 'number', {
            required: true,
            config: { precision: 4, min: 0 },
          }),
          field('batch_no', '批次号', 'text'),
          field('source_no', '来源单号', 'text'),
          field('status', '状态', 'select', {
            defaultValue: 'posted',
            config: select('draft', 'posted'),
          }),
          field('note', '备注', 'textarea'),
        ],
      },
    },
    {
      code: 'inv_outbound',
      name: '出库单',
      groupName: '库存插件',
      icon: 'arrow-up-from-line',
      schema: {
        titleTemplate: '出库 {title}',
        primaryField: 'title',
        fields: [
          field('title', '出库单号', 'text', { required: true }),
          field('warehouse_id', '仓库', 'relation', {
            required: true,
            config: { targetObject: 'inv_warehouse', displayField: 'title' },
          }),
          field('material_id', '物料', 'relation', {
            required: true,
            config: { targetObject: 'mfg_material', displayField: 'title' },
          }),
          field('qty', '出库数量', 'number', {
            required: true,
            config: { precision: 4, min: 0 },
          }),
          field('batch_no', '批次号', 'text'),
          field('source_no', '来源单号', 'text'),
          field('status', '状态', 'select', {
            defaultValue: 'posted',
            config: select('draft', 'posted'),
          }),
          field('note', '备注', 'textarea'),
        ],
      },
    },
    {
      code: 'inv_stocktake',
      name: '盘点单',
      groupName: '库存插件',
      icon: 'clipboard-check',
      schema: {
        titleTemplate: '盘点 {title}',
        primaryField: 'title',
        fields: [
          field('title', '盘点单号', 'text', { required: true }),
          field('warehouse_id', '仓库', 'relation', {
            required: true,
            config: { targetObject: 'inv_warehouse', displayField: 'title' },
          }),
          field('material_id', '物料', 'relation', {
            required: true,
            config: { targetObject: 'mfg_material', displayField: 'title' },
          }),
          field('counted_qty', '实盘数量', 'number', {
            required: true,
            config: { precision: 4, min: 0 },
          }),
          field('reason', '差异原因', 'textarea'),
          field('status', '状态', 'select', {
            defaultValue: 'posted',
            config: select('draft', 'posted'),
          }),
        ],
      },
    },
  ];
}

function actionSeeds(): PluginActionDef[] {
  return [
    { code: 'inventory.in', name: '库存入库', description: '按仓库/物料增加余额并写只追加流水' },
    { code: 'inventory.out', name: '库存出库', description: '按仓库/物料扣减余额，默认拦截负库存' },
    {
      code: 'inventory.stocktake',
      name: '库存盘点',
      description: '按实盘数量调整余额并记差异流水',
    },
  ];
}

export const inventoryPlugin: AtlasPlugin = {
  code: 'plugin_inventory',
  name: '库存台账',
  version: '1.0.0',
  description: '仓库档案、入库单、出库单、盘点单与库存余额/流水，支持自动化入库出库。',
  objects: objectSeeds,
  actions: actionSeeds,
};
