import { Inject, Injectable, Logger } from '@nestjs/common';
import Decimal from 'decimal.js';
import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { tenantPlugins, invBalances, invLedger, invStockLimits } from '../../common/db/schema/inventory';
import { domainEvents } from '../../common/db/schema/automation';
import { roles, roleAssignments } from '../../common/db/schema/iam';
import { employments } from '../../common/db/schema/org';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { NotificationService } from '../notify/notification.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_QTY_PLACES = 4;
const DEFAULT_QUALITY = 'good';

type InvoiceQuality = 'good' | 'defect';
type DbTx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface InventoryQuery {
  warehouseId?: string;
  materialId?: string;
  skuId?: string;
  quality?: string;
  limit?: number;
}

export interface InventoryMoveInput {
  warehouseId: string;
  materialId: string;
  skuId?: string;
  quality?: string;
  qty: string | number;
  sourceObjectCode?: string;
  sourceRecordId?: string;
  note?: string;
  idempotencyKey?: string;
}

export interface InventoryStocktakeInput {
  warehouseId: string;
  materialId: string;
  skuId?: string;
  quality?: string;
  countedQty: string | number;
  sourceObjectCode?: string;
  sourceRecordId?: string;
  note?: string;
  idempotencyKey?: string;
}

export interface InventoryTransferInput {
  fromWarehouseId: string;
  toWarehouseId: string;
  materialId: string;
  skuId?: string;
  quality?: string;
  qty: string | number;
  sourceObjectCode?: string;
  sourceRecordId?: string;
  note?: string;
  idempotencyKey?: string;
}

export interface InventoryConvertInput {
  warehouseId: string;
  materialId: string;
  skuId?: string;
  fromQuality?: string;
  toQuality?: string;
  qty: string | number;
  sourceObjectCode?: string;
  sourceRecordId?: string;
  note?: string;
  idempotencyKey?: string;
}

export interface InventoryStockLimitInput {
  warehouseId?: string | null;
  materialId: string;
  skuId?: string | null;
  quality?: string;
  minQty?: string | number | null;
  maxQty?: string | number | null;
  enabled?: boolean;
}

export interface InventoryMoveResult {
  direction: 'in' | 'out' | 'adjust' | 'transfer_out' | 'transfer_in' | 'convert_out' | 'convert_in';
  warehouseId: string;
  materialId: string;
  skuId: string | null;
  quality: string;
  qty: string;
  balanceAfter: string;
  ledgerId: string;
  duplicate?: boolean;
}

export interface InventoryTransferResult {
  direction: 'transfer';
  fromWarehouseId: string;
  toWarehouseId: string;
  materialId: string;
  skuId: string | null;
  quality: string;
  qty: string;
  fromBalanceAfter: string;
  toBalanceAfter: string;
  fromLedgerId: string;
  toLedgerId: string;
  duplicate?: boolean;
}

export interface InventoryConvertResult {
  direction: 'convert';
  warehouseId: string;
  materialId: string;
  skuId: string | null;
  fromQuality: string;
  toQuality: string;
  qty: string;
  fromBalanceAfter: string;
  toBalanceAfter: string;
  fromLedgerId: string;
  toLedgerId: string;
  duplicate?: boolean;
}

interface BalanceScope {
  warehouseId: string;
  materialId: string;
  skuId: string | null;
  quality: string;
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

function normalizeQuality(value: string | undefined | null, label = '质量状态'): InvoiceQuality {
  const quality = value ?? DEFAULT_QUALITY;
  if (quality !== 'good' && quality !== 'defect') {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, `${label}仅支持 good 或 defect`, 400);
  }
  return quality;
}

function scopeKey(scope: BalanceScope): string {
  return `${scope.warehouseId}:${scope.materialId}:${scope.skuId ?? ''}:${scope.quality}`;
}

