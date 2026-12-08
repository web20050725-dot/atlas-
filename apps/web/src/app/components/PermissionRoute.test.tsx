import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { PermissionRoute } from '@/app/components/PermissionRoute';
import { useSessionStore } from '@/stores/session';

function setPermissions(permissions: string[]) {
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      id: 'u-test',
      username: 'tester',
      name: '测试用户',
      employeeNo: 'T0001',
      isConfigAdmin: false,
      permissions,
      dataScope: 'SELF',
      configVersion: 1,
      mustChangePassword: false,
    },
  });
}

beforeEach(() => {
  useSessionStore.setState({ status: 'idle', user: null });
});

describe('PermissionRoute（FE-T01）', () => {
  it('无权限直接访问受保护路由时跳转 403', () => {
    setPermissions(['workspace:dashboard:read']);

    render(
      <MemoryRouter initialEntries={['/meta/objects']}>
        <Routes>
          <Route
            path="/meta/objects"
            element={
              <PermissionRoute permission="meta:object:read">
                <div>对象管理</div>
              </PermissionRoute>
            }
          />
          <Route path="/403" element={<div>无权访问</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText('无权访问')).toBeInTheDocument();
    expect(screen.queryByText('对象管理')).not.toBeInTheDocument();
  });

  it('有权限时渲染目标页面', () => {
    setPermissions(['meta:object:read']);

    render(
      <MemoryRouter initialEntries={['/meta/objects']}>
        <Routes>
          <Route
            path="/meta/objects"
            element={
              <PermissionRoute permission="meta:object:read">
                <div>对象管理</div>
              </PermissionRoute>
            }
          />
          <Route path="/403" element={<div>无权访问</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText('对象管理')).toBeInTheDocument();
  });
});
