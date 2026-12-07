import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CurrentUser, LoginResponse } from '@atlas/shared-types';
import { authApi } from './api';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

export async function fetchCurrentUser(): Promise<CurrentUser> {
  return authApi.me();
}

export function useLoginMutation() {
  const setSession = useSessionStore((state) => state.setSession);
  const queryClient = useQueryClient();

  return useMutation<LoginResponse, Error, Parameters<typeof authApi.login>[0]>({
    mutationFn: authApi.login,
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.me, data.user);
      setSession(data.user);
    },
  });
}