function formatQty(value: Decimal): string {
  return value.toFixed(MAX_QTY_PLACES);
}

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationService) private readonly notification: NotificationService,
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
    if (query.skuId) {
      assertUuid(query.skuId, 'skuId');
      filters.push(eq(invBalances.skuId, query.skuId));
    }
    if (query.quality) filters.push(eq(invBalances.quality, normalizeQuality(query.quality)));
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
    if (query.skuId) {
      assertUuid(query.skuId, 'skuId');
      filters.push(eq(invLedger.skuId, query.skuId));
    }
    if (query.quality) filters.push(eq(invLedger.quality, normalizeQuality(query.quality)));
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
    if (input.skuId) assertUuid(input.skuId, 'skuId');
    if (input.sourceRecordId) assertUuid(input.sourceRecordId, 'sourceRecordId');
    const quality = normalizeQuality(input.quality);
    const scope: BalanceScope = {
      warehouseId: input.warehouseId,
      materialId: input.materialId,
      skuId: input.skuId ?? null,
      quality,
    };
    const settings = await this.settings(auth.tenant.id);
    const allowNegative = settings.allowNegativeStock === true;
    const counted = parseQty(input.countedQty, '实盘数量', true);
    const idempotencyKey = this.idempotencyKeyFor(
      'inventory.stocktake',
      input,
      `${scopeKey(scope)}:${formatQty(counted)}`,
    );
    const result = await this.db.transaction(async (tx) => {
      const balance = await this.lockBalances(tx, auth.tenant.id, [scope]).then(
        (map) => map.get(scopeKey(scope))!,
      );
      if (idempotencyKey) {
        const duplicate = await this.findDuplicate(tx, auth.tenant.id, idempotencyKey);
        if (duplicate) {
          return this.moveResultFromLedger(duplicate);
        }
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
      const nextQty = formatQty(counted);
      await tx
        .update(invBalances)
        .set({ qty: nextQty, updatedAt: new Date() })
        .where(eq(invBalances.id, balance.id));
      const ledgerRows = await tx
        .insert(invLedger)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: scope.warehouseId,
          materialId: scope.materialId,
          skuId: scope.skuId,
          quality: scope.quality,
          direction: 'adjust',
          qty: formatQty(diff),
          balanceAfter: nextQty,
          sourceObjectCode: input.sourceObjectCode ?? 'inv_stocktake',
          sourceRecordId: input.sourceRecordId ?? null,
          operatorUserId: auth.currentUser.id,
          note: input.note ?? null,
          idempotencyKey,
        })
        .returning({ id: invLedger.id });
      return {
        direction: 'adjust' as const,
        warehouseId: scope.warehouseId,
        materialId: scope.materialId,
        skuId: scope.skuId,
        quality: scope.quality,
        qty: formatQty(diff),
        balanceAfter: nextQty,
        ledgerId: ledgerRows[0]?.id ?? '',
      };
    });
    await this.auditMove(auth, 'inventory.stocktake', `${scope.warehouseId}:${scope.materialId}`, result);
    await this.evaluateStockAlerts(auth, [scope]);
    return result;
  }

  async transfer(auth: AuthContext, input: InventoryTransferInput): Promise<InventoryTransferResult> {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_transfer:write');
    assertUuid(input.fromWarehouseId, 'fromWarehouseId');
    assertUuid(input.toWarehouseId, 'toWarehouseId');
    assertUuid(input.materialId, 'materialId');
    if (input.skuId) assertUuid(input.skuId, 'skuId');
    if (input.sourceRecordId) assertUuid(input.sourceRecordId, 'sourceRecordId');
    if (input.fromWarehouseId === input.toWarehouseId) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '调出仓库与调入仓库不能相同', 400);
    }
    const quality = normalizeQuality(input.quality);
    const qty = parseQty(input.qty, '调拨数量');
    const skuId = input.skuId ?? null;
    const fromScope: BalanceScope = {
      warehouseId: input.fromWarehouseId,
      materialId: input.materialId,
      skuId,
      quality,
    };
    const toScope: BalanceScope = {
      warehouseId: input.toWarehouseId,
      materialId: input.materialId,
      skuId,
      quality,
    };
    const settings = await this.settings(auth.tenant.id);
    const allowNegative = settings.allowNegativeStock === true;
    const baseKey = this.idempotencyKeyFor(
      'inventory.transfer',
      input,
      `${input.fromWarehouseId}:${input.toWarehouseId}:${input.materialId}:${skuId ?? ''}:${quality}:${formatQty(qty)}`,
    );
    const outKey = baseKey ? `${baseKey}:out` : null;
    const inKey = baseKey ? `${baseKey}:in` : null;

    const result = await this.db.transaction(async (tx) => {
      const balances = await this.lockBalances(tx, auth.tenant.id, [fromScope, toScope]);
      const fromBalance = balances.get(scopeKey(fromScope));
      const toBalance = balances.get(scopeKey(toScope));
      if (!fromBalance || !toBalance) {
        throw new AppException(ERROR_CODES.INTERNAL_ERROR, '库存余额初始化失败', 500);
      }
      if (outKey && inKey) {
        const [outDup, inDup] = await Promise.all([
          this.findDuplicate(tx, auth.tenant.id, outKey),
          this.findDuplicate(tx, auth.tenant.id, inKey),
        ]);
        if (outDup) {
          return {
            direction: 'transfer' as const,
            fromWarehouseId: input.fromWarehouseId,
            toWarehouseId: input.toWarehouseId,
            materialId: input.materialId,
            skuId,
            quality,
            qty: formatQty(qty),
            fromBalanceAfter: outDup.balanceAfter,
            toBalanceAfter: inDup?.balanceAfter ?? outDup.balanceAfter,
            fromLedgerId: outDup.id,
            toLedgerId: inDup?.id ?? '',
            duplicate: true,
          };
        }
      }
      const fromPrev = new Decimal(fromBalance.qty);
      const fromNext = fromPrev.minus(qty);
      if (!allowNegative && fromNext.isNegative()) {
        throw new AppException(
          ERROR_CODES.INV_NEGATIVE_STOCK,
          `库存不足：当前 ${fromBalance.qty}，本次调拨 ${qty.toString()}`,
          409,
        );
      }
      const toNext = new Decimal(toBalance.qty).plus(qty);
      const now = new Date();
      await tx
        .update(invBalances)
        .set({ qty: formatQty(fromNext), updatedAt: now })
        .where(eq(invBalances.id, fromBalance.id));
      await tx
        .update(invBalances)
        .set({ qty: formatQty(toNext), updatedAt: now })
        .where(eq(invBalances.id, toBalance.id));
      const outRows = await tx
        .insert(invLedger)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: fromScope.warehouseId,
          materialId: fromScope.materialId,
          skuId,
          quality,
          direction: 'transfer_out',
          qty: formatQty(qty.negated()),
          balanceAfter: formatQty(fromNext),
          sourceObjectCode: input.sourceObjectCode ?? 'inv_transfer',
          sourceRecordId: input.sourceRecordId ?? null,
          operatorUserId: auth.currentUser.id,
          note: input.note ?? null,
          idempotencyKey: outKey,
        })
        .returning({ id: invLedger.id });
      const inRows = await tx
        .insert(invLedger)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: toScope.warehouseId,
          materialId: toScope.materialId,
          skuId,
          quality,
          direction: 'transfer_in',
          qty: formatQty(qty),
          balanceAfter: formatQty(toNext),
          sourceObjectCode: input.sourceObjectCode ?? 'inv_transfer',
          sourceRecordId: input.sourceRecordId ?? null,
          operatorUserId: auth.currentUser.id,
          note: input.note ?? null,
          idempotencyKey: inKey,
        })
        .returning({ id: invLedger.id });
      return {
        direction: 'transfer' as const,
        fromWarehouseId: input.fromWarehouseId,
        toWarehouseId: input.toWarehouseId,
        materialId: input.materialId,
        skuId,
        quality,
        qty: formatQty(qty),
        fromBalanceAfter: formatQty(fromNext),
        toBalanceAfter: formatQty(toNext),
        fromLedgerId: outRows[0]?.id ?? '',
        toLedgerId: inRows[0]?.id ?? '',
      };
    });
    await this.auditMove(
      auth,
      'inventory.transfer',
      `${input.fromWarehouseId}:${input.toWarehouseId}:${input.materialId}`,
      result,
    );
    await this.evaluateStockAlerts(auth, [fromScope, toScope]);
    return result;
  }

  async convert(auth: AuthContext, input: InventoryConvertInput): Promise<InventoryConvertResult> {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_convert:write');
    assertUuid(input.warehouseId, 'warehouseId');
    assertUuid(input.materialId, 'materialId');
    if (input.skuId) assertUuid(input.skuId, 'skuId');
    if (input.sourceRecordId) assertUuid(input.sourceRecordId, 'sourceRecordId');
    const fromQuality = normalizeQuality(input.fromQuality, '来源质量状态');
    const toQuality = normalizeQuality(input.toQuality ?? 'defect', '目标质量状态');
    if (fromQuality === toQuality) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '来源与目标质量状态不能相同', 400);
    }
    const qty = parseQty(input.qty, '转换数量');
    const skuId = input.skuId ?? null;
    const fromScope: BalanceScope = {
      warehouseId: input.warehouseId,
      materialId: input.materialId,
      skuId,
      quality: fromQuality,
    };
    const toScope: BalanceScope = {
      warehouseId: input.warehouseId,
      materialId: input.materialId,
      skuId,
      quality: toQuality,
    };
    const settings = await this.settings(auth.tenant.id);
    const allowNegative = settings.allowNegativeStock === true;
    const baseKey = this.idempotencyKeyFor(
      'inventory.convert',
      input,
      `${input.warehouseId}:${input.materialId}:${skuId ?? ''}:${fromQuality}:${toQuality}:${formatQty(qty)}`,
    );
    const outKey = baseKey ? `${baseKey}:out` : null;
    const inKey = baseKey ? `${baseKey}:in` : null;

    const result = await this.db.transaction(async (tx) => {
      const balances = await this.lockBalances(tx, auth.tenant.id, [fromScope, toScope]);
      const fromBalance = balances.get(scopeKey(fromScope));
      const toBalance = balances.get(scopeKey(toScope));
      if (!fromBalance || !toBalance) {
        throw new AppException(ERROR_CODES.INTERNAL_ERROR, '库存余额初始化失败', 500);
      }
      if (outKey && inKey) {
        const [outDup, inDup] = await Promise.all([
          this.findDuplicate(tx, auth.tenant.id, outKey),
          this.findDuplicate(tx, auth.tenant.id, inKey),
        ]);
        if (outDup) {
          return {
            direction: 'convert' as const,
            warehouseId: input.warehouseId,
            materialId: input.materialId,
            skuId,
            fromQuality,
            toQuality,
            qty: formatQty(qty),
            fromBalanceAfter: outDup.balanceAfter,
            toBalanceAfter: inDup?.balanceAfter ?? outDup.balanceAfter,
            fromLedgerId: outDup.id,
            toLedgerId: inDup?.id ?? '',
            duplicate: true,
          };
        }
      }
      const fromPrev = new Decimal(fromBalance.qty);
      const fromNext = fromPrev.minus(qty);
      if (!allowNegative && fromNext.isNegative()) {
        throw new AppException(
          ERROR_CODES.INV_NEGATIVE_STOCK,
          `库存不足：当前 ${fromBalance.qty}，本次转换 ${qty.toString()}`,
          409,
        );
      }
      const toNext = new Decimal(toBalance.qty).plus(qty);
      const now = new Date();
      await tx
        .update(invBalances)
        .set({ qty: formatQty(fromNext), updatedAt: now })
        .where(eq(invBalances.id, fromBalance.id));
      await tx
        .update(invBalances)
        .set({ qty: formatQty(toNext), updatedAt: now })
        .where(eq(invBalances.id, toBalance.id));
      const outRows = await tx
        .insert(invLedger)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: input.warehouseId,
          materialId: input.materialId,
          skuId,
          quality: fromQuality,
          direction: 'convert_out',
          qty: formatQty(qty.negated()),
          balanceAfter: formatQty(fromNext),
          sourceObjectCode: input.sourceObjectCode ?? 'inv_convert',
          sourceRecordId: input.sourceRecordId ?? null,
          operatorUserId: auth.currentUser.id,
          note: input.note ?? null,
          idempotencyKey: outKey,
        })
        .returning({ id: invLedger.id });
      const inRows = await tx
        .insert(invLedger)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: input.warehouseId,
          materialId: input.materialId,
          skuId,
          quality: toQuality,
          direction: 'convert_in',
          qty: formatQty(qty),
          balanceAfter: formatQty(toNext),
          sourceObjectCode: input.sourceObjectCode ?? 'inv_convert',
          sourceRecordId: input.sourceRecordId ?? null,
          operatorUserId: auth.currentUser.id,
          note: input.note ?? null,
          idempotencyKey: inKey,
        })
        .returning({ id: invLedger.id });
      return {
        direction: 'convert' as const,
        warehouseId: input.warehouseId,
        materialId: input.materialId,
        skuId,
        fromQuality,
        toQuality,
        qty: formatQty(qty),
        fromBalanceAfter: formatQty(fromNext),
        toBalanceAfter: formatQty(toNext),
        fromLedgerId: outRows[0]?.id ?? '',
        toLedgerId: inRows[0]?.id ?? '',
      };
    });
    await this.auditMove(
      auth,
      'inventory.convert',
      `${input.warehouseId}:${input.materialId}:${fromQuality}->${toQuality}`,
      result,
    );
    await this.evaluateStockAlerts(auth, [fromScope, toScope]);
    return result;
  }

  async listStockLimits(auth: AuthContext) {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_warehouse:read');
    const limits = await this.db
      .select()
      .from(invStockLimits)
      .where(eq(invStockLimits.tenantId, auth.tenant.id))
      .orderBy(desc(invStockLimits.updatedAt));
    const balances = await this.db
      .select()
      .from(invBalances)
      .where(eq(invBalances.tenantId, auth.tenant.id));
    return limits.map((limit) => {
      const current = this.sumMatchingBalances(balances, limit);
      return {
        ...limit,
        currentQty: formatQty(current),
        status: this.computeAlertStatus(limit, current),
      };
    });
  }

  async upsertStockLimit(auth: AuthContext, input: InventoryStockLimitInput) {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_warehouse:write');
    assertUuid(input.materialId, 'materialId');
    const warehouseId = input.warehouseId ?? null;
    const skuId = input.skuId ?? null;
    if (warehouseId) assertUuid(warehouseId, 'warehouseId');
    if (skuId) assertUuid(skuId, 'skuId');
    const quality = normalizeQuality(input.quality);
    const minQty =
      input.minQty === null || input.minQty === undefined
        ? null
        : parseQty(input.minQty, '安全库存下限', true);
    const maxQty =
      input.maxQty === null || input.maxQty === undefined
        ? null
        : parseQty(input.maxQty, '安全库存上限', true);
    if (minQty && maxQty && minQty.gt(maxQty)) {
      throw new AppException(ERROR_CODES.INV_INVALID_QTY, '安全库存下限不能大于上限', 400);
    }
    const enabled = input.enabled ?? true;
    const result = await this.db.transaction(async (tx) => {
      const conditions = [
        eq(invStockLimits.tenantId, auth.tenant.id),
        eq(invStockLimits.materialId, input.materialId),
        eq(invStockLimits.quality, quality),
        warehouseId
          ? eq(invStockLimits.warehouseId, warehouseId)
          : isNull(invStockLimits.warehouseId),
        skuId ? eq(invStockLimits.skuId, skuId) : isNull(invStockLimits.skuId),
      ];
      const existingRows = await tx
        .select()
        .from(invStockLimits)
        .where(and(...conditions))
        .for('update')
        .limit(1);
      const existing = existingRows[0];
      const now = new Date();
      if (existing) {
        const [updated] = await tx
          .update(invStockLimits)
          .set({
            minQty: minQty ? formatQty(minQty) : null,
            maxQty: maxQty ? formatQty(maxQty) : null,
            enabled,
            lastAlertType: null,
            updatedAt: now,
          })
          .where(eq(invStockLimits.id, existing.id))
          .returning();
        return updated!;
      }
      const [created] = await tx
        .insert(invStockLimits)
        .values({
          tenantId: auth.tenant.id,
          warehouseId,
          materialId: input.materialId,
          skuId,
          quality,
          minQty: minQty ? formatQty(minQty) : null,
          maxQty: maxQty ? formatQty(maxQty) : null,
          enabled,
          createdBy: auth.currentUser.id,
          updatedAt: now,
        })
        .returning();
      return created!;
    });
    if (result.enabled) {
      await this.evaluateLimitById(auth, result.id);
    }
    return result;
  }

  async deleteStockLimit(auth: AuthContext, id: string) {
    await this.assertEnabled(auth);
    assertPermission(auth.currentUser, 'obj:inv_warehouse:write');
    assertUuid(id, 'id');
    const deleted = await this.db
      .delete(invStockLimits)
      .where(and(eq(invStockLimits.tenantId, auth.tenant.id), eq(invStockLimits.id, id)))
      .returning({ id: invStockLimits.id });
    if (!deleted[0]) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '安全库存配置不存在', 404);
    }
    return { id: deleted[0].id };
  }

  async stockAlerts(auth: AuthContext) {
    const limits = await this.listStockLimits(auth);
    return limits
      .filter((limit) => limit.enabled && limit.status !== 'normal')
      .map((limit) => ({
        limitId: limit.id,
        warehouseId: limit.warehouseId,
        materialId: limit.materialId,
        skuId: limit.skuId,
        quality: limit.quality,
        minQty: limit.minQty,
        maxQty: limit.maxQty,
        currentQty: limit.currentQty,
        alertType: limit.status,
        notified: limit.lastAlertType === limit.status,
        lastAlertAt: limit.lastAlertAt,
        updatedAt: limit.updatedAt,
      }));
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
    if (input.skuId) assertUuid(input.skuId, 'skuId');
    if (input.sourceRecordId) assertUuid(input.sourceRecordId, 'sourceRecordId');
    const quality = normalizeQuality(input.quality);
    const qty = parseQty(input.qty, '数量');
    const settings = await this.settings(auth.tenant.id);
    const allowNegative = settings.allowNegativeStock === true;
    const signedQty = direction === 'in' ? qty : qty.negated();
    const scope: BalanceScope = {
      warehouseId: input.warehouseId,
      materialId: input.materialId,
      skuId: input.skuId ?? null,
      quality,
    };
    const idempotencyKey = this.idempotencyKeyFor(
      `inventory.${direction}`,
      input,
      `${scopeKey(scope)}:${formatQty(qty)}`,
    );

    const result = await this.db.transaction(async (tx) => {
      const balance = await this.lockBalances(tx, auth.tenant.id, [scope]).then(
        (map) => map.get(scopeKey(scope))!,
      );
      if (idempotencyKey) {
        const duplicate = await this.findDuplicate(tx, auth.tenant.id, idempotencyKey);
        if (duplicate) return this.moveResultFromLedger(duplicate);
      }
      const next = new Decimal(balance.qty).plus(signedQty);
      if (!allowNegative && next.isNegative()) {
        throw new AppException(
          ERROR_CODES.INV_NEGATIVE_STOCK,
          `库存不足：当前 ${balance.qty}，本次出库 ${qty.toString()}`,
          409,
        );
      }
      const nextQty = formatQty(next);
      await tx
        .update(invBalances)
        .set({ qty: nextQty, updatedAt: new Date() })
        .where(eq(invBalances.id, balance.id));
      const ledgerRows = await tx
        .insert(invLedger)
        .values({
          tenantId: auth.tenant.id,
          warehouseId: scope.warehouseId,
          materialId: scope.materialId,
          skuId: scope.skuId,
          quality: scope.quality,
          direction,
          qty: formatQty(signedQty),
          balanceAfter: nextQty,
          sourceObjectCode: input.sourceObjectCode ?? null,
          sourceRecordId: input.sourceRecordId ?? null,
          operatorUserId: auth.currentUser.id,
          note: input.note ?? null,
          idempotencyKey,
        })
        .returning({ id: invLedger.id });
      return {
        direction,
        warehouseId: scope.warehouseId,
        materialId: scope.materialId,
        skuId: scope.skuId,
        quality: scope.quality,
        qty: formatQty(signedQty),
        balanceAfter: nextQty,
        ledgerId: ledgerRows[0]?.id ?? '',
      };
    });
    if (!result.duplicate) {
      await this.auditMove(auth, `inventory.${direction}`, `${scope.warehouseId}:${scope.materialId}`, result);
      await this.evaluateStockAlerts(auth, [scope]);
    }
    return result;
  }

  private async lockBalances(
    tx: DbTx,
    tenantId: string,
    scopes: BalanceScope[],
  ): Promise<Map<string, typeof invBalances.$inferSelect>> {
    const unique = [...new Map(scopes.map((scope) => [scopeKey(scope), scope])).values()].sort(
      (a, b) => scopeKey(a).localeCompare(scopeKey(b)),
    );
    for (const scope of unique) {
      await tx
        .insert(invBalances)
        .values({
          tenantId,
          warehouseId: scope.warehouseId,
          materialId: scope.materialId,
          skuId: scope.skuId,
          quality: scope.quality,
          qty: '0',
          lockedQty: '0',
        })
        .onConflictDoNothing();
    }
    const conditions = unique.map((scope) =>
      and(
        eq(invBalances.tenantId, tenantId),
        eq(invBalances.warehouseId, scope.warehouseId),
        eq(invBalances.materialId, scope.materialId),
        scope.skuId ? eq(invBalances.skuId, scope.skuId) : isNull(invBalances.skuId),
        eq(invBalances.quality, scope.quality),
      ),
    );
    const rows = await tx
      .select()
      .from(invBalances)
      .where(or(...conditions))
      .orderBy(asc(invBalances.id))
      .for('update');
    const map = new Map<string, typeof invBalances.$inferSelect>();
    for (const row of rows) {
      map.set(
        scopeKey({
          warehouseId: row.warehouseId,
          materialId: row.materialId,
          skuId: row.skuId,
          quality: row.quality,
        }),
        row,
      );
    }
    return map;
  }

  private async findDuplicate(tx: DbTx, tenantId: string, idempotencyKey: string) {
    const rows = await tx
      .select()
      .from(invLedger)
      .where(and(eq(invLedger.tenantId, tenantId), eq(invLedger.idempotencyKey, idempotencyKey)))
      .limit(1);
    return rows[0] ?? null;
  }

  private moveResultFromLedger(row: typeof invLedger.$inferSelect): InventoryMoveResult {
    return {
      direction: row.direction as InventoryMoveResult['direction'],
      warehouseId: row.warehouseId,
      materialId: row.materialId,
      skuId: row.skuId,
      quality: row.quality,
      qty: row.qty,
      balanceAfter: row.balanceAfter,
      ledgerId: row.id,
      duplicate: true,
    };
  }

  private idempotencyKeyFor(
    action: string,
    input: {
      idempotencyKey?: string;
      sourceObjectCode?: string;
      sourceRecordId?: string;
    },
    fingerprint: string,
  ): string | null {
    if (input.idempotencyKey) return `${action}:${input.idempotencyKey}`;
    if (input.sourceObjectCode && input.sourceRecordId) {
      return `${action}:${input.sourceObjectCode}:${input.sourceRecordId}:${fingerprint}`;
    }
    return null;
  }

  private sumMatchingBalances(
    balances: Array<typeof invBalances.$inferSelect>,
    limit: {
      materialId: string;
      warehouseId: string | null;
      skuId: string | null;
      quality: string;
    },
  ): Decimal {
    let total = new Decimal(0);
    for (const balance of balances) {
      if (balance.materialId !== limit.materialId) continue;
      if (balance.quality !== limit.quality) continue;
      if (limit.warehouseId && balance.warehouseId !== limit.warehouseId) continue;
      if (limit.skuId && balance.skuId !== limit.skuId) continue;
      total = total.plus(balance.qty);
    }
    return total;
  }

  private computeAlertStatus(
    limit: { minQty: string | null; maxQty: string | null },
    qty: Decimal,
  ): 'low' | 'high' | 'normal' {
    if (limit.minQty !== null && qty.lt(limit.minQty)) return 'low';
    if (limit.maxQty !== null && qty.gt(limit.maxQty)) return 'high';
    return 'normal';
  }

  private async evaluateLimitById(auth: AuthContext, limitId: string): Promise<void> {
    try {
      const trigger = await this.db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(invStockLimits)
          .where(and(eq(invStockLimits.tenantId, auth.tenant.id), eq(invStockLimits.id, limitId)))
          .for('update')
          .limit(1);
        const limit = rows[0];
        if (!limit || !limit.enabled) return null;
        const balanceRows = await this.loadLimitBalances(tx, auth.tenant.id, limit);
        return this.applyLimitAlert(tx, auth.tenant.id, limit, balanceRows);
      });
      if (trigger) await this.notifyStockAlert(auth, trigger);
    } catch (error) {
      this.logger.warn(
        `库存预警评估失败（limit=${limitId}）：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async loadLimitBalances(
    tx: DbTx,
    tenantId: string,
    limit: {
      warehouseId: string | null;
      materialId: string;
      skuId: string | null;
      quality: string;
    },
  ) {
    const filters = [
      eq(invBalances.tenantId, tenantId),
      eq(invBalances.materialId, limit.materialId),
      eq(invBalances.quality, limit.quality),
    ];
    if (limit.warehouseId) filters.push(eq(invBalances.warehouseId, limit.warehouseId));
    if (limit.skuId) filters.push(eq(invBalances.skuId, limit.skuId));
    return tx.select().from(invBalances).where(and(...filters));
  }

  private async applyLimitAlert(
    tx: DbTx,
    tenantId: string,
    limit: typeof invStockLimits.$inferSelect,
    balanceRows: Array<typeof invBalances.$inferSelect>,
  ): Promise<{
    alertType: 'low' | 'high';
    limit: typeof invStockLimits.$inferSelect;
    balanceId: string;
    currentQty: string;
  } | null> {
    const current = this.sumMatchingBalances(balanceRows, limit);
    const status = this.computeAlertStatus(limit, current);
    const nextAlertType = status === 'normal' ? null : status;
    if (nextAlertType === limit.lastAlertType) return null;
    const now = new Date();
    const updated = await tx
      .update(invStockLimits)
      .set({
        lastAlertType: nextAlertType,
        lastAlertAt: nextAlertType ? now : limit.lastAlertAt,
        updatedAt: now,
      })
      .where(eq(invStockLimits.id, limit.id))
      .returning();
    if (!nextAlertType) return null;
    const firstBalance =
      balanceRows.find((row) => !limit.warehouseId || row.warehouseId === limit.warehouseId) ??
      balanceRows[0];
    if (!firstBalance) return null;
    const eventType = nextAlertType === 'low' ? 'inventory.stock_low' : 'inventory.stock_high';
    const payload = {
      limitId: limit.id,
      warehouseId: limit.warehouseId ?? firstBalance.warehouseId,
      materialId: limit.materialId,
      skuId: limit.skuId,
      quality: limit.quality,
      alertType: nextAlertType,
      currentQty: formatQty(current),
      minQty: limit.minQty,
      maxQty: limit.maxQty,
    };
    await tx.insert(domainEvents).values({
      tenantId,
      eventType,
      aggregateType: 'inventory_balance',
      aggregateId: firstBalance.id,
      payload,
    });
    return {
      alertType: nextAlertType,
      limit: updated[0] ?? limit,
      balanceId: firstBalance.id,
      currentQty: formatQty(current),
    };
  }

  private async evaluateStockAlerts(auth: AuthContext, scopes: BalanceScope[]): Promise<void> {
    const uniqueScopes = [...new Map(scopes.map((scope) => [scopeKey(scope), scope])).values()];
    for (const scope of uniqueScopes) {
      try {
        const triggers: Array<{
          alertType: 'low' | 'high';
          limit: typeof invStockLimits.$inferSelect;
          balanceId: string;
          currentQty: string;
        }> = [];
        await this.db.transaction(async (tx) => {
          const limits = await tx
            .select()
            .from(invStockLimits)
            .where(
              and(
                eq(invStockLimits.tenantId, auth.tenant.id),
                eq(invStockLimits.materialId, scope.materialId),
                eq(invStockLimits.quality, scope.quality),
                eq(invStockLimits.enabled, true),
              ),
            );
          const matching = limits.filter((limit) => {
            if (limit.warehouseId && limit.warehouseId !== scope.warehouseId) return false;
            if (limit.skuId && limit.skuId !== scope.skuId) return false;
            return true;
          });
          for (const candidate of matching) {
            const rows = await tx
              .select()
              .from(invStockLimits)
              .where(eq(invStockLimits.id, candidate.id))
              .for('update')
              .limit(1);
            const limit = rows[0];
            if (!limit || !limit.enabled) continue;
            const balanceRows = await this.loadLimitBalances(tx, auth.tenant.id, limit);
            const trigger = await this.applyLimitAlert(tx, auth.tenant.id, limit, balanceRows);
            if (trigger) triggers.push(trigger);
          }
        });
        for (const trigger of triggers) {
          await this.notifyStockAlert(auth, trigger);
        }
      } catch (error) {
        this.logger.warn(
          `库存预警评估失败（material=${scope.materialId}）：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  private async notifyStockAlert(
    auth: AuthContext,
    trigger: {
      alertType: 'low' | 'high';
      limit: typeof invStockLimits.$inferSelect;
      balanceId: string;
      currentQty: string;
    },
  ): Promise<void> {
    const recipients = await this.loadWarehouseKeeperIds(auth.tenant.id);
    if (recipients.length === 0) return;
    const title = trigger.alertType === 'low' ? '低库存预警' : '高库存预警';
    const threshold =
      trigger.alertType === 'low'
        ? `下限 ${trigger.limit.minQty ?? '-'}`
        : `上限 ${trigger.limit.maxQty ?? '-'}`;
    const body = `物料 ${trigger.limit.materialId} 当前库存 ${trigger.currentQty}（${threshold}），请及时处理。`;
    await this.notification.publish({
      tenantId: auth.tenant.id,
      userIds: recipients,
      category: 'record',
      title,
      body,
      target: { targetType: 'record', id: trigger.limit.id },
      urgent: trigger.alertType === 'low',
    });
    void auth;
  }

  private async loadWarehouseKeeperIds(tenantId: string): Promise<string[]> {
    const roleRows = await this.db
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(eq(roles.tenantId, tenantId), eq(roles.code, 'warehouse_keeper'), eq(roles.status, 'active')),
      )
      .limit(1);
    const roleId = roleRows[0]?.id;
    if (!roleId) return [];
    const direct = await this.db
      .select({ userId: roleAssignments.subjectId })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.tenantId, tenantId),
          eq(roleAssignments.roleId, roleId),
          eq(roleAssignments.subjectType, 'user'),
        ),
      );
    const orgAssignments = await this.db
      .select({ orgUnitId: roleAssignments.subjectId })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.tenantId, tenantId),
          eq(roleAssignments.roleId, roleId),
          eq(roleAssignments.subjectType, 'org_unit'),
        ),
      );
    const orgIds = orgAssignments.map((row) => row.orgUnitId);
    const fromOrgs =
      orgIds.length === 0
        ? []
        : await this.db
            .select({ userId: employments.userId })
            .from(employments)
            .where(
              and(
                eq(employments.tenantId, tenantId),
                inArray(employments.orgUnitId, orgIds),
                isNull(employments.endAt),
              ),
            );
    const positionAssignments = await this.db
      .select({ positionId: roleAssignments.subjectId })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.tenantId, tenantId),
          eq(roleAssignments.roleId, roleId),
          eq(roleAssignments.subjectType, 'position'),
        ),
      );
    const positionIds = positionAssignments.map((row) => row.positionId);
    const fromPositions =
      positionIds.length === 0
        ? []
        : await this.db
            .select({ userId: employments.userId })
            .from(employments)
            .where(
              and(
                eq(employments.tenantId, tenantId),
                inArray(employments.positionId, positionIds),
                isNull(employments.endAt),
              ),
            );
    const ids = [...new Set([...direct, ...fromOrgs, ...fromPositions].map((row) => row.userId))];
    if (ids.length > 0) return ids;
    const adminRows = await this.db
      .select({ userId: roleAssignments.subjectId })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .where(
        and(
          eq(roleAssignments.tenantId, tenantId),
          eq(roleAssignments.subjectType, 'user'),
          eq(roles.isConfigAdmin, true),
        ),
      );
    return [...new Set(adminRows.map((row) => row.userId))];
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
    action: string,
    targetId: string,
    detail: object,
  ): Promise<void> {
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action,
      targetType: 'inventory_balance',
      targetId,
      detail: detail as Record<string, unknown>,
      result: 'ok',
      ip: auth.session.ip,
    });
  }
}