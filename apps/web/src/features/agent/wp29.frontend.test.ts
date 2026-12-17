import { beforeEach, describe, expect, it } from 'vitest';
import { focusForPage } from './agent-context';
import {
  isFloatingBallHidden,
  resolveAgentMode,
  shouldShowFloatingBall,
} from './floating-ball';
import type { FloatingBallConfig } from './api';
import {
  AGENT_CLIENT_STORAGE_KEYS,
  GUEST_VISITOR_STORAGE_KEY,
  resetAgentClientState,
  useAgentClientStore,
} from '@/stores/agent';
import { useSessionStore } from '@/stores/session';

const BASE_CONFIG: FloatingBallConfig = {
  enabled: true,
  label: 'AI 助理',
  mode: 'auto',
  hiddenPaths: ['/system/changesets', '/agent/runs'],
};

describe('WP-29 前端运行时（AI-ENH-T02/T04）', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    resetAgentClientState();
    useSessionStore.getState().clearSession();
  });

  it('悬浮球按配置开关与路径前缀显示/隐藏', () => {
    expect(shouldShowFloatingBall({ ...BASE_CONFIG, enabled: false }, '/dashboard')).toBe(false);
    expect(shouldShowFloatingBall(BASE_CONFIG, '/dashboard')).toBe(true);
    expect(shouldShowFloatingBall(BASE_CONFIG, '/system/changesets')).toBe(false);
    expect(shouldShowFloatingBall(BASE_CONFIG, '/system/changesets/abc')).toBe(false);
    expect(shouldShowFloatingBall(BASE_CONFIG, '/agent/runs')).toBe(false);
    expect(shouldShowFloatingBall(BASE_CONFIG, '/system/ops')).toBe(true);
    expect(isFloatingBallHidden('/', ['/'])).toBe(true);
    expect(isFloatingBallHidden('/dashboard', ['/'])).toBe(false);
  });

  it('路由切换自动生成页面上下文，业务页保留精确上下文', () => {
    expect(focusForPage('/dashboard', new URLSearchParams())).toEqual({
      type: 'page',
      path: '/dashboard',
      label: '工作台',
    });
    expect(focusForPage('/system/mcp', new URLSearchParams())).toEqual({
      type: 'page',
      path: '/system/mcp',
      label: 'MCP 网关',
    });
    expect(focusForPage('/meta/forms', new URLSearchParams('code=pr'))).toEqual({
      type: 'form',
      code: 'pr',
      label: '表单 pr',
    });
    expect(focusForPage('/meta/forms', new URLSearchParams())).toEqual({
      type: 'page',
      path: '/meta/forms',
      label: '表单与视图',
    });
    expect(focusForPage('/org', new URLSearchParams('unit=HQ'))).toEqual({
      type: 'org_unit',
      code: 'HQ',
      label: '组织 HQ',
    });
    expect(focusForPage('/dashboard', new URLSearchParams())).not.toEqual(
      focusForPage('/system/mcp', new URLSearchParams()),
    );
  });

  it('悬浮球可覆盖会话模式，auto 时按页面自动选择 config/action', () => {
    expect(resolveAgentMode('/dashboard')).toBe('action');
    expect(resolveAgentMode('/meta/objects')).toBe('config');
    expect(resolveAgentMode('/template-invalid')).toBe('action');
    expect(resolveAgentMode('/dashboard', 'qa')).toBe('qa');
    expect(resolveAgentMode('/dashboard', 'config')).toBe('config');
  });

  it('退出登录立即销毁智能体会话态、访客标识与本地缓存键', () => {
    useAgentClientStore.getState().setActiveConversationId('conv-1');
    window.sessionStorage.setItem(GUEST_VISITOR_STORAGE_KEY, 'visitor-1');
    window.sessionStorage.setItem('atlas.agent.focus', '{"type":"page"}');
    useSessionStore.getState().setSession({
      id: 'u1',
      name: '测试用户',
      username: 'tester',
      employeeNo: null,
      isConfigAdmin: true,
      configVersion: 1,
      permissions: ['*'],
    } as never);
    expect(useSessionStore.getState().status).toBe('authenticated');

    useSessionStore.getState().clearSession();

    expect(useSessionStore.getState().user).toBeNull();
    expect(useSessionStore.getState().status).toBe('anonymous');
    expect(useAgentClientStore.getState().activeConversationId).toBeNull();
    for (const key of AGENT_CLIENT_STORAGE_KEYS) {
      expect(window.sessionStorage.getItem(key)).toBeNull();
    }
  });
});