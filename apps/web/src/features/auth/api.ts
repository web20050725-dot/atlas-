import type { CurrentUser, LoginRequest, LoginResponse } from '@atlas/shared-types';
import { http } from '@/lib/http';

export const authApi = {
  login(input: LoginRequest): Promise<LoginResponse> {
    return http.post<LoginResponse>('/auth/login', input);
  },
  me(): Promise<CurrentUser> {
    return http.get<CurrentUser>('/me');
  },
  logout(): Promise<void> {
    return http.post<void>('/auth/logout');
  },
  changePassword(input: { currentPassword: string; newPassword: string }): Promise<CurrentUser> {
    return http.post<CurrentUser>('/auth/change-password', input);
  },
};
