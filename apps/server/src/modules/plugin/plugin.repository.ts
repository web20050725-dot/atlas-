import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { tenantPlugins } from '../../common/db/schema/inventory';
import { roles } from '../../common/db/schema/iam';

@Injectable()
export class PluginRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listEnabled(tenantId: string) {
    return this.db.select().from(tenantPlugins).where(eq(tenantPlugins.tenantId, tenantId));
  }

  async findEnabled(tenantId: string, code: string) {
    const rows = await this.db
      .select()
      .from(tenantPlugins)
      .where(and(eq(tenantPlugins.tenantId, tenantId), eq(tenantPlugins.code, code)))
      .limit(1);
    return rows[0] ?? null;
  }

  async hasRole(tenantId: string, code: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.code, code)))
      .limit(1);
    return rows.length > 0;
  }
}
