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

const skuField = () =>
  field('sku_id', 'SKU 规格', 'relation', {
    config: { targetObject: 'inv_sku', displayField: 'title' },
  });

const qualityField = (code = 'quality', name = '质量状态') =>
  field(code, name, 'select', {
    defaultValue: 'good',
    config: {
      options: [
        { value: 'good', label: '良品' },
        { value: 'defect', label: '不良品' },
      ],
    },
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
      code: 'inv_sku',
      name: '物料 SKU 档案',
      groupName: '库存插件',
      icon: 'barcode',
      schema: {
        titleTemplate: '{sku_code} · {title}',
        primaryField: 'title',
        fields: [
          field('title', 'SKU 名称', 'text', { required: true }),
          field('sku_code', 'SKU 编码', 'text', { required: true, unique: true }),
          field('material_id', '所属物料', 'relation', {
            required: true,
            config: { targetObject: 'mfg_material', displayField: 'title' },
          }),
          field('spec', '规格型号', 'text'),
          field('barcode', '条码', 'text'),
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
          skuField(),
          qualityField(),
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
          skuField(),
          qualityField(),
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
          skuField(),
          qualityField(),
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
    {
      code: 'inv_transfer',
      name: '调拨单',
      groupName: '库存插件',
      icon: 'arrow-left-right',
      schema: {
        titleTemplate: '调拨 {title}',
        primaryField: 'title',
        fields: [
          field('title', '调拨单号', 'text', { required: true }),
          field('from_warehouse_id', '调出仓库', 'relation', {
            required: true,
            config: { targetObject: 'inv_warehouse', displayField: 'title' },
          }),
          field('to_warehouse_id', '调入仓库', 'relation', {
            required: true,
            config: { targetObject: 'inv_warehouse', displayField: 'title' },
          }),
          field('material_id', '物料', 'relation', {
            required: true,
            config: { targetObject: 'mfg_material', displayField: 'title' },
          }),
          skuField(),
          qualityField(),
          field('qty', '调拨数量', 'number', {
            required: true,
            config: { precision: 4, min: 0 },
          }),
          field('reason', '调拨原因', 'textarea'),
          field('status', '状态', 'select', {
            defaultValue: 'posted',
            config: select('draft', 'posted'),
          }),
          field('note', '备注', 'textarea'),
        ],
      },
    },
    {
      code: 'inv_convert',
      name: '形态转换单',
      groupName: '库存插件',
      icon: 'repeat',
      schema: {
        titleTemplate: '转换 {title}',
        primaryField: 'title',
        fields: [
          field('title', '转换单号', 'text', { required: true }),
          field('warehouse_id', '仓库', 'relation', {
            required: true,
            config: { targetObject: 'inv_warehouse', displayField: 'title' },
          }),
          field('material_id', '物料', 'relation', {
            required: true,
            config: { targetObject: 'mfg_material', displayField: 'title' },
          }),
          skuField(),
          qualityField('from_quality', '来源质量状态'),
          field('to_quality', '目标质量状态', 'select', {
            defaultValue: 'defect',
            config: {
              options: [
                { value: 'good', label: '良品' },
                { value: 'defect', label: '不良品' },
              ],
            },
          }),
          field('qty', '转换数量', 'number', {
            required: true,
            config: { precision: 4, min: 0 },
          }),
          field('reason', '转换原因', 'textarea'),
          field('status', '状态', 'select', {
            defaultValue: 'posted',
            config: select('draft', 'posted'),
          }),
          field('note', '备注', 'textarea'),
        ],
      },
    },
  ];
}

function actionSeeds(): PluginActionDef[] {
  return [
    {
      code: 'inventory.in',
      name: '库存入库',
      description: '按仓库/物料/SKU 增加余额并写只追加流水，支持 sourceRecord 幂等去重',
    },
    {
      code: 'inventory.out',
      name: '库存出库',
      description: '按仓库/物料/SKU 扣减余额，默认拦截负库存',
    },
    {
      code: 'inventory.stocktake',
      name: '库存盘点',
      description: '按实盘数量调整余额并记差异流水',
    },
    {
      code: 'inventory.transfer',
      name: '库存调拨',
      description: '单事务双仓库行锁调拨，追加 transfer_out/transfer_in 两条流水',
    },
    {
      code: 'inventory.convert',
      name: '形态转换',
      description: '良品/不良品形态转换，追加 convert_out/convert_in 两条流水且总量守恒',
    },
  ];
}

export const inventoryPlugin: AtlasPlugin = {
  code: 'plugin_inventory',
  name: '库存台账',
  version: '1.1.0',
  description:
    '仓库档案、SKU 档案、入库单、出库单、盘点单、调拨单、形态转换单与库存余额/流水，支持安全库存预警与自动化出入库。',
  objects: objectSeeds,
  actions: actionSeeds,
  roles: () => [
    {
      code: 'warehouse_keeper',
      name: '仓库管理员',
      description:
        '库存插件默认仓库角色，可维护仓库、SKU、入库单、出库单、盘点单、调拨单与形态转换单。',
    },
  ],
  defaultSettings: () => ({ allowNegativeStock: false }),
};