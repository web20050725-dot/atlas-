#!/usr/bin/env node
/**
 * WP-37 真实后端 E2E 种子脚本。
 *
 * 前置：后端已连接一套已执行全部迁移的空库并启动（WP37_API_URL，默认 http://127.0.0.1:3100）。
 * 本脚本只通过公开 HTTP API 完成初始化、模板/插件安装与基础业务数据构造，
 * 并把后续 Playwright 用例需要的 ID / 分享 key 写入 tests/e2e/.wp37-state.json。
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = process.env.WP37_API_URL ?? 'http://127.0.0.1:3100';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '.wp37-state.json');
const ADMIN = { username: 'wp37admin', password: 'Atlas12345', name: 'WP37 验收管理员' };
const TODAY = '2026-12-18';

const cookies = new Map();

function serializeCookies() {
  return Array.from(cookies.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

function captureCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  for (const line of raw) {
    const [pair] = line.split(';');
    const index = pair.indexOf('=');
    if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
}

async function raw(method, path, body, { csrf = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const cookie = serializeCookies();
  if (cookie) headers.cookie = cookie;
  if (csrf && !['GET', 'HEAD'].includes(method)) {
    const token = cookies.get('atlas_csrf');
    if (token) headers['x-csrf-token'] = decodeURIComponent(token);
  }
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  captureCookies(response);
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json, text };
}

async function api(method, path, body) {
  const res = await raw(method, path, body);
  if (res.status >= 400) {
    throw new Error(`${method} ${path} -> ${res.status}: ${res.text.slice(0, 800)}`);
  }
  return res.json.data ?? res.json;
}

function log(message) {
  process.stdout.write(`[wp37-seed] ${message}\n`);
}

async function applyChangeset(id) {
  if (!id) throw new Error('缺少 changeset id');
  return api('POST', `/api/v1/config/changesets/${id}/apply`, { confirmHighRisk: true });
}

async function installTemplate(code) {
  const res = await raw('POST', `/api/v1/templates/${code}/install`, { params: {} });
  if (res.status >= 400) {
    if (res.text.includes('已安装') || res.text.includes('already')) {
      log(`模板 ${code} 已安装，跳过`);
      return;
    }
    throw new Error(`安装模板 ${code} 失败 ${res.status}: ${res.text.slice(0, 500)}`);
  }
  const data = res.json.data ?? res.json;
  await applyChangeset(data.changeset?.id);
  log(`模板 ${code} 已安装并发布`);
}

async function installPlugin(code) {
  const res = await raw('POST', `/api/v1/plugins/${code}/install`);
  if (res.status >= 400) {
    if (res.text.includes('已安装') || res.text.includes('已启用')) {
      log(`插件 ${code} 已安装，跳过`);
      return;
    }
    throw new Error(`安装插件 ${code} 失败 ${res.status}: ${res.text.slice(0, 500)}`);
  }
  const data = res.json.data ?? res.json;
  await applyChangeset(data.changesetId);
  log(`插件 ${code} 已安装并发布`);
}

async function createRecord(objectCode, data) {
  return api('POST', `/api/v1/records/${objectCode}`, { data });
}

async function main() {
  const status = await api('GET', '/api/v1/system/bootstrap-status');
  if (!status.initialized) {
    await api('POST', '/api/v1/system/bootstrap', {
      companyName: 'Atlas WP37 验收企业',
      adminUsername: ADMIN.username,
      adminName: ADMIN.name,
      adminPassword: ADMIN.password,
    });
    log('系统已初始化');
  } else {
    log('系统已初始化，跳过引导');
  }

  const login = await api('POST', '/api/v1/auth/login', {
    username: ADMIN.username,
    password: ADMIN.password,
    clientType: 'web',
  });
  const adminUser = login.user;
  const adminId = adminUser.id;
  log(`管理员登录成功：${adminUser.name}`);

  let tree = await api('GET', '/api/v1/org/tree');
  if (!tree.items?.[0]) {
    const orgChangeset = await api('POST', '/api/v1/config/changesets', {
      title: 'WP37 E2E 初始化组织',
      autoApply: false,
      ops: [{ op: 'org.unit.create', typeCode: 'company', code: 'HQ', name: '总部', sort: 10 }],
    });
    await applyChangeset(orgChangeset.changeset?.id);
    tree = await api('GET', '/api/v1/org/tree');
  }
  const rootOrg = tree.items?.[0];
  if (!rootOrg) throw new Error('未找到组织根节点');
  log(`组织根节点：${rootOrg.name} (${rootOrg.id})`);

  await api('PUT', `/api/v1/org/users/${adminId}/employments`, {
    employments: [{ orgUnitId: rootOrg.id, positionId: null, isPrimary: true }],
  });

  for (const code of ['org_office_base', 'crm_sales', 'hr_attendance', 'hr_performance']) {
    await installTemplate(code);
  }
  for (const code of ['plugin_inventory', 'plugin_crm', 'plugin_hr']) {
    await installPlugin(code);
  }

  // 业务对象与公开表单、对话出图演示数据
  const changeset = await api('POST', '/api/v1/config/changesets', {
    title: 'WP37 E2E 演示对象与公开表单',
    autoApply: false,
    ops: [
      {
        op: 'object.create',
        code: 'mfg_production_report',
        name: '生产报工',
        schema: {
          fields: [
            { code: 'line', name: '产线', type: 'text' },
            { code: 'good_qty', name: '合格数量', type: 'number' },
            { code: 'defect_qty', name: '不良数量', type: 'number' },
            { code: 'report_date', name: '报告日期', type: 'date' },
          ],
        },
      },
      {
        op: 'object.create',
        code: 'feedback',
        name: '供应商反馈',
        schema: {
          fields: [
            { code: 'title', name: '反馈标题', type: 'text', required: true },
            { code: 'contact', name: '联系电话', type: 'text' },
            { code: 'remark', name: '反馈内容', type: 'textarea' },
            { code: 'rating', name: '满意度', type: 'number' },
            { code: 'secret', name: '内部处理备注', type: 'text' },
          ],
        },
      },
      {
        op: 'public_form.upsert',
        code: 'feedback_form',
        name: '供应商反馈表',
        objectCode: 'feedback',
        fields: ['title', 'contact', 'remark', 'rating'],
        enabled: true,
        description: '请供应商填写服务反馈',
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        maxSubmissions: 50,
        rateLimitPerMinute: 50,
        submitMessage: '感谢您的反馈',
        password: 'form123',
      },
    ],
  });
  await applyChangeset(changeset.changeset?.id);
  log('演示对象与公开表单已创建');

  const publicForm = await api('GET', '/api/v1/meta/public-forms/feedback_form');
  log(`公开表单 shareKey=${publicForm.shareKey}`);

  for (const row of [
    { line: 'A线', good_qty: 95, defect_qty: 5, report_date: TODAY },
    { line: 'B线', good_qty: 80, defect_qty: 20, report_date: TODAY },
  ]) {
    await createRecord('mfg_production_report', row);
  }

  // 库存：仓库 A 期初入库 100，供 UI 调拨与安全库存预警使用
  const warehouseA = '11111111-1111-4111-8111-111111111111';
  const warehouseB = '22222222-2222-4222-8222-222222222222';
  const materialId = '33333333-3333-4333-8333-333333333333';
  await api('POST', '/api/v1/plugins/plugin_inventory/inbound', {
    warehouseId: warehouseA,
    materialId,
    qty: '100',
    note: 'WP37 期初入库',
  });
  log('库存期初数据已入库');

  // HR：考勤组 / 班次 / 假期类型 / 今日排班 / 绩效考核计划
  const group = await createRecord('hr_attendance_group', {
    name: '总部考勤组',
    timezone: 'Asia/Shanghai',
    require_gps: true,
    latitude: 22.5431,
    longitude: 114.0579,
    geofence_radius_m: 300,
    require_wifi: false,
    outside_action: 'mark_field',
    late_tolerance_minutes: 10,
    early_tolerance_minutes: 10,
    status: 'active',
    remark: 'WP37 E2E 考勤组',
  });
  const shift = await createRecord('hr_shift', {
    title: '标准班次',
    start_time: '09:00',
    end_time: '18:00',
    late_tolerance_minutes: 10,
    early_tolerance_minutes: 10,
    status: 'active',
  });
  const leaveType = await createRecord('hr_leave_type', {
    title: '年假',
    code: 'annual',
    annual_quota_days: 10,
    requires_approval: true,
    status: 'active',
  });
  await api('POST', '/api/v1/plugins/plugin_hr/attendance/schedules/batch', {
    employeeId: adminId,
    attendanceGroupId: group.id,
    shiftId: shift.id,
    startDate: TODAY,
    endDate: TODAY,
    weekdays: [5],
    cycleCode: '2026-W51',
    cycleType: 'weekly',
  });
  const plan = await createRecord('hr_perf_plan', {
    title: '2026年12月绩效考核',
    period: '2026-12',
    scope_dept: rootOrg.id,
    metric_name: '综合绩效',
    default_base_salary: 12000,
    default_bonus_amount: 3000,
    status: 'draft',
  });
  log(
    `HR 基础数据已创建 group=${group.id} shift=${shift.id} leaveType=${leaveType.id} plan=${plan.id}`,
  );

  // 访客客服与悬浮球
  const guest = await api('PUT', '/api/v1/agent/guest-support/config', {
    enabled: true,
    title: 'Atlas 对外客服',
    welcome: '您好，我是 Atlas 智能客服，请问有什么可以帮您？',
    rateLimitRpm: 60,
    blockedWords: ['内部薪酬', '银行卡号'],
  });
  await api('PUT', '/api/v1/agent/floating-ball', {
    enabled: true,
    label: 'AI 助手',
    mode: 'auto',
    hiddenPaths: [],
  });
  log(`访客客服已启用 shareKey=${guest.shareKey}`);

  const state = {
    api: API,
    admin: { username: ADMIN.username, password: ADMIN.password, name: ADMIN.name },
    adminId,
    rootOrgId: rootOrg.id,
    publicFormShareKey: publicForm.shareKey,
    guestShareKey: guest.shareKey,
    inventory: { warehouseA, warehouseB, materialId },
    hr: {
      groupId: group.id,
      groupTitle: '总部考勤组',
      shiftId: shift.id,
      leaveTypeId: leaveType.id,
      leaveTypeTitle: '年假',
      planId: plan.id,
    },
  };
  writeFileSync(OUT, JSON.stringify(state, null, 2));
  log(`状态已写入 ${OUT}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
