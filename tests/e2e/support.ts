import { expect, type Page } from '@playwright/test';

export const DEMO_USERNAME = 'admin';
export const DEMO_PASSWORD = 'atlas123';

/** 统一走真实登录表单，避免测试绕过路由守卫和会话状态。 */
export async function login(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('账号').fill(DEMO_USERNAME);
  await page.getByLabel('密码').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { name: '工作台' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '待我审批' })).toBeVisible();
}
