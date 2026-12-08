import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { and, desc, eq } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { tenantPlugins, invBalances, invLedger } from '../../common/db/schema/inventory';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_QTY_PLACES = 4;

export interface InventoryQuery {
  warehouseId?: string;
  materialId?: string;
  limit?: number;
}

export interface InventoryMoveInput {
  warehouseId: string;
  materialId: string;
  qty: string | number;
  sourceObjectCode?: string;
  sourceRecordId?: string;
  note?: string;
}

export interface InventoryStocktakeInput {
  warehouseId: string;
  materialId: string;
  countedQty: string | number;
  sourceObjectCode?: string;
  sourceRecordId?: string;
  note?: string;
}

export interface InventoryMoveResult {
  direction: 'in' | 'out' | 'adjust';
  warehouseId: string;
  materialId: string;
  qty: string;
  balanceAfter: string;
  ledgerId: string;
}

function parseQty(value: unknown, label: string, allowZero = false): Decimal {
  let qty: Decimal;
  try {
    qty = new Decimal(String(value));
  } catch {
    throw new AppException(ERROR_CODES.INV_INVALID_QTY, `${label}必须是数字`, 400);
  }
  if (!qty.isFinite() || (allowZero ? qty.isNegative() : qty.lte(0))) {
    throw new AppException(
      ERROR_CODES.INV_INVALID_QTY,
      `${label}必须${allowZero ? '非负' : '大于 0'}`,
      400,
    );
  }
  if (qty.decimalPlaces() > MAX_QTY_PLACES) {
    throw new AppException(
      ERROR_CODES.INV_INVALID_QTY,
      `${label}最多保留 ${MAX_QTY_PLACES} 位小数`,
      400,
    );
  }
  return qty;
}

function assertUuid(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, `${label}必须是合法 UUID`, 400);
  }
}

