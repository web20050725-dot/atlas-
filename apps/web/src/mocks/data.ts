import { ERROR_CODES, type CurrentUser } from '@atlas/shared-types';

export const demoUser: CurrentUser = {
  id: 'u_demo_admin',
  username: 'admin',
  name: '演示管理员',
  employeeNo: 'A0001',
  isConfigAdmin: true,
  permissions: ['*'],
  dataScope: 'ALL',
  configVersion: 1,
  mustChangePassword: false,
};

export const mockMeta = {
  traceId: 'mock-trace-id',
  timestamp: new Date().toISOString(),
  configVersion: '1',
};

export const invalidCredentials = {
  error: {
    code: ERROR_CODES.AUTH_INVALID_CREDENTIALS,
    message: '账号或密码错误',
    traceId: 'mock-trace-id',
  },
};

export const unauthorized = {
  error: {
    code: ERROR_CODES.AUTH_UNAUTHORIZED,
    message: '未登录或会话已过期',
    traceId: 'mock-trace-id',
  },
};
