import { expect, test } from '@playwright/test';

test.describe('H5 OpenClaw 一次性短链', () => {
  test('移动端查看待办并通过审批', async ({ page }) => {
    await page.goto('/h5/claw-token');

    await expect(page.getByRole('heading', { name: '冲压车间模具采购申请' })).toBeVisible();
    await expect(page.getByText('总经理审批')).toBeVisible();

    await page.getByLabel('审批意见').fill('H5 E2E 通过');
    await page.getByRole('button', { name: '通过', exact: true }).click();
    await expect(page.getByText('已通过该待办', { exact: true })).toBeVisible();
  });

  test('无效短链显示一次性链接失效提示', async ({ page }) => {
    await page.goto('/h5/expired-token');
    await expect(page.getByText('链接已失效或无权访问', { exact: true })).toBeVisible();
    await expect(page.getByText(/5 分钟内有效/)).toBeVisible();
  });
});
