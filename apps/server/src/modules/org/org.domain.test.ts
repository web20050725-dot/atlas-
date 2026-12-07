import { describe, expect, it } from 'vitest';
import {
  assertEmploymentSet,
  buildOrgPath,
  isDescendantPath,
  orgPathSegment,
  pickDirectManager,
  resolveManagerChain,
} from './org.domain';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const MANAGER_ID = '22222222-2222-4222-8222-222222222222';
const LEADER_ID = '33333333-3333-4333-8333-333333333333';
const ANCESTOR_LEADER_ID = '44444444-4444-4444-8444-444444444444';

describe('org domain', () => {
  it('生成 ltree 路径片段并拒绝非法 UUID', () => {
    expect(orgPathSegment('550E8400-E29B-41D4-A716-446655440000')).toBe(
      'u_550e8400e29b41d4a716446655440000',
    );
    expect(buildOrgPath('u_aaaa', '550e8400-e29b-41d4-a716-446655440000')).toBe(
      'u_aaaa.u_550e8400e29b41d4a716446655440000',
    );
    expect(() => orgPathSegment('not-a-uuid')).toThrow('组织节点 ID 不是合法 UUID');
  });

  it('判断父子路径关系', () => {
    expect(isDescendantPath('u_a', 'u_a.u_b')).toBe(true);
    expect(isDescendantPath('u_a', 'u_a')).toBe(true);
    expect(isDescendantPath('u_a', 'u_ab.u_b')).toBe(false);
  });

  it('在职必须且只能有一条主职，并拒绝重复组合', () => {
    expect(() =>
      assertEmploymentSet([
        { orgUnitId: 'u1', isPrimary: false },
        { orgUnitId: 'u2', isPrimary: true },
      ]),
    ).not.toThrow();
    expect(() => assertEmploymentSet([{ orgUnitId: 'u1', isPrimary: false }])).toThrow(
      '只能有一条主职',
    );
    expect(() =>
      assertEmploymentSet([
        { orgUnitId: 'u1', isPrimary: true },
        { orgUnitId: 'u1', isPrimary: true },
      ]),
    ).toThrow('只能有一条主职');
    expect(() =>
      assertEmploymentSet([
        { orgUnitId: 'u1', positionId: 'p1', isPrimary: true },
        { orgUnitId: 'u1', positionId: 'p1', isPrimary: false },
      ]),
    ).toThrow('不能出现重复');
  });

  it('直属上级按任职上级、组织负责人、祖先负责人顺序解析', () => {
    expect(
      pickDirectManager({ userId: USER_ID, managerId: MANAGER_ID, orgLeaderId: LEADER_ID }),
    ).toEqual([MANAGER_ID]);
    expect(pickDirectManager({ userId: USER_ID, orgLeaderId: LEADER_ID })).toEqual([LEADER_ID]);
    expect(
      pickDirectManager({
        userId: USER_ID,
        orgLeaderId: USER_ID,
        ancestorLeaderIds: [USER_ID, ANCESTOR_LEADER_ID],
      }),
    ).toEqual([ANCESTOR_LEADER_ID]);
    expect(pickDirectManager({ userId: USER_ID })).toEqual([]);
  });

  it('多级主管去重、目标职级停止并受 10 级保护', () => {
    const managers: Record<string, string> = {
      u1: 'u2',
      u2: 'u3',
      u3: 'u4',
    };
    const chain = resolveManagerChain({
      userId: 'u1',
      targetGradeLevel: 8,
      resolveManager: (id) => (managers[id] ? [managers[id]] : []),
      resolveGradeLevel: (id) => (id === 'u3' ? 8 : 5),
    });
    expect(chain).toEqual(['u2', 'u3']);

    const longChain = resolveManagerChain({
      userId: 'u1',
      resolveManager: (id) => [`${id}-next`, id],
      resolveGradeLevel: () => 1,
    });
    expect(longChain).toHaveLength(10);
    expect(longChain[0]).toBe('u1-next');
    expect(new Set(longChain).size).toBe(longChain.length);

    const loopChain = resolveManagerChain({
      userId: 'u1',
      resolveManager: () => ['u1'],
      resolveGradeLevel: () => 99,
    });
    expect(loopChain).toEqual([]);
  });
});
