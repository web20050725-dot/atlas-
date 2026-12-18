import { defineConfig, devices } from '@playwright/test';

/**
 * WP-37 真实后端 E2E 配置。
 *
 * 前置：
 *   1. 后端已连接已迁移的独立数据库并启动（默认 http://127.0.0.1:3100），
 *      并已执行 `node tests/e2e/wp37-seed.mjs`；
 *   2. 前端 dev server 以 VITE_USE_MOCK=false 启动并把 /api 代理到后端。
 */
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: /wp37.*\.spec\.ts/,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'tests/e2e/.report-wp37' }]],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'wp37-real-backend',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chromium',
        viewport: { width: 1440, height: 960 },
      },
    },
  ],
  webServer: {
    command: 'pnpm --filter @atlas/web dev --host 127.0.0.1 --port 5173',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      VITE_USE_MOCK: 'false',
      API_TARGET: process.env.WP37_API_URL ?? 'http://127.0.0.1:3100',
    },
  },
});
