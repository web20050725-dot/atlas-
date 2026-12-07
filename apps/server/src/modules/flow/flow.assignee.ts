import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AssigneeStrategy, FlowNode } from '@atlas/flow-core';
import { FlowRepository, type ActiveEmploymentRow } from './flow.repository';

export interface AssigneeResolutionContext {
  tenantId: string;
  flowCode: string;
  starterId: string;
  starterOrgId: string | null;
  recordData: Record<string, unknown>;
  starterChoices?: Record<string, string[]>;
  now: Date;
}

export interface ResolvedAssignees {
  userIds: string[];
  forcedSequential?: boolean;
  skippedReason?: string;
}

export interface DelegatedAssignee {
  userId: string;
  originalUserId: string;
  delegationId: string;
}

const MANAGER_LEVEL_LIMIT = 10;

@Injectable()
export class FlowAssigneeService {
  constructor(@Inject(FlowRepository) private readonly repository: FlowRepository) {}

  async resolveForNode(
    context: AssigneeResolutionContext,
    node: FlowNode,
    strategy: AssigneeStrategy,
  ): Promise<ResolvedAssignees> {
    const employments = await this.repository.listActiveEmployments(context.tenantId);
    const orgUnits = await this.repository.listOrgUnits(context.tenantId);
    const orgById = new Map(orgUnits.map((org) => [org.id, org]));
    const starterEmployment = this.primaryEmployment(employments, context.starterId);
    const starterOrg = context.starterOrgId
      ? orgById.get(context.starterOrgId)
      : starterEmployment
        ? orgById.get(starterEmployment.orgUnitId)
        : undefined;
    const activeUserIds = new Set(employments.map((row) => row.userId));

    switch (strategy.type) {
      case 'users':
        return { userIds: [...new Set(strategy.userIds)].filter((id) => activeUserIds.has(id)) };
      case 'role': {
        const roleIds = await this.repository.findRoleIdsByCodes(
          context.tenantId,
          strategy.roleCodes,
        );
        const assignments = await this.repository.listRoleAssignments(context.tenantId, roleIds);
        return {
          userIds: this.resolveAssignments(assignments, employments, orgById, activeUserIds),
        };
      }
      case 'position': {
        const scoped = employments.filter((row) => row.positionId === strategy.positionId);
        const filtered =
          strategy.scope === 'all'
            ? scoped
            : strategy.scope === 'starter_org'
              ? scoped.filter((row) =>
                  starterOrg ? this.isUnder(row.orgPath, starterOrg.path) : false,
                )
              : scoped.filter((row) => {
                  const factory = this.findAncestor(starterOrg?.id ?? null, 'factory', orgById);
                  return factory ? this.isUnder(row.orgPath, String(factory.path)) : false;
                });
        return { userIds: [...new Set(filtered.map((row) => row.userId))] };
      }
      case 'direct_manager': {
        const managerId = this.walkManager(
          employments,
          context.starterId,
          Math.min(Math.max(strategy.level, 1), MANAGER_LEVEL_LIMIT),
        );
        return { userIds: managerId ? [managerId] : [] };
      }
      case 'manager_until_grade': {
        const chain: string[] = [];
        let currentUserId = context.starterId;
        for (let level = 0; level < MANAGER_LEVEL_LIMIT; level += 1) {
          const managerId = this.managerOf(employments, currentUserId);
          if (!managerId) break;
          chain.push(managerId);
          const grade = this.primaryEmployment(employments, managerId)?.gradeCode ?? null;
          if (grade === strategy.targetGradeCode) break;
          currentUserId = managerId;
        }
        return { userIds: [...new Set(chain)], forcedSequential: chain.length > 1 };
      }
      case 'org_leader': {
        const leader = this.findOrgLeader(starterOrg?.id ?? null, strategy.orgTypeCode, orgById);
        return { userIds: leader ? [leader] : [] };
      }
      case 'form_user_field': {
        const raw = context.recordData[strategy.fieldCode];
        const values = Array.isArray(raw) ? raw : [raw];
        return {
          userIds: [
            ...new Set(
              values.filter(
                (value): value is string => typeof value === 'string' && Boolean(value),
              ),
            ),
          ].filter((id) => activeUserIds.has(id)),
        };
      }
      case 'form_org_leader': {
        const raw = context.recordData[strategy.fieldCode];
        const values = Array.isArray(raw) ? raw : [raw];
        const leaders = new Set<string>();
        for (const value of values) {
          if (typeof value !== 'string') continue;
          const leader = this.findOrgLeader(value, null, orgById);
          if (leader) leaders.add(leader);
        }
        return { userIds: [...leaders] };
      }
      case 'starter_self':
        return { userIds: [context.starterId] };
      case 'starter_choose': {
        const chosen = context.starterChoices?.[node.id] ?? [];
        if (chosen.length === 0) {
          throw new AppException(
            ERROR_CODES.FLOW_NO_APPROVER,
            `节点「${node.name}」需要发起人选择审批人`,
            400,
            { nodeId: node.id, strategy: 'starter_choose' },
          );
        }
        if (!strategy.multiple && chosen.length > 1) {
          throw new AppException(
            ERROR_CODES.VALIDATION_FAILED,
            `节点「${node.name}」仅允许选择一位处理人`,
            400,
            { nodeId: node.id },
          );
        }
        return { userIds: [...new Set(chosen)].filter((id) => activeUserIds.has(id)) };
      }
      default:
        return { userIds: [] };
    }
  }

