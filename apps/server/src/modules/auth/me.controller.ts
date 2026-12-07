import { Controller, Delete, Get, HttpCode, Inject, Param } from '@nestjs/common';
import type { CurrentUser } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { AuthService } from './auth.service';
import type { AuthContext } from './auth.types';

@Controller('me')
export class MeController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Get()
  async me(@CurrentAuth() auth: AuthContext): Promise<CurrentUser> {
    return this.authService.getMe(auth);
  }

  @Get('identities')
  async identities(@CurrentAuth() auth: AuthContext) {
    return this.authService.listIdentities(auth);
  }

  @Delete('identities/:id')
  @HttpCode(200)
  async revokeIdentity(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
  ): Promise<{ revoked: true }> {
    await this.authService.revokeIdentity(auth, id);
    return { revoked: true };
  }

  @Get('sessions')
  async sessions(@CurrentAuth() auth: AuthContext) {
    return this.authService.listSessions(auth);
  }

  @Delete('sessions/:id')
  @HttpCode(200)
  async revokeSession(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
  ): Promise<{ revoked: true }> {
    await this.authService.revokeSession(auth, id);
    return { revoked: true };
  }
}
