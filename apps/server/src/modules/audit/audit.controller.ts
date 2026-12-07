import { Controller, Get, Inject, Query } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { auditQuerySchema, type AuditQueryInput } from '../auth/auth.schemas';
import type { AuthContext } from '../auth/auth.types';
import { AuditService } from './audit.service';

@Controller('system')
export class AuditController {
  constructor(@Inject(AuditService) private readonly auditService: AuditService) {}

  @Get('audit')
  async audit(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(auditQuerySchema)) query: AuditQueryInput,
  ) {
    const allowed =
      auth.user.isSuperAdmin ||
      auth.currentUser.permissions.includes('sys:audit:read') ||
      auth.currentUser.permissions.includes('*');
    if (!allowed) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无审计日志查询权限', 403);
    }

    const result = await this.auditService.query({
      tenantId: auth.tenant.id,
      page: query.page,
      pageSize: query.pageSize,
      from: query.from,
      to: query.to,
      userId: query.userId,
      action: query.action,
      result: query.result,
      traceId: query.traceId,
    });

    return {
      items: result.items,
      total: result.total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
}
