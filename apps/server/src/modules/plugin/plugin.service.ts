import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AtomicOp } from '@atlas/changeset';
import { assertPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { tenantPlugins } from '../../common/db/schema/inventory';
import type { AuthContext } from '../auth/auth.types';
import { ConfigService } from '../config/config.service';
import { CrmService } from '../crm/crm.service';
import { HrService } from '../hr/hr.service';
import { InventoryService } from './inventory.service';
import { PluginRegistry } from './plugin.registry';
import { PluginRepository } from './plugin.repository';

@Injectable()
export class PluginService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PluginRegistry) private readonly registry: PluginRegistry,
    @Inject(PluginRepository) private readonly repository: PluginRepository,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(CrmService) private readonly crm: CrmService,
    @Inject(HrService) private readonly hr: HrService,
  ) {}

  async list(auth: AuthContext) {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    const enabled = await this.repository.listEnabled(auth.tenant.id);
    const byCode = new Map(enabled.map((row) => [row.code, row]));
    return this.registry.list().map((plugin) => {
      const row = byCode.get(plugin.code);
      return {
        code: plugin.code,
        name: plugin.name,
        version: plugin.version,
        description: plugin.description,
        enabled: Boolean(row),
        installedVersion: row?.version ?? null,
        settings: row?.settingsJson ?? {},
        actions: plugin.actions(),
        objects: plugin.objects().map((item) => ({
          code: item.code,
          name: item.name,
          permissions: item.permissions ?? ['read', 'write'],
        })),
      };
    });
  }

  async install(auth: AuthContext, code: string) {
    assertPermission(auth.currentUser, 'cfg:changeset:propose');
    const plugin = this.registry.get(code);
    if (!plugin) throw new AppException(ERROR_CODES.NOT_FOUND, '插件不存在', 404);
    if (await this.repository.findEnabled(auth.tenant.id, code)) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '插件已安装，无需重复安装', 409);
    }
    type ObjectCreateOp = Extract<AtomicOp, { op: 'object.create' }>;
    const ops: AtomicOp[] = plugin.objects().map((object) => ({
      op: 'object.create',
      code: object.code,
      name: object.name,
      groupName: object.groupName,
      icon: object.icon,
      schema: object.schema as ObjectCreateOp['schema'],
      isPlugin: true,
      pluginCode: plugin.code,
    }));
    for (const roleCode of plugin.requiresTemplateRoles ?? []) {
      if (!(await this.repository.hasRole(auth.tenant.id, roleCode))) {
        throw new AppException(
          ERROR_CODES.VALIDATION_FAILED,
          plugin.requiresTemplateHint ??
            `请先安装包含角色 ${plugin.requiresTemplateRoles?.join(' / ')} 的业务模板，再安装 ${plugin.code} 插件`,
          409,
        );
      }
    }
    const roles =
      plugin.roles?.() ??
      [
        {
          code: 'warehouse_keeper',
          name: '仓库管理员',
          description:
            '库存插件默认仓库角色，可维护仓库、SKU、入库单、出库单、盘点单、调拨单与形态转换单。',
        },
      ];
    const objectPermissions = plugin
      .objects()
      .flatMap((object) =>
        (object.permissions ?? ['read', 'write']).map((action) => `obj:${object.code}:${action}`),
      );
    for (const role of roles) {
      if (!(await this.repository.hasRole(auth.tenant.id, role.code))) {
        ops.push({
          op: 'role.create',
          code: role.code,
          name: role.name,
          description: role.description,
        });
      }
      const grant = [...new Set([...objectPermissions, ...(role.permissions ?? [])])];
      if (grant.length > 0) {
        ops.push({
          op: 'role.perm.set',
          roleCode: role.code,
          grant,
        });
      }
    }
    ops.push({
      op: 'plugin.enable',
      code: plugin.code,
      name: plugin.name,
      version: plugin.version,
      settings: plugin.defaultSettings?.() ?? { allowNegativeStock: false },
    });
    const changeset = await this.config.create(
      auth,
      {
        title: `安装插件：${plugin.name}`,
        reason: `启用 ${plugin.code}@${plugin.version}，对象与权限通过变更集发布`,
        ops,
      },
      'ui',
      { pluginCode: plugin.code, pluginVersion: plugin.version },
    );
    return {
      plugin: { code: plugin.code, name: plugin.name, version: plugin.version },
      changesetId: changeset.changeset.id,
      status: changeset.changeset.status,
      requiresApply: true,
    };
  }

  async disable(auth: AuthContext, code: string) {
    assertPermission(auth.currentUser, 'cfg:changeset:propose');
    const plugin = this.registry.get(code);
    if (!plugin) throw new AppException(ERROR_CODES.NOT_FOUND, '插件不存在', 404);
    if (!(await this.repository.findEnabled(auth.tenant.id, code))) {
      throw new AppException(ERROR_CODES.INV_PLUGIN_NOT_ENABLED, '插件尚未安装或启用', 409);
    }
    const changeset = await this.config.create(
      auth,
      {
        title: `停用插件：${plugin.name}`,
        reason: `停用 ${plugin.code}，归档插件对象并移除启用记录；历史库存与流水保留`,
        ops: [{ op: 'plugin.disable', code }],
      },
      'ui',
      { pluginCode: code, pluginVersion: plugin.version },
    );
    return {
      plugin: { code: plugin.code, name: plugin.name, version: plugin.version },
      changesetId: changeset.changeset.id,
      status: changeset.changeset.status,
      requiresApply: true,
    };
  }

  async updateSettings(auth: AuthContext, code: string, settings: Record<string, unknown>) {
    assertPermission(auth.currentUser, 'cfg:changeset:propose');
    if (!this.registry.get(code)) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '插件不存在', 404);
    }
    const existing = await this.repository.findEnabled(auth.tenant.id, code);
    if (!existing) {
      throw new AppException(ERROR_CODES.INV_PLUGIN_NOT_ENABLED, '插件尚未安装或启用', 409);
    }
    const previous =
      existing.settingsJson && typeof existing.settingsJson === 'object'
        ? (existing.settingsJson as Record<string, unknown>)
        : {};
    const changeset = await this.config.create(
      auth,
      {
        title: `插件设置：${code}`,
        reason: '插件设置更新必须走配置变更集，发布后生效',
        ops: [{ op: 'plugin.settings.update', code, settings: { ...previous, ...settings } }],
      },
      'ui',
      { pluginCode: code },
    );
    return {
      changesetId: changeset.changeset.id,
      status: changeset.changeset.status,
      requiresApply: true,
    };
  }

  async settings(auth: AuthContext, code: string) {
    if (!this.registry.get(code)) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '插件不存在', 404);
    }
    if (code === 'plugin_inventory') return this.inventory.getSettings(auth);
    const rows = await this.db
      .select({ settingsJson: tenantPlugins.settingsJson })
      .from(tenantPlugins)
      .where(and(eq(tenantPlugins.tenantId, auth.tenant.id), eq(tenantPlugins.code, code)))
      .limit(1);
    if (!rows[0]) {
      throw new AppException(ERROR_CODES.INV_PLUGIN_NOT_ENABLED, '插件尚未安装或启用', 409);
    }
    const defaults = this.registry.get(code)?.defaultSettings?.() ?? {};
    const stored =
      rows[0].settingsJson && typeof rows[0].settingsJson === 'object'
        ? (rows[0].settingsJson as Record<string, unknown>)
        : {};
    return { ...defaults, ...stored };
  }

  /** 自动化 plugin.invoke 的唯一执行入口；所有动作复用库存服务的行锁与流水。 */
  async executeAction(
    auth: AuthContext,
    pluginCode: string,
    actionCode: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.registry.get(pluginCode)) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `插件不存在：${pluginCode}`, 400);
    }
    if (!(await this.repository.findEnabled(auth.tenant.id, pluginCode))) {
      throw new AppException(ERROR_CODES.INV_PLUGIN_NOT_ENABLED, '插件尚未安装或启用', 409);
    }
    if (pluginCode === 'plugin_crm') {
      return this.crm.executeAction(auth, actionCode, input);
    }
    if (pluginCode === 'plugin_hr') {
      return this.hr.executeAction(auth, actionCode, input);
    }
    if (pluginCode !== 'plugin_inventory') {
      throw new AppException(
        ERROR_CODES.AUTO_ACTION_FAILED,
        `插件无动作执行器：${pluginCode}`,
        400,
      );
    }
    const materialId = this.requiredString(input, 'materialId');
    const common = {
      materialId,
      skuId: this.optionalString(input, 'skuId'),
      quality: this.optionalString(input, 'quality'),
      sourceObjectCode: this.optionalString(input, 'sourceObjectCode'),
      sourceRecordId: this.optionalString(input, 'sourceRecordId'),
      note: this.optionalString(input, 'note'),
      idempotencyKey: this.optionalString(input, 'idempotencyKey'),
    };
    if (actionCode === 'inventory.in') {
      return {
        ...(await this.inventory.inbound(auth, {
          ...common,
          warehouseId: this.requiredString(input, 'warehouseId'),
          qty: this.required(input, 'qty'),
        })),
      };
    }
    if (actionCode === 'inventory.out') {
      return {
        ...(await this.inventory.outbound(auth, {
          ...common,
          warehouseId: this.requiredString(input, 'warehouseId'),
          qty: this.required(input, 'qty'),
        })),
      };
    }
    if (actionCode === 'inventory.stocktake') {
      return {
        ...(await this.inventory.stocktake(auth, {
          ...common,
          warehouseId: this.requiredString(input, 'warehouseId'),
          countedQty: this.required(input, 'countedQty'),
        })),
      };
    }
    if (actionCode === 'inventory.transfer') {
      return {
        ...(await this.inventory.transfer(auth, {
          ...common,
          fromWarehouseId: this.requiredString(input, 'fromWarehouseId'),
          toWarehouseId: this.requiredString(input, 'toWarehouseId'),
          qty: this.required(input, 'qty'),
        })),
      };
    }
    if (actionCode === 'inventory.convert') {
      return {
        ...(await this.inventory.convert(auth, {
          ...common,
          warehouseId: this.requiredString(input, 'warehouseId'),
          fromQuality: this.optionalString(input, 'fromQuality'),
          toQuality: this.optionalString(input, 'toQuality'),
          qty: this.required(input, 'qty'),
        })),
      };
    }
    throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `插件动作不存在：${actionCode}`, 400);
  }

  private required(input: Record<string, unknown>, key: string): string | number {
    const value = input[key];
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `插件动作缺少参数：${key}`, 400);
    }
    return value;
  }

  private requiredString(input: Record<string, unknown>, key: string): string {
    const value = this.required(input, key);
    return String(value);
  }

  private optionalString(input: Record<string, unknown>, key: string): string | undefined {
    const value = input[key];
    return typeof value === 'string' && value.trim() ? value : undefined;
  }
}
