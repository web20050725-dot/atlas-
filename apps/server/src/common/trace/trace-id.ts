import { randomUUID } from 'node:crypto';

/**
 * 解析或生成请求 traceId。
 * 外部已经传入 x-trace-id 时沿用，便于网关与 Atlas 日志串联。
 */
export function resolveTraceId(header: string | string[] | undefined): string {
  const incoming = Array.isArray(header) ? header[0] : header;
  return incoming?.trim() || randomUUID();
}
