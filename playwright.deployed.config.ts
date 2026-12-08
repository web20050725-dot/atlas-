import { defineConfig, devices } from '@playwright/test';

/**
 * 真实部署态验收配置。
 * 使用已安装的 Atlas 栈（默认 http://127.0.0.1），不启动 MSW、不拉起 webServer。
 */
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: /deployed\.spec\.ts/,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report/deployed', open: 'never' }]],
  use: {
    baseURL: process.env.ATLAS_BASE_URL ?? 'http://127.0.0.1',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 960 },
  },
  projects: [{ name: 'deployed-chromium', use: { ...devices['Desktop Chrome'] } }],
});
