/**
 * JS 侧设计 Token，供 ECharts、Canvas 等无法直接读取 CSS Variables 的场景使用。
 * 数值与 apps/web/src/styles/globals.css 同名 CSS Variables 保持一致。
 */
export const designTokens = {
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
