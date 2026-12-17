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
  }): Promise<void> {
    await this.db
      .update(kbDocuments)
      .set({
        parseStatus: input.error ? 'failed' : 'ready',
        parseError: input.error?.slice(0, 500) ?? null,
        chunkCount: input.chunkCount,
      })
      .where(and(eq(kbDocuments.tenantId, input.tenantId), eq(kbDocuments.id, input.id)));
  }

  async replaceChunks(input: {
    tenantId: string;
    docId: string;
    chunks: Array<{ seq: number; sectionTitle: string; content: string; embedding?: number[] }>;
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

  async listChunksForReembed(
    tenantId: string,
    docId?: string,
  ): Promise<Array<{ id: string; docId: string; content: string }>> {
    const conditions: SQL[] = [eq(kbChunks.tenantId, tenantId)];
    if (docId) conditions.push(eq(kbChunks.docId, docId));
    return this.db
      .select({ id: kbChunks.id, docId: kbChunks.docId, content: kbChunks.content })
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
    const matches = terms.map(
      (term) => sql`case when c.content ilike ${'%' + term + '%'} then 1 else 0 end`,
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
    }>(sql`
      select c.id as chunk_id, c.doc_id, d.title, d.category, c.section_title, c.content,
             (${matchWhere})::float8 / ${terms.length} as score
      from kb_chunks c
      join kb_documents d on d.id = c.doc_id
      where c.tenant_id = ${input.tenantId}
        and d.status = 'active'
        and (${sql.join(
          terms.map((term) => sql`c.content ilike ${'%' + term + '%'}`),
          sql` or `,
        )})
        ${categoryFilter}
      order by score desc, c.seq asc
      limit ${input.limit}
    `);
    return rows.rows.map((row) => ({
      chunkId: row.chunk_id,
      docId: row.doc_id,
      title: row.title,
      category: row.category,
      sectionTitle: row.section_title,
      content: row.content,
      score: Number(row.score ?? 0),
    }));
  }

  async vectorSearch(input: {
    tenantId: string;
    categories: string[] | 'all';
    embedding: number[];
    dim: number;
    limit: number;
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
    }>(sql`
      select c.id as chunk_id, c.doc_id, d.title, d.category, c.section_title, c.content,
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
    return rows.rows.map((row) => ({
      chunkId: row.chunk_id,
      docId: row.doc_id,
      title: row.title,
      category: row.category,
      sectionTitle: row.section_title,
      content: row.content,
      score: Number(row.score ?? 0),
    }));
  }

  /** 无 pgvector 操作符时的降级路径：读取当前租户向量在应用层计算余弦相似度。 */
  async vectorSearchFallback(input: {
    tenantId: string;
    categories: string[] | 'all';
    embedding: number[];
    dim: number;
    limit: number;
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
        return {
          chunkId: row.chunkId,
          docId: row.docId,
          title: row.title,
          category: row.category,
          sectionTitle: row.sectionTitle,
          content: row.content,
          score,
        };
      })
      .filter((row): row is RetrievedChunk => row !== null)
      .sort((left, right) => right.score - left.score)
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
    conditions[2] = tokenFilter;
    const rows = await this.db
      .select({ docId: kbDocuments.id, title: kbDocuments.title, category: kbDocuments.category })
      .from(kbDocuments)
      .where(and(...conditions))
      .limit(input.limit);
    return rows;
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
