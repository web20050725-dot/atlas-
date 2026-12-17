import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { AppException, ERROR_CODES } from '@atlas/shared-types';

/** 外部出站响应体默认最大字节数（2 MiB），防止恶意服务返回超大响应导致 OOM。 */
export const MAX_OUTBOUND_RESPONSE_BYTES = 2 * 1024 * 1024;

export interface LookupAddress {
  address: string;
  family: number;
}

export interface PinnedHttpResponse {
  status: number;
  ok: boolean;
  contentType: string;
  text: string;
}

/** 解析环境变量或配置中的显式放行主机列表（逗号分隔，仅服务端配置，禁止用户输入）。 */
export function parseOutboundAllowHosts(raw = process.env.ATLAS_MCP_ALLOW_HOSTS): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export interface OutboundGuardOptions {
  /** 测试可注入自定义 DNS 解析；生产默认使用系统 DNS。 */
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  /** 显式放行的主机名（仅服务端配置，不允许来自用户输入）。 */
  allowHosts?: readonly string[];
  /** 仅做字面量校验（变更集保存阶段），DNS 解析在应用与真实调用时再执行。 */
  skipDns?: boolean;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'kubernetes.default',
  'kubernetes.default.svc',
]);

function blocked(reason: string, url?: string): never {
  throw new AppException(
    ERROR_CODES.MCP_OUTBOUND_BLOCKED,
    `外部地址被出站安全策略拦截：${reason}`,
    400,
    { reason, ...(url ? { url } : {}) },
  );
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  if (numbers.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return numbers;
}

export function isBlockedIpv4(address: string): boolean {
  const parts = parseIpv4(address);
  if (!parts) return true;
  const [a = 0, b = 0] = parts;
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    a === 127 || // 127.0.0.0/8 回环
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    (a === 169 && b === 254) || // 169.254.0.0/16 链路本地/云元数据
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 0) || // 192.0.0.0/24 协议保留
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 基准测试网段
    a >= 224 // 组播与保留段
  );
}

function expandIpv6(address: string): number[] | null {
  let value = address.toLowerCase();
  const zoneIndex = value.indexOf('%');
  if (zoneIndex >= 0) value = value.slice(0, zoneIndex);
  const halves = value.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...head, ...Array.from({ length: missing }, () => '0'), ...tail].map((part) => {
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return Number.NaN;
    return parseInt(part, 16);
  });
  if (groups.length !== 8 || groups.some((group) => Number.isNaN(group))) return null;
  return groups;
}

export function isBlockedIpv6(address: string): boolean {
  const groups = expandIpv6(address);
  if (!groups) return true;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const allZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  // :: 未指定地址
  if (allZeroPrefix && g5 === 0 && g6 === 0 && g7 === 0) return true;
  // ::1 回环
  if (allZeroPrefix && g5 === 0 && g6 === 0 && g7 === 1) return true;
  // ::ffff:0:0/96 IPv4 映射地址按 IPv4 规则判断
  if (allZeroPrefix && g5 === 0xffff) {
    const ipv4 = `${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`;
    return isBlockedIpv4(ipv4);
  }
  // fe80::/10 链路本地
  if ((g0 & 0xffc0) === 0xfe80) return true;
  // fc00::/7 唯一本地地址
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // ff00::/8 组播
  if ((g0 & 0xff00) === 0xff00) return true;
  return false;
}

export function isBlockedIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isBlockedIpv4(address);
  if (family === 6) return isBlockedIpv6(address);
  return true;
}

/**
 * 外部网络出站安全守卫（15-安全规范 §4）。
 * 解析 DNS 后拦截回环、私网、链路本地与云元数据地址；所有外部 MCP 调用与 SSRF 相关配置
 * 在保存与执行两个环节都必须调用。
 */
export async function assertOutboundUrlAllowed(
  rawUrl: string,
  options: OutboundGuardOptions = {},
): Promise<{ url: URL; addresses: string[] }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    blocked('URL 格式不合法', rawUrl);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    blocked('仅支持 http/https 协议', rawUrl);
  }
  if (url.username || url.password) {
    blocked('URL 不允许内嵌认证信息', rawUrl);
  }
  const hostname = url.hostname.replace(/\.$/, '').toLowerCase();
  if (!hostname) blocked('缺少主机名', rawUrl);
  const bareHost =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const allowHosts = new Set((options.allowHosts ?? []).map((item) => item.toLowerCase()));
  if (!allowHosts.has(bareHost)) {
    if (
      BLOCKED_HOSTNAMES.has(bareHost) ||
      bareHost.endsWith('.localhost') ||
      bareHost.endsWith('.internal') ||
      bareHost.endsWith('.local')
    ) {
      blocked('禁止访问回环、内网或元数据主机名', rawUrl);
    }
    const literalFamily = isIP(bareHost);
    if (literalFamily !== 0) {
      if (isBlockedIp(bareHost)) blocked('禁止访问回环、私网、链路本地或保留 IP 段', rawUrl);
      return { url, addresses: [bareHost] };
    }
    if (options.skipDns) {
      return { url, addresses: [bareHost] };
    }
    const resolver =
      options.lookup ??
      ((hostnameToResolve: string) =>
        lookup(hostnameToResolve, { all: true, verbatim: true }) as Promise<LookupAddress[]>);
    let resolved: LookupAddress[] = [];
    try {
      resolved = await resolver(bareHost);
    } catch {
      blocked('域名解析失败', rawUrl);
    }
    if (resolved.length === 0) blocked('域名未解析到任何地址', rawUrl);
    for (const entry of resolved) {
      if (isBlockedIp(entry.address)) {
        blocked(`域名解析到受限地址 ${entry.address}`, rawUrl);
      }
    }
    return { url, addresses: resolved.map((entry) => entry.address) };
  }
  return { url, addresses: [bareHost] };
}

