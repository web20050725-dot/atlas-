#!/usr/bin/env node
/**
 * Atlas M10 前端计算字号与布局密度自动化门禁脚本（WP-45 交付）。
 *
 * 用法：
 *   pnpm audit:ui                    # 扫描全站 34 个页面（自动启动临时 Mock Vite 服务）
 *   pnpm audit:ui -- --route /collab/projects   # 仅扫描指定路由（快速复测单个 WP）
 *   pnpm audit:ui -- --base-url http://127.0.0.1:5173  # 复用已启动的前端服务
 *   pnpm audit:ui -- --strict        # 启用严格门禁（出现 10px/10.5px 或表格 td<13px 时非零退出）
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(REPO_ROOT, 'node_modules/@playwright/test'));

/** 全站默认巡检路由清单 */
const ALL_ROUTES = [
  { path: '/dashboard', label: '工作台', section: 'daily' },
  { path: '/workspace/apply', label: '发起申请', section: 'daily' },
  { path: '/workspace/applications', label: '我的申请', section: 'daily' },
  { path: '/flow/tasks', label: '我的待办', section: 'daily' },
  { path: '/collab/announcements', label: '公告', section: 'daily' },
  { path: '/collab/reports', label: '汇报', section: 'daily' },
  { path: '/collab/schedules', label: '日程', section: 'daily' },
  { path: '/collab/projects', label: '轻量项目', section: 'daily' },
  { path: '/collab/docs', label: '文档库', section: 'daily' },
  { path: '/crm', label: '客户与销售', section: 'daily' },
  { path: '/crm/performance', label: '业绩看板', section: 'daily' },
  { path: '/hr/attendance', label: '考勤与假期', section: 'daily' },
  { path: '/hr/performance', label: '绩效考核', section: 'daily' },
  { path: '/inventory', label: '库存台账', section: 'daily' },
  { path: '/agent', label: '智能体中心', section: 'admin' },
  { path: '/studio/chat', label: '配置对话', section: 'admin' },
  { path: '/agent/guest-support', label: '访客客服', section: 'admin' },
  { path: '/agent/runs', label: '运行观测台', section: 'admin' },
  { path: '/agent/kb-eval', label: '知识库评测', section: 'admin' },
  { path: '/org', label: '组织架构', section: 'admin' },
  { path: '/people', label: '人员与任职', section: 'admin' },
  { path: '/iam', label: '角色与权限', section: 'admin' },
  { path: '/meta/objects', label: '业务对象', section: 'admin' },
  { path: '/meta/forms', label: '表单与视图', section: 'admin' },
  { path: '/flow/definitions', label: '流程定义', section: 'admin' },
  { path: '/templates', label: '模板中心', section: 'admin' },
  { path: '/automation', label: '自动化规则', section: 'admin' },
  { path: '/system', label: '系统设置', section: 'admin' },
  { path: '/system/changesets', label: '配置版本', section: 'admin' },
  { path: '/system/channels', label: '通道与绑定', section: 'admin' },
  { path: '/system/ops', label: '运行监控', section: 'admin' },
  { path: '/system/mcp', label: 'MCP 网关', section: 'admin' },
];

function parseArgs(argv) {
  const args = { routes: [], baseUrl: null, strict: false, outFile: null, port: 5181 };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--route' && argv[i + 1]) {
      args.routes.push(argv[i + 1]);
      i += 1;
    } else if (token === '--base-url' && argv[i + 1]) {
      args.baseUrl = argv[i + 1].replace(/\/$/, '');
      i += 1;
    } else if (token === '--strict') {
      args.strict = true;
    } else if (token === '--out' && argv[i + 1]) {
      args.outFile = argv[i + 1];
      i += 1;
    } else if (token === '--port' && argv[i + 1]) {
      args.port = Number(argv[i + 1]) || 5181;
      i += 1;
    }
  }
  return args;
}

async function waitForServer(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // 等待开发服务器就绪
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`前端服务未在 ${timeoutMs}ms 内启动：${url}`);
}

