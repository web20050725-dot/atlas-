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

export const orgApi = {
  units(): Promise<OrgUnit[]> {
    return http
      .get<{ items: OrgUnit[] } | OrgUnit[]>('/org/tree')
      .then((result) => asList(result));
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
};
