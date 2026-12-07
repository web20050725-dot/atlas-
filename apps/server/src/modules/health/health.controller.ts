import { Controller, Get } from '@nestjs/common';
import type { HealthStatus } from '@atlas/shared-types';
import { HealthService } from './health.service';

@Controller('healthz')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  /**
   * 公开健康检查，完整路径为 /api/v1/healthz。
   * 不要求登录，不探测数据库；数据库 readiness 在 WP-02 接入。
   */
  @Get()
  getHealth(): HealthStatus {
    return this.healthService.getStatus();
  }
}
