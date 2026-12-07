import { sql } from 'drizzle-orm';
import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';

/** 所有业务表统一主键；有序场景由应用层生成 UUIDv7。 */
export const idColumn = () => uuid('id').primaryKey().defaultRandom();

export const createdAtColumn = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const updatedAtColumn = () =>
  timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

/** PostgreSQL ltree；组织树物化路径。 */
export const ltree = customType<{ data: string }>({
  dataType: () => 'ltree',
});

/** PostgreSQL tsvector；知识库全文检索。 */
export const tsvector = customType<{ data: string }>({
  dataType: () => 'tsvector',
});

/**
 * pgvector 向量列，不锁死维度。
 * 具体 HNSW 表达式索引由嵌入模型确认维度后动态创建。
 */
export const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (value) => `[${value.join(',')}]`,
  fromDriver: (value) => JSON.parse(value) as number[],
});

export const emptyTextArray = sql`'{}'::text[]`;
export const emptyUuidArray = sql`'{}'::uuid[]`;
export const emptyJsonObject = sql`'{}'::jsonb`;
export const emptyJsonArray = sql`'[]'::jsonb`;