@Injectable()
export class InventoryService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async balances(auth: AuthContext, query: InventoryQuery) {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_warehouse:read');
    const filters = [eq(invBalances.tenantId, auth.tenant.id)];
    if (query.warehouseId) {
      assertUuid(query.warehouseId, 'warehouseId');
      filters.push(eq(invBalances.warehouseId, query.warehouseId));
    }
    if (query.materialId) {
      assertUuid(query.materialId, 'materialId');
      filters.push(eq(invBalances.materialId, query.materialId));
    }
    return this.db
      .select()
      .from(invBalances)
      .where(and(...filters))
      .orderBy(desc(invBalances.updatedAt))
      .limit(Math.min(query.limit ?? 100, 500));
  }

  async ledger(auth: AuthContext, query: InventoryQuery) {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_warehouse:read');
    const filters = [eq(invLedger.tenantId, auth.tenant.id)];
    if (query.warehouseId) {
      assertUuid(query.warehouseId, 'warehouseId');
      filters.push(eq(invLedger.warehouseId, query.warehouseId));
    }
    if (query.materialId) {
      assertUuid(query.materialId, 'materialId');
      filters.push(eq(invLedger.materialId, query.materialId));
    }
    return this.db
      .select()
      .from(invLedger)
      .where(and(...filters))
      .orderBy(desc(invLedger.createdAt))
      .limit(Math.min(query.limit ?? 100, 500));
  }

  async inbound(auth: AuthContext, input: InventoryMoveInput): Promise<InventoryMoveResult> {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_inbound:write');
    return this.move(auth, input, 'in');
  }

  async outbound(auth: AuthContext, input: InventoryMoveInput): Promise<InventoryMoveResult> {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_outbound:write');
    return this.move(auth, input, 'out');
  }

  async stocktake(auth: AuthContext, input: InventoryStocktakeInput): Promise<InventoryMoveResult> {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_stocktake:write');
    assertUuid(input.warehouseId, 'warehouseId');
    assertUuid(input.materialId, 'materialId');
    if (input.sourceRecordId) assertUuid(input.sourceRecordId, 'sourceRecordId');
    const settings = await this.settings(auth.tenant.id);
    const allowNegative = settings.allowNegativeStock === true;
    const counted = parseQty(input.countedQty, '实盘数量', true);
    const result = await this.db.transaction(async (tx) => {
      await tx
        .insert(invBalances)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: input.warehouseId,
          materialId: input.materialId,
          qty: '0',
          lockedQty: '0',
        })
        .onConflictDoNothing();
      const rows = await tx
        .select()
        .from(invBalances)
        .where(
          and(
            eq(invBalances.tenantId, auth.tenant.id),
            eq(invBalances.warehouseId, input.warehouseId),
            eq(invBalances.materialId, input.materialId),
          ),
        )
        .for('update')
        .limit(1);
      const balance = rows[0];
      if (!balance) {
        throw new AppException(ERROR_CODES.INTERNAL_ERROR, '库存余额初始化失败', 500);
      }
      const previous = new Decimal(balance.qty);
      const diff = counted.minus(previous);
      if (!allowNegative && counted.isNegative()) {
        throw new AppException(
          ERROR_CODES.INV_NEGATIVE_STOCK,
          '该租户未允许负库存，实盘数量不能为负',
          409,
        );
      }
      await tx
        .update(invBalances)
        .set({ qty: counted.toFixed(MAX_QTY_PLACES), updatedAt: new Date() })
        .where(eq(invBalances.id, balance.id));
      const ledgerRows = await tx
        .insert(invLedger)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: input.warehouseId,
          materialId: input.materialId,
          direction: 'adjust',
          qty: diff.toFixed(MAX_QTY_PLACES),
          balanceAfter: counted.toFixed(MAX_QTY_PLACES),
          sourceObjectCode: input.sourceObjectCode ?? 'inv_stocktake',
          sourceRecordId: input.sourceRecordId ?? null,
          operatorUserId: auth.currentUser.id,
          note: input.note ?? null,
        })
        .returning({ id: invLedger.id });
      return {
        direction: 'adjust' as const,
        warehouseId: input.warehouseId,
        materialId: input.materialId,
        qty: diff.toFixed(MAX_QTY_PLACES),
        balanceAfter: counted.toFixed(MAX_QTY_PLACES),
        ledgerId: ledgerRows[0]?.id ?? '',
      };
    });
    await this.auditMove(auth, result, 'inventory.stocktake');
    return result;
  }

  async getSettings(auth: AuthContext) {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    return this.settings(auth.tenant.id);
  }

  private async move(
    auth: AuthContext,
    input: InventoryMoveInput,
    direction: 'in' | 'out',
  ): Promise<InventoryMoveResult> {
    assertUuid(input.warehouseId, 'warehouseId');
    assertUuid(input.materialId, 'materialId');
    if (input.sourceRecordId) assertUuid(input.sourceRecordId, 'sourceRecordId');
    const qty = parseQty(input.qty, '数量');
    const settings = await this.settings(auth.tenant.id);
    const allowNegative = settings.allowNegativeStock === true;
    const signedQty = direction === 'in' ? qty : qty.negated();

    const result = await this.db.transaction(async (tx) => {
      await tx
        .insert(invBalances)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: input.warehouseId,
          materialId: input.materialId,
          qty: '0',
          lockedQty: '0',
        })
        .onConflictDoNothing();
      const rows = await tx
        .select()
        .from(invBalances)
        .where(
          and(
            eq(invBalances.tenantId, auth.tenant.id),
            eq(invBalances.warehouseId, input.warehouseId),
            eq(invBalances.materialId, input.materialId),
          ),
        )
        .for('update')
        .limit(1);
      const balance = rows[0];
      if (!balance) {
        throw new AppException(ERROR_CODES.INTERNAL_ERROR, '库存余额初始化失败', 500);
      }
      const next = new Decimal(balance.qty).plus(signedQty);
      if (!allowNegative && next.isNegative()) {
        throw new AppException(
          ERROR_CODES.INV_NEGATIVE_STOCK,
          `库存不足：当前 ${balance.qty}，本次出库 ${qty.toString()}`,
          409,
        );
      }
      const nextQty = next.toFixed(MAX_QTY_PLACES);
      await tx
        .update(invBalances)
        .set({ qty: nextQty, updatedAt: new Date() })
        .where(eq(invBalances.id, balance.id));
      const ledgerRows = await tx
        .insert(invLedger)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: input.warehouseId,
          materialId: input.materialId,
          direction,
          qty: signedQty.toFixed(MAX_QTY_PLACES),
          balanceAfter: nextQty,
          sourceObjectCode: input.sourceObjectCode ?? null,
          sourceRecordId: input.sourceRecordId ?? null,
          operatorUserId: auth.currentUser.id,
          note: input.note ?? null,
        })
        .returning({ id: invLedger.id });
      return {
        direction,
        warehouseId: input.warehouseId,
        materialId: input.materialId,
        qty: signedQty.toFixed(MAX_QTY_PLACES),
        balanceAfter: nextQty,
        ledgerId: ledgerRows[0]?.id ?? '',
      };
    });
    await this.auditMove(auth, result, `inventory.${direction}`);
    return result;
  }

  private async settings(tenantId: string): Promise<Record<string, unknown>> {
    const rows = await this.db
      .select({ settingsJson: tenantPlugins.settingsJson })
      .from(tenantPlugins)
      .where(and(eq(tenantPlugins.tenantId, tenantId), eq(tenantPlugins.code, 'plugin_inventory')))
      .limit(1);
    return rows[0]?.settingsJson ?? {};
  }

  private async assertEnabled(auth: AuthContext): Promise<void> {
    const rows = await this.db
      .select({ id: tenantPlugins.id })
      .from(tenantPlugins)
      .where(
        and(eq(tenantPlugins.tenantId, auth.tenant.id), eq(tenantPlugins.code, 'plugin_inventory')),
      )
      .limit(1);
    if (rows.length === 0) {
      throw new AppException(ERROR_CODES.INV_PLUGIN_NOT_ENABLED, '库存插件尚未安装或启用', 409);
    }
  }

  private async auditMove(
    auth: AuthContext,
    result: InventoryMoveResult,
    action: string,
  ): Promise<void> {
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action,
      targetType: 'inventory_balance',
      targetId: `${result.warehouseId}:${result.materialId}`,
      detail: {
        direction: result.direction,
        qty: result.qty,
        balanceAfter: result.balanceAfter,
        ledgerId: result.ledgerId,
      },
      result: 'ok',
      ip: auth.session.ip,
    });
  }
}
