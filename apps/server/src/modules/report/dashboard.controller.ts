import { Controller, Get, Inject } from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { DashboardService } from './dashboard.service';

@Controller('dashboard')
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  @Get('summary')
  async summary(@CurrentAuth() auth: AuthContext) {
    return this.dashboard.summary(auth);
  }
}
