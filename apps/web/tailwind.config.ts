import type { Config } from 'tailwindcss';
import animate from 'tailwindcss-animate';

const rgb = (name: string) => `rgb(var(${name}) / <alpha-value>)`;

export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{ts,tsx}', '../../packages/ui-web/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: rgb('--atlas-canvas-rgb'),
        surface: rgb('--atlas-surface-rgb'),
        primary: {
          DEFAULT: rgb('--atlas-primary-rgb'),
          foreground: rgb('--atlas-primary-foreground-rgb'),
        },
        ink: {
          DEFAULT: rgb('--atlas-ink-rgb'),
          2: rgb('--atlas-ink-2-rgb'),
          3: rgb('--atlas-ink-3-rgb'),
        },
        line: rgb('--atlas-line-rgb'),
        muted: rgb('--atlas-muted-rgb'),
        success: rgb('--atlas-success-rgb'),
        warning: rgb('--atlas-warning-rgb'),
        danger: rgb('--atlas-danger-rgb'),
      },
      borderRadius: {
        card: 'var(--atlas-radius-card)',
        control: 'var(--atlas-radius-control)',
      },
      boxShadow: {
        card: 'var(--atlas-shadow-card)',
      },
      fontFamily: {
        sans: [
          'Plus Jakarta Sans',
          'PingFang SC',
          'Hiragino Sans GB',
          'Microsoft YaHei',
          'sans-serif',
        ],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
  plugins: [animate],
} satisfies Config;
