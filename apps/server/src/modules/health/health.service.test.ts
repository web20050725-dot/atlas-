import { describe, expect, it } from 'vitest';
import { buildHealthStatus } from './health.service';
import { resolveTraceId } from '../../common/trace/trace-id';

describe('HealthService', () => {
  it('返回 ok 与版本号', () => {
    const result = buildHealthStatus('0.1.0');
    expect(result.status).toBe('ok');
    expect(result.service).toBe('atlas-server');
    expect(result.version).toBe('0.1.0');
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
  });
});

describe('traceId', () => {
  it('沿用调用方传入的 x-trace-id', () => {
    expect(resolveTraceId('trace-from-gateway')).toBe('trace-from-gateway');
  });

  it('缺失时生成非空 uuid', () => {
    const traceId = resolveTraceId(undefined);
    expect(traceId.length).toBeGreaterThan(10);
  });
});
