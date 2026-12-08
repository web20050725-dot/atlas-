import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const packages = path.resolve(process.cwd(), '../../packages');

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@atlas\/shared-types$/, replacement: `${packages}/shared-types/src/index.ts` },
      { find: /^@atlas\/ui-web$/, replacement: `${packages}/ui-web/src/index.ts` },
      { find: /^@atlas\/form-core$/, replacement: `${packages}/form-core/src/index.ts` },
      { find: /^@atlas\/flow-core$/, replacement: `${packages}/flow-core/src/index.ts` },
      { find: /^@atlas\/expr$/, replacement: `${packages}/expr/src/index.ts` },
      { find: /^@\//, replacement: `${path.resolve(process.cwd(), 'src')}/` },
    ],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
