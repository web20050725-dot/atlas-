import { Inject, Injectable, Logger } from '@nestjs/common';
import { AuditRepository, type AuditEntry, type AuditQuery } from './audit.repository';

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(@Inject(AuditRepository) private readonly repository: AuditRepository) {}

  async record(entry: AuditEntry): Promise<void> {
    await this.repository.append(entry);
  }

  /** 登录失败等场景不能因为审计暂时不可用而改变原始认证语义。 */
  async tryRecord(entry: AuditEntry): Promise<void> {
    try {
      await this.record(entry);
    } catch (error) {
      this.logger.error(
        { error: error instanceof Error ? error.message : String(error), action: entry.action },
        '审计日志写入失败',
      );
    }
  }

  async query(input: AuditQuery) {
    return this.repository.query(input);
  }
}
