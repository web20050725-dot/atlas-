import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import type { TenantTx } from '../../common/db/tenant-context';
import { recordComments, recordHistories, recordLines, records } from '../../common/db/schema/meta';

@Injectable()
export class RecordRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async findRecord(tenantId: string, objectCode: string, id: string, includeDeleted = false) {
    const conditions = [
      eq(records.tenantId, tenantId),
      eq(records.objectCode, objectCode),
      eq(records.id, id),
    ];
    if (!includeDeleted) conditions.push(isNull(records.deletedAt));
    const rows = await this.db
      .select()
      .from(records)
      .where(and(...conditions))
      .limit(1);
    return rows[0] ?? null;
  }

  async findRecordInTx(
    tx: TenantTx,
    tenantId: string,
    objectCode: string,
    id: string,
    includeDeleted = false,
  ) {
    const conditions = [
      eq(records.tenantId, tenantId),
      eq(records.objectCode, objectCode),
      eq(records.id, id),
    ];
    if (!includeDeleted) conditions.push(isNull(records.deletedAt));
    const rows = await tx
      .select()
      .from(records)
      .where(and(...conditions))
      .limit(1);
    return rows[0] ?? null;
  }

  async lockRecordInTx(tx: TenantTx, tenantId: string, id: string) {
    const rows = await tx
      .select()
      .from(records)
      .where(and(eq(records.tenantId, tenantId), eq(records.id, id), isNull(records.deletedAt)))
      .limit(1)
      .for('update');
    return rows[0] ?? null;
  }

  async listLines(tenantId: string, recordId: string) {
    return this.db
      .select()
      .from(recordLines)
      .where(and(eq(recordLines.tenantId, tenantId), eq(recordLines.recordId, recordId)))
      .orderBy(asc(recordLines.subtableCode), asc(recordLines.seq));
  }

  async listLinesInTx(tx: TenantTx, tenantId: string, recordId: string) {
    return tx
      .select()
      .from(recordLines)
      .where(and(eq(recordLines.tenantId, tenantId), eq(recordLines.recordId, recordId)))
      .orderBy(asc(recordLines.subtableCode), asc(recordLines.seq));
  }

  async listHistories(tenantId: string, recordId: string, page: number, pageSize: number) {
    return this.db
      .select()
      .from(recordHistories)
      .where(and(eq(recordHistories.tenantId, tenantId), eq(recordHistories.recordId, recordId)))
      .orderBy(desc(recordHistories.createdAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
  }

  async listComments(tenantId: string, recordId: string, page: number, pageSize: number) {
    return this.db
      .select()
      .from(recordComments)
      .where(and(eq(recordComments.tenantId, tenantId), eq(recordComments.recordId, recordId)))
      .orderBy(desc(recordComments.createdAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
  }

  async insertHistory(
    tx: TenantTx,
    input: {
      tenantId: string;
      recordId: string;
      actorId: string;
      action: string;
      diffJson: Record<string, unknown>;
    },
  ) {
    await tx.insert(recordHistories).values(input);
  }

  async insertComment(
    tx: TenantTx,
    input: {
      tenantId: string;
      recordId: string;
      userId: string;
      content: string;
      mentionIds: string[];
      attachments: unknown[];
    },
  ) {
    const [row] = await tx.insert(recordComments).values(input).returning();
    return row;
  }

  /**
   * 原子递增编号：serial_counters 主键冲突时在当前事务内 UPDATE ... RETURNING。
   * 必须与记录插入处于同一事务，回滚时编号一并回滚。
   */
  async nextSerial(
    tx: TenantTx,
    tenantId: string,
    objectCode: string,
    bucketKey: string,
  ): Promise<number> {
    const result = await tx.execute<{ current_value: string | number }>(sql`
      INSERT INTO serial_counters (tenant_id, object_code, bucket_key, current_value)
      VALUES (${tenantId}, ${objectCode}, ${bucketKey}, 1)
      ON CONFLICT (tenant_id, object_code, bucket_key)
      DO UPDATE SET current_value = serial_counters.current_value + 1
      RETURNING current_value
    `);
    const value = result.rows[0]?.current_value;
    const number = Number(value ?? 0);
    return Number.isFinite(number) && number > 0 ? number : 1;
  }

  async uniqueValueExists(
    tenantId: string,
    objectCode: string,
    fieldCode: string,
    value: unknown,
    excludeId?: string,
  ): Promise<boolean> {
    if (value === null || value === undefined || value === '') return false;
    const conditions = [
      eq(records.tenantId, tenantId),
      eq(records.objectCode, objectCode),
      isNull(records.deletedAt),
      sql`${records.data}->>${fieldCode} = ${String(value)}`,
    ];
    if (excludeId) conditions.push(sql`${records.id} <> ${excludeId}`);
    const rows = await this.db
      .select({ id: records.id })
      .from(records)
      .where(and(...conditions))
      .limit(1);
    return rows.length > 0;
  }

  async findByIds(tenantId: string, objectCode: string, ids: string[]) {
    if (ids.length === 0) return [];
    return this.db
      .select({
        id: records.id,
        data: records.data,
        title: records.title,
        serialNo: records.serialNo,
      })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, objectCode),
          isNull(records.deletedAt),
          inArray(records.id, ids),
        ),
      );
  }
}
