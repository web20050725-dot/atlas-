import { and, asc, count, desc, eq, gt, inArray } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { configChangesets, configVersions } from '../../common/db/schema/config';
import { objectDefs, publicForms } from '../../common/db/schema/meta';
import { roles } from '../../common/db/schema/iam';
import { flowDefs } from '../../common/db/schema/flow';
import { orgUnits } from '../../common/db/schema/org';
import { tenants } from '../../common/db/schema/system';
import { mcpServers } from '../../common/db/schema/mcp';
import type { ChangesetListQueryInput } from './config.schemas';

@Injectable()
export class ConfigRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async getTenant(tenantId: string) {
    const rows = await this.db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return rows[0] ?? null;
  }

  async getContext(tenantId: string) {
    const [objectRows, roleRows, flowRows, orgRows] = await Promise.all([
      this.db
        .select({ code: objectDefs.code })
        .from(objectDefs)
        .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.status, 'active'))),
      this.db
        .select({ code: roles.code })
        .from(roles)
        .where(and(eq(roles.tenantId, tenantId), eq(roles.status, 'active'))),
      this.db
        .select({ code: flowDefs.code })
        .from(flowDefs)
        .where(and(eq(flowDefs.tenantId, tenantId), eq(flowDefs.status, 'published'))),
      this.db
        .select({ code: orgUnits.code })
        .from(orgUnits)
        .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.status, 'active'))),
    ]);
    const fieldCodesByObject: Record<string, string[]> = {};
    const objectSchemas = await this.db
      .select({ code: objectDefs.code, schemaJson: objectDefs.schemaJson })
      .from(objectDefs)
      .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.status, 'active')));
    for (const object of objectSchemas) {
      const fields = Array.isArray((object.schemaJson as { fields?: unknown }).fields)
        ? ((object.schemaJson as { fields: Array<{ code?: unknown }> }).fields ?? [])
        : [];
      fieldCodesByObject[object.code] = fields
        .map((field) => (typeof field.code === 'string' ? field.code : ''))
        .filter(Boolean);
    }
    return {
      objectCodes: objectRows.map((row) => row.code),
      roleCodes: roleRows.map((row) => row.code),
      flowCodes: [...new Set(flowRows.map((row) => row.code))],
      orgUnitCodes: orgRows.map((row) => row.code),
      fieldCodesByObject,
    };
  }

  async createChangeset(input: typeof configChangesets.$inferInsert) {
    const rows = await this.db.insert(configChangesets).values(input).returning();
    const changeset = rows[0];
    if (!changeset) throw new Error('创建变更集失败');
    return changeset;
  }

  async getChangeset(tenantId: string, id: string) {
    const rows = await this.db
      .select()
      .from(configChangesets)
      .where(and(eq(configChangesets.tenantId, tenantId), eq(configChangesets.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listChangesets(tenantId: string, query: ChangesetListQueryInput) {
    const conditions = [eq(configChangesets.tenantId, tenantId)];
    if (query.status) conditions.push(eq(configChangesets.status, query.status));
    if (query.source) conditions.push(eq(configChangesets.source, query.source));
    const [items, totalRows] = await Promise.all([
      this.db
        .select()
        .from(configChangesets)
        .where(and(...conditions))
        .orderBy(desc(configChangesets.createdAt))
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize),
      this.db
        .select({ value: count() })
        .from(configChangesets)
        .where(and(...conditions)),
    ]);
    return { items, total: Number(totalRows[0]?.value ?? 0) };
  }

  async updateChangeset(
    tenantId: string,
    id: string,
    patch: Partial<typeof configChangesets.$inferInsert>,
  ) {
    const rows = await this.db
      .update(configChangesets)
      .set(patch)
      .where(and(eq(configChangesets.tenantId, tenantId), eq(configChangesets.id, id)))
      .returning();
    return rows[0] ?? null;
  }

  async listVersions(tenantId: string) {
    return this.db
      .select()
      .from(configVersions)
      .where(eq(configVersions.tenantId, tenantId))
      .orderBy(desc(configVersions.version));
  }

  async getVersion(tenantId: string, version: number) {
    const rows = await this.db
      .select()
      .from(configVersions)
      .where(and(eq(configVersions.tenantId, tenantId), eq(configVersions.version, version)))
      .limit(1);
    return rows[0] ?? null;
  }

  async getRollbackInverseOps(
    tenantId: string,
    targetVersion: number,
    currentVersion: number,
  ): Promise<{ ops: unknown[]; sourceVersions: number[] }> {
    if (targetVersion >= currentVersion) return { ops: [], sourceVersions: [] };
    const rows = await this.db
      .select({ version: configVersions.version, inverseOps: configChangesets.inverseOps })
      .from(configVersions)
      .innerJoin(configChangesets, eq(configVersions.changesetId, configChangesets.id))
      .where(and(eq(configVersions.tenantId, tenantId), gt(configVersions.version, targetVersion)))
      .orderBy(desc(configVersions.version));
    return {
      ops: rows.flatMap((row) => (Array.isArray(row.inverseOps) ? row.inverseOps : [])),
      sourceVersions: rows.map((row) => row.version),
    };
  }

  async getSnapshot(tenantId: string) {
    const [tenant, objectRows, roleRows, flowRows, orgRows, versions, mcpServerRows, formRows] =
      await Promise.all([
        this.getTenant(tenantId),
        this.db.select().from(objectDefs).where(eq(objectDefs.tenantId, tenantId)),
        this.db.select().from(roles).where(eq(roles.tenantId, tenantId)),
        this.db.select().from(flowDefs).where(eq(flowDefs.tenantId, tenantId)),
        this.db.select().from(orgUnits).where(eq(orgUnits.tenantId, tenantId)),
        this.listVersions(tenantId),
        this.db
          .select({
            id: mcpServers.id,
            code: mcpServers.code,
            name: mcpServers.name,
            url: mcpServers.url,
            transport: mcpServers.transport,
            authType: mcpServers.authType,
            authHeaderName: mcpServers.authHeaderName,
            enabled: mcpServers.enabled,
            timeoutMs: mcpServers.timeoutMs,
            toolPrefix: mcpServers.toolPrefix,
            toolsJson: mcpServers.toolsJson,
            lastDiscoveredAt: mcpServers.lastDiscoveredAt,
          })
          .from(mcpServers)
          .where(eq(mcpServers.tenantId, tenantId)),
        this.db
          .select({
            id: publicForms.id,
            code: publicForms.code,
            name: publicForms.name,
            objectCode: publicForms.objectCode,
            shareKey: publicForms.shareKey,
            enabled: publicForms.enabled,
            fieldsJson: publicForms.fieldsJson,
            configJson: publicForms.configJson,
            expiresAt: publicForms.expiresAt,
            maxSubmissions: publicForms.maxSubmissions,
            submittedCount: publicForms.submittedCount,
          })
          .from(publicForms)
          .where(eq(publicForms.tenantId, tenantId)),
      ]);
    return {
      tenant,
      objects: objectRows,
      roles: roleRows,
      flows: flowRows,
      orgUnits: orgRows,
      publicForms: formRows,
      versions,
      mcpServers: mcpServerRows,
    };
  }

  async getAppliedChangesetsSince(tenantId: string, version: number) {
    return this.db
      .select()
      .from(configChangesets)
      .where(
        and(
          eq(configChangesets.tenantId, tenantId),
          inArray(configChangesets.status, ['applied']),
          gt(configChangesets.targetVersion, version),
        ),
      )
      .orderBy(asc(configChangesets.targetVersion));
  }
}
