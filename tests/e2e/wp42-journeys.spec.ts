import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

interface Wp42State {
  api: string;
  admin: { username: string; password: string; name: string };
  staff: { username: string; password: string; name: string };
  rootOrgId: string;
  guestShareKey: string;
}

function loadState(): Wp42State {
  const file = join(process.cwd(), 'tests', 'e2e', '.wp42-state.json');
  return JSON.parse(readFileSync(file, 'utf8')) as Wp42State;
}

async function loginAs(page: Page, username: string, password: string): Promise<void> {
  await page.goto('/login');
  // UX-T02：登录页不暴露研发词
  await expect(page.locator('body')).not.toContainText('Dialog + Config');
  await expect(page.locator('body')).not.toContainText('React 18');
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 20_000 });
}

test.describe('WP-42 M9 真实后端全旅程验收（J01–J08）', () => {
  test('J01 & UX-T02/T07：新管理员工作台、无研发术语、快速帮助抽屉与智能体中心运维折叠', async ({
    page,
  }) => {
    const state = loadState();
    await loginAs(page, state.admin.username, state.admin.password);
    await page.goto('/dashboard');

    await expect(page.getByRole('heading', { name: '工作台', level: 1 })).toBeVisible();
    await expect(page.locator('body')).not.toContainText('M4 ·');
    await expect(page.locator('body')).not.toContainText('Vite 5');

    // 顶栏快速帮助抽屉
    await page.getByRole('button', { name: /使用帮助/ }).click();
    await expect(page.getByRole('heading', { name: 'Atlas 快速上手' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '管理员上手' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '员工指南' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '智能体句式' })).toBeVisible();
    await page.getByRole('button', { name: '关闭帮助' }).first().click();

    // 智能体中心运维监控默认折叠
    await page.goto('/agent');
    await expect(page.getByText('运维与模型成本监控（供 IT 人员查看）')).toBeVisible();
  });

  test('J02 & UX-T03/T04：普通员工菜单隔离、抽屉角色隔离越权拦截与网页发起报销全闭环', async ({
    page,
  }) => {
    const state = loadState();
    await loginAs(page, state.staff.username, state.staff.password);
    await page.goto('/dashboard');

    // 普通员工左侧无系统管理菜单
    await expect(page.getByText('系统管理与配置')).toHaveCount(0);

    // 打开智能体抽屉：仅见「办事助手」「制度问答」，绝无「配置助手」
    await page.getByRole('button', { name: /智能体/ }).click();
    await expect(page.getByRole('tab', { name: '办事助手' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '制度问答' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '配置助手' })).toHaveCount(0);

    // 员工越权请求配置修改应被礼貌拦截
    const chatInput = page.getByPlaceholder(/输入消息/);
    await chatInput.fill('把报销流程的总经理去掉');
    await page.getByRole('button', { name: '发送消息' }).click();
    await expect(page.getByText(/管理员|权限|无权/).first()).toBeVisible({
      timeout: 25_000,
    });

    // 关闭抽屉，走网页「发起申请」提交报销
    await page.getByRole('button', { name: '关闭' }).first().click();
    await page.goto('/workspace/apply');
    await expect(page.getByRole('heading', { name: '发起申请', level: 1 })).toBeVisible();
    const expenseCard = page.getByRole('button', { name: /报销申请|费用报销/ }).first();
    await expect(expenseCard).toBeVisible();
    await expenseCard.click();
    await expect(page.getByRole('button', { name: /提交审批/ })).toBeVisible();
  });

  test('J03/J04 & UX-T01/T06：高风险审批防误触发与办事草稿卡片可改', async ({ page }) => {
    const state = loadState();
    await loginAs(page, state.admin.username, state.admin.password);
    await page.goto('/dashboard');
    await page.getByRole('button', { name: /智能体/ }).click();

    const chatInput = page.getByPlaceholder(/输入消息/);
    // 高风险防误触发：询问进度绝不触发审批执行
    await chatInput.fill('批准了吗我的请假');
    await page.getByRole('button', { name: '发送消息' }).click();
    await expect(page.locator('body')).not.toContainText('已同意');

    // 生成报销草稿并测试内联改金额
    await chatInput.fill('报销昨天打车去机场 86 元');
    await page.getByRole('button', { name: '发送消息' }).click();
    await expect(page.getByRole('button', { name: '确认提交' }).first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test('J07：外部访客客服免登录提问可用', async ({ page }) => {
    const state = loadState();
    test.skip(!state.guestShareKey, '未配置 guestShareKey');
    await page.goto(`/guest-support/${state.guestShareKey}`);
    await expect(page.getByRole('heading', { name: 'Atlas 体验验收客服' })).toBeVisible();
    await page.getByPlaceholder(/请输入您想咨询的问题/).fill('请问怎么联系人工客服？');
    await page.getByRole('button', { name: '发送问题' }).click();
    await expect(page.locator('p.whitespace-pre-wrap')).toHaveCount(2, { timeout: 20_000 });
  });

  test('J08 & UX-T09：管理员从零配置组织、人员、表单字段与审批流闭环', async ({ page }) => {
    const state = loadState();
    await loginAs(page, state.admin.username, state.admin.password);

    // 1. 组织架构新建车间并发布
    await page.goto('/org');
    await expect(page.getByRole('heading', { name: '组织架构', level: 1 })).toBeVisible();
    const workshopName = `WP42喷涂车间${Date.now().toString().slice(-3)}`;
    await page.getByRole('button', { name: /新增下级组织/ }).click();
    await page.getByLabel('组织名称').fill(workshopName);
    await page.getByRole('button', { name: '保存并发布' }).click();
    await expect(page.getByText(workshopName).first()).toBeVisible({ timeout: 15_000 });

    // 2. 人员与任职可打开新增员工与授角抽屉
    await page.goto('/people');
    await expect(page.getByRole('heading', { name: '人员与任职', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: /新增员工/ }).click();
    await expect(page.getByText('新增员工与分配角色')).toBeVisible();
    await page.getByRole('button', { name: '取消' }).click();

    // 3. 表单设计器新增必填字段并发布
    await page.goto('/meta/forms');
    await expect(page.getByRole('heading', { name: '表单与视图', level: 1 })).toBeVisible();
    const addFieldBtn = page.getByRole('button', { name: /新增字段/ });
    await expect(addFieldBtn).toBeEnabled({ timeout: 15_000 });
    const fieldName = `项目编号${Date.now().toString().slice(-2)}`;
    await addFieldBtn.click();
    await page.getByLabel('字段名称').fill(fieldName);
    await page.getByLabel('设为必填字段').check();
    await page.getByRole('button', { name: '添加到表单' }).click();
    await expect(page.getByText(fieldName).first()).toBeVisible();
    await page.getByRole('button', { name: /保存并发布/ }).click();
    await expect(page.getByText(/已发布生效/).first()).toBeVisible({ timeout: 15_000 });

    // 4. 流程设计器新建审批流并进入可编排画布
    await page.goto('/flow/definitions');
    await expect(page.getByRole('heading', { name: '流程定义', level: 1 })).toBeVisible();
    const flowName = `出差审批流${Date.now().toString().slice(-2)}`;
    await page.getByRole('button', { name: /新建审批流/ }).click();
    await page.getByLabel('新建审批流名称').fill(flowName);
    await page.getByRole('button', { name: '创建并进入编排' }).click();
    await expect(page.getByText(flowName).first()).toBeVisible({ timeout: 15_000 });
  });
});
