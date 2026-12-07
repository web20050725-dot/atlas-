import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export const queryKeys = {
  me: ['me'] as const,
  config: {
    all: ['config'] as const,
    byVersion: (configVersion: number) => ['config', configVersion] as const,
  },
} as const;
