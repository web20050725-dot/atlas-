import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { FlowService } from './flow.service';
import {
  flowAddSignSchema,
  flowApproveSchema,
  flowBatchApproveSchema,
  flowDefinitionQuerySchema,
  flowDelegationListSchema,
  flowDelegationSchema,
  flowRejectSchema,
  flowSimulateSchema,
  flowTaskQuerySchema,
  flowTimeoutScanSchema,
  flowTransferSchema,
  type FlowAddSignInput,
  type FlowApproveInput,
  type FlowBatchApproveInput,
  type FlowDelegationInput,
  type FlowRejectInput,
  type FlowSimulateInput,
  type FlowTaskQueryInput,
  type FlowTransferInput,
} from './flow.schemas';

@Controller('flow')
export class FlowController {
  constructor(@Inject(FlowService) private readonly flowService: FlowService) {}

  @Get('defs')
  async listDefinitions(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(flowDefinitionQuerySchema))
    query: { version?: number; includeArchived: boolean },
  ) {
    return this.flowService.listDefinitions(auth, query.includeArchived);
  }

  @Get('defs/:code')
  async getDefinition(
    @CurrentAuth() auth: AuthContext,
    @Param('code') code: string,
    @Query(new ZodValidationPipe(flowDefinitionQuerySchema))
    query: { version?: number; includeArchived: boolean },
  ) {
    return this.flowService.getDefinition(auth, code, query.version);
  }

  @Post('simulate')
  @HttpCode(200)
  async simulate(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(flowSimulateSchema)) body: FlowSimulateInput,
  ) {
    return this.flowService.simulate(auth, body);
  }

  @Get('tasks')
  async listTasks(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(flowTaskQuerySchema)) query: FlowTaskQueryInput,
  ) {
    return this.flowService.listTasks(auth, query);
  }

  @Get('tasks/:id')
  async getTask(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.flowService.getTask(auth, id);
  }

  @Post('tasks/batch-approve')
  @HttpCode(200)
  async batchApprove(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(flowBatchApproveSchema)) body: FlowBatchApproveInput,
  ) {
    return this.flowService.batchApprove(auth, body);
  }

  @Get('instances/:id')
  async getInstance(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.flowService.getInstance(auth, id);
  }

  @Post('instances/:id/withdraw')
  @HttpCode(200)
  async withdraw(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.flowService.withdraw(auth, id);
  }

  @Post('instances/:id/urge')
  @HttpCode(200)
  async urge(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.flowService.urge(auth, id);
  }

  @Get('delegations')
  async listDelegations(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(flowDelegationListSchema))
    query: { includeDisabled: boolean },
  ) {
    return this.flowService.listDelegations(auth, query.includeDisabled);
  }

  @Post('delegations')
  @HttpCode(201)
  async createDelegation(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(flowDelegationSchema)) body: FlowDelegationInput,
  ) {
    return this.flowService.createDelegation(auth, body);
  }

  @Delete('delegations/:id')
  @HttpCode(200)
  async deleteDelegation(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.flowService.deleteDelegation(auth, id);
  }

  @Post('timeouts/scan')
  @HttpCode(200)
  async scanTimeouts(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(flowTimeoutScanSchema)) body: { limit: number },
  ) {
    if (!auth.currentUser.isConfigAdmin) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅配置管理员可触发超时扫描', 403);
    }
    return this.flowService.scanTimeouts(auth, body.limit);
  }

  @Post('tasks/:id/approve')
  @HttpCode(200)
  async approve(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(flowApproveSchema)) body: FlowApproveInput,
  ) {
    await this.flowService.approve(auth, id, body);
    return this.flowService.getTask(auth, id);
  }

  @Post('tasks/:id/reject')
  @HttpCode(200)
  async reject(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(flowRejectSchema)) body: FlowRejectInput,
  ) {
    await this.flowService.reject(auth, id, body);
    return this.flowService.getTask(auth, id);
  }

  @Post('tasks/:id/transfer')
  @HttpCode(200)
  async transfer(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(flowTransferSchema)) body: FlowTransferInput,
  ) {
    return this.flowService.transfer(auth, id, body);
  }

  @Post('tasks/:id/add-sign')
  @HttpCode(200)
  async addSign(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(flowAddSignSchema)) body: FlowAddSignInput,
  ) {
    return this.flowService.addSign(auth, id, body);
  }
}