async function analyzePage(page, baseUrl, routeInfo) {
  const consoleErrors = [];
  const onError = (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  };
  page.on('console', onError);

  await page.goto(`${baseUrl}${routeInfo.path}`, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(900);

  const metrics = await page.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    const isVisible = (el) => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const hasChinese = (str) => /[\u4e00-\u9fff]/.test(str);
    const fontHistogram = {};
    const byRole = { h1: [], h2h3: [], th: [], td: [], button: [], input: [] };
    const sub12ChineseSamples = [];
    let sub11Count = 0;
    let sub12ChineseCount = 0;

    const walker = document.createTreeWalker(main, NodeFilter.SHOW_ELEMENT);
    let el = main;
    while (el) {
      if (isVisible(el)) {
        const hasDirectText = Array.from(el.childNodes).some(
          (n) => n.nodeType === Node.TEXT_NODE && n.textContent && n.textContent.trim().length > 0,
        );
        const tag = el.tagName.toLowerCase();
        const isControl = tag === 'input' || tag === 'select' || tag === 'textarea';
        if (hasDirectText || isControl) {
          const cs = window.getComputedStyle(el);
          const fsPx = Math.round(parseFloat(cs.fontSize) * 10) / 10;
          const key = `${fsPx}px`;
          fontHistogram[key] = (fontHistogram[key] || 0) + 1;

          const text = (isControl ? el.getAttribute('placeholder') || el.value || tag : el.textContent || '')
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 28);

          if (tag === 'h1') byRole.h1.push(fsPx);
          else if (tag === 'h2' || tag === 'h3') byRole.h2h3.push(fsPx);
          else if (tag === 'th') byRole.th.push(fsPx);
          else if (tag === 'td') byRole.td.push(fsPx);
          else if (tag === 'button' || el.closest('button')) byRole.button.push(fsPx);
          else if (isControl) byRole.input.push(fsPx);

          if (fsPx < 11) sub11Count += 1;
          if (fsPx < 12 && hasChinese(text)) {
            sub12ChineseCount += 1;
            if (sub12ChineseSamples.length < 5) {
              sub12ChineseSamples.push(`${fsPx}px:${text.slice(0, 12)}`);
            }
          }
        }
      }
      el = walker.nextNode();
    }

    const summarize = (arr) => {
      if (!arr.length) return null;
      const sorted = [...arr].sort((a, b) => a - b);
      return { min: sorted[0], max: sorted[sorted.length - 1] };
    };

    const allSizes = Object.keys(fontHistogram)
      .map((k) => parseFloat(k))
      .sort((a, b) => a - b);
    const totalTextNodes = Object.values(fontHistogram).reduce((a, b) => a + b, 0);
    const sub12Count = Object.entries(fontHistogram)
      .filter(([k]) => parseFloat(k) < 12)
      .reduce((acc, [, v]) => acc + v, 0);

    const visibleInputs = Array.from(main.querySelectorAll('input, select, textarea')).filter(
      (n) => isVisible(n) && n.type !== 'hidden' && n.type !== 'checkbox' && n.type !== 'radio',
    );
    const tables = Array.from(main.querySelectorAll('table')).filter(isVisible);

    return {
      scrollHeight: Math.round(document.documentElement.scrollHeight),
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 2,
      tableCount: tables.length,
      inlineInputCount: visibleInputs.length,
      minFontPx: allSizes[0] ?? null,
      totalTextNodes,
      sub11Count,
      sub12Count,
      sub12ChineseCount,
      sub12Ratio: totalTextNodes ? Math.round((sub12Count / totalTextNodes) * 1000) / 10 : 0,
      roles: {
        h1: summarize(byRole.h1),
        h2h3: summarize(byRole.h2h3),
        th: summarize(byRole.th),
        td: summarize(byRole.td),
        button: summarize(byRole.button),
        input: summarize(byRole.input),
      },
      sub12ChineseSamples,
    };
  });

  page.off('console', onError);
  return { ...routeInfo, ...metrics, consoleErrors: consoleErrors.slice(0, 3) };
}

function fmtRange(range) {
  if (!range) return '-';
  return range.min === range.max ? `${range.min}px` : `${range.min}-${range.max}px`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseUrl = args.baseUrl || `http://127.0.0.1:${args.port}`;
  let server = null;

  if (!args.baseUrl) {
    // 独立进程组启动临时 Vite 开发服务器，结束后统一清理
    server = spawn('pnpm', ['--filter', '@atlas/web', 'dev', '--host', '127.0.0.1', '--port', String(args.port)], {
      cwd: REPO_ROOT,
      env: { ...process.env, VITE_USE_MOCK: 'true' },
      stdio: ['ignore', 'ignore', 'ignore'],
      detached: true,
    });
  }

  let exitCode = 0;
  try {
    await waitForServer(baseUrl);
    const browser = await chromium.launch({ headless: true, channel: 'chromium' });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    // 使用本地演示账号登录
    await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    const passwordInput = page.locator('input[type="password"]').first();
    if (await passwordInput.isVisible()) {
      await page.locator('input').first().fill('admin');
      await passwordInput.fill('atlas123');
      await page.locator('button[type="submit"]').click();
      await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(800);
    }

    const targets =
      args.routes.length > 0
        ? args.routes.map((p) => ALL_ROUTES.find((r) => r.path === p) || { path: p, label: p, section: 'custom' })
        : ALL_ROUTES;

    const results = [];
    for (const r of targets) {
      results.push(await analyzePage(page, baseUrl, r));
    }

    await browser.close();

    console.log('\n| 页面 | 路径 | 表格 | 常驻控件 | 最小字号 | <11px | 中文<12px | th | td | 输入框 | 违规样本 |');
    console.log('|---|---|---:|---:|---:|---:|---:|---|---|---|---|');
    let violations = 0;
    for (const r of results) {
      const tdBad = r.roles.td && r.roles.td.min < 13;
      const hasViolation = r.sub11Count > 0 || r.sub12ChineseCount > 0 || tdBad || r.horizontalOverflow;
      if (hasViolation) violations += 1;
      console.log(
        `| ${r.label} | ${r.path} | ${r.tableCount} | ${r.inlineInputCount} | ${r.minFontPx ?? '-'}px | ${r.sub11Count} | ${r.sub12ChineseCount} | ${fmtRange(r.roles.th)} | ${fmtRange(r.roles.td)} | ${fmtRange(r.roles.input)} | ${r.sub12ChineseSamples.join('; ') || '-'} |`,
      );
    }
    console.log(`\n共巡检 ${results.length} 个页面，存在字号/溢出待改进项的页面：${violations} 个。`);

    if (args.outFile) {
      fs.writeFileSync(args.outFile, JSON.stringify({ viewport: '1440x900', pages: results }, null, 2));
      console.log(`已输出 JSON 报告：${args.outFile}`);
    }

    if (args.strict && violations > 0) {
      exitCode = 1;
    }
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid, 'SIGTERM');
      } catch {
        server.kill('SIGTERM');
      }
    }
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
