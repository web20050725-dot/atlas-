import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { reportQuerySchema, type ReportQueryInput } from './report.schemas';
import { ReportService } from './report.service';

@Controller('reports')
export class ReportController {
  constructor(@Inject(ReportService) private readonly reportService: ReportService) {}

  @Get('dashboards')
  async listDashboards(@CurrentAuth() auth: AuthContext) {
    return this.reportService.listDashboards(auth);
  }

  @Get('dashboards/:code')
  async getDashboard(@CurrentAuth() auth: AuthContext, @Param('code') code: string) {
    return this.reportService.getDashboard(auth, code);
  }

  @Post('query')
  @HttpCode(200)
  async query(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(reportQuerySchema)) body: ReportQueryInput,
  ) {
    return this.reportService.query(auth, body);
  }
}
