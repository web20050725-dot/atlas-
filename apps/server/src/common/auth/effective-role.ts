export interface ActiveOrg {
  id: string;
  path: string;
}

export interface RoleAssignmentCandidate {
  roleId: string;
  subjectType: string;
  subjectId: string;
  includeSubOrg: boolean;
  /** 组织维度的授予节点路径；个人 / 岗位授予为空。 */
  subjectOrgPath?: string | null;
}

export interface EffectiveRoleHit {
  roleId: string;
  via: 'user' | 'position' | 'org_unit';
  subjectId: string;
  includeSubOrg: boolean;
  reason: string;
}

/** 组织路径包含判断：等于自身或位于其子树。 */
export function isOrgPathWithin(parentPath: string, childPath: string): boolean {
  return childPath === parentPath || childPath.startsWith(`${parentPath}.`);
}

/**
 * 角色成员计算（06-组织与权限 §2.2）：
 * 个人 + 岗位 + 组织（可选含子组织）三类授予取并集。
 */
export function resolveEffectiveRoleHits(input: {
  userId: string;
  positionIds: readonly string[];
  orgs: readonly ActiveOrg[];
  assignments: readonly RoleAssignmentCandidate[];
}): EffectiveRoleHit[] {
  const positions = new Set(input.positionIds.filter(Boolean));
  const orgById = new Map(input.orgs.map((org) => [org.id, org]));
  const hitByRole = new Map<string, EffectiveRoleHit>();

  for (const assignment of input.assignments) {
    let hit: EffectiveRoleHit | null = null;
    if (assignment.subjectType === 'user' && assignment.subjectId === input.userId) {
      hit = {
        roleId: assignment.roleId,
        via: 'user',
        subjectId: assignment.subjectId,
        includeSubOrg: false,
        reason: '直接授予用户',
      };
    } else if (assignment.subjectType === 'position' && positions.has(assignment.subjectId)) {
      hit = {
        roleId: assignment.roleId,
        via: 'position',
        subjectId: assignment.subjectId,
        includeSubOrg: false,
        reason: '通过任职岗位授予',
      };
    } else if (assignment.subjectType === 'org_unit') {
      const subjectPath =
        assignment.subjectOrgPath ?? orgById.get(assignment.subjectId)?.path ?? '';
      if (subjectPath) {
        const matched = input.orgs.find((org) =>
          assignment.includeSubOrg
            ? isOrgPathWithin(subjectPath, org.path)
            : org.id === assignment.subjectId,
        );
        if (matched) {
          hit = {
            roleId: assignment.roleId,
            via: 'org_unit',
            subjectId: assignment.subjectId,
            includeSubOrg: assignment.includeSubOrg,
            reason: assignment.includeSubOrg
              ? `通过组织子树授予（命中 ${matched.id}）`
              : '通过任职组织授予',
          };
        }
      }
    }
    if (hit && !hitByRole.has(hit.roleId)) hitByRole.set(hit.roleId, hit);
  }

  return [...hitByRole.values()];
}
