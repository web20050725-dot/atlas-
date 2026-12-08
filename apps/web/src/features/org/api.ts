import { http } from '@/lib/http';
import type { OrgUnit, Person, Role } from '@/types/domain';

export const orgApi = {
  units(): Promise<OrgUnit[]> {
    return http.get<OrgUnit[]>('/org/units');
  },
  people(params: { keyword?: string; status?: string } = {}): Promise<Person[]> {
    return http.get<Person[]>('/org/users', { params });
  },
  roles(): Promise<Role[]> {
    return http.get<Role[]>('/iam/roles');
  },
};
