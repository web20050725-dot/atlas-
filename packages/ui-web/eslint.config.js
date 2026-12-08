import { createConfig } from '@atlas/eslint-config';

export default [
  ...createConfig({ react: true }),
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      // 组件库需要同时导出工具函数与组件，不适用应用层的 Fast Refresh 约束。
      'react-refresh/only-export-components': 'off',
    },
  },
];
