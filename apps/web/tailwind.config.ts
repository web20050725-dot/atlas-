import type { Config } from 'tailwindcss';
import animate from 'tailwindcss-animate';

export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{ts,tsx}', '../../packages/ui-web/src/**/*.{ts,tsx}'],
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
      fontFamily: {
        sans: ['Inter', 'PingFang SC', 'Microsoft YaHei', 'sans-serif'],
      },
    },
  },
  plugins: [animate],
} satisfies Config;