/**
 * 带 IP 固定的安全出站 POST 请求（防 DNS Rebinding TOCTOU、禁止 3xx 重定向、限制响应体大小）。
 * 先调用 assertOutboundUrlAllowed 解析并校验所有目标 IP，再通过自定义 lookup 强制底层 socket
 * 仅连接已校验 IP；若远端返回 3xx 重定向则直接拦截。
 */
export interface PinnedOutboundRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxBytes?: number;
}

export async function pinnedOutboundRequest(
  rawUrl: string,
  init: PinnedOutboundRequestInit,
  options: OutboundGuardOptions = {},
): Promise<PinnedHttpResponse> {
  const method = (init.method ?? 'POST').toUpperCase();
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  const body = init.body;
  if (body !== undefined) {
    headers['Content-Length'] = String(Buffer.byteLength(body, 'utf8'));
  }
  const { url, addresses } = await assertOutboundUrlAllowed(rawUrl, options);
  const pinnedIp = addresses[0];
  if (!pinnedIp) blocked('缺少可用目标地址', rawUrl);
  const pinnedFamily = isIP(pinnedIp);
  const maxBytes = init.maxBytes ?? MAX_OUTBOUND_RESPONSE_BYTES;
  const transport = url.protocol === 'https:' ? https : http;

  return new Promise<PinnedHttpResponse>((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const req = transport.request(
      url,
      {
        method,
        headers,
        timeout: init.timeoutMs,
        ...(pinnedFamily !== 0
          ? {
              lookup: (
                _hostname: string,
                lookupOpts: unknown,
                callback?: (
                  err: NodeJS.ErrnoException | null,
                  address: string | LookupAddress[],
                  family?: number,
                ) => void,
              ) => {
                const cb =
                  typeof lookupOpts === 'function'
                    ? (lookupOpts as (
                        err: NodeJS.ErrnoException | null,
                        address: string | LookupAddress[],
                        family?: number,
                      ) => void)
                    : callback;
                if (!cb) return;
                const wantsAll =
                  typeof lookupOpts === 'object' &&
                  lookupOpts !== null &&
                  'all' in lookupOpts &&
                  Boolean((lookupOpts as { all?: boolean }).all);
                if (wantsAll) {
                  cb(null, [{ address: pinnedIp, family: pinnedFamily }]);
                } else {
                  cb(null, pinnedIp, pinnedFamily);
                }
              },
            }
          : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          done(() =>
            reject(
              new AppException(
                ERROR_CODES.MCP_OUTBOUND_BLOCKED,
                `外部地址被出站安全策略拦截：禁止跟随 HTTP ${status} 重定向`,
                400,
                { status },
              ),
            ),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer | string) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          total += buf.length;
          if (total > maxBytes) {
            req.destroy();
            done(() =>
              reject(
                new AppException(
                  ERROR_CODES.INTERNAL_ERROR,
                  `外部 MCP 服务响应体超过上限（${maxBytes} 字节）`,
                  502,
                ),
              ),
            );
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          const rawContentType = res.headers['content-type'];
          const contentType = Array.isArray(rawContentType)
            ? rawContentType.join('; ')
            : (rawContentType ?? '');
          done(() =>
            resolve({
              status,
              ok: status >= 200 && status < 300,
              contentType,
              text: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        });
        res.on('error', (error) => {
          done(() =>
            reject(
              new AppException(
                ERROR_CODES.INTERNAL_ERROR,
                `外部 MCP 服务读取响应失败：${error.message}`,
                502,
              ),
            ),
          );
        });
      },
    );

    req.on('timeout', () => {
      req.destroy();
      done(() =>
        reject(
          new AppException(
            ERROR_CODES.INTERNAL_ERROR,
            `外部 MCP 服务调用超时（${init.timeoutMs}ms）`,
            502,
          ),
        ),
      );
    });
    req.on('error', (error) => {
      done(() =>
        reject(
          new AppException(
            ERROR_CODES.INTERNAL_ERROR,
            `外部 MCP 服务调用失败：${error.message}`,
            502,
          ),
        ),
      );
    });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** 兼容既有调用方的 POST 封装。 */
export function pinnedOutboundPost(
  rawUrl: string,
  init: {
    headers: Record<string, string>;
    body: string;
    timeoutMs: number;
    maxBytes?: number;
  },
  options: OutboundGuardOptions = {},
): Promise<PinnedHttpResponse> {
  return pinnedOutboundRequest(rawUrl, { method: 'POST', ...init }, options);
}
