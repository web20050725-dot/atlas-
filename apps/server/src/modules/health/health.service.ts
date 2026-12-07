import { Injectable } from '@nestjs/common';
import type { HealthStatus } from '@atlas/shared-types';

/**
 * 生成健康检查载荷。
 * 保持纯函数，便于单测与未来扩展 readiness 检查。
 */
export function buildHealthStatus(version: string): HealthStatus {
  return {
    status: 'ok',
    service: 'atlas-server',
    version,
    timestamp: new Date().toISOString(),
  };
}

@Injectable()
export class HealthService {
  getStatus(): HealthStatus {
    return buildHealthStatus(process.env.APP_VERSION ?? '0.1.0');
  }
}
