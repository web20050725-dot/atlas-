import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { objectDefs, objectViews } from '../../common/db/schema/meta';
import type { AuthContext } from '../auth/auth.types';
import type { SavePersonalViewInput } from './meta.schemas';

export interface ObjectSummary {
  id: string;
  code: string;
  name: string;
  groupName: string;
  icon: string | null;
  description: string | null;
  status: string;
  flowCode: string | null;
  version: number;
  updatedAt: Date;
}

@Injectable()
export class MetaRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listObjects(tenantId: string, includeArchived: boolean): Promise<ObjectSummary[]> {
    const conditions = [eq(objectDefs.tenantId, tenantId)];
    if (!includeArchived) conditions.push(eq(objectDefs.status, 'active'));
    return this.db
      .select({
        id: objectDefs.id,
        code: objectDefs.code,
        name: objectDefs.name,
        groupName: objectDefs.groupName,
        icon: objectDefs.icon,
        description: objectDefs.description,
        status: objectDefs.status,
        flowCode: objectDefs.flowCode,
        version: objectDefs.version,
        updatedAt: objectDefs.updatedAt,
      })
      .from(objectDefs)
      .where(and(...conditions))
      .orderBy(asc(objectDefs.groupName), asc(objectDefs.name));
  }

  async findObject(tenantId: string, code: string) {
    const rows = await this.db
      .select()
      .from(objectDefs)
      .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.code, code)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listViews(tenantId: string, objectCode: string, userId: string) {
    return this.db
      .select()
      .from(objectViews)
      .where(
        and(
          eq(objectViews.tenantId, tenantId),
          eq(objectViews.objectCode, objectCode),
          or(
            eq(objectViews.isPublic, true),
            and(eq(objectViews.isPublic, false), eq(objectViews.ownerUserId, userId)),
          ),
        ),
      )
      .orderBy(asc(objectViews.sort), asc(objectViews.name));
  }

  async findView(tenantId: string, objectCode: string, code: string) {
    const rows = await this.db
      .select()
      .from(objectViews)
      .where(
        and(
          eq(objectViews.tenantId, tenantId),
          eq(objectViews.objectCode, objectCode),
          eq(objectViews.code, code),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async savePersonalView(auth: AuthContext, objectCode: string, input: SavePersonalViewInput) {
    const existing = await this.findView(auth.tenant.id, objectCode, input.code);
    if (existing && (existing.isPublic || existing.ownerUserId !== auth.currentUser.id)) {
      return { view: existing, created: false, conflict: true as const };
    }
    if (existing) {
      const [updated] = await this.db
        .update(objectViews)
        .set({ name: input.name, configJson: input.config, isPublic: false })
        .where(
          and(
            eq(objectViews.tenantId, auth.tenant.id),
            eq(objectViews.id, existing.id),
            eq(objectViews.ownerUserId, auth.currentUser.id),
          ),
        )
        .returning();
      return { view: updated ?? existing, created: false, conflict: false as const };
    }

    const maxSort = await this.db
      .select({ sort: objectViews.sort })
      .from(objectViews)
      .where(
        and(
          eq(objectViews.tenantId, auth.tenant.id),
          eq(objectViews.objectCode, objectCode),
          eq(objectViews.ownerUserId, auth.currentUser.id),
        ),
      );
    const nextSort = maxSort.reduce((max, row) => Math.max(max, row.sort), 0) + 1;
    const [created] = await this.db
      .insert(objectViews)
      .values({
        tenantId: auth.tenant.id,
        objectCode,
        code: input.code,
        name: input.name,
        isPublic: false,
        ownerUserId: auth.currentUser.id,
        configJson: input.config,
        sort: nextSort,
      })
      .returning();
    return { view: created, created: true, conflict: false as const };
  }

  async listSearchSchemes(tenantId: string, objectCode: string, userId: string) {
    return this.db
      .select()
      .from(objectViews)
      .where(
        and(
          eq(objectViews.tenantId, tenantId),
          eq(objectViews.objectCode, objectCode),
          sql`${objectViews.configJson} ->> 'searchScheme' = 'true'`,
          or(
            eq(objectViews.isPublic, true),
            and(eq(objectViews.isPublic, false), eq(objectViews.ownerUserId, userId)),
          ),
        ),
      )
      .orderBy(asc(objectViews.sort), asc(objectViews.name));
  }

  async saveSearchScheme(
    auth: AuthContext,
    objectCode: string,
    input: { code: string; name: string; shared: boolean; config: Record<string, unknown> },
  ) {
    const existing = await this.findView(auth.tenant.id, objectCode, input.code);
    if (existing) {
      const [updated] = await this.db
        .update(objectViews)
        .set({
          name: input.name,
          isPublic: input.shared,
          configJson: input.config,
        })
        .where(and(eq(objectViews.tenantId, auth.tenant.id), eq(objectViews.id, existing.id)))
        .returning();
      return updated ?? existing;
    }
    const maxSort = await this.db
      .select({ sort: objectViews.sort })
      .from(objectViews)
      .where(
        and(
          eq(objectViews.tenantId, auth.tenant.id),
          eq(objectViews.objectCode, objectCode),
          eq(objectViews.ownerUserId, auth.currentUser.id),
        ),
      );
    const nextSort = maxSort.reduce((max, row) => Math.max(max, row.sort), 0) + 1;
    const [created] = await this.db
      .insert(objectViews)
      .values({
        tenantId: auth.tenant.id,
        objectCode,
        code: input.code,
        name: input.name,
        isPublic: input.shared,
        ownerUserId: auth.currentUser.id,
        configJson: input.config,
        sort: nextSort,
      })
      .returning();
    return created;
  }

  async deleteView(tenantId: string, id: string): Promise<void> {
    await this.db
      .delete(objectViews)
      .where(and(eq(objectViews.tenantId, tenantId), eq(objectViews.id, id)));
  }

  async countPublicViews(tenantId: string, objectCode: string): Promise<number> {
    const rows = await this.db
      .select({ id: objectViews.id })
      .from(objectViews)
      .where(
        and(
          eq(objectViews.tenantId, tenantId),
          eq(objectViews.objectCode, objectCode),
          eq(objectViews.isPublic, true),
          isNull(objectViews.ownerUserId),
        ),
      );
    return rows.length;
  }
}
