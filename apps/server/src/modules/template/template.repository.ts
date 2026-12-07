import { and, desc, eq, inArray } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { objectDefs } from '../../common/db/schema/meta';
import { flowDefs } from '../../common/db/schema/flow';
import { automations } from '../../common/db/schema/automation';
import { dashboards, installedTemplates } from '../../common/db/schema/report';
import { roles } from '../../common/db/schema/iam';
import { orgUnits } from '../../common/db/schema/org';
import type { TemplateSnapshot } from '@atlas/templates';

@Injectable()
export class TemplateRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listInstalled(tenantId: string) {
    return this.db
      .select()
      .from(installedTemplates)
      .where(eq(installedTemplates.tenantId, tenantId))
      .orderBy(desc(installedTemplates.installedAt));
  }

  async findInstalled(tenantId: string, templateCode: string) {
    const rows = await this.db
      .select()
      .from(installedTemplates)
      .where(
        and(
          eq(installedTemplates.tenantId, tenantId),
          eq(installedTemplates.templateCode, templateCode),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async existingCodes(tenantId: string): Promise<{ orgUnits: Set<string>; roles: Set<string> }> {
    const [orgRows, roleRows] = await Promise.all([
      this.db
        .select({ code: orgUnits.code })
        .from(orgUnits)
        .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.status, 'active'))),
      this.db
        .select({ code: roles.code })
        .from(roles)
        .where(and(eq(roles.tenantId, tenantId), eq(roles.status, 'active'))),
    ]);
    return {
      orgUnits: new Set(orgRows.map((row) => row.code)),
      roles: new Set(roleRows.map((row) => row.code)),
    };
  }

  async snapshot(
    tenantId: string,
    codes: {
      objects?: string[];
      flows?: string[];
      automations?: string[];
      dashboards?: string[];
    },
  ): Promise<TemplateSnapshot> {
    const objectCodes = unique(codes.objects);
    const flowCodes = unique(codes.flows);
    const automationCodes = unique(codes.automations);
    const dashboardCodes = unique(codes.dashboards);

    const [objectRows, flowRows, automationRows, dashboardRows, roleRows, orgRows] =
      await Promise.all([
        objectCodes.length === 0
          ? Promise.resolve([])
          : this.db
              .select()
              .from(objectDefs)
              .where(and(eq(objectDefs.tenantId, tenantId), inArray(objectDefs.code, objectCodes))),
        flowCodes.length === 0
          ? Promise.resolve([])
          : this.db
              .select()
              .from(flowDefs)
              .where(and(eq(flowDefs.tenantId, tenantId), inArray(flowDefs.code, flowCodes)))
              .orderBy(flowDefs.code, desc(flowDefs.version)),
        automationCodes.length === 0
          ? Promise.resolve([])
          : this.db
              .select()
              .from(automations)
              .where(
                and(eq(automations.tenantId, tenantId), inArray(automations.code, automationCodes)),
              ),
        dashboardCodes.length === 0
          ? Promise.resolve([])
          : this.db
              .select()
              .from(dashboards)
              .where(
                and(eq(dashboards.tenantId, tenantId), inArray(dashboards.code, dashboardCodes)),
              ),
        this.db
          .select({ id: roles.id, code: roles.code })
          .from(roles)
          .where(eq(roles.tenantId, tenantId)),
        this.db
          .select({ code: orgUnits.code })
          .from(orgUnits)
          .where(eq(orgUnits.tenantId, tenantId)),
      ]);

    const latestFlows = new Map<string, (typeof flowRows)[number]>();
    for (const row of flowRows) {
      if (!latestFlows.has(row.code)) latestFlows.set(row.code, row);
    }

    return {
      objects: Object.fromEntries(
        objectRows
          .filter((row) => row.status === 'active')
          .map((row) => [
            row.code,
            {
              code: row.code,
              name: row.name,
              schema: asRecord(row.schemaJson),
              flowCode: row.flowCode,
            },
          ]),
      ),
      flows: Object.fromEntries(
        [...latestFlows.values()].map((row) => [
          row.code,
          {
            code: row.code,
            name: row.name,
            objectCode: row.objectCode,
            definition: asRecord(row.definitionJson),
          },
        ]),
      ),
      automations: Object.fromEntries(
        automationRows.map((row) => [
          row.code,
          {
            code: row.code,
            name: row.name,
            triggerType: row.triggerType,
            triggerConfig: asRecord(row.triggerConfig),
            conditionAst: row.conditionAst ? asRecord(row.conditionAst) : null,
            actions: Array.isArray(row.actionsJson)
              ? (row.actionsJson as Array<Record<string, unknown>>)
              : [],
            enabled: row.enabled,
          },
        ]),
      ),
      dashboards: Object.fromEntries(
        dashboardRows.map((row) => [
          row.code,
          {
            code: row.code,
            name: row.name,
            isScreen: row.isScreen,
            roleCodes: row.roleIds
              .map((id) => roleRows.find((role) => role.id === id)?.code)
              .filter((code): code is string => !!code),
            layout: asRecord(row.layoutJson),
          },
        ]),
      ),
      roles: new Set(roleRows.map((row) => row.code)),
      orgUnits: new Set(orgRows.map((row) => row.code)),
    };
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function unique(values: string[] | undefined): string[] {
  return [...new Set((values ?? []).filter(Boolean))];
}
