import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // 数据库集成用例共享同一个测试库，串行执行避免互相 truncate。
    fileParallelism: false,
    // 集成用例跑在远程/容器 PostgreSQL 上时单条请求延迟更高，统一放宽单测与钩子超时。
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
