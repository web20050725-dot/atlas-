import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { IamService } from './iam.service';
import {
  explainSchema,
  grantAssignmentsSchema,
  type ExplainInput,
  type GrantAssignmentsInput,
} from './iam.schemas';

@Controller('iam')
export class IamController {
  constructor(@Inject(IamService) private readonly iamService: IamService) {}

  @Get('roles')
  async roles(@CurrentAuth() auth: AuthContext) {
    return this.iamService.listRoles(auth);
  }

  @Get('permissions/catalog')
  async catalog(@CurrentAuth() auth: AuthContext) {
    return this.iamService.permissionCatalog(auth);
  }

  @Get('roles/:id')
  async role(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.iamService.getRole(auth, id);
  }

  @Get('roles/:id/assignments')
  async assignments(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.iamService.listAssignments(auth, id);
  }

  @Post('roles/:id/assignments')
  @HttpCode(200)
  async grant(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(grantAssignmentsSchema)) body: GrantAssignmentsInput,
  ) {
    return this.iamService.grantAssignments(auth, id, body);
  }

  @Delete('roles/:id/assignments/:assignId')
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Param('assignId') assignId: string,
  ) {
    return this.iamService.removeAssignment(auth, id, assignId);
  }

  @Post('explain')
  @HttpCode(200)
  async explain(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(explainSchema)) body: ExplainInput,
  ) {
    return this.iamService.explain(auth, body);
  }
}
