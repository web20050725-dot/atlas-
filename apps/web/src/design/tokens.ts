/**
 * JS 侧设计 Token，供 ECharts、Canvas 等无法直接读取 CSS Variables 的场景使用。
 * 数值必须与 styles/globals.css 中同名 CSS Variables 保持一致。
 */
export type ThemeMode = 'light' | 'dark';

export const lightDesignTokens = {
  color: {
    primary: '#18191C',
    primaryForeground: '#FFFFFF',
    canvas: '#EBEDEF',
    surface: '#FFFFFF',
    ink: '#18191C',
    ink2: '#52555C',
    ink3: '#8A8F98',
    line: '#E2E4E8',
    muted: '#ECEEF0',
    success: '#108C4A',
    warning: '#D97706',
    danger: '#DC2626',
  },
  radius: {
    card: '20px',
    control: '10px',
  },
  shadow: {
    card: 'inset 0 1px 0 0 rgba(255, 255, 255, 0.92), 0 8px 28px -6px rgba(24, 25, 28, 0.05), 0 2px 8px -2px rgba(24, 25, 28, 0.03)',
  },
} as const;

export const darkDesignTokens = {
  color: {
    primary: '#4E83FD',
    primaryForeground: '#FFFFFF',
    canvas: '#141517',
    surface: '#1F2125',
    ink: '#EBECEF',
    ink2: '#9CA3AF',
    ink3: '#6E7480',
    line: '#2E3138',
    muted: '#282B30',
    success: '#22C55E',
    warning: '#F59E0B',
    danger: '#F87171',
  },
  radius: {
    card: '12px',
    control: '8px',
  },
  shadow: {
    card: '0 2px 10px rgba(0, 0, 0, 0.32)',
  },
} as const;

export const designTokens = lightDesignTokens;

export function getDesignTokens(mode: ThemeMode) {
  return mode === 'dark' ? darkDesignTokens : lightDesignTokens;
}
