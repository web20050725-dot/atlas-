import { defineConfig, devices } from '@playwright/test';

/**
 * WP-27 E2E 基线。
 *
 * 默认用 VITE_USE_MOCK=true 启动前端，保证 E2E 在没有后端、数据库和
 * Redis 的开发机上也能稳定覆盖 P0 交互路径；真实部署验收由
 * deploy/scripts/verify-deployment.sh 与后续验收机执行。
 */
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'tests/e2e/.report' }]],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop-chromium',
      testIgnore: [/h5\.spec\.ts/, /wp37.*\.spec\.ts/, /wp42.*\.spec\.ts/, /deployed\.spec\.ts/],
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chromium',
        viewport: { width: 1440, height: 960 },
      },
    },
    {
      name: 'h5-chromium',
      testMatch: /h5\.spec\.ts/,
      use: { ...devices['Pixel 7'], channel: 'chromium' },
    },
  ],
  webServer: {
    command: 'pnpm --filter @atlas/web dev --host 127.0.0.1',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      VITE_USE_MOCK: 'true',
    },
  },
});
