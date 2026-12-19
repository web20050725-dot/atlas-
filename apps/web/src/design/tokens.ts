/**
 * JS 侧设计 Token，供 ECharts、Canvas 等无法直接读取 CSS Variables 的场景使用。
 * 数值必须与 styles/globals.css 中同名 CSS Variables 保持一致。
 */
export type ThemeMode = 'light' | 'dark';

export const lightDesignTokens = {
  color: {
    primary: '#3370FF',
    primaryForeground: '#FFFFFF',
    canvas: '#F5F6F8',
    surface: '#FFFFFF',
    ink: '#1F2329',
    ink2: '#646A73',
    ink3: '#8F959E',
    line: '#E5E6EB',
    muted: '#F2F3F5',
    success: '#00B42A',
    warning: '#FF7D00',
    danger: '#F54A45',
  },
  radius: {
    card: '12px',
    control: '8px',
  },
  shadow: {
    card: '0 1px 2px rgba(31, 35, 41, 0.04), 0 4px 16px rgba(31, 35, 41, 0.04)',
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
