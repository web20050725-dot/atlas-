import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { EmploymentInput } from './org.schemas';

const MAX_MANAGER_LEVELS = 10;

/** PostgreSQL ltree 片段：`u_` + 去短横线 UUID。 */
export function orgPathSegment(id: string): string {
  const normalized = id.replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(normalized)) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '组织节点 ID 不是合法 UUID', 400);
  }
  return `u_${normalized}`;
}

export function buildOrgPath(parentPath: string | null, id: string): string {
  const segment = orgPathSegment(id);
  return parentPath ? `${parentPath}.${segment}` : segment;
}

export function isDescendantPath(parentPath: string, childPath: string): boolean {
  return childPath === parentPath || childPath.startsWith(`${parentPath}.`);
}

export function assertEmploymentSet(employments: readonly EmploymentInput[]): void {
  if (employments.length === 0) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '至少保留一条任职记录', 400);
  }
  const primaryCount = employments.filter((employment) => employment.isPrimary).length;
  if (primaryCount !== 1) {
    throw new AppException(
      ERROR_CODES.VALIDATION_FAILED,
      '在职员工必须且只能有一条主职（isPrimary=true）',
      400,
      [{ field: 'employments', message: `当前主职数量为 ${primaryCount}` }],
    );
  }
  const keys = new Set<string>();
  for (const employment of employments) {
    const key = `${employment.orgUnitId}:${employment.positionId ?? ''}`;
    if (keys.has(key)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '任职列表中不能出现重复的组织与岗位组合',
        400,
      );
    }
    keys.add(key);
  }
}

/**
 * 直属上级纯函数：
 * 1. 任职 manager_id；2. 任职组织 leader_id；3. 沿组织祖先链向上找第一个非本人负责人。
 */
export function pickDirectManager(input: {
  userId: string;
  managerId?: string | null;
  orgLeaderId?: string | null;
  ancestorLeaderIds?: ReadonlyArray<string | null | undefined>;
}): string[] {
  if (input.managerId && input.managerId !== input.userId) {
    return [input.managerId];
  }
  if (input.orgLeaderId && input.orgLeaderId !== input.userId) {
    return [input.orgLeaderId];
  }
  for (const leaderId of input.ancestorLeaderIds ?? []) {
    if (leaderId && leaderId !== input.userId) {
      return [leaderId];
    }
  }
  return [];
}

/**
 * 连续多级主管：从直属上级开始逐级收集，命中目标职级（含该级）后停止；最多 10 级。
 * 注入 resolveManager / resolveGradeLevel 以便纯函数测试，服务层负责查库。
 */
export function resolveManagerChain(input: {
  userId: string;
  targetGradeLevel?: number | null;
  resolveManager: (userId: string) => string[];
  resolveGradeLevel: (userId: string) => number | null;
}): string[] {
  const result: string[] = [];
  const seen = new Set<string>([input.userId]);
  let currentUserId = input.userId;

  for (let level = 0; level < MAX_MANAGER_LEVELS; level += 1) {
    const candidates = input.resolveManager(currentUserId);
    const next = candidates.find((candidate) => candidate && !seen.has(candidate));
    if (!next) break;
    result.push(next);
    seen.add(next);

    if (input.targetGradeLevel !== undefined && input.targetGradeLevel !== null) {
      const gradeLevel = input.resolveGradeLevel(next);
      if (gradeLevel !== null && gradeLevel >= input.targetGradeLevel) break;
    }
    currentUserId = next;
  }

  return result;
}

export function normalizeDate(value: string | undefined, fallback = new Date()): string {
  if (!value) {
    return fallback.toISOString().slice(0, 10);
  }
  return value;
}
