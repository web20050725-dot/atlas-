import { hash as argonHash } from 'argon2';
import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  canAutoApply,
  validateChangeset,
  type AtomicOp,
  type ChangesetIssue,
  type ChangesetSource,
} from '@atlas/changeset';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import type { TenantTx } from '../../common/db/tenant-context';
import { records } from '../../common/db/schema/meta';
import { flowInstances } from '../../common/db/schema/flow';
import { users } from '../../common/db/schema/auth';
import { employments } from '../../common/db/schema/org';
import { configChangesets, configVersions } from '../../common/db/schema/config';
import { domainEvents } from '../../common/db/schema/automation';
import { tenants } from '../../common/db/schema/system';
import { installedTemplates } from '../../common/db/schema/report';
import { AuditService } from '../audit/audit.service';
import { assertPermission } from '../../common/auth/permissions';
import { AesGcmService } from '../../common/security/aes-gcm.service';
import { ARGON2_OPTIONS } from '../../common/security/password.service';
import { PermissionCacheService } from '../../common/security/permission-cache.service';
import {
  assertOutboundUrlAllowed,
  parseOutboundAllowHosts,
} from '../../common/security/outbound-url.guard';
import type { AuthContext } from '../auth/auth.types';
import { RealtimeService } from '../notify/realtime.service';
import { ConfigBroadcastService } from './config.broadcast';
import { ConfigExecutor } from './config.executor';
import { ConfigRepository } from './config.repository';
import type {
  ChangesetListQueryInput,
  ConfigImportInput,
  CreateChangesetInput,
} from './config.schemas';

export interface IssueWithDetails extends ChangesetIssue {
  details?: unknown;
}

export interface ConfigImpact {
  summary: string;
  operations: Array<{ index: number; op: string; effect: string }>;
  affectedUsers: number;
  runningFlows: number;
  affectedRecords: number;
  warnings: string[];
}

