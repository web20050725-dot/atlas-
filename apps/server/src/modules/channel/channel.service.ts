import { createHash, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { AesGcmService } from '../../common/security/aes-gcm.service';
import { AgentChannelService } from '../agent/agent.channel.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { FlowService } from '../flow/flow.service';
import type { AuthContext } from '../auth/auth.types';
import {
  CHANNEL_CONFIG,
  OPENCLAW_GATEWAY,
  type ChannelConfig,
  type OpenClawGateway,
  type OpenClawInboundMessage,
} from './channel.types';
import { ChannelRepository, hashChannelToken, newChannelToken } from './channel.repository';
import { ChannelLinkService } from './channel-link.service';
import { parseOpenClawInbound } from './openclaw/openclaw.types';
import { verifyOpenClawSignature } from './openclaw/openclaw.signature';

const CHANNEL_TYPE = 'wechat_clawbot';
const MAX_BIND_ATTEMPTS = 5;
const HELP_TEXT = [
  'Atlas 微信助手支持：',
  '· 直接提问：查制度、报销标准、操作规定',
  '· 办事：报销、请假、采购、报工、查进度',
  '· 配置：配置管理员可改流程、字段与权限（只生成变更集）',
  '· 待办：查看待审批任务',
  '· 1 或 同意：同意当前任务',
  '· 2：驳回当前任务（随后回复「驳回 原因」）',
  '· 详情：打开当前任务 H5 详情',
  '· 确认发布：发布最近一张配置变更集草稿',
  '· 帮助：查看本说明',
].join('\n');

interface ResolvedInbound {
  tenantId: string;
  accountId: string;
  message: OpenClawInboundMessage;
}

@Injectable()
export class ChannelService implements OnModuleInit {
  private readonly logger = new Logger(ChannelService.name);

  constructor(
    @Inject(CHANNEL_CONFIG) private readonly config: ChannelConfig,
    @Inject(OPENCLAW_GATEWAY) private readonly gateway: OpenClawGateway,
    @Inject(ChannelRepository) private readonly repository: ChannelRepository,
    @Inject(ChannelLinkService) private readonly links: ChannelLinkService,
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(FlowService) private readonly flowService: FlowService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AesGcmService) private readonly aes: AesGcmService,
    @Inject(AgentChannelService) private readonly agents: AgentChannelService,
  ) {}

  onModuleInit(): void {
    this.gateway.onInbound((event) => {
      void this.handleGatewayEvent(event).catch((error: unknown) => {
        this.logger.warn(`OpenClaw 入站事件处理失败：${errorText(error)}`);
      });
    });
  }

  async getStatus(auth: AuthContext) {
    this.assertAdmin(auth);
    const [accounts, counts] = await Promise.all([
      this.repository.listAccounts(auth.tenant.id, CHANNEL_TYPE),
      this.repository.statusCounts(auth.tenant.id, CHANNEL_TYPE),
    ]);
    return {
      channelType: CHANNEL_TYPE,
      enabled: this.gateway.enabled,
      connected: this.gateway.connected,
      accounts: accounts.map((account) => ({
        accountId: account.accountId,
        displayName: account.displayName,
        status: account.status,
        linkedAt: account.linkedAt,
        lastSeenAt: account.lastSeenAt,
      })),
      activeIdentities: counts.activeIdentities,
      pendingBindings: counts.pendingBindings,
      lastInboundAt: counts.lastInboundAt,
      lastOutboundAt: counts.lastOutboundAt,
    };
  }

  async startBind(auth: AuthContext) {
    this.assertAdmin(auth);
    if (!this.gateway.enabled) {
      throw new AppException(
        ERROR_CODES.CHAN_NOT_CONFIGURED,
        'OpenClaw 微信通道未配置，请先部署 Gateway 与微信插件',
        503,
      );
    }
    const existing = await this.repository.findActiveLoginSession(auth.tenant.id, CHANNEL_TYPE);
    if (existing) {
      return this.loginView(existing);
    }
    const started = await this.gateway.startLogin({
      channel: this.config.openclawChannel,
      accountId: this.config.openclawAccountId,
    });
    if (!started.qrDataUrl) {
      throw new AppException(ERROR_CODES.CHAN_BIND_FAILED, '未获取到扫码二维码', 502);
    }
    const token = newChannelToken();
    const expiresAt = new Date(Date.now() + this.config.loginTtlMs);
    const session = await this.repository.createLoginSession({
      tenantId: auth.tenant.id,
      channelType: CHANNEL_TYPE,
      tokenHash: hashChannelToken(token),
      qrEnc: this.aes.encrypt(started.qrDataUrl),
      gatewaySessionKey: started.sessionKey,
      createdBy: auth.user.id,
      expiresAt,
    });
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.session.clientType,
      action: 'channel.bind.start',
      targetType: 'channel',
      targetId: CHANNEL_TYPE,
      detail: { accountId: this.config.openclawAccountId },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.loginView(session);
  }

  async getBindStatus(auth: AuthContext, sessionId: string) {
    this.assertAdmin(auth);
    let session = await this.repository.findLoginSession(auth.tenant.id, sessionId);
    if (!session) throw new AppException(ERROR_CODES.NOT_FOUND, '扫码会话不存在', 404);
    if (session.status === 'pending' && session.expiresAt.getTime() <= Date.now()) {
      await this.repository.updateLoginSession(session.id, { status: 'expired', qrEnc: null });
      session = { ...session, status: 'expired', qrEnc: null };
    }
    if (session.status === 'pending') {
      const status = await this.gateway.getLoginStatus({
        channel: this.config.openclawChannel,
        accountId: this.config.openclawAccountId,
      });
      if (status.linked) {
        const linkedAt = new Date();
        await this.repository.upsertAccount({
          tenantId: auth.tenant.id,
          channelType: CHANNEL_TYPE,
          accountId: status.accountId || this.config.openclawAccountId,
          displayName: status.displayName,
          credentialRefEnc: this.aes.encrypt(
            JSON.stringify({
              source: 'openclaw',
              accountId: status.accountId || this.config.openclawAccountId,
            }),
          ),
          linkedAt,
        });
        await this.repository.updateLoginSession(session.id, {
          status: 'confirmed',
          completedAt: linkedAt,
          qrEnc: null,
        });
        session = { ...session, status: 'confirmed', completedAt: linkedAt, qrEnc: null };
        await this.audit.tryRecord({
          tenantId: auth.tenant.id,
          userId: auth.user.id,
          channel: auth.session.clientType,
          action: 'channel.bind.confirmed',
          targetType: 'channel',
          targetId: CHANNEL_TYPE,
          detail: { accountId: status.accountId },
          result: 'ok',
          ip: auth.session.ip,
        });
      }
    }
    return this.loginView(session);
  }

  async cancelBind(auth: AuthContext, sessionId: string) {
    this.assertAdmin(auth);
    const session = await this.repository.findLoginSession(auth.tenant.id, sessionId);
    if (!session) throw new AppException(ERROR_CODES.NOT_FOUND, '扫码会话不存在', 404);
    if (session.status === 'pending') {
      await this.repository.updateLoginSession(session.id, { status: 'cancelled', qrEnc: null });
    }
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.session.clientType,
      action: 'channel.bind.cancel',
      targetType: 'channel',
      targetId: session.id,
      result: 'ok',
      ip: auth.session.ip,
    });
    return { sessionId: session.id, status: 'cancelled' };
  }

  async verifyBind(input: {
    sessionId: string;
    sessionToken: string;
    employeeNo: string;
    phone: string;
    ip?: string;
    traceId?: string;
  }) {
    const session = await this.repository.findBindSessionById(input.sessionId);
    if (!session) throw new AppException(ERROR_CODES.NOT_FOUND, '绑定会话不存在', 404);
    if (!safeEqual(hashChannelToken(input.sessionToken), session.tokenHash)) {
      throw new AppException(ERROR_CODES.CHAN_BIND_FAILED, '绑定令牌无效', 400);
    }
    if (session.status !== 'pending') {
      throw new AppException(ERROR_CODES.CHAN_BIND_EXPIRED, '绑定会话已结束', 410);
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      await this.repository.updateBindSession(session.id, { status: 'expired' });
      throw new AppException(ERROR_CODES.CHAN_BIND_EXPIRED, '绑定会话已过期', 410);
    }
    const attempts = await this.repository.incrementBindAttempts(session.id);
    if (attempts > MAX_BIND_ATTEMPTS) {
      await this.repository.updateBindSession(session.id, { status: 'cancelled' });
      throw new AppException(ERROR_CODES.CHAN_BIND_FAILED, '尝试次数过多，请稍后重新发起', 429);
    }
    const row = await this.verifyEmployee(
      session.tenantId,
      session.channelType,
      session.accountId,
      input.employeeNo,
      input.phone,
      session.externalId,
      session.displayName ?? undefined,
    );
    await this.repository.updateBindSession(session.id, {
      status: 'verified',
      verifiedUserId: row.userId,
      completedAt: new Date(),
    });
    await this.audit.tryRecord({
      tenantId: session.tenantId,
      userId: row.userId,
      channel: CHANNEL_TYPE,
      action: 'channel.bind.verified',
      targetType: 'user',
      targetId: row.userId,
      detail: { channelType: session.channelType, accountId: session.accountId },
      result: 'ok',
      ip: input.ip,
      traceId: input.traceId,
    });
    return { status: 'verified', userId: row.userId, displayName: row.displayName };
  }

  async handleCallback(input: {
    channelType: string;
    body: unknown;
    signature?: string;
    timestamp?: string;
    ip?: string;
    traceId?: string;
  }): Promise<{ accepted: boolean; duplicate?: boolean; reason?: string }> {
    if (!this.config.callbackSecret) {
      throw new AppException(ERROR_CODES.CHAN_NOT_CONFIGURED, 'OpenClaw 回调密钥未配置', 503);
    }
    const valid = verifyOpenClawSignature({
      body: input.body,
      signature: input.signature,
      timestamp: input.timestamp,
      secret: this.config.callbackSecret,
    });
    if (!valid) {
      throw new AppException(ERROR_CODES.CHAN_SIGNATURE_INVALID, '回调签名无效或已过期', 401);
    }
    return this.handleInbound(input.body, input.ip, input.traceId);
  }

  async handleGatewayEvent(event: unknown): Promise<void> {
    const frame = asRecord(event);
    const payload = frame?.payload ?? event;
    await this.handleInbound(payload, 'openclaw-gateway', undefined);
  }

  async handleInbound(
    payload: unknown,
    ip?: string,
    _traceId?: string,
  ): Promise<{ accepted: boolean; duplicate?: boolean; reason?: string }> {
    const message = parseOpenClawInbound(payload);
    if (!message) return { accepted: false, reason: 'ignored' };
    const tenantId = await this.resolveTenant(payload, message.accountId);
    if (!tenantId) {
      throw new AppException(
        ERROR_CODES.CHAN_NOT_CONFIGURED,
        '无法识别消息所属企业，请先完成扫码绑定',
        503,
      );
    }
    const accountId = message.accountId || this.config.openclawAccountId;
    const inboundId = await this.repository.createInboundMessage({
      tenantId,
      channelType: CHANNEL_TYPE,
      accountId,
      message,
    });
    if (!inboundId) return { accepted: true, duplicate: true };
    const resolved: ResolvedInbound = { tenantId, accountId, message };
    try {
      const identity = await this.repository.findActiveExternalIdentity({
        tenantId,
        channelType: CHANNEL_TYPE,
        accountId,
        externalId: message.externalId,
      });
      if (!identity) {
        await this.handleUnbound(resolved);
        await this.repository.markInboundMessage(inboundId, 'processed');
        return { accepted: true };
      }
      const auth = await this.authService.buildChannelAuth(tenantId, identity.userId, {
        ip,
        deviceInfo: 'openclaw-wechat',
      });
      await this.processText(auth, resolved);
      await this.repository.markInboundMessage(inboundId, 'processed', undefined, identity.userId);
      return { accepted: true };
    } catch (error) {
      const messageText = errorText(error);
      this.logger.warn(`微信入站消息处理失败：${messageText}`);
      await this.repository.markInboundMessage(inboundId, 'failed', messageText);
      await this.sendReply(
        tenantId,
        accountId,
        message,
        error instanceof AppException
          ? error.message
          : '处理消息时遇到问题，请稍后重试或回复「帮助」。',
      );
      return { accepted: false, reason: messageText };
    }
  }

  private async handleUnbound(resolved: ResolvedInbound): Promise<void> {
    const { tenantId, accountId, message } = resolved;
    const text = message.text.trim();
    let session = await this.repository.findPendingBindByExternal({
      tenantId,
      channelType: CHANNEL_TYPE,
      accountId,
      externalId: message.externalId,
    });
    if (!session) {
      session = await this.repository.createBindSession({
        tenantId,
        channelType: CHANNEL_TYPE,
        accountId,
        externalId: message.externalId,
        displayName: message.displayName,
        tokenHash: hashChannelToken(newChannelToken()),
        expiresAt: new Date(Date.now() + this.config.bindTtlMs),
      });
    }
    if (/^绑定\s+/.test(text)) {
      await this.completeBindingFromChat(session, resolved);
      return;
    }
    await this.sendReply(
      tenantId,
      accountId,
      message,
      [
        '你的微信尚未绑定 Atlas 账号。',
        '请直接回复：绑定 工号 手机号',
        '例如：绑定 E1001 13800000001',
        `绑定会话 ${Math.max(1, Math.ceil((session.expiresAt.getTime() - Date.now()) / 60000))} 分钟内有效。`,
      ].join('\n'),
    );
  }

  private async completeBindingFromChat(
    session: NonNullable<Awaited<ReturnType<ChannelRepository['findPendingBindByExternal']>>>,
    resolved: ResolvedInbound,
  ): Promise<void> {
    const { tenantId, accountId, message } = resolved;
    const match = /^绑定\s+(\S+)\s+(\S+)\s*$/.exec(message.text.trim());
    if (!match) {
      await this.sendReply(tenantId, accountId, message, '格式不正确。请回复：绑定 工号 手机号');
      return;
    }
    const attempts = await this.repository.incrementBindAttempts(session.id);
    if (!session || attempts > MAX_BIND_ATTEMPTS) {
      await this.repository.updateBindSession(session.id, { status: 'cancelled' });
      await this.sendReply(
        tenantId,
        accountId,
        message,
        '绑定尝试次数过多，请 30 分钟后重新发送消息。',
      );
      return;
    }
    try {
      const row = await this.verifyEmployee(
        tenantId,
        session.channelType,
        session.accountId,
        match[1] ?? '',
        match[2] ?? '',
        session.externalId,
        session.displayName ?? undefined,
      );
      await this.repository.updateBindSession(session.id, {
        status: 'verified',
        verifiedUserId: row.userId,
        completedAt: new Date(),
      });
      await this.audit.tryRecord({
        tenantId,
        userId: row.userId,
        channel: CHANNEL_TYPE,
        action: 'channel.bind.verified',
        targetType: 'user',
        targetId: row.userId,
        detail: { channelType: CHANNEL_TYPE, accountId },
        result: 'ok',
        ip: undefined,
      });
      await this.sendReply(
        tenantId,
        accountId,
        message,
        `绑定成功，${row.displayName}。回复「待办」查看待审批任务，回复「帮助」查看全部指令。`,
      );
    } catch (error) {
      const remaining = Math.max(0, MAX_BIND_ATTEMPTS - attempts);
      await this.sendReply(
        tenantId,
        accountId,
        message,
        `${error instanceof AppException ? error.message : '绑定失败'}。还可尝试 ${remaining} 次。`,
      );
    }
  }

  private async verifyEmployee(
    tenantId: string,
    channelType: string,
    accountId: string,
    employeeNo: string,
    phone: string,
    externalId: string,
    displayName?: string,
  ) {
    const user = await this.repository.findUserByEmployeeNoAndPhone(tenantId, employeeNo, phone);
    if (!user) {
      throw new AppException(ERROR_CODES.CHAN_BIND_FAILED, '工号与手机号不匹配，请核对后重试', 400);
    }
    const identity = await this.repository.bindIdentity({
      tenantId,
      userId: user.id,
      channelType,
      accountId,
      externalId,
      displayName: displayName ?? user.name,
      credentialsEnc: this.aes.encrypt(JSON.stringify({ source: 'openclaw', accountId })),
    });
    return { userId: user.id, displayName: user.name, identityId: identity.id };
  }

  private async processText(auth: AuthContext, resolved: ResolvedInbound): Promise<void> {
    const { tenantId, accountId, message } = resolved;
    const text = message.text.trim();
    if (/^(帮助|help)$/i.test(text)) {
      await this.sendReply(tenantId, accountId, message, HELP_TEXT);
      return;
    }
    if (text === '待办') {
      await this.listTodos(auth, resolved);
      return;
    }
    if (text === '详情') {
      await this.sendDetail(auth, resolved);
      return;
    }

    const actions = await this.pendingActions(resolved);
    const hasApprove = actions.some((item) => item.replyCode === '1');
    const hasReject = actions.some((item) => item.replyCode === '2');
    if ((text === '1' || text === '同意' || text === '确认') && hasApprove) {
      await this.approve(auth, resolved);
      return;
    }
    if (text === '2' && hasReject) {
      await this.askRejectReason(auth, resolved);
      return;
    }
    if (text.startsWith('驳回') && actions.length > 0) {
      await this.reject(auth, resolved, text.replace(/^驳回\s*/, '').trim());
      return;
    }

    try {
      const result = await this.agents.handleText(auth, text);
      await this.sendReply(tenantId, accountId, message, result.answer);
    } catch (error) {
      if (error instanceof AppException) {
        await this.sendReply(tenantId, accountId, message, `智能体提示：${error.message}`);
        return;
      }
      throw error;
    }
  }

  private async listTodos(auth: AuthContext, resolved: ResolvedInbound): Promise<void> {
    const result = await this.flowService.listTasks(auth, {
      tab: 'pending',
      page: 1,
      pageSize: 5,
    });
    if (result.items.length === 0) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '当前没有待审批任务。',
      );
      return;
    }
    const lines = ['你的待审批任务（最多 5 条）：'];
    const items = result.items as Array<{
      task?: { nodeName?: string | null };
      recordTitle?: string | null;
    }>;
    items.forEach((item, index) => {
      const title = String(item.recordTitle ?? '未命名记录');
      const node = String(item.task?.nodeName ?? '审批');
      lines.push(`${index + 1}. ${title} · ${node}`);
    });
    lines.push('回复「详情」打开第一条任务 H5 详情；回复「1」同意当前最新任务。');
    await this.sendReply(resolved.tenantId, resolved.accountId, resolved.message, lines.join('\n'));
  }

  private async approve(auth: AuthContext, resolved: ResolvedInbound): Promise<void> {
    const actions = await this.pendingActions(resolved);
    const action = actions.find((item) => item.replyCode === '1');
    if (!action) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '没有可处理的待办。回复「待办」查看当前任务。',
      );
      return;
    }
    if (action.actionType !== 'approve') {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '该动作已进入其他处理流程，请回复「待办」重新查看。',
      );
      return;
    }
    const consumed = await this.repository.consumePendingAction(action.id);
    if (!consumed) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '该任务已处理，请勿重复提交。',
      );
      return;
    }
    try {
      await this.flowService.approve(auth, action.targetId, {
        comment: '通过微信快捷回复同意',
      });
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '已同意该审批任务。',
      );
    } catch (error) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        flowErrorMessage(error),
      );
    }
  }

  private async askRejectReason(_auth: AuthContext, resolved: ResolvedInbound): Promise<void> {
    const actions = await this.pendingActions(resolved);
    const action = actions.find((item) => item.replyCode === '2');
    if (!action) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '没有可驳回的待办。回复「待办」查看当前任务。',
      );
      return;
    }
    if (action.actionType === 'reject' || action.actionType === 'reject_reason') {
      await this.repository.changePendingActionType(
        action.id,
        'reject_reason',
        new Date(Date.now() + this.config.pendingActionTtlMs),
      );
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '请回复：驳回 原因',
      );
      return;
    }
    await this.sendReply(
      resolved.tenantId,
      resolved.accountId,
      resolved.message,
      '该动作不支持驳回，请回复「待办」重新查看。',
    );
  }

  private async reject(
    auth: AuthContext,
    resolved: ResolvedInbound,
    reason: string,
  ): Promise<void> {
    if (!reason) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '请回复：驳回 原因',
      );
      return;
    }
    const actions = await this.pendingActions(resolved);
    const action = actions.find(
      (item) => item.actionType === 'reject_reason' || item.actionType === 'reject',
    );
    if (!action) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '没有可驳回的待办。回复「待办」查看当前任务。',
      );
      return;
    }
    const consumed = await this.repository.consumePendingAction(action.id);
    if (!consumed) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '该任务已处理，请勿重复提交。',
      );
      return;
    }
    try {
      await this.flowService.reject(auth, action.targetId, {
        comment: reason,
        returnTarget: 'starter',
      });
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '已驳回该审批任务。',
      );
    } catch (error) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        flowErrorMessage(error),
      );
    }
  }

  private async sendDetail(auth: AuthContext, resolved: ResolvedInbound): Promise<void> {
    const actions = await this.pendingActions(resolved);
    const action = actions[0];
    if (!action) {
      await this.sendReply(
        resolved.tenantId,
        resolved.accountId,
        resolved.message,
        '没有可查看的待办，回复「待办」查看列表。',
      );
      return;
    }
    const targetType = action.targetType === 'automation' ? 'record' : action.targetType;
    const link = await this.links.create(resolved.tenantId, auth.user.id, {
      targetType: targetType as 'task' | 'record' | 'changeset' | 'guide',
      id: action.targetId,
    });
    await this.sendReply(
      resolved.tenantId,
      resolved.accountId,
      resolved.message,
      `H5 详情（5 分钟内有效）：${link.url}`,
    );
  }

  private async pendingActions(resolved: ResolvedInbound) {
    return this.repository.listPendingActions(
      resolved.tenantId,
      CHANNEL_TYPE,
      resolved.accountId,
      resolved.message.externalId,
    );
  }

  private async sendReply(
    tenantId: string,
    accountId: string,
    inbound: OpenClawInboundMessage,
    text: string,
  ): Promise<void> {
    if (!this.gateway.enabled) return;
    const safeText = text.slice(0, 1500);
    const idempotencyKey = `reply:${inbound.messageId}:${createHash('sha256')
      .update(safeText)
      .digest('hex')
      .slice(0, 12)}`;
    try {
      const sent = await this.gateway.sendText({
        to: inbound.externalId,
        accountId,
        text: safeText,
        idempotencyKey,
      });
      await this.repository.createOutboundMessage({
        tenantId,
        channelType: CHANNEL_TYPE,
        accountId,
        externalMessageId: sent.messageId ?? idempotencyKey,
        payload: { replyTo: inbound.messageId },
        status: 'sent',
      });
    } catch (error) {
      this.logger.warn(`微信回复发送失败：${errorText(error)}`);
      await this.repository.createOutboundMessage({
        tenantId,
        channelType: CHANNEL_TYPE,
        accountId,
        externalMessageId: idempotencyKey,
        payload: { replyTo: inbound.messageId },
        status: 'failed',
        errorMessage: errorText(error),
      });
    }
  }

  private async resolveTenant(payload: unknown, accountId: string): Promise<string | null> {
    const record = asRecord(payload);
    const explicit =
      typeof record?.tenantId === 'string'
        ? record.tenantId
        : typeof record?.atlasTenantId === 'string'
          ? record.atlasTenantId
          : undefined;
    if (explicit) return explicit;
    return this.repository.findTenantByAccount(
      CHANNEL_TYPE,
      accountId || this.config.openclawAccountId,
    );
  }

  private loginView(session: {
    id: string;
    status: string;
    qrEnc: string | null;
    expiresAt: Date;
    completedAt: Date | null;
    gatewaySessionKey: string | null;
  }) {
    return {
      sessionId: session.id,
      status: session.status,
      qrDataUrl:
        session.status === 'pending' && session.qrEnc ? this.aes.decrypt(session.qrEnc) : undefined,
      expiresAt: session.expiresAt,
      completedAt: session.completedAt,
      accountId: this.config.openclawAccountId,
    };
  }

  private assertAdmin(auth: AuthContext): void {
    if (!auth.currentUser.isConfigAdmin) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '仅配置管理员可管理微信通道', 403);
    }
  }
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function flowErrorMessage(error: unknown): string {
  if (error instanceof AppException) {
    if (error.code === ERROR_CODES.FLOW_TASK_ALREADY_DONE) {
      return '该任务已处理，请勿重复提交。';
    }
    if (error.code === ERROR_CODES.IAM_FORBIDDEN) {
      return '你不是该任务的当前处理人，无法操作。';
    }
    return error.message;
  }
  return '操作失败，请稍后重试。';
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
