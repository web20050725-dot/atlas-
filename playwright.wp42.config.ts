import { defineConfig, devices } from '@playwright/test';

/**
 * WP-42 M9 真实后端全旅程（J01–J08）验收配置。
 *
 * 支持两种模式：
 * 1. 远程已部署测试站：设置 `ATLAS_BASE_URL=http://<host>:<port>`，不启动本地 Vite；
 * 2. 本地真实后端联调：不设 `ATLAS_BASE_URL`，设置 `WP42_API_URL=http://127.0.0.1:3100`，
 *    自动以 `VITE_USE_MOCK=false` 拉起前端并代理至真实后端。
 */
const remoteBaseUrl = process.env.ATLAS_BASE_URL?.trim();

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: /wp42.*\.spec\.ts/,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'tests/e2e/.report-wp42' }]],
  use: {
    baseURL: remoteBaseUrl || 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'wp42-real-backend',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chromium',
        viewport: { width: 1280, height: 860 },
      },
    },
  ],
  ...(remoteBaseUrl
    ? {}
    : {
        webServer: {
          command: 'pnpm --filter @atlas/web dev --host 127.0.0.1 --port 5173',
          url: 'http://127.0.0.1:5173',
          reuseExistingServer: false,
          timeout: 120_000,
          env: {
            VITE_USE_MOCK: 'false',
            API_TARGET: process.env.WP42_API_URL ?? 'http://127.0.0.1:3100',
          },
        },
      }),
});