@Injectable()
export class ConfigService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ConfigRepository) private readonly repository: ConfigRepository,
    @Inject(ConfigExecutor) private readonly executor: ConfigExecutor,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PermissionCacheService) private readonly cache: PermissionCacheService,
    @Inject(ConfigBroadcastService) private readonly broadcast: ConfigBroadcastService,
    @Inject(AesGcmService) private readonly aes: AesGcmService,
    @Optional()
    @Inject(RealtimeService)
    private readonly realtime?: RealtimeService,
  ) {}

  async listVersions(auth: AuthContext) {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    return { items: await this.repository.listVersions(auth.tenant.id) };
  }

  async listChangesets(auth: AuthContext, query: ChangesetListQueryInput) {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    const result = await this.repository.listChangesets(auth.tenant.id, query);
    return {
      ...result,
      items: result.items.map((item) => this.scrubChangeset(item)),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getChangeset(auth: AuthContext, id: string) {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    const changeset = await this.repository.getChangeset(auth.tenant.id, id);
    if (!changeset) throw new AppException(ERROR_CODES.NOT_FOUND, '变更集不存在', 404);
    return this.scrubChangeset(changeset);
  }

  async create(
    auth: AuthContext,
    input: CreateChangesetInput,
    source: ChangesetSource = 'ui',
    metadata: Record<string, unknown> = {},
  ) {
    assertPermission(auth.currentUser, 'cfg:changeset:propose');
    const tenant = await this.repository.getTenant(auth.tenant.id);
    if (!tenant) throw new AppException(ERROR_CODES.NOT_FOUND, '租户不存在', 404);
    const baseVersion = input.baseVersion ?? tenant.configVersion;

    const validated = await this.validate(input.ops, auth.tenant.id, source);
    if (!validated.valid) {
      throw new AppException(ERROR_CODES.CFG_VALIDATION_FAILED, '变更集校验未通过', 400, {
        issues: validated.issues,
      });
    }

    const impact = await this.analyze(auth.tenant.id, input.ops);
    const highRisk =
      validated.highRisk || impact.warnings.some((item) => item.startsWith('HIGH_RISK:'));
    const highRiskReasons = [
      ...validated.highRiskReasons,
      ...impact.warnings
        .filter((item) => item.startsWith('HIGH_RISK:'))
        .map((item) => item.slice(9)),
    ];
    const storedOps = await this.encryptSensitiveOps(input.ops);
    const changeset = await this.repository.createChangeset({
      tenantId: auth.tenant.id,
      title: input.title,
      reason: input.reason ?? null,
      opsJson: storedOps,
      baseVersion,
      source,
      status: 'validated',
      isHighRisk: highRisk,
      validationJson: { valid: true, highRiskReasons },
      impactJson: impact,
      metadataJson: metadata,
      conversationId: input.conversationId ?? null,
      createdBy: auth.currentUser.id,
    });

    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      action: 'config.propose',
      targetType: 'config_changeset',
      targetId: changeset.id,
      result: 'ok',
      detail: { source, opCount: input.ops.length, highRisk },
    });

    const shouldAutoApply =
      source === 'ui' && input.autoApply === true && canAutoApply(source, input.ops) && !highRisk;
    if (shouldAutoApply) {
      const applied = await this.applyChangeset(auth, changeset.id, false);
      return { changeset: applied, validation: validated, impact, autoApplied: true };
    }

    return {
      changeset: this.scrubChangeset(changeset),
      validation: validated,
      impact,
      autoApplied: false,
    };
  }

  async applyChangeset(auth: AuthContext, id: string, confirmHighRisk: boolean) {
    assertPermission(auth.currentUser, 'cfg:changeset:apply');
    // 在获取数据库事务与咨询锁之前，对 mcp.server.upsert 完成完整 DNS 出站安全校验，避免持锁等待网络 I/O。
    const preflight = await this.repository.getChangeset(auth.tenant.id, id);
    if (preflight && Array.isArray(preflight.opsJson)) {
      const allowHosts = parseOutboundAllowHosts();
      for (const op of preflight.opsJson as AtomicOp[]) {
        if (op.op === 'mcp.server.upsert') {
          await assertOutboundUrlAllowed(op.url, { allowHosts });
        }
        if (op.op === 'notify.robot.upsert') {
          const url = op.webhookUrlEnc
            ? this.aes.decrypt(op.webhookUrlEnc)
            : op.webhookUrl;
          if (url) await assertOutboundUrlAllowed(url, { allowHosts });
        }
      }
    }
    const result = await this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`cfg:${auth.tenant.id}`}))`);

      const changesetRows = await tx
        .select()
        .from(configChangesets)
        .where(and(eq(configChangesets.tenantId, auth.tenant.id), eq(configChangesets.id, id)))
        .for('update')
        .limit(1);
      const changeset = changesetRows[0];
      if (!changeset) throw new AppException(ERROR_CODES.NOT_FOUND, '变更集不存在', 404);
      if (changeset.status === 'applied') {
        throw new AppException(ERROR_CODES.CONFLICT, '变更集已发布', 409);
      }
      if (!['validated', 'draft'].includes(changeset.status)) {
        throw new AppException(ERROR_CODES.CONFLICT, '变更集当前状态不可发布', 409);
      }

      const tenantRows = await tx
        .select()
        .from(tenants)
        .where(eq(tenants.id, auth.tenant.id))
        .for('update')
        .limit(1);
      const tenant = tenantRows[0];
      if (!tenant) throw new AppException(ERROR_CODES.NOT_FOUND, '租户不存在', 404);
      if (tenant.configVersion !== changeset.baseVersion) {
        throw new AppException(
          ERROR_CODES.CFG_VERSION_CONFLICT,
          '配置版本已变化，请基于最新版本重新校验',
          409,
          {
            baseVersion: changeset.baseVersion,
            currentVersion: tenant.configVersion,
          },
        );
      }
      if (changeset.isHighRisk && !confirmHighRisk) {
        throw new AppException(
          ERROR_CODES.CFG_HIGH_RISK_CONFIRM_REQUIRED,
          '高风险变更需要二次确认',
          409,
          { impact: changeset.impactJson, reasons: changeset.validationJson },
        );
      }

      const ops = Array.isArray(changeset.opsJson) ? (changeset.opsJson as AtomicOp[]) : [];
      const { inverseOps } = await this.executor.apply(tx, {
        tenantId: auth.tenant.id,
        actorId: auth.currentUser.id,
        ops,
        version: tenant.configVersion + 1,
      });
      const targetVersion = tenant.configVersion + 1;
      await tx
        .update(tenants)
        .set({ configVersion: targetVersion, updatedAt: new Date() })
        .where(eq(tenants.id, auth.tenant.id));
      await tx.insert(configVersions).values({
        tenantId: auth.tenant.id,
        version: targetVersion,
        changesetId: changeset.id,
        summary: changeset.title,
        createdBy: auth.currentUser.id,
      });
      const updatedRows = await tx
        .update(configChangesets)
        .set({
          status: 'applied',
          inverseOps,
          targetVersion,
          appliedBy: auth.currentUser.id,
          appliedAt: new Date(),
        })
        .where(and(eq(configChangesets.tenantId, auth.tenant.id), eq(configChangesets.id, id)))
        .returning();
      await tx.insert(domainEvents).values({
        tenantId: auth.tenant.id,
        eventType: 'config.published',
        aggregateType: 'config_changeset',
        aggregateId: changeset.id,
        payload: { version: targetVersion, source: changeset.source, title: changeset.title },
      });
      const updated = updatedRows[0];
      if (!updated) throw new Error('更新变更集状态失败');
      await this.applyTemplateMetadata(tx, auth, changeset.metadataJson);
      return {
        changeset: updated,
        targetVersion,
        source: changeset.source,
        title: changeset.title,
      };
    });

    await this.broadcast.publishVersion({
      tenantId: auth.tenant.id,
      version: result.targetVersion,
      changesetId: id,
    });
    await this.realtime?.publishToTenant(auth.tenant.id, 'config.version', {
      version: result.targetVersion,
      changesetId: id,
    });
    await this.cache.deleteByPrefix(`perm:${auth.tenant.id}:`);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      action: 'config.apply',
      targetType: 'config_changeset',
      targetId: id,
      result: 'ok',
      detail: { version: result.targetVersion, source: result.source, title: result.title },
    });
    return this.scrubChangeset(result.changeset);
  }

  private async applyTemplateMetadata(
    tx: TenantTx,
    auth: AuthContext,
    rawMetadata: Record<string, unknown> | null,
  ): Promise<void> {
    const metadata = (rawMetadata ?? {}) as {
      templateInstalls?: Array<{
        templateCode?: unknown;
        version?: unknown;
        manifest?: unknown;
      }>;
      templateUninstalls?: unknown[];
    };
    for (const install of metadata.templateInstalls ?? []) {
      if (
        typeof install.templateCode !== 'string' ||
        typeof install.version !== 'string' ||
        !install.manifest ||
        typeof install.manifest !== 'object'
      ) {
        continue;
      }
      await tx
        .insert(installedTemplates)
        .values({
          tenantId: auth.tenant.id,
          templateCode: install.templateCode,
          version: install.version,
          manifestJson: install.manifest as Record<string, unknown>,
          installedBy: auth.currentUser.id,
          installedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [installedTemplates.tenantId, installedTemplates.templateCode],
          set: {
            version: install.version,
            manifestJson: install.manifest as Record<string, unknown>,
            installedBy: auth.currentUser.id,
            installedAt: new Date(),
          },
        });
    }
    const uninstalls = (metadata.templateUninstalls ?? []).filter(
      (code): code is string => typeof code === 'string' && code.length > 0,
    );
    if (uninstalls.length > 0) {
      await tx
        .delete(installedTemplates)
        .where(
          and(
            eq(installedTemplates.tenantId, auth.tenant.id),
            inArray(installedTemplates.templateCode, uninstalls),
          ),
        );
    }
  }

  async reject(auth: AuthContext, id: string, reason?: string) {
    assertPermission(auth.currentUser, 'cfg:changeset:propose');
    const changeset = await this.repository.getChangeset(auth.tenant.id, id);
    if (!changeset) throw new AppException(ERROR_CODES.NOT_FOUND, '变更集不存在', 404);
    if (!['draft', 'validated'].includes(changeset.status)) {
      throw new AppException(ERROR_CODES.CONFLICT, '当前状态不可放弃', 409);
    }
    const updated = await this.repository.updateChangeset(auth.tenant.id, id, {
      status: 'rejected',
      reason: reason ?? changeset.reason,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      action: 'config.reject',
      targetType: 'config_changeset',
      targetId: id,
      result: 'ok',
      detail: { reason },
    });
    return updated ? this.scrubChangeset(updated) : updated;
  }

  async rollback(auth: AuthContext, targetVersion: number) {
    assertPermission(auth.currentUser, 'cfg:rollback');
    const tenant = await this.repository.getTenant(auth.tenant.id);
    if (!tenant) throw new AppException(ERROR_CODES.NOT_FOUND, '租户不存在', 404);
    const target = await this.repository.getVersion(auth.tenant.id, targetVersion);
    if (!target) throw new AppException(ERROR_CODES.NOT_FOUND, '目标配置版本不存在', 404);
    if (targetVersion >= tenant.configVersion) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '只能回滚到更早的配置版本', 400);
    }
    const inverse = await this.repository.getRollbackInverseOps(
      auth.tenant.id,
      targetVersion,
      tenant.configVersion,
    );
    if (inverse.ops.length === 0) {
      throw new AppException(ERROR_CODES.CONFLICT, '目标版本没有可用的反向操作', 409);
    }
    const created = await this.create(
      auth,
      {
        title: `回滚到配置版本 v${targetVersion}`,
        reason: `由 v${tenant.configVersion} 回滚至 v${targetVersion}，来源版本 ${inverse.sourceVersions.join(', ')}`,
        ops: inverse.ops as AtomicOp[],
        baseVersion: tenant.configVersion,
        autoApply: false,
      },
      'rollback',
    );
    if ('autoApplied' in created && created.autoApplied) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '回滚变更集不允许自动发布', 500);
    }
    return created;
  }

  async exportConfig(auth: AuthContext) {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    const snapshot = await this.repository.getSnapshot(auth.tenant.id);
    return {
      format: 'atlas-config',
      version: snapshot.tenant?.configVersion ?? 0,
      exportedAt: new Date().toISOString(),
      snapshot,
    };
  }

  async importConfig(auth: AuthContext, input: ConfigImportInput) {
    assertPermission(auth.currentUser, 'cfg:changeset:propose');
    const ops = input.package.ops as AtomicOp[];
    const tenant = await this.repository.getTenant(auth.tenant.id);
    return this.create(
      auth,
      {
        title: input.title ?? `导入配置包 v${input.package.version}`,
        reason: input.reason,
        ops,
        baseVersion: tenant?.configVersion,
        autoApply: false,
      },
      'ui',
    );
  }

  private async validate(ops: AtomicOp[], tenantId: string, source: ChangesetSource = 'ui') {
    const allowHosts = parseOutboundAllowHosts();
    for (const op of ops) {
      if (op.op === 'mcp.server.upsert') {
        if (source !== 'rollback' && op.authTokenEnc) {
          throw new AppException(
            ERROR_CODES.CFG_VALIDATION_FAILED,
            '不允许直接提交加密令牌字段 authTokenEnc',
            400,
          );
        }
        // T03：外部 MCP 地址在变更集创建阶段即做 SSRF 出站守卫，直接返回 400 MCP_OUTBOUND_BLOCKED；
        // 此处先校验协议/主机名/字面量 IP，DNS 解析结果在应用与每次调用时再校验。
        await assertOutboundUrlAllowed(op.url, { skipDns: true, allowHosts });
      }
      if (op.op === 'public_form.upsert' && source !== 'rollback' && op.passwordHash !== undefined) {
        throw new AppException(
          ERROR_CODES.CFG_VALIDATION_FAILED,
          '不允许直接提交密码哈希字段 passwordHash',
          400,
        );
      }
      if (op.op === 'notify.robot.upsert') {
        if (source !== 'rollback' && (op.webhookUrlEnc !== undefined || op.secretEnc !== undefined)) {
          throw new AppException(
            ERROR_CODES.CFG_VALIDATION_FAILED,
            '不允许直接提交加密字段 webhookUrlEnc 或 secretEnc',
            400,
          );
        }
        if (source !== 'rollback' && !op.webhookUrl) {
          throw new AppException(ERROR_CODES.CFG_VALIDATION_FAILED, '必须提供 webhookUrl', 400);
        }
        let url = op.webhookUrl;
        if (!url && op.webhookUrlEnc) {
          try {
            url = this.aes.decrypt(op.webhookUrlEnc);
          } catch {
            throw new AppException(
              ERROR_CODES.CFG_VALIDATION_FAILED,
              '回滚操作中的 Webhook 密文无法解密',
              400,
            );
          }
        }
        if (url) await assertOutboundUrlAllowed(url, { skipDns: true, allowHosts });
      }
    }
    const context = await this.repository.getContext(tenantId);
    const result = validateChangeset({ ops }, context);
    const issues: IssueWithDetails[] = [...result.issues];
    issues.push(...(await this.compatibilityIssues(tenantId, ops)));
    return { ...result, valid: result.valid && issues.length === 0, issues };
  }

  /** 落库前将 mcp.server.upsert 明文 authToken 转为 AES-256-GCM 密文，将公开表单明文密码转为 argon2id 哈希。 */
  private async encryptSensitiveOps(ops: readonly AtomicOp[]): Promise<AtomicOp[]> {
    const output: AtomicOp[] = [];
    for (const op of ops) {
      if (op.op === 'mcp.server.upsert' && op.authToken) {
        const { authToken, ...rest } = op;
        output.push({ ...rest, authTokenEnc: this.aes.encrypt(authToken) });
        continue;
      }
      if (op.op === 'public_form.upsert' && op.password !== undefined) {
        const { password, ...rest } = op;
        output.push({
          ...rest,
          passwordHash:
            password === null || password === '' ? null : await argonHash(password, ARGON2_OPTIONS),
        });
        continue;
      }
      if (op.op === 'notify.robot.upsert') {
        const { webhookUrl, secret, ...rest } = op;
        const next: Record<string, unknown> = { ...rest };
        if (webhookUrl && !op.webhookUrlEnc) next.webhookUrlEnc = this.aes.encrypt(webhookUrl);
        if (secret && !op.secretEnc) next.secretEnc = this.aes.encrypt(secret);
        output.push(next as AtomicOp);
        continue;
      }
      output.push(op);
    }
    return output;
  }

  /** 对外返回变更集时剔除敏感凭据（明文/密文令牌与表单密码哈希），仅保留 has* 标识。 */
  private scrubSensitiveOps(rawOps: unknown): unknown {
    if (!Array.isArray(rawOps)) return rawOps;
    return rawOps.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const record = item as Record<string, unknown>;
      if (record.op === 'mcp.server.upsert') {
        const hasAuthToken = Boolean(record.authToken || record.authTokenEnc);
        const { authToken: _plain, authTokenEnc: _enc, ...rest } = record;
        return hasAuthToken ? { ...rest, hasAuthToken: true } : rest;
      }
      if (record.op === 'public_form.upsert') {
        const hasPassword = Boolean(record.password || record.passwordHash);
        const { password: _plain, passwordHash: _hash, ...rest } = record;
        return hasPassword ? { ...rest, hasPassword: true } : rest;
      }
      if (record.op === 'notify.robot.upsert') {
        const hasWebhookUrl = Boolean(record.webhookUrl || record.webhookUrlEnc);
        const hasSecret = Boolean(record.secret || record.secretEnc);
        const {
          webhookUrl: _plainUrl,
          webhookUrlEnc: _encUrl,
          secret: _plainSecret,
          secretEnc: _encSecret,
          ...rest
        } = record;
        return {
          ...rest,
          ...(hasWebhookUrl ? { hasWebhookUrl: true } : {}),
          ...(hasSecret ? { hasSecret: true } : {}),
        };
      }
      return item;
    });
  }

  private scrubChangeset<
    T extends { opsJson?: unknown; inverseOps?: unknown } | Record<string, unknown>,
  >(changeset: T): T {
    return {
      ...changeset,
      ...(changeset.opsJson !== undefined
        ? { opsJson: this.scrubSensitiveOps(changeset.opsJson) }
        : {}),
      ...(changeset.inverseOps !== undefined
        ? { inverseOps: this.scrubSensitiveOps(changeset.inverseOps) }
        : {}),
    };
  }

  private async compatibilityIssues(
    tenantId: string,
    ops: readonly AtomicOp[],
  ): Promise<IssueWithDetails[]> {
    const issues: IssueWithDetails[] = [];
    for (const [index, op] of ops.entries()) {
      if (op.op === 'field.update') {
        const target = op.patch.type;
        if (typeof target !== 'string') continue;
        const objectRows = await this.db
          .select({ schemaJson: sql<Record<string, unknown>>`schema_json` })
          .from(sql`object_defs`)
          .where(sql`tenant_id = ${tenantId} AND code = ${op.objectCode} AND status = 'active'`)
          .limit(1);
        const schema = (objectRows[0]?.schemaJson ?? {}) as {
          fields?: Array<Record<string, unknown>>;
        };
        const field = (schema.fields ?? []).find((item) => item.code === op.fieldCode);
        if (!field || field.type === target) continue;
        if (target === 'number') {
          const rows = await this.db
            .select({ value: count() })
            .from(records)
            .where(
              and(
                eq(records.tenantId, tenantId),
                eq(records.objectCode, op.objectCode),
                isNull(records.deletedAt),
                sql`${records.data} ? ${op.fieldCode}`,
                sql`${records.data}->>${op.fieldCode} !~ '^-?[0-9]+([.][0-9]+)?$'`,
              ),
            );
          const incompatible = Number(rows[0]?.value ?? 0);
          if (incompatible > 0) {
            issues.push({
              code: 'CFG_VALIDATION_FAILED',
              opIndex: index,
              path: 'patch.type',
              message: `字段 ${op.objectCode}.${op.fieldCode} 有 ${incompatible} 条历史数据无法无损转换为 number，建议新建数字字段或保留文本`,
              details: { incompatibleCount: incompatible, suggestion: '新建数字字段并迁移数据' },
            });
          }
        }
        if (target === 'boolean') {
          const rows = await this.db
            .select({ value: count() })
            .from(records)
            .where(
              and(
                eq(records.tenantId, tenantId),
                eq(records.objectCode, op.objectCode),
                isNull(records.deletedAt),
                sql`${records.data} ? ${op.fieldCode}`,
                sql`lower(${records.data}->>${op.fieldCode}) NOT IN ('true','false','1','0')`,
              ),
            );
          const incompatible = Number(rows[0]?.value ?? 0);
          if (incompatible > 0) {
            issues.push({
              code: 'CFG_VALIDATION_FAILED',
              opIndex: index,
              path: 'patch.type',
              message: `字段 ${op.objectCode}.${op.fieldCode} 有 ${incompatible} 条历史数据无法无损转换为 boolean`,
            });
          }
        }
      }
    }
    return issues;
  }

  private async analyze(tenantId: string, ops: readonly AtomicOp[]): Promise<ConfigImpact> {
    const warnings: string[] = [];
    let affectedUsers = 0;
    let runningFlows = 0;
    let affectedRecords = 0;
    const operations: ConfigImpact['operations'] = [];

    for (const [index, op] of ops.entries()) {
      const label = this.describeOp(op);
      operations.push({ index, op: op.op, effect: label });
      switch (op.op) {
        case 'field.hide': {
          const rows = await this.db
            .select({ value: count() })
            .from(records)
            .where(
              and(
                eq(records.tenantId, tenantId),
                eq(records.objectCode, op.objectCode),
                isNull(records.deletedAt),
                sql`${records.data} ? ${op.fieldCode}`,
              ),
            );
          affectedRecords += Number(rows[0]?.value ?? 0);
          warnings.push(`HIGH_RISK:隐藏已有字段 ${op.objectCode}.${op.fieldCode}`);
          break;
        }
        case 'object.archive': {
          const rows = await this.db
            .select({ value: count() })
            .from(records)
            .where(
              and(
                eq(records.tenantId, tenantId),
                eq(records.objectCode, op.code),
                isNull(records.deletedAt),
              ),
            );
          affectedRecords += Number(rows[0]?.value ?? 0);
          warnings.push(`HIGH_RISK:归档业务对象 ${op.code}`);
          break;
        }
        case 'org.unit.archive':
          warnings.push(`HIGH_RISK:归档组织节点 ${op.code}`);
          break;
        case 'role.create':
        case 'role.update':
        case 'role.archive':
        case 'role.perm.set':
        case 'role.data_scope.set':
        case 'role.field_perm.set':
          break;
        case 'flow.node.remove':
        case 'flow.branch.set':
        case 'flow.settings.update': {
          warnings.push(`HIGH_RISK:调整审批流程 ${'flowCode' in op ? op.flowCode : ''}`);
          const rows = await this.db
            .select({ value: count() })
            .from(flowInstances)
            .where(
              and(
                eq(flowInstances.tenantId, tenantId),
                eq(flowInstances.status, 'running'),
                'flowCode' in op ? eq(flowInstances.flowCode, op.flowCode) : sql`true`,
              ),
            );
          runningFlows += Number(rows[0]?.value ?? 0);
          break;
        }
        case 'automation.toggle':
          if (!op.enabled) warnings.push(`HIGH_RISK:停用自动化规则 ${op.code}`);
          break;
        case 'automation.remove':
          warnings.push(`HIGH_RISK:删除自动化规则 ${op.code}`);
          break;
        default:
          break;
      }
    }

    const roleRelated = ops.some((op) => op.op.startsWith('role.'));
    if (roleRelated) {
      const rows = await this.db
        .select({ value: count() })
        .from(users)
        .where(and(eq(users.tenantId, tenantId), eq(users.status, 'active')));
      affectedUsers = Number(rows[0]?.value ?? 0);
    }
    if (ops.some((op) => op.op.startsWith('org.unit') || op.op.startsWith('position'))) {
      const rows = await this.db
        .select({ value: count() })
        .from(employments)
        .where(and(eq(employments.tenantId, tenantId), isNull(employments.endAt)));
      affectedUsers = Math.max(affectedUsers, Number(rows[0]?.value ?? 0));
    }

    return {
      summary: `共 ${ops.length} 条原子操作，影响员工 ${affectedUsers} 人，在途流程 ${runningFlows} 单，已有数据 ${affectedRecords} 条`,
      operations,
      affectedUsers,
      runningFlows,
      affectedRecords,
      warnings,
    };
  }

  private describeOp(op: AtomicOp): string {
    switch (op.op) {
      case 'role.perm.set':
        return `调整角色 ${op.roleCode} 的功能权限`;
      case 'role.data_scope.set':
        return `调整角色 ${op.roleCode} 在 ${op.objectCode} 上的数据范围`;
      case 'role.field_perm.set':
        return `调整角色 ${op.roleCode} 字段 ${op.objectCode}.${op.fieldCode} 权限`;
      case 'field.hide':
        return `隐藏字段 ${op.objectCode}.${op.fieldCode}`;
      case 'object.archive':
        return `归档业务对象 ${op.code}`;
      case 'flow.upsert':
        return `发布流程 ${op.code}`;
      case 'mcp.server.upsert':
        return `注册或更新外部 MCP 服务 ${op.code}`;
      case 'mcp.server.remove':
        return `移除外部 MCP 服务 ${op.code}`;
      case 'notify.robot.upsert':
        return `配置群机器人通道 ${op.code}`;
      case 'notify.robot.remove':
        return `移除群机器人通道 ${op.code}`;
      default:
        return op.op;
    }
  }
}
