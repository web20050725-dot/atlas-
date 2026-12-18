import { asList, http } from '@/lib/http';
import type { OrgUnit, Person } from '@/types/domain';

export interface IamRole {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isBuiltin: boolean;
  isConfigAdmin: boolean;
  status: string;
  permissionCount: number;
  assignmentCount: number;
}

export interface IamRoleDetail {
  role: IamRole;
  permissions: string[];
  dataScopes: unknown[];
  fieldPermissions: unknown[];
  assignments: Array<{
    id: string;
    subjectType: string;
    subjectName?: string;
    subjectCode?: string;
  }>;
}

const ORG_TYPE_ALIAS: Record<string, OrgUnit['type']> = {
  department: 'dept',
  section: 'dept',
  division: 'dept',
};

/** 后端 org_unit_types 用 dept，历史数据里出现过 department/section，统一归一。 */
function normalizeOrgType(value: unknown): OrgUnit['type'] {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return 'dept';
  return ORG_TYPE_ALIAS[raw] ?? (raw as OrgUnit['type']);
}

function normalizeOrgStatus(value: unknown): OrgUnit['status'] {
  return String(value ?? '').toLowerCase() === 'active' ? 'ACTIVE' : 'INACTIVE';
}

/** /org/tree 返回的是嵌套树（typeCode + children），这里拍平成页面用的扁平结构。 */
function flattenOrgNodes(rows: Array<Record<string, any>>): OrgUnit[] {
  const result: OrgUnit[] = [];
  const walk = (list: Array<Record<string, any>>) => {
    for (const row of list) {
      if (!row) continue;
      result.push({
        id: String(row.id ?? ''),
        parentId: row.parentId ? String(row.parentId) : null,
        code: String(row.code ?? ''),
        name: String(row.name ?? ''),
        type: normalizeOrgType(row.type ?? row.typeCode),
        leaderName: row.leaderName ? String(row.leaderName) : undefined,
        headcount: Number(row.headcount ?? 0) || 0,
        status: normalizeOrgStatus(row.status),
      });
      if (Array.isArray(row.children) && row.children.length) {
        walk(row.children as Array<Record<string, any>>);
      }
    }
  };
  walk(rows);
  return result;
}

export const orgApi = {
  units(): Promise<OrgUnit[]> {
    return http
      .get<{ items: Array<Record<string, any>> } | Array<Record<string, any>>>('/org/tree')
      .then((result) => flattenOrgNodes(asList(result)));
  },
  people(params: { keyword?: string; status?: string } = {}): Promise<Person[]> {
    return http
      .get<{ items: Array<Record<string, any>> } | Person[]>('/org/users', { params })
      .then((result) =>
        asList(result).map((row) => {
          const employment = Array.isArray(row.employments) ? row.employments[0] : undefined;
          return {
            id: String(row.id),
            employeeNo: String(row.employeeNo ?? '—'),
            name: String(row.name ?? row.username ?? ''),
            mobile: String(row.phone ?? '—'),
            email: row.email ?? undefined,
            orgUnitName: String(employment?.orgUnitName ?? employment?.orgUnit?.name ?? '—'),
            positionName: String(employment?.positionName ?? employment?.position?.name ?? '—'),
            roleNames: Array.isArray(employment?.roleNames) ? employment.roleNames.map(String) : [],
            status: (row.status === 'active' ? 'ACTIVE' : 'INACTIVE') as Person['status'],
            isPrimary: true,
          };
        }),
      );
  },
  roles(): Promise<IamRole[]> {
    return http.get<{ items: IamRole[] }>('/iam/roles').then((result) => result.items);
  },
  roleDetail(id: string): Promise<IamRoleDetail> {
    return http.get<IamRoleDetail>(`/iam/roles/${id}`);
  },
  permissionCatalog(): Promise<string[]> {
    return http.get<{ items: string[] }>('/iam/permissions/catalog').then((result) => result.items);
  },
  createUser(input: {
    username: string;
    name: string;
    phone?: string;
    employeeNo?: string;
    password: string;
    employments: Array<{ orgUnitId: string; isPrimary: boolean }>;
    roleIds?: string[];
  }): Promise<Person> {
    return http.post<Person>('/org/users', input);
  },
  updateUser(
    id: string,
    input: {
      name?: string;
      phone?: string;
      employeeNo?: string;
      status?: 'active' | 'disabled';
    },
  ): Promise<Person> {
    return http.patch<Person>(`/org/users/${id}`, input);
  },
  replaceEmployments(
    id: string,
    employments: Array<{ orgUnitId: string; isPrimary: boolean }>,
  ): Promise<unknown> {
    return http.put<unknown>(`/org/users/${id}/employments`, { employments });
  },
  grantRoleToUser(roleId: string, userId: string): Promise<unknown> {
    return http.post<unknown>(`/iam/roles/${roleId}/assignments`, {
      subjectType: 'user',
      subjectId: userId,
    });
  },
};
