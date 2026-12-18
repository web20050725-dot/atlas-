import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';

const STATE_FILE = join(process.cwd(), 'tests', 'e2e', '.wp37-state.json');

export interface Wp37State {
  api: string;
  admin: { username: string; password: string; name: string };
  adminId: string;
  rootOrgId: string;
  publicFormShareKey: string;
  guestShareKey: string;
  inventory: { warehouseA: string; warehouseB: string; materialId: string };
  hr: {
    groupId: string;
    groupTitle: string;
    shiftId: string;
    leaveTypeId: string;
    leaveTypeTitle: string;
    planId: string;
  };
}

export function readState(): Wp37State {
  return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as Wp37State;
}

/** 使用真实种子管理员通过登录页登录，等待会话恢复并离开登录页。 */
export async function loginAsWp37Admin(page: Page): Promise<void> {
  const state = readState();
  await page.goto('/login');
  await page.locator('#username').fill(state.admin.username);
  await page.locator('#password').fill(state.admin.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000 });
  await expect(page.locator('body')).not.toContainText('登录 Atlas');
}

/** 校验页面主标题可见，并确保没有落入 403/404 占位页。 */
export async function expectPageTitle(page: Page, title: string): Promise<void> {
  await expect(page.getByRole('heading', { name: title, level: 1 }).first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator('body')).not.toContainText('页面不存在');
  await expect(page.locator('body')).not.toContainText('无权访问');
}
