import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { fetchCurrentUser } from '@/features/auth/hooks';
import { notifyUnauthorized, setUnauthorizedHandler } from '@/lib/http';
import { queryClient } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

vi.mock('@/features/auth/hooks', () => ({
  fetchCurrentUser: vi.fn(),
}));

const baseUser = {
  id: 'u-test',
  username: 'tester',
  name: '测试用户',
  employeeNo: 'T0001',
  isConfigAdmin: true,
  permissions: ['*'],
  dataScope: 'ALL',
  configVersion: 1,
  mustChangePassword: false,
};

describe('会话与配置版本（FE-T02）', () => {
  beforeEach(() => {
    queryClient.clear();
    queryClient.setQueryData(['config', 'objects'], []);
    useSessionStore.setState({ status: 'idle', user: null });
  });

  it('并发 401 只触发一次统一处理', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);

    notifyUnauthorized(401, '/dashboard/summary');
    notifyUnauthorized(401, '/flow/tasks');
    notifyUnauthorized(401, '/org/units');

    expect(handler).toHaveBeenCalledTimes(1);
    setUnauthorizedHandler(null);
  });

  it('configVersion 变化时失效配置查询缓存', async () => {
    vi.mocked(fetchCurrentUser).mockResolvedValue(baseUser);

    render(
      <AppProviders>
        <div>test</div>
      </AppProviders>,
    );

    await waitFor(() => {
      expect(useSessionStore.getState().status).toBe('authenticated');
    });

    act(() => {
      useSessionStore.getState().setSession({ ...baseUser, configVersion: 2 });
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(['config', 'objects'])?.isInvalidated).toBe(true);
    });
  });
});
