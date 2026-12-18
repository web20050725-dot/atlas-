import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { kbChunks, kbDocuments, kbMissedQueries } from '../../common/db/schema/agent';
import { searchTerms } from './kb.search';

export type KbDocumentRow = typeof kbDocuments.$inferSelect;
export type KbChunkRow = typeof kbChunks.$inferSelect;
export type KbMissedRow = typeof kbMissedQueries.$inferSelect;

export interface CreateKbDocumentInput {
  tenantId: string;
  title: string;
  fileId: string;
  category: string;
  deptOrgId?: string | null;
  checksum: string;
  uploadedBy: string;
}

export interface RetrievedChunk {
  chunkId: string;
  docId: string;
  title: string;
  category: string;
  sectionTitle: string;
  content: string;
  score: number;
  kind?: string;
  metadata?: Record<string, unknown>;
  imageUrl?: string;
  imageAlt?: string;
  ocrText?: string;
  isScreenshot?: boolean;
  scoreFactor?: number;
}

function mapRetrievedRow(
  row: {
    chunk_id: string;
    doc_id: string;
    title: string;
    category: string;
    section_title: string;
    content: string;
    score: number;
    kind?: string | null;
    metadata_json?: unknown;
  },
  screenshotScoreFactor = 1,
): RetrievedChunk {
  const metadata =
    row.metadata_json && typeof row.metadata_json === 'object' && !Array.isArray(row.metadata_json)
      ? (row.metadata_json as Record<string, unknown>)
      : {};
  const isScreenshot = metadata.is_screenshot === true;
  const factor = isScreenshot ? Math.min(1, Math.max(0.1, screenshotScoreFactor)) : 1;
  return {
    chunkId: row.chunk_id,
    docId: row.doc_id,
    title: row.title,
    category: row.category,
    sectionTitle: row.section_title,
    content: row.content,
    score: Number(row.score ?? 0) * factor,
    kind: row.kind ?? 'text',
    metadata,
    ...(typeof metadata.image_url === 'string' && metadata.image_url
      ? { imageUrl: metadata.image_url }
      : {}),
    ...(typeof metadata.alt === 'string' && metadata.alt ? { imageAlt: metadata.alt } : {}),
    ...(typeof metadata.ocr_text === 'string' && metadata.ocr_text
      ? { ocrText: metadata.ocr_text }
      : {}),
    isScreenshot,
    scoreFactor: factor,
  };
}

