import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { formSchemaSchema } from '@atlas/form-core';
import { hasPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { records } from '../../common/db/schema/meta';
import type { dashboards } from '../../common/db/schema/report';
import type { AuthContext } from '../auth/auth.types';
import { filterSchemaFields } from '../record/record.domain';
import { compileRecordFilter } from '../record/record.query';
import { IamService } from '../iam/iam.service';
import { MetaRepository } from '../meta/meta.repository';
import {
  dateRangeCondition,
  defaultDimensionAlias,
  defaultMetricAlias,
  dimensionExpression,
  metricExpression,
  normalizeReportValue,
  reportFieldType,
  resolveReportField,
  uniqueAlias,
  type ReportColumn,
  type ReportFieldRef,
} from './report.domain';
import type { ReportQueryInput } from './report.schemas';
import { ReportRepository } from './report.repository';

type DashboardRow = typeof dashboards.$inferSelect;

export interface DashboardView {
  id: string;
  code: string;
  name: string;
  isScreen: boolean;
  roleIds: string[];
  roleCodes: string[];
  layout: Record<string, unknown>;
  updatedAt: string;
}

@Injectable()
export class ReportService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ReportRepository) private readonly repository: ReportRepository,
    @Inject(MetaRepository) private readonly metaRepository: MetaRepository,
    @Inject(IamService) private readonly iam: IamService,
  ) {}

  async listDashboards(auth: AuthContext) {
    this.assertDashboardRead(auth);
    const access = await this.access(auth);
    const rows = await this.repository.listDashboards(
      auth.tenant.id,
      access.roleIds,
      access.isSuperAdmin,
    );
    const roleCodes = await this.repository.roleCodes(auth.tenant.id, [
      ...new Set(rows.flatMap((row) => row.roleIds)),
    ]);
    return {
      items: rows.map((row) => this.toDashboardView(row, roleCodes)),
    };
  }

  async getDashboard(auth: AuthContext, code: string) {
    this.assertDashboardRead(auth);
    const access = await this.access(auth);
    const row = await this.repository.findDashboard(auth.tenant.id, code);
    if (!row || !this.canSee(row, access)) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '看板不存在', 404);
    }
    const roleCodes = await this.repository.roleCodes(auth.tenant.id, row.roleIds);
    return this.toDashboardView(row, roleCodes);
  }

  async query(auth: AuthContext, input: ReportQueryInput) {
    if (!hasPermission(auth.currentUser, `obj:${input.objectCode}:read`)) {
      throw new AppException(
        ERROR_CODES.IAM_FORBIDDEN,
        `缺少功能权限：obj:${input.objectCode}:read`,
        403,
        { permission: `obj:${input.objectCode}:read` },
      );
    }
    const object = await this.metaRepository.findObject(auth.tenant.id, input.objectCode);
    if (!object) {
      throw new AppException(ERROR_CODES.META_OBJECT_NOT_FOUND, '业务对象不存在', 404);
    }
    const parsed = formSchemaSchema.safeParse(object.schemaJson);
    if (!parsed.success) {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        '业务对象模式配置不合法，请联系配置管理员',
        500,
        parsed.error.issues,
      );
    }
    const schema = parsed.data;
    const fieldAccess = await this.iam.getFieldAccessMap(
      auth.tenant.id,
      auth.currentUser.id,
      input.objectCode,
    );
    const visibleFields = filterSchemaFields(schema, fieldAccess);
    const timezone = auth.tenant.timezone || 'Asia/Shanghai';

    const dimensionRefs = input.dimensions.map((dimension) =>
      resolveReportField(dimension.field, schema, fieldAccess),
    );
    const metricRefs = input.metrics.map((metric) =>
      metric.field ? resolveReportField(metric.field, schema, fieldAccess) : undefined,
    );
    const dateField = resolveReportField(
      input.dateRange?.field ?? 'created_at',
      schema,
      fieldAccess,
    );

    const filterContext = {
      fields: new Map(visibleFields.map((field) => [field.code, field])),
      alias: 'records',
      tenantId: auth.tenant.id,
    };
    const conditions: SQL[] = [
      eq(records.tenantId, auth.tenant.id),
      eq(records.objectCode, input.objectCode),
      isNull(records.deletedAt),
    ];
    if (input.filterAst !== undefined) {
      conditions.push(compileRecordFilter(input.filterAst, filterContext));
    }
    if (input.dateRange) {
      const range = dateRangeCondition(dateField, input.dateRange, timezone);
      if (range) conditions.push(range);
    }
    const scope = await this.iam.getDataScopePlan(
      auth.tenant.id,
      auth.currentUser.id,
      input.objectCode,
    );
    conditions.push(scope.condition);

    const usedAliases = new Set<string>();
    const dimensionColumns: ReportColumn[] = [];
    const dimensionFields: Array<ReportFieldRef | undefined> = [];
    const dimensionExpressions: SQL[] = [];
    const dimensionAliases: string[] = [];
    for (let index = 0; index < input.dimensions.length; index += 1) {
      const dimension = input.dimensions[index];
      const field = dimensionRefs[index];
      if (!dimension || !field) continue;
      const resolved = dimensionExpression(field, dimension.bucket, timezone);
      const key = uniqueAlias(
        dimension.alias ?? defaultDimensionAlias(dimension, resolved.bucket),
        usedAliases,
      );
      dimensionAliases.push(key);
      dimensionFields.push(field);
      dimensionExpressions.push(resolved.expression);
      dimensionColumns.push({
        key,
        label: field.definition?.name ?? this.systemLabel(field.code),
        kind: 'dimension',
        field: field.code,
        type: reportFieldType(field),
        ...(resolved.bucket ? { bucket: resolved.bucket } : {}),
      });
    }

    const metricColumns: ReportColumn[] = [];
    const selectParts: SQL[] = dimensionExpressions.map(
      (expression, index) =>
        sql`${expression} AS ${sql.identifier(dimensionAliases[index] ?? `dimension_${index + 1}`)}`,
    );
    for (let index = 0; index < input.metrics.length; index += 1) {
      const metric = input.metrics[index];
      if (!metric) continue;
      const field = metricRefs[index];
      const key = uniqueAlias(metric.alias ?? defaultMetricAlias(metric), usedAliases);
      const expression = metricExpression(field, metric);
      selectParts.push(sql`${expression} AS ${sql.identifier(key)}`);
      metricColumns.push({
        key,
        label: this.metricLabel(metric.op, field),
        kind: 'metric',
        ...(field ? { field: field.code, type: reportFieldType(field) } : {}),
        aggregation: metric.op,
      });
    }

    const where = and(...conditions) as SQL;
    const groupBy =
      dimensionAliases.length > 0
        ? sql`GROUP BY ${sql.join(
            dimensionAliases.map((alias) => sql`${sql.identifier(alias)}`),
            sql`, `,
          )}`
        : sql``;
    const orderBy =
      dimensionAliases.length > 0
        ? sql`ORDER BY ${sql.join(
            dimensionAliases.map((alias) => sql`${sql.identifier(alias)} ASC`),
            sql`, `,
          )}`
        : sql``;
    const query = sql`
      SELECT ${sql.join(selectParts, sql`, `)}
      FROM ${records}
      WHERE ${where}
      ${groupBy}
      ${orderBy}
      LIMIT ${input.limit + 1}
    `;

    const startedAt = Date.now();
    const result = await this.db.execute<Record<string, unknown>>(query);
    const elapsedMs = Date.now() - startedAt;
    const truncated = result.rows.length > input.limit;
    const rawRows = truncated ? result.rows.slice(0, input.limit) : result.rows;
    const columns = [...dimensionColumns, ...metricColumns];
    const rows = rawRows.map((row) => {
      const output: Record<string, unknown> = {};
      for (let index = 0; index < dimensionColumns.length; index += 1) {
        const column = dimensionColumns[index];
        if (!column) continue;
        output[column.key] = normalizeReportValue(
          row[column.key],
          dimensionFields[index],
          column.bucket,
        );
      }
      for (const column of metricColumns) {
        output[column.key] = this.normalizeMetric(row[column.key]);
      }
      return output;
    });

    return {
      objectCode: input.objectCode,
      timezone,
      columns,
      rows,
      rowCount: rows.length,
      truncated,
      limit: input.limit,
      elapsedMs,
    };
  }

  private assertDashboardRead(auth: AuthContext): void {
    if (!hasPermission(auth.currentUser, 'report:dashboard:read')) {
      throw new AppException(
        ERROR_CODES.IAM_FORBIDDEN,
        '缺少功能权限：report:dashboard:read',
        403,
        { permission: 'report:dashboard:read' },
      );
    }
  }

  private async access(auth: AuthContext): Promise<{ roleIds: string[]; isSuperAdmin: boolean }> {
    const plan = await this.iam.getDataScopePlan(
      auth.tenant.id,
      auth.currentUser.id,
      '__report_dashboard__',
    );
    return { roleIds: plan.access.roleIds, isSuperAdmin: plan.access.isSuperAdmin };
  }

  private canSee(row: DashboardRow, access: { roleIds: string[]; isSuperAdmin: boolean }): boolean {
    if (access.isSuperAdmin) return true;
    if (row.roleIds.length === 0) return true;
    const own = new Set(access.roleIds);
    return row.roleIds.some((roleId) => own.has(roleId));
  }

  private toDashboardView(
    row: DashboardRow,
    roleCodes: ReadonlyMap<string, string>,
  ): DashboardView {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      isScreen: row.isScreen,
      roleIds: row.roleIds,
      roleCodes: row.roleIds.map((roleId) => roleCodes.get(roleId) ?? roleId),
      layout: (row.layoutJson ?? {}) as Record<string, unknown>,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private normalizeMetric(value: unknown): number | string | null {
    if (value === null || value === undefined) return null;
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) ? number : String(value);
  }

  private metricLabel(op: string, field: ReportFieldRef | undefined): string {
    const label = field?.definition?.name ?? (field ? this.systemLabel(field.code) : '记录数');
    switch (op) {
      case 'count':
        return `计数 · ${label}`;
      case 'count_distinct':
        return `去重计数 · ${label}`;
      case 'sum':
        return `求和 · ${label}`;
      case 'avg':
        return `平均 · ${label}`;
      case 'min':
        return `最小 · ${label}`;
      case 'max':
        return `最大 · ${label}`;
      default:
        return `${op} · ${label}`;
    }
  }

  private systemLabel(field: string): string {
    const labels: Record<string, string> = {
      id: '记录 ID',
      title: '标题',
      serial_no: '编号',
      status: '业务状态',
      flow_status: '流程状态',
      owner_user_id: '归属人',
      owner_org_id: '归属组织',
      created_by: '创建人',
      updated_by: '更新人',
      created_at: '创建时间',
      updated_at: '更新时间',
    };
    return labels[field] ?? field;
  }
}
