import { expect, test } from '@playwright/test';
import { login } from './support';

test.describe('电脑端 P0 主流程', () => {
  test('错误密码被拦截，正确账号进入工作台', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('账号').fill('admin');
    await page.getByLabel('密码').fill('wrong-password');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page.getByText('账号或密码错误').first()).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);

    await page.getByLabel('密码').fill('atlas123');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: '工作台' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '待我审批' })).toBeVisible();
  });

  test('待办列表进入详情并通过审批', async ({ page }) => {
    await login(page);
    await page.goto('/flow/tasks');
    await expect(page.getByRole('heading', { name: '我的待办' })).toBeVisible();

    await page.getByText('冲压车间模具采购申请', { exact: true }).click();
    await expect(page).toHaveURL(/\/flow\/tasks\/task-2$/);
    await expect(page.getByRole('heading', { name: '冲压车间模具采购申请' })).toBeVisible();
    await expect(page.getByText('当前节点：总经理审批')).toBeVisible();

    await page.getByLabel('审批意见').fill('E2E 通过');
    await page.getByRole('button', { name: '通过', exact: true }).click();
    await expect(page).toHaveURL(/\/flow\/tasks$/);
    await expect(page.getByText('已通过该任务')).toBeVisible();
  });

  test('配置版本页发布变更集并推进版本', async ({ page }) => {
    await login(page);
    await page.goto('/system/changesets');
    await expect(page.getByRole('heading', { name: '配置版本' })).toBeVisible();
    await expect(page.getByText('采购审批流：总经理节点超时提醒', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: '发布', exact: true }).first().click();
    await expect(page.getByText(/已发布「采购审批流：总经理节点超时提醒」/)).toBeVisible();
  });

  test('配置对话生成变更集，确认发布后才生效', async ({ page }) => {
    await login(page);
    await page.goto('/studio/chat');
    await expect(page.getByRole('heading', { name: '配置对话工作台' })).toBeVisible();
    await expect(page.getByText('当前上下文：流程 费用报销审批流')).toBeVisible();

    await page
      .getByPlaceholder('输入消息，Enter 发送，Shift+Enter 换行')
      .fill('采购 5000 元以下别给总经理批');
    await page.getByRole('button', { name: '发送消息' }).click();

    await expect(page.getByText('采购 5000 元以下不经过总经理', { exact: true })).toBeVisible();
    await expect(page.getByText('未发布', { exact: true })).toBeVisible();
    await expect(page.getByText('影响记录 12')).toBeVisible();

    await page.getByRole('button', { name: '确认发布', exact: true }).click();
    await expect(page.getByText('配置已发布，相关页面刷新后生效。')).toBeVisible();
  });

  test('运行监控页展示授权、指标与备份入口', async ({ page }) => {
    await login(page);
    await page.goto('/system/ops');
    await expect(page.getByRole('heading', { name: '运行监控与运维' })).toBeVisible();
    await expect(page.getByText('在线用户', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('离线授权', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /立即备份/ })).toBeVisible();
  });
});
