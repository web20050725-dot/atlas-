import { Injectable, Inject } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { roles } from '../../common/db/schema/iam';
import { dashboards } from '../../common/db/schema/report';

@Injectable()
export class ReportRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listDashboards(tenantId: string, roleIds: string[], superAdmin: boolean) {
    const conditions = [eq(dashboards.tenantId, tenantId)];
    if (!superAdmin) {
      const roleArray =
        roleIds.length > 0
          ? sql`ARRAY[${sql.join(
              roleIds.map((roleId) => sql`${roleId}::uuid`),
              sql`, `,
            )}]::uuid[]`
          : sql`'{}'::uuid[]`;
      conditions.push(
        sql`(${dashboards.roleIds} = '{}'::uuid[] OR ${dashboards.roleIds} && ${roleArray})`,
      );
    }
    return this.db
      .select()
      .from(dashboards)
      .where(and(...conditions))
      .orderBy(asc(dashboards.name), asc(dashboards.code));
  }

  async findDashboard(tenantId: string, code: string) {
    const rows = await this.db
      .select()
      .from(dashboards)
      .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.code, code)))
      .limit(1);
    return rows[0] ?? null;
  }

  async roleCodes(tenantId: string, roleIds: string[]): Promise<Map<string, string>> {
    if (roleIds.length === 0) return new Map();
    const rows = await this.db
      .select({ id: roles.id, code: roles.code })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), inArray(roles.id, roleIds)));
    return new Map(rows.map((row) => [row.id, row.code]));
  }
}
