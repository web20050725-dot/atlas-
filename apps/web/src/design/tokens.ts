/**
 * JS 侧设计 Token，供 ECharts、Canvas 等无法直接读取 CSS Variables 的场景使用。
 * 数值必须与 styles/globals.css 中同名 CSS Variables 保持一致。
 */
export const designTokens = {
  color: {
    primary: '#2F6BFF',
    primaryForeground: '#FFFFFF',
    canvas: '#F5F7FB',
    surface: '#FFFFFF',
    ink: '#111827',
    ink2: '#4B5563',
    ink3: '#9CA3AF',
    line: '#E5E7EB',
    muted: '#F3F4F6',
    success: '#16A34A',
    warning: '#D97706',
    danger: '#DC2626',
  },
  radius: {
    card: '14px',
    control: '10px',
  },
  shadow: {
    card: '0 8px 24px rgba(17, 24, 39, 0.06)',
  },
} as const;
