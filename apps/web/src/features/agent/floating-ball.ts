import type { AgentMode, FloatingBallConfig } from './api';

export const DEFAULT_FLOATING_BALL: FloatingBallConfig = {
  enabled: false,
  label: 'AI 助手',
  mode: 'auto',
  hiddenPaths: [],
};

/** WP-29：按路径前缀判断是否隐藏悬浮球；'/' 仅隐藏根路径本身。 */
export function isFloatingBallHidden(pathname: string, hiddenPaths: string[]): boolean {
  return hiddenPaths.some((hidden) => {
    const normalized = hidden.trim().replace(/\/+$/, '') || '/';
    if (normalized === '/') return pathname === '/';
    return pathname === normalized || pathname.startsWith(`${normalized}/`);
  });
}

export function shouldShowFloatingBall(config: FloatingBallConfig, pathname: string): boolean {
  if (!config.enabled) return false;
  return !isFloatingBallHidden(pathname, config.hiddenPaths);
}

/** 默认按页面自动决定会话模式；悬浮球可强制覆盖为 qa/action/config。 */
export function resolveAgentMode(pathname: string, override: 'auto' | AgentMode = 'auto'): AgentMode {
  if (override !== 'auto') return override;
  if (
    pathname.startsWith('/meta') ||
    pathname.startsWith('/flow/definitions') ||
    pathname.startsWith('/automation') ||
    pathname.startsWith('/templates') ||
    pathname.startsWith('/studio/chat')
  ) {
    return 'config';
  }
  return 'action';
}