import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES, type CurrentUser } from '@atlas/shared-types';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../../common/security/password.service';
import { LoginAttemptService } from '../../common/security/login-attempt.service';
import { readCookie } from '../../common/http/cookies';
import { AuthRepository, type UserContextRecord } from './auth.repository';
import {
  CSRF_COOKIE,
  SESSION_COOKIE,
  SESSION_RENEW_THRESHOLD_MS,
  SESSION_TTL_MS,
} from './auth.cookies';
import type { AuthContext, AuthClientType, LoginContext, LoginOutcome } from './auth.types';
import type { InviteAcceptInput } from './auth.schemas';

function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function toCurrentUser(context: UserContextRecord): CurrentUser {
  return {
    id: context.user.id,
    username: context.user.username,
    name: context.user.name,
    employeeNo: context.user.employeeNo ?? undefined,
    isConfigAdmin: context.isConfigAdmin,
    permissions: context.permissions,
    dataScope: context.dataScope,
    configVersion: context.tenant.configVersion,
    mustChangePassword: context.user.mustChangePassword,
  };
}

function toLoginOutcome(
  context: UserContextRecord,
  clientType: AuthClientType,
  sessionToken: string,
  csrfToken?: string,
): LoginOutcome {
  const cookie = clientType === 'web' || clientType === 'h5';
  return {
    user: toCurrentUser(context),
    sessionToken,
    cookie,
    csrfToken: cookie ? csrfToken : undefined,
  };
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(AuthRepository) private readonly repository: AuthRepository,
    @Inject(PasswordService) private readonly passwordService: PasswordService,
    @Inject(LoginAttemptService) private readonly loginAttempts: LoginAttemptService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async login(
    input: { username: string; password: string; clientType: AuthClientType },
    context: LoginContext,
  ): Promise<LoginOutcome> {
    const username = input.username.trim();
    await this.loginAttempts.assertAllowed(context.ip, username);

    const loginUser = await this.repository.findLoginUser(username);
    if (!loginUser) {
      await this.loginAttempts.recordFailure(context.ip, username);
      await this.auditLoginFailure(context, username, '用户不存在');
      throw new AppException(ERROR_CODES.AUTH_INVALID_CREDENTIALS, '账号或密码错误', 401);
    }

    if (loginUser.tenant.status !== 'active') {
      await this.audit.tryRecord({
        tenantId: loginUser.tenant.id,
        userId: loginUser.user.id,
        channel: context.clientType,
        action: 'auth.login',
        targetType: 'tenant',
        targetId: loginUser.tenant.id,
        detail: { username, reason: '企业已停用' },
        result: 'denied',
        ip: context.ip,
        traceId: context.traceId,
      });
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '企业已停用，请联系平台管理员', 403);
    }

    if (loginUser.user.isServiceAccount) {
      await this.audit.tryRecord({
        tenantId: loginUser.tenant.id,
        userId: loginUser.user.id,
        channel: context.clientType,
        action: 'auth.login',
        targetType: 'user',
        targetId: loginUser.user.id,
        detail: { username, reason: '服务账号禁止人工登录' },
        result: 'denied',
        ip: context.ip,
        traceId: context.traceId,
      });
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '服务账号禁止人工登录', 403);
    }

    if (loginUser.user.status !== 'active') {
      await this.audit.tryRecord({
        tenantId: loginUser.tenant.id,
        userId: loginUser.user.id,
        channel: context.clientType,
        action: 'auth.login',
        targetType: 'user',
        targetId: loginUser.user.id,
        detail: { username, reason: '账号已停用' },
        result: 'denied',
        ip: context.ip,
        traceId: context.traceId,
      });
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '账号已停用，请联系管理员', 403);
    }

    const passwordOk = await this.passwordService.verify(
      loginUser.user.passwordHash,
      input.password,
    );
    if (!passwordOk) {
      await this.loginAttempts.recordFailure(context.ip, username);
      await this.auditLoginFailure(
        context,
        username,
        '密码错误',
        loginUser.tenant.id,
        loginUser.user.id,
      );
      throw new AppException(ERROR_CODES.AUTH_INVALID_CREDENTIALS, '账号或密码错误', 401);
    }

    await this.loginAttempts.recordSuccess(username);
    await this.repository.markLogin(loginUser.tenant.id, loginUser.user.id);

    const sessionToken = randomToken();
    const csrfToken = randomToken();
    await this.repository.createSession({
      tenantId: loginUser.tenant.id,
      userId: loginUser.user.id,
      tokenHash: hashToken(sessionToken),
      clientType: input.clientType,
      deviceInfo: context.deviceInfo,
      ip: context.ip,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });

    const userContext = await this.repository.getUserContext(
      loginUser.tenant.id,
      loginUser.user.id,
    );
    if (!userContext) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, '账号状态异常', 401);
    }

    await this.audit.tryRecord({
      tenantId: loginUser.tenant.id,
      userId: loginUser.user.id,
      channel: input.clientType,
      action: 'auth.login',
      targetType: 'user',
      targetId: loginUser.user.id,
      detail: { username, clientType: input.clientType },
      result: 'ok',
      ip: context.ip,
      traceId: context.traceId,
    });

    return toLoginOutcome(userContext, input.clientType, sessionToken, csrfToken);
  }

  async authenticate(request: FastifyRequest): Promise<AuthContext | null> {
    const authorization = request.headers.authorization;
    const bearerToken =
      typeof authorization === 'string' && authorization.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length).trim()
        : undefined;
    const cookieToken = readCookie(request, SESSION_COOKIE);
    const rawToken = bearerToken || cookieToken;
    if (!rawToken) {
      return null;
    }

    const sessionRecord = await this.repository.findSessionByTokenHash(hashToken(rawToken));
    if (!sessionRecord) {
      throw new AppException(ERROR_CODES.AUTH_SESSION_EXPIRED, '登录状态已失效，请重新登录', 401);
    }

    if (sessionRecord.tenant.status !== 'active') {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '企业已停用，请联系平台管理员', 403);
    }
    if (sessionRecord.user.isServiceAccount) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '服务账号禁止人工登录', 403);
    }
    if (sessionRecord.user.status !== 'active') {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '账号已停用，请联系管理员', 403);
    }

    const userContext = await this.repository.getUserContext(
      sessionRecord.tenant.id,
      sessionRecord.user.id,
    );
    if (!userContext) {
      throw new AppException(ERROR_CODES.AUTH_SESSION_EXPIRED, '登录状态已失效，请重新登录', 401);
    }

    const currentUser = toCurrentUser(userContext);
    return {
      user: sessionRecord.user,
      tenant: sessionRecord.tenant,
      session: sessionRecord.session,
      currentUser,
      via: bearerToken ? 'bearer' : 'cookie',
      csrfToken: readCookie(request, CSRF_COOKIE),
    };
  }

  async renewSessionIfNeeded(auth: AuthContext): Promise<boolean> {
    const remaining = auth.session.expiresAt.getTime() - Date.now();
    if (remaining >= SESSION_RENEW_THRESHOLD_MS) {
      return false;
    }
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await this.repository.touchSession(auth.session.id, expiresAt);
    auth.session.expiresAt = expiresAt;
    return true;
  }

  async logout(auth: AuthContext): Promise<void> {
    await this.repository.revokeSession(auth.tenant.id, auth.session.id, auth.user.id);
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.session.clientType,
      action: 'auth.logout',
      targetType: 'session',
      targetId: auth.session.id,
      result: 'ok',
      ip: auth.session.ip,
    });
  }

  async changePassword(
    auth: AuthContext,
    input: { currentPassword: string; newPassword: string },
  ): Promise<CurrentUser> {
    const verified = await this.passwordService.verify(
      auth.user.passwordHash,
      input.currentPassword,
    );
    if (!verified) {
      throw new AppException(ERROR_CODES.AUTH_INVALID_CREDENTIALS, '当前密码不正确', 400);
    }
    if (input.currentPassword === input.newPassword) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '新密码不能与当前密码相同', 400, [
        { field: 'newPassword', message: '新密码不能与当前密码相同' },
      ]);
    }
    this.passwordService.assertStrong(input.newPassword, auth.user.username);

    const passwordHash = await this.passwordService.hash(input.newPassword);
    await this.repository.updatePassword(auth.tenant.id, auth.user.id, passwordHash);
    await this.repository.revokeAllUserSessions(auth.tenant.id, auth.user.id, auth.session.id);
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.session.clientType,
      action: 'auth.password.change',
      targetType: 'user',
      targetId: auth.user.id,
      result: 'ok',
      ip: auth.session.ip,
    });

    return {
      ...auth.currentUser,
      mustChangePassword: false,
    };
  }

  /**
   * 为微信通道动作构造受信上下文。
   *
   * 只允许由已完成 Gateway 回调验签 + 员工身份绑定校验的通道服务调用；
   * 使用内存中的短时合成会话，不创建浏览器会话，也不绕过用户状态检查。
   */
  async buildChannelAuth(
    tenantId: string,
    userId: string,
    context: { ip?: string; deviceInfo?: string } = {},
  ): Promise<AuthContext> {
    const userContext = await this.repository.getUserContext(tenantId, userId);
    if (!userContext) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '通道用户不存在或已停用', 403);
    }
    if (userContext.tenant.status !== 'active') {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '企业已停用，请联系平台管理员', 403);
    }
    if (userContext.user.isServiceAccount) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '服务账号禁止使用微信通道', 403);
    }
    if (userContext.user.status !== 'active') {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '账号已停用，请联系管理员', 403);
    }
    const now = new Date();
    return {
      user: userContext.user,
      tenant: userContext.tenant,
      session: {
        id: randomUUID(),
        tenantId,
        userId,
        tokenHash: `channel:${hashToken(randomToken())}`,
        clientType: 'wechat_clawbot',
        deviceInfo: context.deviceInfo ?? 'openclaw-wechat',
        ip: context.ip ?? null,
        expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
        lastActiveAt: now,
        revokedAt: null,
        createdAt: now,
      },
      currentUser: toCurrentUser(userContext),
      via: 'wechat_clawbot',
    };
  }

  /** H5 短链换取的正式浏览器会话（clientType=h5），复用统一 cookie/CSRF 机制。 */
  async issueH5Session(
    tenantId: string,
    userId: string,
    context: { ip?: string; deviceInfo?: string; traceId?: string } = {},
  ): Promise<{ auth: AuthContext; sessionToken: string; csrfToken: string }> {
    const userContext = await this.repository.getUserContext(tenantId, userId);
    if (!userContext) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '通道用户不存在或已停用', 403);
    }
    if (
      userContext.tenant.status !== 'active' ||
      userContext.user.status !== 'active' ||
      userContext.user.isServiceAccount
    ) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '账号不可用，请联系管理员', 403);
    }
    const sessionToken = randomToken();
    const csrfToken = randomToken();
    const session = await this.repository.createSession({
      tenantId,
      userId,
      tokenHash: hashToken(sessionToken),
      clientType: 'h5',
      deviceInfo: context.deviceInfo ?? 'openclaw-wechat',
      ip: context.ip,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });
    await this.audit.tryRecord({
      tenantId,
      userId,
      channel: 'h5',
      action: 'auth.channel.h5_login',
      targetType: 'user',
      targetId: userId,
      detail: { source: 'wechat_clawbot' },
      result: 'ok',
      ip: context.ip,
      traceId: context.traceId,
    });
    return {
      auth: {
        user: userContext.user,
        tenant: userContext.tenant,
        session,
        currentUser: toCurrentUser(userContext),
        via: 'cookie',
        csrfToken,
      },
      sessionToken,
      csrfToken,
    };
  }

  async getMe(auth: AuthContext): Promise<CurrentUser> {
    return auth.currentUser;
  }

  async listSessions(auth: AuthContext): Promise<
    Array<{
      id: string;
      clientType: string;
      deviceInfo: string | null;
      ip: string | null;
      lastActiveAt: Date;
      createdAt: Date;
      current: boolean;
    }>
  > {
    const sessions = await this.repository.listSessions(auth.tenant.id, auth.user.id);
    return sessions.map((session) => ({
      id: session.id,
      clientType: session.clientType,
      deviceInfo: session.deviceInfo,
      ip: session.ip,
      lastActiveAt: session.lastActiveAt,
      createdAt: session.createdAt,
      current: session.id === auth.session.id,
    }));
  }

  async revokeSession(auth: AuthContext, sessionId: string): Promise<void> {
    if (sessionId === auth.session.id) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '请使用退出登录结束当前会话', 400);
    }
    const sessions = await this.repository.listSessions(auth.tenant.id, auth.user.id);
    if (!sessions.some((session) => session.id === sessionId)) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '会话不存在', 404);
    }
    await this.repository.revokeSession(auth.tenant.id, sessionId, auth.user.id);
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.session.clientType,
      action: 'auth.session.revoke',
      targetType: 'session',
      targetId: sessionId,
      result: 'ok',
      ip: auth.session.ip,
    });
  }

  async listIdentities(auth: AuthContext) {
    const identities = await this.repository.listIdentities(auth.tenant.id, auth.user.id);
    return identities.map((identity) => ({
      id: identity.id,
      channelType: identity.channelType,
      externalId: identity.externalId,
      accountId: identity.accountId,
      displayName: identity.displayName,
      status: identity.status,
      boundAt: identity.boundAt,
    }));
  }

  async revokeIdentity(auth: AuthContext, identityId: string): Promise<void> {
    const revoked = await this.repository.revokeIdentity(auth.tenant.id, auth.user.id, identityId);
    if (!revoked) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '通道身份不存在', 404);
    }
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.session.clientType,
      action: 'auth.identity.revoke',
      targetType: 'user_identity',
      targetId: identityId,
      result: 'ok',
      ip: auth.session.ip,
    });
  }

  async getInvite(token: string) {
    const record = await this.repository.findInviteByToken(token);
    if (!record) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '邀请链接不存在或已失效', 404);
    }
    if (record.tenant.status !== 'active') {
      throw new AppException(ERROR_CODES.NOT_FOUND, '邀请链接不存在或已失效', 404);
    }
    if (record.invite.expiresAt.getTime() <= Date.now()) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '邀请链接已过期', 404);
    }
    if (record.invite.maxUses !== null && record.invite.usedCount >= record.invite.maxUses) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '邀请链接已使用完毕', 404);
    }
    return {
      tenantName: record.tenant.name,
      expiresAt: record.invite.expiresAt,
      orgUnitId: record.invite.orgUnitId,
      positionId: record.invite.positionId,
    };
  }

  async acceptInvite(
    token: string,
    input: InviteAcceptInput,
    context: LoginContext,
  ): Promise<LoginOutcome> {
    this.passwordService.assertStrong(input.password, input.username);
    const passwordHash = await this.passwordService.hash(input.password);

    let invited;
    try {
      invited = await this.repository.acceptInvite({
        token,
        username: input.username,
        name: input.name,
        phone: input.phone,
        passwordHash,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      if (reason === 'USERNAME_CONFLICT') {
        throw new AppException(ERROR_CODES.CONFLICT, '该账号已存在', 409);
      }
      if (
        reason === 'INVITE_NOT_FOUND' ||
        reason === 'INVITE_EXPIRED' ||
        reason === 'INVITE_EXHAUSTED'
      ) {
        throw new AppException(ERROR_CODES.NOT_FOUND, '邀请链接不存在或已失效', 404);
      }
      throw error;
    }

    const sessionToken = randomToken();
    const csrfToken = randomToken();
    await this.repository.createSession({
      tenantId: invited.tenant.id,
      userId: invited.user.id,
      tokenHash: hashToken(sessionToken),
      clientType: 'web',
      deviceInfo: context.deviceInfo,
      ip: context.ip,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });

    const userContext = await this.repository.getUserContext(invited.tenant.id, invited.user.id);
    if (!userContext) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, '账号状态异常', 401);
    }

    await this.audit.tryRecord({
      tenantId: invited.tenant.id,
      userId: invited.user.id,
      channel: 'web',
      action: 'auth.invite.accept',
      targetType: 'user',
      targetId: invited.user.id,
      detail: { username: invited.user.username },
      result: 'ok',
      ip: context.ip,
      traceId: context.traceId,
    });

    return toLoginOutcome(userContext, 'web', sessionToken, csrfToken);
  }

  private async auditLoginFailure(
    context: LoginContext,
    username: string,
    reason: string,
    tenantId?: string,
    userId?: string,
  ): Promise<void> {
    const resolvedTenantId = tenantId ?? (await this.repository.getDefaultTenantId());
    if (!resolvedTenantId) {
      return;
    }
    await this.audit.tryRecord({
      tenantId: resolvedTenantId,
      userId: userId ?? null,
      channel: context.clientType,
      action: 'auth.login',
      targetType: 'user',
      targetId: userId ?? null,
      detail: { username, reason, clientType: context.clientType },
      result: 'failed',
      ip: context.ip,
      traceId: context.traceId,
    });
  }
}
