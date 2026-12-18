import { expect, test } from '@playwright/test';
import { expectPageTitle, loginAsWp37Admin, readState } from './wp37-helpers';

test.describe('WP-37 M6 真实后端 E2E', () => {
  test('MCP 网关：签发个人密钥并吊销', async ({ page }) => {
    await loginAsWp37Admin(page);
    await page.goto('/system/mcp');
    await expectPageTitle(page, 'MCP 网关');
    await expect(page.getByText('API 密钥（')).toBeVisible();

    const keyName = `WP37 E2E 密钥 ${Date.now()}`;
    await page.getByPlaceholder('例如：Claude Desktop 个人密钥').fill(keyName);
    await page.getByRole('button', { name: '签发密钥' }).click();
    await expect(page.getByText('新令牌仅展示这一次，请立即复制保存')).toBeVisible();
    await expect(page.locator('code').filter({ hasText: /^mk_live_/ })).toBeVisible();
    await page.getByRole('button', { name: '我已保存' }).click();

    const row = page.locator('tr', { hasText: keyName });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: '吊销' }).click();
    await expect(page.getByText('密钥已吊销').first()).toBeVisible();
    await expect(row.getByRole('button', { name: '吊销' })).toHaveCount(0);
  });

  test('对话出图：悬浮球问数返回结构化图表并由 EChart 渲染', async ({ page }) => {
    await loginAsWp37Admin(page);
    await page.goto('/dashboard');

    const ball = page.getByTestId('agent-floating-ball');
    await expect(ball).toBeVisible();
    await ball.click();
    await expect(page.getByRole('heading', { name: 'Atlas 智能体' })).toBeVisible();

    const input = page.getByPlaceholder(/输入消息，Enter 发送/);
    await expect(input).toBeEnabled();
    await input.fill('统计近 7 天各产线合格率并画柱状图');
    await page.getByRole('button', { name: '发送消息' }).click();

    await expect(page.getByText(/A线 95%/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/B线 80%/)).toBeVisible();
    await expect(page.locator('[aria-label*="合格率"]').first()).toBeVisible();
    await expect(page.locator('canvas, svg').first()).toBeVisible();
    await expect(page.getByText('受数据权限约束').first()).toBeVisible();
  });

  test('访客客服：配置页可用，公开免登录页可提问并收到回答', async ({ page }) => {
    const state = readState();
    await loginAsWp37Admin(page);
    await page.goto('/agent/guest-support');
    await expectPageTitle(page, '访客 AI 客服');
    await expect(page.getByText('已开启').first()).toBeVisible();
    await expect(page.getByText(`/guest-support/${state.guestShareKey}`)).toBeVisible();

    await page.goto(`/guest-support/${state.guestShareKey}`);
    await expect(page.getByRole('heading', { name: 'Atlas 对外客服' })).toBeVisible();
    await expect(page.getByText('您好，我是 Atlas 智能客服，请问有什么可以帮您？')).toBeVisible();

    const question = '请问如何联系人工客服？';
    await page.getByPlaceholder(/请输入您想咨询的问题/).fill(question);
    await page.getByRole('button', { name: '发送问题' }).click();
    await expect(page.getByText(question, { exact: true })).toBeVisible();
    // 页面初始有欢迎语，提交后消息列表为「用户问题 + 客服回答」两条（无 LLM Key 时也会返回确定性降级文案）。
    await expect(page.locator('p.whitespace-pre-wrap')).toHaveCount(2, { timeout: 20_000 });
    const answer = page.locator('p.whitespace-pre-wrap').last();
    await expect(answer).not.toBeEmpty();
    await expect(answer).not.toHaveText(question);
  });

  test('公开表单：免登访问、口令校验、字段填写与提交成功', async ({ page }) => {
    const state = readState();
    await page.goto(`/public-form/${state.publicFormShareKey}`);
    await expect(page.getByRole('heading', { name: '供应商反馈表' })).toBeVisible();
    await expect(page.getByText('剩余可提交次数：')).toBeVisible();

    await page.getByLabel(/反馈标题/).fill('WP37 供应商反馈');
    await page.getByLabel('联系电话').fill('13800001111');
    await page.getByLabel('反馈内容').fill('交付及时，服务专业');
    await page.getByLabel('满意度').fill('5');
    await page.getByPlaceholder('请输入访问口令').fill('form123');
    await page.getByRole('button', { name: '提交', exact: true }).click();

    await expect(page.getByRole('heading', { name: '感谢您的反馈' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText('提交编号：')).toBeVisible();
  });

  test('M6 全部电脑端页面可访问且无路由报错', async ({ page }) => {
    await loginAsWp37Admin(page);
    const pages: Array<[string, string]> = [
      ['/agent', '智能体中心'],
      ['/studio/chat', '配置对话工作台'],
      ['/agent/runs', '运行观测台'],
      ['/agent/kb-eval', '知识库评测与检索增强'],
    ];
    for (const [path, title] of pages) {
      await page.goto(path);
      await expectPageTitle(page, title);
    }
  });
});
