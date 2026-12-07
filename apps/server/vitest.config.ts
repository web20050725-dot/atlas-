import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // 数据库集成用例共享同一个测试库，串行执行避免互相 truncate。
    fileParallelism: false,
  },
});
