import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

/**
 * 生成 Atlas 统一的 ESLint 9 扁平配置。
 * @param {{ react?: boolean }} options React 项目开启 Hooks 与 Refresh 规则。
 */
export function createConfig({ react = false } = {}) {
  const configs = [
    {
      ignores: [
        'dist/**',
        'coverage/**',
        'node_modules/**',
        '.turbo/**',
        'public/mockServiceWorker.js',
        'playwright-report/**',
        'test-results/**',
      ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      files: ['**/*.{ts,tsx}'],
      languageOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        globals: {
          ...globals.node,
          ...(react ? globals.browser : {}),
        },
      },
      rules: {
        'no-console': ['error', { allow: ['warn', 'error'] }],
        'no-undef': 'off',
        'no-var': 'error',
        eqeqeq: ['error', 'always'],
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/no-non-null-assertion': 'error',
        '@typescript-eslint/no-unused-vars': [
          'error',
          { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
        ],
      },
    },
  ];

  if (react) {
    configs.push({
      files: ['**/*.{ts,tsx}'],
      plugins: {
        'react-hooks': reactHooks,
        'react-refresh': reactRefresh,
      },
      rules: {
        'react-hooks/rules-of-hooks': 'error',
        'react-hooks/exhaustive-deps': 'error',
        'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      },
    });
  }

  return configs;
}
