import { expect, test } from '@playwright/test';
import { expectPageTitle, loginAsWp37Admin, readState } from './wp37-helpers';

test.describe('WP-37 M7 真实后端 E2E', () => {
  test('库存调拨与安全库存预警：UI 执行调拨并触发低库存预警', async ({ page }) => {
    const { inventory } = readState();
    await loginAsWp37Admin(page);
    await page.goto('/inventory');
    await expectPageTitle(page, '库存台账');
    await expect(page.getByRole('heading', { name: '库存余额', level: 3 })).toBeVisible();

    // 调拨：仓库 A 100 → 调拨 20 到仓库 B
    await page.getByPlaceholder('调拨数量').fill('20');
    await page.getByPlaceholder('调出仓库 ID').fill(inventory.warehouseA);
    await page.getByPlaceholder('调入仓库 ID').fill(inventory.warehouseB);
    await page.locator('input[placeholder="物料 ID"]').first().fill(inventory.materialId);
    await page.getByRole('button', { name: /执行调拨/ }).click();
    await expect(page.getByText('调拨完成，已生成调拨出/入库流水').first()).toBeVisible();
    await expect(page.getByText('调拨出库').first()).toBeVisible();
    await expect(page.getByText('调拨入库').first()).toBeVisible();

    // 安全库存：仓库 A 当前 80，低于下限 100 → 预警
    await page.getByPlaceholder('仓库 ID（留空=全部仓库）').fill(inventory.warehouseA);
    await page.getByPlaceholder('物料 ID（必填）').fill(inventory.materialId);
    await page.getByPlaceholder('安全库存下限').fill('100');
    await page.getByPlaceholder('安全库存上限').fill('200');
    await page.getByRole('button', { name: /保存安全库存配置/ }).click();
    await expect(page.getByText('安全库存配置已保存').first()).toBeVisible();
    await expect(page.getByText(/当前库存预警（1）/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('低于安全下限').first()).toBeVisible();
  });

  test('协同办公：公告、汇报、日程、项目、文档库五页交互打通', async ({ page }) => {
    await loginAsWp37Admin(page);

    // 公告
    await page.goto('/collab/announcements');
    await expectPageTitle(page, '公告');
    await page.getByPlaceholder('公告标题').fill('WP37 验收公告');
    await page.getByPlaceholder('公告正文').fill('协同办公公告发布链路验收');
    await page.getByRole('button', { name: '发布公告' }).click();
    await expect(page.getByText('WP37 验收公告').first()).toBeVisible({ timeout: 15_000 });

    // 汇报
    await page.goto('/collab/reports');
    await expectPageTitle(page, '汇报');
    await page.getByPlaceholder('标题（可选，默认自动生成）').fill('WP37 验收日报');
    await page.getByPlaceholder('列出今日完成的关键事项').fill('完成协同办公真实后端联调');
    await page.getByPlaceholder('列出明日优先事项').fill('执行全量回归');
    await page.getByPlaceholder('汇报正文（可补充详细说明）').fill('WP37 E2E 汇报正文');
    await page.getByRole('button', { name: /提交汇报/ }).click();
    await expect(page.getByText('WP37 验收日报').first()).toBeVisible({ timeout: 15_000 });

    // 日程
    await page.goto('/collab/schedules');
    await expectPageTitle(page, '日程');
    await page.getByPlaceholder('日程标题').fill('WP37 验收评审会');
    await page.getByPlaceholder('地点（可选）').fill('3F 会议室');
    await page.getByRole('button', { name: '创建日程' }).click();
    await expect(page.getByText('日程已创建').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('WP37 验收评审会').first()).toBeVisible();

    // 项目
    await page.goto('/collab/projects');
    await expectPageTitle(page, '轻量项目');
    await page.getByRole('button', { name: /新建/ }).click();
    await page.getByPlaceholder('项目编码（唯一）').fill('WP37E2E');
    await page.getByPlaceholder('项目名称').fill('WP37 验收项目');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.getByText('项目已创建').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('WP37 验收项目').first()).toBeVisible();

    // 文档库
    await page.goto('/collab/docs');
    await expectPageTitle(page, '文档库');
    await page.getByPlaceholder('新空间名称').fill('WP37 文档空间');
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await expect(page.getByText('文档空间已创建').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('WP37 文档空间').first()).toBeVisible();
  });

  test('M7 全部电脑端页面可访问且无路由报错', async ({ page }) => {
    await loginAsWp37Admin(page);
    const pages: Array<[string, string]> = [
      ['/inventory', '库存台账'],
      ['/collab/announcements', '公告'],
      ['/collab/reports', '汇报'],
      ['/collab/schedules', '日程'],
      ['/collab/projects', '轻量项目'],
      ['/collab/docs', '文档库'],
      ['/system/channels', '通道与绑定'],
    ];
    for (const [path, title] of pages) {
      await page.goto(path);
      await expectPageTitle(page, title);
    }
  });
});
