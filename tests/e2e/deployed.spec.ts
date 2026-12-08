import { expect, test, type APIRequestContext } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const adminUser = process.env.ATLAS_ADMIN_USER ?? 'admin';
const adminPassword = process.env.ATLAS_ADMIN_PASSWORD ?? 'Atlas12345!';
const workerUser = process.env.ATLAS_WORKER_USER ?? 'worker01';
const workerPassword = process.env.ATLAS_WORKER_PASSWORD ?? 'Atlas12345!X';
const baseURL = process.env.ATLAS_BASE_URL ?? 'http://127.0.0.1';
const shotDir = path.join(process.cwd(), 'docs/验收/screenshots-deployed');

async function login(request: APIRequestContext, username: string, password: string) {
  const response = await request.post(`${baseURL}/api/v1/auth/login`, {
    data: { username, password, clientType: 'web' },
  });
  expect(response.ok(), `登录失败：${username}`).toBeTruthy();
  const body = (await response.json()) as { data: { csrfToken: string } };
  return body.data.csrfToken;
}

async function createTicket(request: APIRequestContext, csrfToken: string, title: string) {
  const response = await request.post(`${baseURL}/api/v1/records/office_ticket`, {
    headers: { 'x-csrf-token': csrfToken },
    data: {
      data: {
        title,
        ticket_type: 'it',
        urgency: 'urgent',
        description: '真实部署态 E2E 自动创建',
        biz_status: 'draft',
        dept: process.env.ATLAS_ACCEPT_ORG_ID ?? 'd0e76581-4630-4f37-8bc2-77b4622c5934',
      },
      submit: true,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { data: { id: string; flowStatus: string } };
}

test.beforeAll(async () => {
  fs.mkdirSync(shotDir, { recursive: true });
});

test('真实部署态：员工发起 → 管理员工作台/待办/审批 → 配置与运维页面', async ({
  page,
  browser,
}) => {
  const suffix = String(Date.now());
  const title = `验收工单：部署态 E2E ${suffix}`;
  const workerContext = await browser.newContext({ baseURL });
  const workerRequest = workerContext.request;
  const csrf = await login(workerRequest, workerUser, workerPassword);
  const created = await createTicket(workerRequest, csrf, title);
  expect(created.data.flowStatus).toBe('running');

  await page.goto('/login');
  await page.getByLabel('账号').fill(adminUser);
  await page.getByLabel('密码').fill(adminPassword);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL('**/dashboard');
  await expect(page.getByText('工作台数据加载失败')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '待我审批' })).toBeVisible();
  await page.screenshot({ path: path.join(shotDir, '01-dashboard.png'), fullPage: true });

  await page.getByRole('link', { name: '我的待办' }).click();
  await expect(page.getByText(title)).toBeVisible();
  await page.screenshot({ path: path.join(shotDir, '02-tasks.png'), fullPage: true });

  await page.getByText(title).first().click();
  await expect(page.getByRole('heading', { name: new RegExp(suffix) })).toBeVisible();
  await expect(page.getByText('审批轨迹')).toBeVisible();
  await expect(page.getByText('待处理')).toBeVisible();
  await page.screenshot({ path: path.join(shotDir, '03-task-detail.png'), fullPage: true });

  const assignee = page.getByLabel('处理人');
  if (await assignee.count()) {
    await assignee.fill(process.env.ATLAS_ADMIN_USER_ID ?? '09e58500-2d82-4af5-a986-58a8131850ba');
  }
  const deadline = page.getByLabel('截止时间');
  if (await deadline.count()) {
    await deadline.fill('2026-12-31');
  }
  await page.getByLabel('审批意见').fill('真实部署态验收通过');
  await page.getByRole('button', { name: '通过' }).click();
  await page.waitForURL('**/flow/tasks');
  await expect(page.getByText(title)).toHaveCount(0);

  await page.goto('/system/changesets');
  await expect(page.getByText('配置版本').first()).toBeVisible();
  await page.screenshot({ path: path.join(shotDir, '04-changesets.png'), fullPage: true });

  await page.goto('/system/channels');
  await expect(page.getByText('OpenClaw').first()).toBeVisible();
  await page.screenshot({ path: path.join(shotDir, '05-channels.png'), fullPage: true });

  await page.goto('/system/ops');
  await expect(page.getByText('运行监控与运维').first()).toBeVisible();
  await page.screenshot({ path: path.join(shotDir, '06-system-ops.png'), fullPage: true });

  await workerContext.close();
});
