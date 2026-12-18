import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import {
  hrAppealSchema,
  hrDistributionQuerySchema,
  hrLeaveBalanceQuerySchema,
  hrLeaveGrantSchema,
  hrLedgerQuerySchema,
  hrManagerReviewSchema,
  hrMonthlyQuerySchema,
  hrPunchSchema,
  hrResolveAppealSchema,
  hrScheduleBatchSchema,
  hrSelfReviewSchema,
  type HrAppealInput,
  type HrDistributionQueryInput,
  type HrLeaveBalanceQueryInput,
  type HrLeaveGrantInput,
  type HrLedgerQueryInput,
  type HrManagerReviewInput,
  type HrMonthlyQueryInput,
  type HrPunchInput,
  type HrResolveAppealInput,
  type HrScheduleBatchInput,
  type HrSelfReviewInput,
} from './hr.schemas';
import { HrService } from './hr.service';

@Controller('plugins/plugin_hr')
export class HrController {
  constructor(@Inject(HrService) private readonly hr: HrService) {}

  @Get('summary')
  async summary(@CurrentAuth() auth: AuthContext) {
    return this.hr.summary(auth);
  }

  @Post('attendance/schedules/batch')
  @HttpCode(200)
  async batchSchedules(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(hrScheduleBatchSchema)) body: HrScheduleBatchInput,
  ) {
    return this.hr.batchSchedules(auth, body);
  }

  @Post('attendance/punch')
  @HttpCode(200)
  async punch(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(hrPunchSchema)) body: HrPunchInput,
  ) {
    return this.hr.punch(auth, body);
  }

  @Get('attendance/monthly')
  async monthly(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(hrMonthlyQuerySchema)) query: HrMonthlyQueryInput,
  ) {
    return this.hr.monthlyAttendance(auth, query);
  }

  @Post('leaves/balances/grant')
  @HttpCode(200)
  async grantBalance(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(hrLeaveGrantSchema)) body: HrLeaveGrantInput,
  ) {
    return this.hr.grantLeaveBalance(auth, body);
  }

  @Get('leaves/balances')
  async balances(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(hrLeaveBalanceQuerySchema)) query: HrLeaveBalanceQueryInput,
  ) {
    return this.hr.listLeaveBalances(auth, query);
  }

  @Get('leaves/ledger')
  async ledger(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(hrLedgerQuerySchema)) query: HrLedgerQueryInput,
  ) {
    return this.hr.listLeaveLedger(auth, query);
  }

  @Post('performance/plans/:id/publish')
  @HttpCode(200)
  async publishPlan(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.hr.publishPlan(auth, id);
  }

  @Get('performance/evaluations/:id')
  async evaluation(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.hr.getEvaluationDetail(auth, id);
  }

  @Post('performance/evaluations/:id/self-review')
  @HttpCode(200)
  async selfReview(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(hrSelfReviewSchema)) body: HrSelfReviewInput,
  ) {
    return this.hr.selfReview(auth, id, body);
  }

  @Post('performance/evaluations/:id/manager-review')
  @HttpCode(200)
  async managerReview(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(hrManagerReviewSchema)) body: HrManagerReviewInput,
  ) {
    return this.hr.managerReview(auth, id, body);
  }

  @Post('performance/evaluations/:id/appeal')
  @HttpCode(200)
  async appeal(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(hrAppealSchema)) body: HrAppealInput,
  ) {
    return this.hr.appealEvaluation(auth, id, body);
  }

  @Post('performance/evaluations/:id/resolve-appeal')
  @HttpCode(200)
  async resolveAppeal(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(hrResolveAppealSchema)) body: HrResolveAppealInput,
  ) {
    return this.hr.resolveAppeal(auth, id, body);
  }

  @Post('performance/evaluations/:id/archive')
  @HttpCode(200)
  async archive(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.hr.archiveEvaluation(auth, id);
  }

  @Get('performance/distribution')
  async distribution(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(hrDistributionQuerySchema)) query: HrDistributionQueryInput,
  ) {
    return this.hr.performanceDistribution(auth, query);
  }
}