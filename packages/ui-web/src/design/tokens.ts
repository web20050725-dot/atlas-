/**
 * JS 侧设计 Token，供 ECharts、Canvas 等无法直接读取 CSS Variables 的场景使用。
 * 数值与 apps/web/src/styles/globals.css 同名 CSS Variables 保持一致。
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

export const atlasTailwindPreset = {
  theme: {
    extend: {
      colors: {
        canvas: 'var(--atlas-canvas)',
        surface: 'var(--atlas-surface)',
        primary: {
          DEFAULT: 'var(--atlas-primary)',
          foreground: 'var(--atlas-primary-foreground)',
        },
        ink: {
          DEFAULT: 'var(--atlas-ink)',
          2: 'var(--atlas-ink-2)',
          3: 'var(--atlas-ink-3)',
        },
        line: 'var(--atlas-line)',
        muted: 'var(--atlas-muted)',
        success: 'var(--atlas-success)',
        warning: 'var(--atlas-warning)',
        danger: 'var(--atlas-danger)',
      },
      borderRadius: {
        card: 'var(--atlas-radius-card)',
        control: 'var(--atlas-radius-control)',
      },
      boxShadow: {
        card: 'var(--atlas-shadow-card)',
      },
    },
  },
} as const;
