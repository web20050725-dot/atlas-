import { Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { domainEvents } from '../db/schema/automation';
import { getTenantContext, type TenantTx } from '../db/tenant-context';

export interface DomainEventInput {
  tenantId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  depth?: number;
}

export interface DomainEventRecord extends DomainEventInput {
  id: string;
}

/**
 * 事务发件箱写入器。
 * 必须在业务事务内调用，禁止在事务内直接发网络请求。
 */
export async function appendDomainEvent(tx: TenantTx, event: DomainEventInput): Promise<string> {
  const context = getTenantContext();
  if (context.tenantId !== event.tenantId) {
    throw new AppException(
      ERROR_CODES.INTERNAL_ERROR,
      '发件箱事件 tenantId 与当前租户上下文不一致',
      500,
    );
  }
  if (!event.eventType.trim() || !event.aggregateType.trim() || !event.aggregateId) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '发件箱事件缺少必要字段');
  }
  if ((event.depth ?? 0) < 0) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '事件深度不能为负数');
  }

  const inheritedDepth = getTenantContext().automationDepth ?? 0;
  const [row] = await tx
    .insert(domainEvents)
    .values({
      tenantId: event.tenantId,
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      payload: event.payload,
      depth: event.depth ?? inheritedDepth,
    })
    .returning({ id: domainEvents.id });

  if (!row) {
    throw new AppException(ERROR_CODES.INTERNAL_ERROR, '发件箱事件写入失败', 500);
  }
  return row.id;
}

@Injectable()
export class DomainEventBus {
  append(tx: TenantTx, event: DomainEventInput): Promise<string> {
    return appendDomainEvent(tx, event);
  }
}