  async applyDelegations(
    tenantId: string,
    flowCode: string,
    userIds: readonly string[],
    now: Date,
  ): Promise<DelegatedAssignee[]> {
    const output: DelegatedAssignee[] = [];
    for (const userId of [...new Set(userIds)]) {
      const delegation = await this.repository.findActiveDelegation(
        tenantId,
        userId,
        flowCode,
        now,
      );
      if (delegation && delegation.toUserId !== userId) {
        output.push({
          userId: delegation.toUserId,
          originalUserId: userId,
          delegationId: delegation.id,
        });
      } else {
        output.push({ userId, originalUserId: userId, delegationId: '' });
      }
    }
    const seen = new Set<string>();
    return output.filter((item) => {
      if (seen.has(item.userId)) return false;
      seen.add(item.userId);
      return true;
    });
  }

  async listConfigAdminIds(tenantId: string): Promise<string[]> {
    const roleIds = await this.repository.listConfigAdminRoleIds(tenantId);
    const assignments = await this.repository.listRoleAssignments(tenantId, roleIds);
    const employments = await this.repository.listActiveEmployments(tenantId);
    const orgUnits = await this.repository.listOrgUnits(tenantId);
    const activeUserIds = new Set(employments.map((row) => row.userId));
    return this.resolveAssignments(
      assignments,
      employments,
      new Map(orgUnits.map((org) => [org.id, org])),
      activeUserIds,
    );
  }

  private resolveAssignments(
    assignments: Array<{
      subjectType: string;
      subjectId: string;
      includeSubOrg: boolean;
    }>,
    employments: ActiveEmploymentRow[],
    orgById: Map<
      string,
      {
        id: string;
        parentId: string | null;
        typeCode: string;
        path: unknown;
        leaderId: string | null;
      }
    >,
    activeUserIds: Set<string>,
  ): string[] {
    const result = new Set<string>();
    for (const assignment of assignments) {
      if (assignment.subjectType === 'user') {
        if (activeUserIds.has(assignment.subjectId)) result.add(assignment.subjectId);
        continue;
      }
      if (assignment.subjectType === 'position') {
        for (const employment of employments) {
          if (employment.positionId === assignment.subjectId) result.add(employment.userId);
        }
        continue;
      }
      if (assignment.subjectType === 'org_unit') {
        const target = orgById.get(assignment.subjectId);
        if (!target) continue;
        for (const employment of employments) {
          if (assignment.includeSubOrg) {
            if (this.isUnder(employment.orgPath, String(target.path)))
              result.add(employment.userId);
          } else if (employment.orgUnitId === assignment.subjectId) {
            result.add(employment.userId);
          }
        }
      }
    }
    return [...result];
  }

  private primaryEmployment(
    employments: ActiveEmploymentRow[],
    userId: string,
  ): ActiveEmploymentRow | null {
    return (
      employments.find((row) => row.userId === userId && row.isPrimary) ??
      employments.find((row) => row.userId === userId) ??
      null
    );
  }

  private managerOf(employments: ActiveEmploymentRow[], userId: string): string | null {
    return this.primaryEmployment(employments, userId)?.managerId ?? null;
  }

  private walkManager(
    employments: ActiveEmploymentRow[],
    starterId: string,
    level: number,
  ): string | null {
    let current: string | null = starterId;
    for (let index = 0; index < level; index += 1) {
      if (!current) return null;
      current = this.managerOf(employments, current);
      if (!current) return null;
    }
    return current;
  }

  private findAncestor(
    orgId: string | null,
    typeCode: string,
    orgById: Map<string, { id: string; parentId: string | null; typeCode: string; path: unknown }>,
  ): { id: string; path: unknown } | null {
    const seen = new Set<string>();
    let current = orgId ? orgById.get(orgId) : undefined;
    while (current && !seen.has(current.id)) {
      if (current.typeCode === typeCode) return current;
      seen.add(current.id);
      current = current.parentId ? orgById.get(current.parentId) : undefined;
    }
    return null;
  }

  private findOrgLeader(
    orgId: string | null,
    orgTypeCode: string | null,
    orgById: Map<
      string,
      {
        id: string;
        parentId: string | null;
        typeCode: string;
        path: unknown;
        leaderId: string | null;
      }
    >,
  ): string | null {
    const seen = new Set<string>();
    let current = orgId ? orgById.get(orgId) : undefined;
    while (current && !seen.has(current.id)) {
      if ((!orgTypeCode || current.typeCode === orgTypeCode) && current.leaderId) {
        return current.leaderId;
      }
      seen.add(current.id);
      current = current.parentId ? orgById.get(current.parentId) : undefined;
    }
    return null;
  }

  private isUnder(path: string, ancestor: string): boolean {
    return path === ancestor || path.startsWith(`${ancestor}.`);
  }
}