@Injectable()
export class KbRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async createDocument(input: CreateKbDocumentInput): Promise<KbDocumentRow> {
    const rows = await this.db.insert(kbDocuments).values(input).returning();
    const row = rows[0];
    if (!row) throw new Error('知识库文档写入失败');
    return row;
  }

  async findDocument(tenantId: string, id: string): Promise<KbDocumentRow | null> {
    const rows = await this.db
      .select()
      .from(kbDocuments)
      .where(and(eq(kbDocuments.tenantId, tenantId), eq(kbDocuments.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listDocuments(input: {
    tenantId: string;
    page: number;
    pageSize: number;
    status?: string;
    category?: string;
  }): Promise<{ items: KbDocumentRow[]; total: number }> {
    const conditions: SQL[] = [eq(kbDocuments.tenantId, input.tenantId)];
    if (input.status) conditions.push(eq(kbDocuments.status, input.status));
    if (input.category) conditions.push(eq(kbDocuments.category, input.category));
    const where = and(...conditions);
    const [items, totalRows] = await Promise.all([
      this.db
        .select()
        .from(kbDocuments)
        .where(where)
        .orderBy(desc(kbDocuments.createdAt))
        .limit(input.pageSize)
        .offset((input.page - 1) * input.pageSize),
      this.db.select({ value: count() }).from(kbDocuments).where(where),
    ]);
    return { items, total: Number(totalRows[0]?.value ?? 0) };
  }

  async archiveDocument(tenantId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .update(kbDocuments)
      .set({ status: 'archived' })
      .where(and(eq(kbDocuments.tenantId, tenantId), eq(kbDocuments.id, id)))
      .returning({ id: kbDocuments.id });
    return rows.length > 0;
  }

  async markParsing(tenantId: string, id: string): Promise<void> {
    await this.db
      .update(kbDocuments)
      .set({ parseStatus: 'pending', parseError: null })
      .where(and(eq(kbDocuments.tenantId, tenantId), eq(kbDocuments.id, id)));
  }

  async markParseResult(input: {
    tenantId: string;
    id: string;
    chunkCount: number;
    error?: string;
    ocrStatus?: string;
    metadataJson?: Record<string, unknown>;
  }): Promise<void> {
    await this.db
      .update(kbDocuments)
      .set({
        parseStatus: input.error ? 'failed' : 'ready',
        parseError: input.error?.slice(0, 500) ?? null,
        chunkCount: input.chunkCount,
        ...(input.ocrStatus ? { ocrStatus: input.ocrStatus } : {}),
        ...(input.metadataJson ? { metadataJson: input.metadataJson } : {}),
      })
      .where(and(eq(kbDocuments.tenantId, input.tenantId), eq(kbDocuments.id, input.id)));
  }

  async updateOcrState(input: {
    tenantId: string;
    id: string;
    ocrStatus: string;
    metadataPatch?: Record<string, unknown>;
  }): Promise<void> {
    const patch = JSON.stringify(input.metadataPatch ?? {});
    await this.db
      .update(kbDocuments)
      .set({
        ocrStatus: input.ocrStatus,
        metadataJson: sql`${kbDocuments.metadataJson} || ${patch}::jsonb`,
      })
      .where(and(eq(kbDocuments.tenantId, input.tenantId), eq(kbDocuments.id, input.id)));
  }

  async replaceChunks(input: {
    tenantId: string;
    docId: string;
    chunks: Array<{
      seq: number;
      sectionTitle: string;
      content: string;
      kind?: string;
      metadata?: Record<string, unknown>;
      embedding?: number[];
    }>;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .delete(kbChunks)
        .where(and(eq(kbChunks.tenantId, input.tenantId), eq(kbChunks.docId, input.docId)));
      for (let offset = 0; offset < input.chunks.length; offset += 100) {
        const batch = input.chunks.slice(offset, offset + 100);
        await tx.insert(kbChunks).values(
          batch.map((chunk) => ({
            tenantId: input.tenantId,
            docId: input.docId,
            seq: chunk.seq,
            sectionTitle: chunk.sectionTitle,
            content: chunk.content,
            kind: chunk.kind ?? 'text',
            metadataJson: chunk.metadata ?? {},
            ...(chunk.embedding
              ? { embeddingDim: chunk.embedding.length, embedding: chunk.embedding }
              : {}),
          })),
        );
      }
      await tx.execute(
        sql`update kb_chunks set tsv = to_tsvector('simple', content)
            where tenant_id = ${input.tenantId} and doc_id = ${input.docId}`,
      );
    });
  }

  /** WP-30：OCR 异步回填图片/扫描页分片，不删除已入库的主正文分片。 */
  async appendChunks(input: {
    tenantId: string;
    docId: string;
    chunks: Array<{
      sectionTitle: string;
      content: string;
      kind: string;
      metadata: Record<string, unknown>;
      embedding?: number[];
    }>;
  }): Promise<number> {
    if (input.chunks.length === 0) return 0;
    const maxRows = await this.db
      .select({ value: sql<number>`coalesce(max(${kbChunks.seq}), -1)` })
      .from(kbChunks)
      .where(and(eq(kbChunks.tenantId, input.tenantId), eq(kbChunks.docId, input.docId)));
    let seq = Number(maxRows[0]?.value ?? -1) + 1;
    await this.db.transaction(async (tx) => {
      for (let offset = 0; offset < input.chunks.length; offset += 100) {
        const batch = input.chunks.slice(offset, offset + 100);
        await tx.insert(kbChunks).values(
          batch.map((chunk) => ({
            tenantId: input.tenantId,
            docId: input.docId,
            seq: seq++,
            sectionTitle: chunk.sectionTitle,
            content: chunk.content,
            kind: chunk.kind,
            metadataJson: chunk.metadata,
            ...(chunk.embedding
              ? { embeddingDim: chunk.embedding.length, embedding: chunk.embedding }
              : {}),
          })),
        );
      }
      await tx.execute(
        sql`update kb_chunks set tsv = to_tsvector('simple', content)
            where tenant_id = ${input.tenantId} and doc_id = ${input.docId}`,
      );
    });
    return input.chunks.length;
  }

  async listChunksForReembed(
    tenantId: string,
    docId?: string,
  ): Promise<Array<{ id: string; docId: string; content: string; kind: string }>> {
    const conditions: SQL[] = [eq(kbChunks.tenantId, tenantId)];
    if (docId) conditions.push(eq(kbChunks.docId, docId));
    return this.db
      .select({
        id: kbChunks.id,
        docId: kbChunks.docId,
        content: kbChunks.content,
        kind: kbChunks.kind,
      })
      .from(kbChunks)
      .where(and(...conditions))
      .orderBy(asc(kbChunks.docId), asc(kbChunks.seq));
  }

  async updateChunkEmbedding(
    tenantId: string,
    chunkId: string,
    embedding: number[],
  ): Promise<void> {
    await this.db
      .update(kbChunks)
      .set({ embeddingDim: embedding.length, embedding })
      .where(and(eq(kbChunks.tenantId, tenantId), eq(kbChunks.id, chunkId)));
  }

  async fulltextSearch(input: {
    tenantId: string;
    question: string;
    categories: string[] | 'all';
    limit: number;
    screenshotScoreFactor?: number;
  }): Promise<RetrievedChunk[]> {
    const terms = searchTerms(input.question);
    if (terms.length === 0) return [];
    const categoryFilter =
      input.categories === 'all'
        ? sql`and d.category <> 'public_external'`
        : sql`and d.category in (${sql.join(
            input.categories.map((category) => sql`${category}`),
            sql`, `,
          )})`;
    // WP-30：auto 防污染策略下 OCR 文本只在 metadata.ocr_text，全文检索仍可命中但按折减系数降权。
    const termMatches = terms.map(
      (term) => sql`(c.content ilike ${'%' + term + '%'} or coalesce(c.metadata_json->>'ocr_text', '') ilike ${'%' + term + '%'})`,
    );
    const matches = termMatches.map(
      (match) => sql`case when ${match} then 1 else 0 end`,
    );
    const matchWhere = sql.join(matches, sql` + `);
    const rows = await this.db.execute<{
      chunk_id: string;
      doc_id: string;
      title: string;
      category: string;
      section_title: string;
      content: string;
      score: number;
      kind: string;
      metadata_json: unknown;
    }>(sql`
      select c.id as chunk_id, c.doc_id, d.title, d.category, c.section_title, c.content,
             c.kind, c.metadata_json,
             (${matchWhere})::float8 / ${terms.length} as score
      from kb_chunks c
      join kb_documents d on d.id = c.doc_id
      where c.tenant_id = ${input.tenantId}
        and d.status = 'active'
        and (${sql.join(termMatches, sql` or `)})
        ${categoryFilter}
      order by score desc, c.seq asc
      limit ${input.limit}
    `);
    return rows.rows
      .map((row) => mapRetrievedRow(row, input.screenshotScoreFactor ?? 1))
      .sort((left, right) => right.score - left.score || left.chunkId.localeCompare(right.chunkId));
  }

  async vectorSearch(input: {
    tenantId: string;
    categories: string[] | 'all';
    embedding: number[];
    dim: number;
    limit: number;
    screenshotScoreFactor?: number;
  }): Promise<RetrievedChunk[]> {
    const dim = Math.trunc(input.dim);
    if (dim < 1 || dim > 4_000) return [];
    const categoryFilter =
      input.categories === 'all'
        ? sql`and d.category <> 'public_external'`
        : sql`and d.category in (${sql.join(
            input.categories.map((category) => sql`${category}`),
            sql`, `,
          )})`;
    const vector = `[${input.embedding.join(',')}]`;
    const cast = dim <= 2_000 ? sql.raw(`vector(${dim})`) : sql.raw(`halfvec(${dim})`);
    const rows = await this.db.execute<{
      chunk_id: string;
      doc_id: string;
      title: string;
      category: string;
      section_title: string;
      content: string;
      score: number;
      kind: string;
      metadata_json: unknown;
    }>(sql`
      select c.id as chunk_id, c.doc_id, d.title, d.category, c.section_title, c.content,
             c.kind, c.metadata_json,
             (1 - ((c.embedding::${cast}) <=> (${vector}::${cast})))::float8 as score
      from kb_chunks c
      join kb_documents d on d.id = c.doc_id
      where c.tenant_id = ${input.tenantId}
        and d.status = 'active'
        and c.embedding_dim = ${dim}
        and c.embedding is not null
        ${categoryFilter}
      order by (c.embedding::${cast}) <=> (${vector}::${cast}) asc
      limit ${input.limit}
    `);
    return rows.rows
      .map((row) => mapRetrievedRow(row, input.screenshotScoreFactor ?? 1))
      .sort((left, right) => right.score - left.score || left.chunkId.localeCompare(right.chunkId));
  }

  /** 无 pgvector 操作符时的降级路径：读取当前租户向量在应用层计算余弦相似度。 */
  async vectorSearchFallback(input: {
    tenantId: string;
    categories: string[] | 'all';
    embedding: number[];
    dim: number;
    limit: number;
    screenshotScoreFactor?: number;
  }): Promise<RetrievedChunk[]> {
    const conditions: SQL[] = [
      eq(kbChunks.tenantId, input.tenantId),
      eq(kbDocuments.status, 'active'),
      eq(kbChunks.embeddingDim, input.dim),
      sql`${kbChunks.embedding} is not null`,
    ];
    if (input.categories === 'all') {
      conditions.push(ne(kbDocuments.category, 'public_external'));
    } else if (input.categories.length > 0) {
      conditions.push(inArray(kbDocuments.category, input.categories));
    }
    const rows = await this.db
      .select({
        chunkId: kbChunks.id,
        docId: kbChunks.docId,
        title: kbDocuments.title,
        category: kbDocuments.category,
        sectionTitle: kbChunks.sectionTitle,
        content: kbChunks.content,
        kind: kbChunks.kind,
        metadataJson: kbChunks.metadataJson,
        embeddingText: sql<string>`${kbChunks.embedding}::text`,
      })
      .from(kbChunks)
      .innerJoin(kbDocuments, eq(kbDocuments.id, kbChunks.docId))
      .where(and(...conditions))
      .limit(5_000);

    const queryNorm = Math.sqrt(input.embedding.reduce((sum, value) => sum + value * value, 0));
    if (queryNorm === 0) return [];
    return rows
      .map((row) => {
        let vector: number[];
        try {
          vector = JSON.parse(row.embeddingText) as number[];
        } catch {
          return null;
        }
        if (!Array.isArray(vector) || vector.length !== input.dim) return null;
        const dot = vector.reduce(
          (sum, value, index) => sum + value * (input.embedding[index] ?? 0),
          0,
        );
        const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
        const score = norm === 0 ? 0 : dot / (norm * queryNorm);
        return mapRetrievedRow(
          {
            chunk_id: row.chunkId,
            doc_id: row.docId,
            title: row.title,
            category: row.category,
            section_title: row.sectionTitle,
            content: row.content,
            score,
            kind: row.kind,
            metadata_json: row.metadataJson,
          },
          input.screenshotScoreFactor ?? 1,
        );
      })
      .filter((row): row is RetrievedChunk => row !== null)
      .sort((left, right) => right.score - left.score || left.chunkId.localeCompare(right.chunkId))
      .slice(0, input.limit);
  }

  async restrictedMatches(input: {
    tenantId: string;
    question: string;
    allowedCategories: string[];
    limit: number;
  }): Promise<Array<{ docId: string; title: string; category: string }>> {
    const conditions: SQL[] = [
      eq(kbDocuments.tenantId, input.tenantId),
      eq(kbDocuments.status, 'active'),
      ne(kbDocuments.category, 'public_external'),
      sql`(${kbDocuments.title} ilike ${'%' + input.question + '%'} or exists (
        select 1 from kb_chunks c
        where c.doc_id = ${kbDocuments.id} and c.content ilike ${'%' + input.question + '%'}
      ))`,
    ];
    if (input.allowedCategories.length > 0) {
      conditions.push(
        sql`${kbDocuments.category} not in (${sql.join(
          input.allowedCategories.map((category) => sql`${category}`),
          sql`, `,
        )})`,
      );
    }
    const terms = searchTerms(input.question);
    if (terms.length === 0) return [];
    const tokenFilter = sql`(${sql.join(
      terms.map(
        (term) =>
          sql`${kbDocuments.title} ilike ${'%' + term + '%'} or exists (
            select 1 from kb_chunks c
            where c.doc_id = ${kbDocuments.id} and c.content ilike ${'%' + term + '%'}
          )`,
      ),
      sql` or `,
    )})`;
    // 第 4 项是完整的原始问题子串匹配，替换为分词后的 token 过滤，保留前 3 项租户/状态/分类隔离条件。
    conditions[3] = tokenFilter;
    return this.db
      .select({ docId: kbDocuments.id, title: kbDocuments.title, category: kbDocuments.category })
      .from(kbDocuments)
      .where(and(...conditions))
      .limit(input.limit);
  }

  async ensureEmbeddingIndex(dim: number): Promise<void> {
    const safeDim = Math.trunc(dim);
    if (safeDim < 1 || safeDim > 4_000) return;
    if (safeDim <= 2_000) {
      await this.db.execute(
        sql.raw(
          `create index if not exists ix_kb_chunks_emb_d${safeDim} on kb_chunks using hnsw ((embedding::vector(${safeDim})) vector_cosine_ops) where embedding_dim = ${safeDim}`,
        ),
      );
    } else {
      await this.db.execute(
        sql.raw(
          `create index if not exists ix_kb_chunks_emb_h${safeDim} on kb_chunks using hnsw ((embedding::halfvec(${safeDim})) halfvec_cosine_ops) where embedding_dim = ${safeDim}`,
        ),
      );
    }
  }

  async recordMissed(input: {
    tenantId: string;
    userId: string;
    question: string;
    channel: string;
  }): Promise<void> {
    await this.db.insert(kbMissedQueries).values(input);
  }

  async listMissed(input: {
    tenantId: string;
    resolved?: boolean;
    page: number;
    pageSize: number;
  }): Promise<{ items: KbMissedRow[]; total: number }> {
    const conditions: SQL[] = [eq(kbMissedQueries.tenantId, input.tenantId)];
    if (input.resolved !== undefined) {
      conditions.push(eq(kbMissedQueries.resolved, input.resolved));
    }
    const where = and(...conditions);
    const [items, totalRows] = await Promise.all([
      this.db
        .select()
        .from(kbMissedQueries)
        .where(where)
        .orderBy(desc(kbMissedQueries.createdAt))
        .limit(input.pageSize)
        .offset((input.page - 1) * input.pageSize),
      this.db.select({ value: count() }).from(kbMissedQueries).where(where),
    ]);
    return { items, total: Number(totalRows[0]?.value ?? 0) };
  }

  async resolveMissed(tenantId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .update(kbMissedQueries)
      .set({ resolved: true })
      .where(and(eq(kbMissedQueries.tenantId, tenantId), eq(kbMissedQueries.id, id)))
      .returning({ id: kbMissedQueries.id });
    return rows.length > 0;
  }

  async listActiveDocumentIds(tenantId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: kbDocuments.id })
      .from(kbDocuments)
      .where(and(eq(kbDocuments.tenantId, tenantId), eq(kbDocuments.status, 'active')));
    return rows.map((row) => row.id);
  }

  async countChunksByDoc(tenantId: string, docIds: string[]): Promise<Map<string, number>> {
    if (docIds.length === 0) return new Map();
    const rows = await this.db
      .select({ docId: kbChunks.docId, value: count() })
      .from(kbChunks)
      .where(and(eq(kbChunks.tenantId, tenantId), inArray(kbChunks.docId, docIds)))
      .groupBy(kbChunks.docId);
    return new Map(rows.map((row) => [row.docId, Number(row.value)]));
  }
}
