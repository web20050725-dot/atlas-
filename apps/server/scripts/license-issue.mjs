#!/usr/bin/env node
/**
 * Atlas 离线授权签发工具。
 *
 * 仅在授权签发机运行，私钥不进入 Atlas 仓库、镜像或运行环境。
 *
 *   node scripts/license-issue.mjs \
 *     --private-key /secure/atlas-license-private.pem \
 *     --customer "示例制造企业" \
 *     --max-users 500 \
 *     --modules factory,plugin_inventory,ai_config \
 *     --expires 2027-12-31T23:59:59+08:00 \
 *     --fingerprint <可选机器指纹> \
 *     --out atlas-license.txt
 */
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
    .join(',')}}`;
}

function args(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key?.startsWith('--')) continue;
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) throw new Error(`参数 ${key} 缺少值`);
    result[key.slice(2)] = next;
    index += 1;
  }
  return result;
}

function main() {
  const input = args(process.argv.slice(2));
  for (const required of ['private-key', 'customer', 'max-users', 'modules', 'expires']) {
    if (!input[required]) throw new Error(`缺少 --${required}`);
  }
  const maxActiveUsers = Number(input['max-users']);
  if (!Number.isInteger(maxActiveUsers) || maxActiveUsers < 1) {
    throw new Error('--max-users 必须是正整数');
  }
  const expiresAt = new Date(input.expires);
  if (Number.isNaN(expiresAt.getTime())) throw new Error('--expires 不是合法时间');
  const enabledModules = input.modules
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (enabledModules.length === 0) throw new Error('--modules 至少包含一个模块');

  const payload = {
    version: 1,
    customerName: input.customer,
    maxActiveUsers,
    enabledModules,
    expiresAt: expiresAt.toISOString(),
    issuedAt: new Date().toISOString(),
    ...(input.fingerprint ? { machineFingerprint: input.fingerprint } : {}),
  };
  const key = createPrivateKey(readFileSync(input['private-key']));
  const signature = sign(null, Buffer.from(canonicalize(payload), 'utf8'), key).toString('base64');
  const licenseKey = Buffer.from(JSON.stringify({ ...payload, signature }), 'utf8').toString(
    'base64',
  );
  if (input.out) {
    writeFileSync(input.out, `${licenseKey}\n`, { mode: 0o600 });
    console.log(`授权已写入 ${input.out}`);
  } else {
    console.log(licenseKey);
  }
  console.error(
    `客户=${payload.customerName} 人数上限=${payload.maxActiveUsers} 模块=${enabledModules.join(',')} 到期=${payload.expiresAt}`,
  );
}

main();
