import { expect, test } from '@playwright/test';
import { expectPageTitle, loginAsWp37Admin, readState } from './wp37-helpers';

test.describe('WP-37 M8 真实后端 E2E', () => {
  test('轻量 CRM：录入线索 → 查重 → 转化为客户 → 业绩看板', async ({ page }) => {
    await loginAsWp37Admin(page);
    await page.goto('/crm');
    await expectPageTitle(page, '轻量 CRM');

    await page.getByPlaceholder('线索名称 *').fill('WP37 华东制造线索');
    await page.getByPlaceholder('公司名称', { exact: true }).fill('华东制造有限公司');
    await page.getByPlaceholder('联系人', { exact: true }).fill('张经理');
    await page.getByPlaceholder('联系电话', { exact: true }).fill('13900002222');
    await page.getByRole('button', { name: '保存线索' }).click();
    await expect(page.getByText('线索已录入').first()).toBeVisible({ timeout: 15_000 });

    const leadRow = page.locator('tr', { hasText: 'WP37 华东制造线索' });
    await expect(leadRow).toBeVisible();

    // 查重命中刚录入的线索
    await page.getByPlaceholder('客户/公司名称').fill('华东制造有限公司');
    await page.getByRole('button', { name: '开始查重' }).click();
    await expect(page.getByText(/WP37 华东制造线索/).first()).toBeVisible({ timeout: 15_000 });

    // 转化为客户与初始商机
    await leadRow.getByRole('button', { name: '转化为客户' }).click();
    await expect(page.getByText('线索已转化为客户并创建初始商机').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(leadRow.getByText('已转化').first()).toBeVisible();

    // 客户公海池与业绩看板
    await page.getByRole('button', { name: '客户公海池' }).click();
    await expect(page.getByText('华东制造有限公司').first()).toBeVisible({ timeout: 15_000 });

    await page.goto('/crm/performance');
    await expectPageTitle(page, '销售业绩看板');
    await expect(page.getByText(/销售漏斗|业绩排行/).first()).toBeVisible();
  });

  test('HR 考勤：定位打卡 → 月度统计 → 假期余额发放与只追加流水', async ({ page }) => {
    const { adminId, hr } = readState();
    await loginAsWp37Admin(page);
    await page.goto('/hr/attendance');
    await expectPageTitle(page, 'HR 考勤绩效');
    await expect(page.getByText('插件状态：')).toBeVisible();
    await expect(page.getByText('已启用').first()).toBeVisible();

    // 打卡
    const groupSelect = page
      .locator('select')
      .filter({ has: page.locator('option', { hasText: hr.groupTitle }) })
      .first();
    await groupSelect.selectOption({ label: hr.groupTitle });
    await page.getByPlaceholder('纬度，例如 22.5431').fill('22.5431');
    await page.getByPlaceholder('经度，例如 114.0579').fill('114.0579');
    await page.getByRole('button', { name: '立即打卡' }).click();
    await expect(page.getByText(/打卡成功：/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('WP37 验收管理员').first()).toBeVisible({ timeout: 15_000 });

    // 假期余额发放
    // 第 2 个「员工用户 ID」属于假期余额发放表单（第 1 个属于排班表单）。
    await page.getByPlaceholder('员工用户 ID', { exact: true }).nth(1).fill(adminId);
    const leaveTypeSelect = page
      .locator('select')
      .filter({ has: page.locator('option', { hasText: hr.leaveTypeTitle }) })
      .first();
    await leaveTypeSelect.selectOption({ label: hr.leaveTypeTitle });
    await page.getByPlaceholder('发放天数').fill('5');
    await page.getByRole('button', { name: '发放假期余额' }).click();
    await expect(page.getByText(/发放成功：/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('cell', { name: hr.leaveTypeTitle }).first()).toBeVisible();
    await expect(page.getByRole('cell', { name: 'grant', exact: true }).first()).toBeVisible();
  });

  test('HR 绩效：发布考核计划生成考核单并完成自评 → 终评 → 归档', async ({ page }) => {
    await loginAsWp37Admin(page);
    await page.goto('/hr/performance');
    await expectPageTitle(page, 'HR 考勤绩效');
    await expect(page.getByText('绩效考核计划')).toBeVisible();

    const planRow = page.locator('tr', { hasText: '2026年12月绩效考核' });
    await expect(planRow).toBeVisible({ timeout: 15_000 });
    await planRow.getByRole('button', { name: '发布计划' }).click();
    await expect(page.getByText(/考核计划已发布，生成 \d+ 张考核单/)).toBeVisible({
      timeout: 15_000,
    });

    const evalRow = page
      .locator('tr', { hasText: 'WP37 验收管理员' })
      .filter({ hasText: '待自评' })
      .first();
    await expect(evalRow).toBeVisible({ timeout: 15_000 });

    // 自评
    await evalRow.getByRole('button', { name: '自评' }).click();
    await page.getByPlaceholder('评分（0-100）').fill('92');
    await page.getByPlaceholder('评语（可选）').fill('完成 WP37 验收');
    await page.getByRole('button', { name: '确认提交' }).click();
    await expect(page.getByText('考核单已更新').first()).toBeVisible({ timeout: 15_000 });
    await expect(
      page.locator('tr', { hasText: 'WP37 验收管理员' }).filter({ hasText: '待主管终评' }).first(),
    ).toBeVisible();

    // 主管终评
    const selfSubmittedRow = page
      .locator('tr', { hasText: 'WP37 验收管理员' })
      .filter({ hasText: '待主管终评' })
      .first();
    await selfSubmittedRow.getByRole('button', { name: '主管终评' }).click();
    await page.getByPlaceholder('评分（0-100）').fill('88');
    await page.getByRole('button', { name: '确认提交' }).click();
    await expect(page.getByText('考核单已更新').first()).toBeVisible({ timeout: 15_000 });

    // 归档
    const reviewedRow = page
      .locator('tr', { hasText: 'WP37 验收管理员' })
      .filter({ hasText: '已终评' })
      .first();
    await reviewedRow.getByRole('button', { name: '归档' }).click();
    await expect(page.getByText('考核单已归档').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('已归档').first()).toBeVisible();

    // 部门绩效分布（仅已归档）
    await expect(page.getByText('归档考核单', { exact: true })).toBeVisible();
    await expect(page.getByText('部门绩效分布统计')).toBeVisible();
  });

  test('M8 全部电脑端页面可访问且无路由报错', async ({ page }) => {
    await loginAsWp37Admin(page);
    const pages: Array<[string, string]> = [
      ['/crm', '轻量 CRM'],
      ['/crm/performance', '销售业绩看板'],
      ['/hr/attendance', 'HR 考勤绩效'],
      ['/hr/performance', 'HR 考勤绩效'],
    ];
    for (const [path, title] of pages) {
      await page.goto(path);
      await expectPageTitle(page, title);
    }
  });
});
