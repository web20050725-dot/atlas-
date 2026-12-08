import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { systemSettings } from '../../common/db/schema/system';

@Injectable()
export class SystemRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listCategory(
    tenantId: string,
    category: string,
  ): Promise<Array<{ key: string; value: unknown; updatedAt: Date | null }>> {
    return this.db
      .select({
        key: systemSettings.key,
        value: systemSettings.valueJson,
        updatedAt: systemSettings.updatedAt,
      })
      .from(systemSettings)
      .where(and(eq(systemSettings.tenantId, tenantId), eq(systemSettings.category, category)))
      .orderBy(systemSettings.key);
  }
}
