#!/usr/bin/env node
/**
 * WP-42 真实后端全旅程（J01–J08）测试种子脚本。
 *
 * 前置：目标 Atlas 后端已启动并连接独立测试库（通过 WP42_API_URL 或 ATLAS_BASE_URL 指定，默认 http://127.0.0.1:3100）。
 * 本脚本仅调用公开 HTTP 接口完成初始化、管理员/普通员工双角色准备、企业基础模板安装、访客客服与公开表单准备，
 * 并写入 tests/e2e/.wp42-state.json 供 wp42-journeys.spec.ts 使用。
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = (process.env.WP42_API_URL ?? process.env.ATLAS_BASE_URL ?? 'http://127.0.0.1:3100').replace(
  /\/+$/,
  '',
);
const OUT = join(dirname(fileURLToPath(import.meta.url)), '.wp42-state.json');

const ADMIN = {
  username: process.env.WP42_ADMIN_USERNAME ?? 'wp42admin',
  password: process.env.WP42_ADMIN_PASSWORD ?? 'AtlasAdmin123',
  name: 'WP42 验收管理员',
};
const STAFF = {
  username: process.env.WP42_STAFF_USERNAME ?? 'wp42staff',
  password: process.env.WP42_STAFF_PASSWORD ?? 'AtlasStaff123',
  name: 'WP42 体验员工',
};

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
    throw new Error(`${method} ${path} -> ${res.status}: ${res.text.slice(0, 600)}`);
  }
  return res.json.data ?? res.json;
}

function log(message) {
  process.stdout.write(`[wp42-seed] ${message}\n`);
}

async function applyChangeset(id) {
  if (!id) return;
  await api('POST', `/api/v1/config/changesets/${id}/apply`, { confirmHighRisk: true });
}

async function ensureTemplate(code) {
  const res = await raw('POST', `/api/v1/templates/${code}/install`, { params: {} });
  if (res.status >= 400) {
    if (res.text.includes('已安装') || res.text.includes('already')) {
      log(`模板 ${code} 已安装，跳过`);
      return;
    }
    log(`模板 ${code} 安装跳过（${res.status}）：${res.text.slice(0, 200)}`);
    return;
  }
  const data = res.json.data ?? res.json;
  await applyChangeset(data.changeset?.id);
  log(`模板 ${code} 已安装并发布`);
}

async function main() {
  const status = await api('GET', '/api/v1/system/bootstrap-status');
  if (!status.initialized) {
    await api('POST', '/api/v1/system/bootstrap', {
      companyName: 'Atlas WP42 体验验收工厂',
      adminUsername: ADMIN.username,
      adminName: ADMIN.name,
      adminPassword: ADMIN.password,
    });
    log('系统初始化完成');
  } else {
    log('系统已初始化，直接登录管理员');
  }

  const login = await api('POST', '/api/v1/auth/login', {
    username: ADMIN.username,
    password: ADMIN.password,
    clientType: 'web',
  });
  const adminId = login.user.id;
  log(`管理员登录成功：${login.user.name}`);

  let tree = await api('GET', '/api/v1/org/tree');
  if (!tree.items?.[0]) {
    const cs = await api('POST', '/api/v1/config/changesets', {
      title: 'WP42 初始化总部组织',
      autoApply: false,
      ops: [{ op: 'org.unit.create', typeCode: 'company', code: 'HQ', name: '总部', sort: 10 }],
    });
    await applyChangeset(cs.changeset?.id);
    tree = await api('GET', '/api/v1/org/tree');
  }
  const rootOrg = tree.items?.[0];
  if (!rootOrg) throw new Error('未找到组织根节点');

  await api('PUT', `/api/v1/org/users/${adminId}/employments`, {
    employments: [{ orgUnitId: rootOrg.id, positionId: null, isPrimary: true }],
  });

  await ensureTemplate('org_office_base');

  // 准备普通员工账号（无配置管理权限），用于验证 UX-T03 / UX-T04 角色隔离
  const rolesRes = await api('GET', '/api/v1/iam/roles');
  const employeeRole = (rolesRes.items ?? []).find((r) => r.code === 'employee' || !r.isConfigAdmin);
  const existingUsers = await api('GET', `/api/v1/org/users?q=${encodeURIComponent(STAFF.username)}`);
  const matchedStaff = (existingUsers.items ?? []).find((u) => u.username === STAFF.username);
  if (!matchedStaff) {
    await api('POST', '/api/v1/org/users', {
      username: STAFF.username,
      name: STAFF.name,
      employeeNo: 'E4201',
      phone: '13900420001',
      password: STAFF.password,
      employments: [{ orgUnitId: rootOrg.id, positionId: null, isPrimary: true }],
      ...(employeeRole ? { roleIds: [employeeRole.id] } : {}),
    });
    log(`已创建普通员工测试账号：${STAFF.username}`);
  } else {
    log(`普通员工账号 ${STAFF.username} 已存在，复用`);
  }

  // 开启访客客服用于 J07
  const guestCfg = await api('PUT', '/api/v1/agent/guest-support/config', {
    enabled: true,
    title: 'Atlas 体验验收客服',
    welcome: '您好，欢迎咨询 Atlas 外部客服，请问有什么可以帮您？',
    rateLimitRpm: 60,
    blockedWords: [],
  });

  const state = {
    api: API,
    admin: ADMIN,
    staff: STAFF,
    rootOrgId: rootOrg.id,
    guestShareKey: guestCfg.shareKey ?? '',
  };
  writeFileSync(OUT, JSON.stringify(state, null, 2), 'utf8');
  log(`种子状态已写入 ${OUT}`);
}

main().catch((error) => {
  process.stderr.write(`[wp42-seed] 失败：${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
