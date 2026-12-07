import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { AutomationService } from './automation.service';
import {
  automationListQuerySchema,
  runListQuerySchema,
  type AutomationListQueryInput,
  type RunListQueryInput,
} from './automation.schemas';

@Controller('automations')
export class AutomationController {
  constructor(@Inject(AutomationService) private readonly automationService: AutomationService) {}

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(automationListQuerySchema)) query: AutomationListQueryInput,
  ) {
    return this.automationService.list(auth, query.triggerType);
  }

  @Get(':id/runs')
  async runs(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query(new ZodValidationPipe(runListQuerySchema)) query: RunListQueryInput,
  ) {
    return this.automationService.listRuns(auth, id, query.limit);
  }

  @Post('runs/:runId/retry')
  @HttpCode(200)
  async retry(@CurrentAuth() auth: AuthContext, @Param('runId') runId: string) {
    return this.automationService.retryRun(auth, runId);
  }
}

@Controller('webhooks')
export class AutomationWebhookController {
  constructor(@Inject(AutomationService) private readonly automationService: AutomationService) {}

  /** 外部 MES / 设备回调入口：公开但必须携带 x-atlas-signature HMAC-SHA256。 */
  @Public()
  @Post('in/:hookKey')
  @HttpCode(202)
  async receive(
    @Param('hookKey') hookKey: string,
    @Body() body: unknown,
    @Headers('x-atlas-signature') signature?: string,
  ) {
    return this.automationService.receiveWebhook(hookKey, body, signature);
  }
}
