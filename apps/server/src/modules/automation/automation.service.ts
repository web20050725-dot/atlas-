import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { parseExpression } from 'cron-parser';
import Decimal from 'decimal.js';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { evaluateCondition } from '@atlas/expr';
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { runWithTenantContext, withTenantTransaction, type TenantTx } from '../../common/db/tenant-context';
import { formSchemaSchema } from '@atlas/form-core';
import { appendDomainEvent } from '../../common/events/domain-event-bus';
import { objectDefs, recordHistories, records } from '../../common/db/schema/meta';
import {
  parseOutboundAllowHosts,
  pinnedOutboundRequest,
} from '../../common/security/outbound-url.guard';
import type { AuthContext } from '../auth/auth.types';
import { compileRecordFilter } from '../record/record.query';
import { FlowService } from '../flow/flow.service';
import { NotificationService } from '../notify/notification.service';
import { PluginService } from '../plugin/plugin.service';
import { RecordService } from '../record/record.service';
import {
  AutomationRepository,
  type AutomationRow,
  type AutomationRunRow,
  type DomainEventRow,
  type RecordRow,
} from './automation.repository';

const MAX_AUTOMATION_DEPTH = 5;
const MAX_RECORD_CONFLICT_RETRIES = 12;
const SCHEDULE_RECORD_LIMIT = 1000;

type JsonObject = Record<string, unknown>;

interface TriggerContext extends JsonObject {
  trigger: {
    eventType: string;
    depth: number;
    aggregateType: string;
    aggregateId: string;
    recordId?: string;
    objectCode?: string;
    flowCode?: string;
    data: JsonObject;
    payload: JsonObject;
  };
  actions: JsonObject[];
}

interface HandleResult {
  matched: number;
  succeeded: number;
  failed: number;
  skipped: number;
}

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null;
}

function asObjectArray(value: unknown): JsonObject[] {
  return Array.isArray(value)
    ? value.map(asObject).filter((item): item is JsonObject => !!item)
    : [];
}

function errorMessage(error: unknown): string {
  if (error instanceof AppException) return `${error.code}: ${error.message}`;
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

function readPath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const segment of path.split('.')) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
      continue;
    }
    if (typeof current !== 'object') return undefined;
    current = (current as JsonObject)[segment];
  }
  return current;
}

function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** 递归解析 {{trigger.data.x}} / {{actions.0.id}}，整串占位保留原始类型。 */
export function resolveTemplates(value: unknown, context: JsonObject): unknown {
  if (typeof value === 'string') {
    const whole = /^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/.exec(value);
    if (whole?.[1]) return readPath(context, whole[1].trim());
    return value.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, path: string) =>
      stringifyTemplateValue(readPath(context, path.trim())),
    );
  }
  if (Array.isArray(value)) return value.map((item) => resolveTemplates(item, context));
  const object = asObject(value);
  if (object) {
    return Object.fromEntries(
      Object.entries(object).map(([key, item]) => [key, resolveTemplates(item, context)]),
    );
  }
  return value;
}

function formatMinuteInZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host === '0.0.0.0') return true;
  if (host === '::1' || host === '[::1]') return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  const match = /^172\.(\d{1,3})\./.exec(host);
  if (match?.[1]) {
    const second = Number(match[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

@Injectable()
export class AutomationService {
  private readonly logger = new Logger(AutomationService.name);

  constructor(
    @Inject(AutomationRepository) private readonly repository: AutomationRepository,
    @Inject(RecordService) private readonly records: RecordService,
    @Inject(FlowService) private readonly flow: FlowService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
    @Inject(PluginService) private readonly plugins: PluginService,
  ) {}

  async list(auth: AuthContext, triggerType?: string) {
    this.assertConfigAdmin(auth);
    const rows = await this.repository.listAutomations(auth.tenant.id);
    return {
      items: rows
        .filter((row) => !triggerType || row.triggerType === triggerType)
        .map((row) => ({
          id: row.id,
          code: row.code,
          name: row.name,
          triggerType: row.triggerType,
          triggerConfig: row.triggerConfig,
          conditionAst: row.conditionAst,
          actions: row.actionsJson,
          enabled: row.enabled,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        })),
    };
  }

  async listRuns(auth: AuthContext, automationId: string, limit: number) {
    this.assertConfigAdmin(auth);
    const automation = await this.repository.findAutomationById(auth.tenant.id, automationId);
    if (!automation) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '自动化规则不存在', 404);
    }
    const rows = await this.repository.listRuns(auth.tenant.id, automationId, limit);
    return { items: rows.map((row) => this.toRunView(row)) };
  }

  async retryRun(auth: AuthContext, runId: string) {
    this.assertConfigAdmin(auth);
    const run = await this.repository.findRun(auth.tenant.id, runId);
    if (!run) throw new AppException(ERROR_CODES.NOT_FOUND, '自动化执行记录不存在', 404);
    if (run.status !== 'failed') {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '仅失败执行允许重试', 409);
    }
    const automation = await this.repository.findAutomationById(auth.tenant.id, run.automationId);
    if (!automation) throw new AppException(ERROR_CODES.NOT_FOUND, '自动化规则不存在', 404);
    const event = this.eventFromRun(run);
    if (!event) throw new AppException(ERROR_CODES.VALIDATION_FAILED, '执行记录缺少事件快照', 409);
    const previousOutput = asObject(run.outputJson);
    const previousActions = asObjectArray(previousOutput?.actions);
    const previousFailedIndex = previousOutput?.failedActionIndex;
    const resume =
      typeof previousFailedIndex === 'number' &&
      Number.isInteger(previousFailedIndex) &&
      previousFailedIndex >= 0
        ? { actions: previousActions, startIndex: previousFailedIndex }
        : undefined;

    if (!(await this.repository.claimRunForRetry(auth.tenant.id, run.id))) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '仅失败执行允许重试', 409);
    }
    const outcome = await this.executeRun(
      { ...run, status: 'running', errorMessage: null, finishedAt: null, outputJson: null },
      automation,
      event,
      resume,
    );
    const refreshed = await this.repository.findRun(auth.tenant.id, run.id);
    return {
      run: refreshed ? this.toRunView(refreshed) : null,
      outcome,
    };
  }

  /** worker 消费入口：按事件 ID 拉取发件箱并执行。 */
  async processEvent(eventId: string): Promise<HandleResult> {
    const event = await this.repository.findEvent(eventId);
    if (!event) return { matched: 0, succeeded: 0, failed: 0, skipped: 0 };
    return this.handleEvent(event);
  }

  async handleEvent(event: DomainEventRow): Promise<HandleResult> {
    const triggerType = this.triggerTypeFor(event.eventType);
    const candidates = await this.repository.listEnabledByTrigger(event.tenantId, triggerType);
    const result: HandleResult = { matched: 0, succeeded: 0, failed: 0, skipped: 0 };

    for (const automation of candidates) {
      if (!this.matchesTrigger(automation, event)) continue;
      result.matched += 1;
      const run = await this.repository.insertRun({
        tenantId: event.tenantId,
        automationId: automation.id,
        idempotencyKey: this.idempotencyKeyFor(automation, event),
        eventId: event.id,
        inputJson: { event: this.serializeEvent(event) },
      });
      if (!run) continue;

      if (event.depth >= MAX_AUTOMATION_DEPTH) {
        await this.repository.updateRun(event.tenantId, run.id, {
          status: 'failed',
          errorMessage: ERROR_CODES.AUTO_LOOP_DETECTED,
          outputJson: { depth: event.depth, eventId: event.id },
          finishedAt: new Date(),
        });
        await this.alertLoop(event.tenantId, automation, event);
        result.failed += 1;
        continue;
      }

      const outcome = await this.executeRun(run, automation, event);
      if (outcome === 'succeeded') result.succeeded += 1;
      else if (outcome === 'skipped') result.skipped += 1;
      else result.failed += 1;
    }
    return result;
  }

  async scanSchedules(now = new Date()): Promise<number> {
    const tenants = await this.repository.listTenants();
    let created = 0;
    for (const tenant of tenants) {
      const schedules = await this.repository.listEnabledSchedules(tenant.id);
      for (const automation of schedules) {
        const config = automation.triggerConfig;
        const cron = typeof config.cron === 'string' ? config.cron : '';
        if (!cron) continue;
        const timezone =
          typeof config.timezone === 'string' && config.timezone
            ? config.timezone
            : tenant.timezone;
        let due = false;
        try {
          const interval = parseExpression(cron, {
            currentDate: new Date(now.getTime() - 60_000),
            tz: timezone,
          });
          const next = interval.next().toDate();
          due = next.getTime() <= now.getTime() && next.getTime() > now.getTime() - 120_000;
        } catch {
          this.logger.warn(`自动化 ${automation.code} 的 cron 表达式无效`);
          continue;
        }
        if (!due) continue;
        const scheduledMinute = formatMinuteInZone(now, timezone);
        const existingRecordIds = new Set(
          await this.repository.listScheduleEventRecordIds(
            tenant.id,
            automation.id,
            scheduledMinute,
          ),
        );

        const recordRows =
          typeof config.queryObject === 'string' && config.queryObject
            ? await this.repository.listRecords(
                tenant.id,
                config.queryObject,
                SCHEDULE_RECORD_LIMIT,
              )
            : [null];
        for (const record of recordRows) {
          if (record && config.filterAst) {
            try {
              if (!evaluateCondition(config.filterAst as never, record.data)) continue;
            } catch {
              continue;
            }
          }
          const dedupeKey = record?.id ?? null;
          if (existingRecordIds.has(dedupeKey)) continue;
          existingRecordIds.add(dedupeKey);
          await this.repository.insertEvent({
            tenantId: tenant.id,
            eventType: 'automation.schedule',
            aggregateType: 'automation',
            aggregateId: automation.id,
            payload: {
              automationId: automation.id,
              automationCode: automation.code,
              scheduledMinute,
              ...(record ? { recordId: record.id, objectCode: record.objectCode } : {}),
            },
          });
          created += 1;
        }
      }
    }
    return created;
  }

  /** 流程超时扫描由 worker 周期调用；每个租户使用系统身份执行。 */
  async scanFlowTimeouts(): Promise<void> {
    const tenants = await this.repository.listTenants();
    for (const tenant of tenants) {
      try {
        const auth = await this.systemAuth(tenant.id);
        await this.flow.scanTimeouts(auth, 50);
      } catch (error) {
        this.logger.warn(`租户 ${tenant.id} 流程超时扫描失败：${errorMessage(error)}`);
      }
    }
  }

  async receiveWebhook(
    hookKey: string,
    body: unknown,
    signature: string | undefined,
  ): Promise<{ received: boolean; events: number }> {
    if (!signature) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '缺少 Webhook 签名', 401);
    }
    const tenants = await this.repository.listTenants();
    const matches: Array<{ tenantId: string; automation: AutomationRow; secret: string }> = [];
    for (const tenant of tenants) {
      const hooks = await this.repository.listEnabledByTrigger(tenant.id, 'webhook');
      for (const automation of hooks) {
        const config = automation.triggerConfig;
        if (config.hookKey !== hookKey) continue;
        const secretRef = typeof config.secretRef === 'string' ? config.secretRef : '';
        const secret = secretRef ? process.env[secretRef] : process.env.ATLAS_WEBHOOK_SECRET;
        if (!secret) {
          throw new AppException(
            ERROR_CODES.CFG_VALIDATION_FAILED,
            `Webhook 密钥未配置：${secretRef || 'ATLAS_WEBHOOK_SECRET'}`,
            503,
          );
        }
        matches.push({ tenantId: tenant.id, automation, secret });
      }
    }
    if (matches.length === 0) {
      throw new AppException(ERROR_CODES.NOT_FOUND, 'Webhook 不存在或未启用', 404);
    }

    const canonical = JSON.stringify(body ?? {});
    const provided = signature.startsWith('sha256=') ? signature.slice(7) : signature;
    const valid = matches.some(({ secret }) => {
      const expected = createHmac('sha256', secret).update(canonical).digest('hex');
      const left = Buffer.from(expected);
      const right = Buffer.from(provided);
      return left.length === right.length && timingSafeEqual(left, right);
    });
    if (!valid) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, 'Webhook 签名校验失败', 401);
    }

    for (const match of matches) {
      await this.repository.insertEvent({
        tenantId: match.tenantId,
        eventType: 'automation.webhook',
        aggregateType: 'automation',
        aggregateId: match.automation.id,
        payload: {
          automationId: match.automation.id,
          hookKey,
          body: body ?? {},
        },
      });
    }
    return { received: true, events: matches.length };
  }

  private async executeRun(
    run: AutomationRunRow,
    automation: AutomationRow,
    event: DomainEventRow,
    resume?: { actions: JsonObject[]; startIndex: number },
  ): Promise<'succeeded' | 'failed' | 'skipped'> {
    const context: TriggerContext = {
      trigger: {
        eventType: event.eventType,
        depth: event.depth,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        data: {},
        payload: event.payload,
      },
      actions: [...(resume?.actions ?? [])],
    };

    try {
      const auth = await this.systemAuth(event.tenantId);
      context.trigger = await this.buildTriggerContext(event);
      if (automation.conditionAst && Object.keys(asObject(automation.conditionAst) ?? {}).length) {
        const matched = evaluateCondition(automation.conditionAst as never, context.trigger.data, {
          now: new Date().toISOString(),
          today: new Date().toISOString().slice(0, 10),
          currentUser: { id: auth.currentUser.id, name: auth.currentUser.name },
        });
        if (!matched) {
          await this.repository.updateRun(event.tenantId, run.id, {
            status: 'skipped',
            outputJson: { reason: 'CONDITION_NOT_MATCHED' },
            finishedAt: new Date(),
          });
          return 'skipped';
        }
      }

      const actionResults: JsonObject[] = context.actions;
      const actions = asObjectArray(automation.actionsJson);
      for (let index = resume?.startIndex ?? 0; index < actions.length; index += 1) {
        const action = actions[index];
        if (!action) continue;
        const type = typeof action.type === 'string' ? action.type : '';
        if (!type)
          throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '自动化动作缺少 type', 500);
        const resolved = resolveTemplates(action, context) as JsonObject;
        const result = await runWithTenantContext(
          {
            tenantId: event.tenantId,
            userId: auth.currentUser.id,
            automationDepth: event.depth + 1,
          },
          () => this.executeAction(auth, resolved, context),
        );
        actionResults.push(result);
        context.actions = actionResults;
      }

      await this.repository.updateRun(event.tenantId, run.id, {
        status: 'succeeded',
        outputJson: { actions: actionResults },
        errorMessage: null,
        finishedAt: new Date(),
      });
      return 'succeeded';
    } catch (error) {
      this.logger.error(
        {
          error: error instanceof Error ? error.stack : String(error),
          automationId: automation.id,
        },
        '自动化执行失败',
      );
      await this.repository.updateRun(event.tenantId, run.id, {
        status: 'failed',
        errorMessage: errorMessage(error).slice(0, 2000),
        outputJson: { actions: context.actions, failedActionIndex: context.actions.length },
        finishedAt: new Date(),
      });
      return 'failed';
    }
  }

  private async executeAction(
    auth: AuthContext,
    action: JsonObject,
    context: TriggerContext,
  ): Promise<JsonObject> {
    const type = action.type as string;
    switch (type) {
      case 'record.create': {
        const objectCode = this.requiredString(action.objectCode, 'record.create.objectCode');
        const data = asObject(action.data) ?? {};
        const created = await this.records.create(auth, objectCode, {
          data,
          submit: action.submit === true,
        });
        return {
          type,
          id: created.id,
          recordId: created.id,
          serialNo: created.serialNo,
          status: created.status,
        };
      }

      case 'record.update': {
        const objectCode = this.requiredString(action.objectCode, 'record.update.objectCode');
        const record = await this.resolveTargetRecord(auth, action);
        const data = asObject(action.data) ?? {};
        const updated = await this.updateWithRetry(auth, objectCode, record.id, data);
        return { type, id: record.id, recordId: record.id, version: updated.version };
      }

      case 'record.increment': {
        const objectCode = this.requiredString(action.objectCode, 'record.increment.objectCode');
        const field = this.requiredString(action.field, 'record.increment.field');
        const by = new Decimal(String(action.by ?? 0));
        if (!by.isFinite()) {
          throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, 'increment.by 必须是数字');
        }
        const record = await this.resolveTargetRecord(auth, action);
        let lastError: unknown;
        for (let attempt = 0; attempt < MAX_RECORD_CONFLICT_RETRIES; attempt += 1) {
          const current = await this.repository.findRecord(auth.tenant.id, objectCode, record.id);
          if (!current) break;
          const value = new Decimal(String((current.data as JsonObject)[field] ?? 0)).plus(by);
          try {
            const decimalValue = value.toString();
            const updated = await this.records.update(auth, objectCode, current.id, {
              version: current.version,
              data: { [field]: decimalValue },
            });
            return {
              type,
              id: current.id,
              recordId: current.id,
              field,
              value: decimalValue,
              version: updated.version,
            };
          } catch (error) {
            lastError = error;
            if (
              !(error instanceof AppException) ||
              error.code !== ERROR_CODES.META_VERSION_CONFLICT
            ) {
              throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 10 + attempt * 10));
          }
        }
        throw lastError instanceof Error
          ? lastError
          : new AppException(ERROR_CODES.META_VERSION_CONFLICT, '记录并发更新冲突', 409);
      }

      case 'record.transition': {
        const objectCode = this.requiredString(action.objectCode, 'record.transition.objectCode');
        const transition = this.requiredString(action.action, 'record.transition.action');
        const record = await this.resolveTargetRecord(auth, action);
        let lastError: unknown;
        for (let attempt = 0; attempt < MAX_RECORD_CONFLICT_RETRIES; attempt += 1) {
          const current = await this.repository.findRecord(auth.tenant.id, objectCode, record.id);
          if (!current) break;
          if (action.when) {
            try {
              if (
                !evaluateCondition(action.when as never, {
                  ...(current.data as JsonObject),
                  status: current.status,
                })
              ) {
                return {
                  type,
                  id: current.id,
                  recordId: current.id,
                  skipped: true,
                  reason: 'CONDITION_NOT_MATCHED',
                };
              }
            } catch {
              return {
                type,
                id: current.id,
                recordId: current.id,
                skipped: true,
                reason: 'CONDITION_ERROR',
              };
            }
          }
          try {
            const updated = await this.records.action(auth, objectCode, current.id, {
              action: transition,
            });
            return {
              type,
              id: current.id,
              recordId: current.id,
              status: updated.status,
              version: updated.version,
            };
          } catch (error) {
            lastError = error;
            if (
              !(error instanceof AppException) ||
              error.code !== ERROR_CODES.META_VERSION_CONFLICT
            ) {
              throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 10 + attempt * 10));
          }
        }
        throw lastError instanceof Error
          ? lastError
          : new AppException(ERROR_CODES.META_VERSION_CONFLICT, '记录并发更新冲突', 409);
      }

      case 'notify.send': {
        const category = typeof action.category === 'string' ? action.category : 'todo';
        const title = this.requiredString(action.title, 'notify.send.title');
        const body = typeof action.body === 'string' ? action.body : '';
        const target = asObject(action.target) ?? this.defaultTarget(context);
        const userIds = await this.resolveRecipients(auth, action, context);
        const result = await this.notifications.publish({
          tenantId: auth.tenant.id,
          userIds,
          category: this.notificationCategory(category),
          title,
          body,
          target: target as {
            targetType: 'task' | 'record' | 'changeset' | 'guide' | 'automation';
            id: string;
          },
          urgent: action.urgent === true,
        });
        return { type, notificationIds: result.notificationIds, recipients: result.recipients };
      }

      case 'webhook.call': {
        const url = this.requiredString(action.url, 'webhook.call.url');
        const result = await this.callWebhook(url, action);
        return { type, ...result };
      }

      case 'data.validate': {
        // data.validate 已在记录写入事务内同步执行，异步事件阶段仅记录幂等结果。
        return { type, validated: true, skipped: true, reason: 'PRE_WRITE_VALIDATED' };
      }

      case 'record.aggregate':
        return this.runRecordAggregate(auth, action);

      case 'record.group_aggregate':
        return this.runGroupAggregate(auth, action);

      case 'webhook.fetch':
        return this.runWebhookFetch(auth, action);

      case 'plugin.invoke': {
        const pluginCode = this.requiredString(action.plugin, 'plugin.invoke.plugin');
        const actionCode = this.requiredString(action.action, 'plugin.invoke.action');
        const input = asObject(action.input) ?? {};
        const result = await this.plugins.executeAction(auth, pluginCode, actionCode, input);
        return { type, plugin: pluginCode, action: actionCode, ...result };
      }

      default:
        throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `未知自动化动作：${type}`, 400);
    }
  }

  private aggregateValue(
    agg: string,
    rows: Array<{ data: unknown }>,
    field: string | null,
  ): string | null {
    const allowed = ['sum', 'count', 'avg', 'min', 'max'];
    if (!allowed.includes(agg)) {
      throw new AppException(
        ERROR_CODES.AUTO_ACTION_FAILED,
        `不支持的聚合方式：${agg}`,
        400,
      );
    }
    if (agg === 'count') return String(rows.length);
    if (!field) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `聚合 ${agg} 需要 field`, 400);
    }
    const values: Decimal[] = [];
    for (const row of rows) {
      const raw = asObject(row.data)?.[field];
      if (raw === null || raw === undefined || raw === '') continue;
      try {
        const decimal = new Decimal(String(raw));
        if (decimal.isFinite()) values.push(decimal);
      } catch {
        // 忽略非数字脏数据
      }
    }
    if (agg === 'sum') {
      return values.reduce((sum, item) => sum.plus(item), new Decimal(0)).toString();
    }
    if (values.length === 0) return null;
    if (agg === 'avg') {
      const total = values.reduce((sum, item) => sum.plus(item), new Decimal(0));
      return total.div(values.length).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toString();
    }
    const sorted = [...values].sort((a, b) => a.comparedTo(b));
    return (agg === 'min' ? sorted[0] : sorted[sorted.length - 1])?.toString() ?? null;
  }

  private async sourceRowsInTx(
    tx: TenantTx,
    auth: AuthContext,
    sourceObject: string,
    action: JsonObject,
  ): Promise<Array<{ data: unknown }>> {
    const conditions: SQL[] = [
      eq(records.tenantId, auth.tenant.id),
      eq(records.objectCode, sourceObject),
      isNull(records.deletedAt),
    ];
    const filter = asObject(action.filter);
    if (filter) {
      for (const [field, value] of Object.entries(filter)) {
        if (value === undefined) continue;
        if (value === null) {
          conditions.push(sql`${records.data} -> ${field} IS NULL`);
        } else if (Array.isArray(value)) {
          if (value.length === 0) {
            conditions.push(sql`false`);
          } else {
            const options = value.map(
              (item) =>
                sql`${records.data} ->> ${field} = ${typeof item === 'string' ? item : JSON.stringify(item)}`,
            );
            conditions.push(sql`(${sql.join(options, sql` OR `)})`);
          }
        } else {
          const text = typeof value === 'string' ? value : JSON.stringify(value);
          conditions.push(sql`${records.data} ->> ${field} = ${text}`);
        }
      }
    }
    if (action.filterAst !== undefined && action.filterAst !== null) {
      const [object] = await tx
        .select({ schemaJson: objectDefs.schemaJson })
        .from(objectDefs)
        .where(
          and(
            eq(objectDefs.tenantId, auth.tenant.id),
            eq(objectDefs.code, sourceObject),
          ),
        )
        .limit(1);
      if (!object) {
        throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '来源业务对象不存在', 404);
      }
      const parsed = formSchemaSchema.safeParse(object.schemaJson);
      if (!parsed.success) {
        throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '来源业务对象 Schema 非法', 500);
      }
      const fields = new Map(parsed.data.fields.map((field) => [field.code, field]));
      conditions.push(
        compileRecordFilter(action.filterAst, {
          fields,
          alias: 'records',
          tenantId: auth.tenant.id,
        }),
      );
    }
    return tx
      .select({ data: records.data })
      .from(records)
      .where(and(...conditions))
      .orderBy(asc(records.createdAt));
  }

  private async lockTargetInTx(
    tx: TenantTx,
    auth: AuthContext,
    targetObject: string,
    action: JsonObject,
  ): Promise<RecordRow> {
    const conditions: SQL[] = [
      eq(records.tenantId, auth.tenant.id),
      eq(records.objectCode, targetObject),
      isNull(records.deletedAt),
    ];
    if (typeof action.recordId === 'string' && action.recordId) {
      conditions.push(eq(records.id, action.recordId));
    } else {
      const match = asObject(action.match);
      if (!match || typeof match.field !== 'string') {
        throw new AppException(
          ERROR_CODES.AUTO_ACTION_FAILED,
          'record.aggregate 需要 recordId 或 match',
          400,
        );
      }
      const text =
        typeof match.value === 'string' ? match.value : JSON.stringify(match.value ?? '');
      if (match.field === 'id') {
        conditions.push(eq(records.id, text));
      } else {
        conditions.push(sql`${records.data} ->> ${match.field} = ${text}`);
      }
    }
    const rows = await tx
      .select()
      .from(records)
      .where(and(...conditions))
      .limit(1)
      .for('update');
    const row = rows[0];
    if (!row) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '聚合目标记录不存在', 404);
    }
    return row;
  }

  private async updateAggregateTargetInTx(
    tx: TenantTx,
    auth: AuthContext,
    target: RecordRow,
    targetObject: string,
    updates: JsonObject,
    action: string,
    eventType: 'record.updated' | 'record.created' = 'record.updated',
  ): Promise<RecordRow> {
    const before = target.data as JsonObject;
    const data = { ...before, ...updates };
    const now = new Date();
    const [next] = await tx
      .update(records)
      .set({
        data,
        version: target.version + 1,
        updatedBy: auth.currentUser.id,
        updatedAt: now,
      })
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.id, target.id),
          eq(records.version, target.version),
        ),
      )
      .returning();
    if (!next) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '聚合目标记录并发更新冲突', 409);
    }
    const beforeDiff: JsonObject = {};
    const afterDiff: JsonObject = {};
    for (const key of Object.keys(updates)) {
      beforeDiff[key] = before[key] ?? null;
      afterDiff[key] = data[key] ?? null;
    }
    await tx.insert(recordHistories).values({
      tenantId: auth.tenant.id,
      recordId: target.id,
      actorId: auth.currentUser.id,
      action,
      diffJson: { before: beforeDiff, after: afterDiff },
    });
    await appendDomainEvent(tx, {
      tenantId: auth.tenant.id,
      eventType,
      aggregateType: 'record',
      aggregateId: target.id,
      payload: {
        objectCode: targetObject,
        recordId: target.id,
        title: target.title,
        before: beforeDiff,
        after: afterDiff,
        data,
      },
    });
    return next;
  }

  private async runRecordAggregate(auth: AuthContext, action: JsonObject): Promise<JsonObject> {
    const sourceObject = this.requiredString(action.sourceObject, 'record.aggregate.sourceObject');
    const targetObject =
      typeof action.targetObject === 'string' && action.targetObject
        ? action.targetObject
        : sourceObject;
    const targetField = this.requiredString(action.targetField, 'record.aggregate.targetField');
    const agg = typeof action.agg === 'string' ? action.agg : 'sum';
    const field = typeof action.field === 'string' ? action.field : null;
    return withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        const target = await this.lockTargetInTx(tx, auth, targetObject, action);
        const sourceRows = await this.sourceRowsInTx(tx, auth, sourceObject, action);
        const value = this.aggregateValue(agg, sourceRows, field);
        const updated = await this.updateAggregateTargetInTx(
          tx,
          auth,
          target,
          targetObject,
          { [targetField]: value },
          'aggregate',
        );
        return {
          type: 'record.aggregate',
          targetRecordId: target.id,
          recordId: target.id,
          field: targetField,
          value,
          agg,
          count: sourceRows.length,
          version: updated.version,
        };
      },
    );
  }

  private keyMapFor(action: JsonObject, groupBy: string[]): Array<[string, string]> {
    const raw = action.keyFields;
    if (Array.isArray(raw)) {
      const targetKeys = raw.filter((item): item is string => typeof item === 'string');
      return groupBy.map((source, index) => [source, targetKeys[index] ?? source]);
    }
    const object = asObject(raw);
    if (object) {
      return groupBy.map((source) => [
        source,
        typeof object[source] === 'string' ? (object[source] as string) : source,
      ]);
    }
    return groupBy.map((source) => [source, source]);
  }

  private async runGroupAggregate(auth: AuthContext, action: JsonObject): Promise<JsonObject> {
    const sourceObject = this.requiredString(
      action.sourceObject,
      'record.group_aggregate.sourceObject',
    );
    const targetObject =
      typeof action.targetObject === 'string' && action.targetObject
        ? action.targetObject
        : sourceObject;
    const groupBy = Array.isArray(action.groupBy)
      ? action.groupBy.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : [];
    if (groupBy.length === 0) {
      throw new AppException(
        ERROR_CODES.AUTO_ACTION_FAILED,
        'record.group_aggregate 需要 groupBy',
        400,
      );
    }
    const valueField =
      typeof action.valueField === 'string' && action.valueField
        ? action.valueField
        : typeof action.targetField === 'string'
          ? action.targetField
          : '';
    if (!valueField) {
      throw new AppException(
        ERROR_CODES.AUTO_ACTION_FAILED,
        'record.group_aggregate 需要 valueField',
        400,
      );
    }
    const agg = typeof action.agg === 'string' ? action.agg : 'sum';
    const field = typeof action.field === 'string' ? action.field : null;
    const createIfMissing = action.createIfMissing !== false;
    const pairs = this.keyMapFor(action, groupBy);
    return withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        const sourceRows = await this.sourceRowsInTx(tx, auth, sourceObject, action);
        const groups = new Map<string, { keys: Record<string, unknown>; rows: Array<{ data: unknown }> }>();
        for (const row of sourceRows) {
          const data = asObject(row.data) ?? {};
          const keys: Record<string, unknown> = {};
          for (const sourceKey of groupBy) {
            const raw = data[sourceKey];
            keys[sourceKey] = raw === undefined ? null : raw;
          }
          const keyId = JSON.stringify(groupBy.map((key) => keys[key] ?? null));
          const existing = groups.get(keyId);
          if (existing) existing.rows.push(row);
          else groups.set(keyId, { keys, rows: [row] });
        }
        const sortedKeys = [...groups.keys()].sort();
        const results: JsonObject[] = [];
        for (const keyId of sortedKeys) {
          const group = groups.get(keyId);
          if (!group) continue;
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`aggregate:${auth.tenant.id}:${targetObject}:${keyId}`}))`);
          const keyConditions: SQL[] = [
            eq(records.tenantId, auth.tenant.id),
            eq(records.objectCode, targetObject),
            isNull(records.deletedAt),
          ];
          const targetKeys: JsonObject = {};
          for (const [sourceKey, targetKey] of pairs) {
            const raw = group.keys[sourceKey];
            const text = raw === null || raw === undefined
              ? ''
              : typeof raw === 'string'
                ? raw
                : JSON.stringify(raw);
            targetKeys[targetKey] = raw ?? null;
            keyConditions.push(sql`COALESCE(${records.data} ->> ${targetKey}, '') = ${text}`);
          }
          const existingRows = await tx
            .select()
            .from(records)
            .where(and(...keyConditions))
            .orderBy(asc(records.createdAt))
            .limit(1)
            .for('update');
          const value = this.aggregateValue(agg, group.rows, field);
          let existing = existingRows[0];
          if (!existing) {
            if (!createIfMissing) {
              results.push({ key: targetKeys, value, skipped: true });
              continue;
            }
            const [object] = await tx
              .select({
                name: objectDefs.name,
                version: objectDefs.version,
                schemaJson: objectDefs.schemaJson,
              })
              .from(objectDefs)
              .where(
                and(
                  eq(objectDefs.tenantId, auth.tenant.id),
                  eq(objectDefs.code, targetObject),
                ),
              )
              .limit(1);
            if (!object) {
              throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '聚合目标对象不存在', 404);
            }
            const parsed = formSchemaSchema.safeParse(object.schemaJson);
            const initialStatus =
              (parsed.success ? parsed.data.stateMachine?.initial : undefined) ?? 'draft';
            const newData: JsonObject = { ...targetKeys, [valueField]: value };
            const id = randomUUID();
            const title = `${object.name} ${groupBy.map((key) => String(group.keys[key] ?? '')).join(' ')}`.trim();
            const [created] = await tx
              .insert(records)
              .values({
                id,
                tenantId: auth.tenant.id,
                objectCode: targetObject,
                serialNo: null,
                title,
                data: newData,
                status: initialStatus,
                ownerUserId: auth.currentUser.id,
                ownerOrgId: null,
                schemaVersion: object.version,
                version: 1,
                createdBy: auth.currentUser.id,
                updatedBy: auth.currentUser.id,
              })
              .returning();
            if (!created) throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '聚合目标记录创建失败', 500);
            await tx.insert(recordHistories).values({
              tenantId: auth.tenant.id,
              recordId: id,
              actorId: auth.currentUser.id,
              action: 'create',
              diffJson: { after: newData },
            });
            await appendDomainEvent(tx, {
              tenantId: auth.tenant.id,
              eventType: 'record.created',
              aggregateType: 'record',
              aggregateId: id,
              payload: {
                objectCode: targetObject,
                recordId: id,
                title,
                data: newData,
                ownerUserId: auth.currentUser.id,
                ownerOrgId: null,
              },
            });
            results.push({ key: targetKeys, recordId: id, value, created: true });
            continue;
          }
          const updated = await this.updateAggregateTargetInTx(
            tx,
            auth,
            existing,
            targetObject,
            { [valueField]: value },
            'aggregate',
          );
          results.push({
            key: targetKeys,
            recordId: existing.id,
            value,
            created: false,
            version: updated.version,
          });
        }
        return {
          type: 'record.group_aggregate',
          groups: results,
          count: results.length,
        };
      },
    );
  }

  private async runWebhookFetch(auth: AuthContext, action: JsonObject): Promise<JsonObject> {
    const url = this.requiredString(action.url, 'webhook.fetch.url');
    const method = (typeof action.method === 'string' ? action.method : 'GET').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH'].includes(method)) {
      throw new AppException(
        ERROR_CODES.AUTO_ACTION_FAILED,
        `webhook.fetch 不支持的方法：${method}`,
        400,
      );
    }
    const rawHeaders = asObject(action.headers) ?? {};
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (typeof value === 'string') headers[key] = value;
      else if (typeof value === 'number' || typeof value === 'boolean') headers[key] = String(value);
    }
    let body: string | undefined;
    if (method !== 'GET' && action.body !== undefined) {
      body = typeof action.body === 'string' ? action.body : JSON.stringify(action.body);
      const hasContentType = Object.keys(headers).some(
        (key) => key.toLowerCase() === 'content-type',
      );
      if (!hasContentType) headers['content-type'] = 'application/json';
    }
    const timeoutMs = Math.min(
      Math.max(Number.isFinite(Number(action.timeoutMs)) ? Number(action.timeoutMs) : 10_000, 100),
      30_000,
    );
    const response = await pinnedOutboundRequest(
      url,
      { method, headers, ...(body !== undefined ? { body } : {}), timeoutMs },
      { allowHosts: parseOutboundAllowHosts() },
    );
    if (!response.ok) {
      throw new AppException(
        ERROR_CODES.AUTO_ACTION_FAILED,
        `webhook.fetch 返回 HTTP ${response.status}`,
        502,
        { status: response.status },
      );
    }
    let parsed: unknown = response.text;
    try {
      parsed = response.text ? JSON.parse(response.text) : null;
    } catch {
      parsed = response.text;
    }
    const responsePath = typeof action.responsePath === 'string' ? action.responsePath : '';
    const root = responsePath ? readPath(parsed, responsePath) : parsed;
    const updates: JsonObject = {};
    const mapping = action.mapping;
    if (Array.isArray(mapping)) {
      for (const item of mapping) {
        const entry = asObject(item);
        if (!entry || typeof entry.targetField !== 'string') continue;
        if (typeof entry.sourcePath !== 'string') continue;
        updates[entry.targetField] = readPath(root, entry.sourcePath) ?? null;
      }
    } else {
      const mapObject = asObject(mapping);
      if (mapObject) {
        for (const [targetField, sourcePath] of Object.entries(mapObject)) {
          if (typeof sourcePath !== 'string') continue;
          updates[targetField] = readPath(root, sourcePath) ?? null;
        }
      }
    }
    if (typeof action.targetField === 'string' && action.targetField && Object.keys(updates).length === 0) {
      updates[action.targetField] = root ?? null;
    }
    const targetObject =
      typeof action.targetObject === 'string' && action.targetObject
        ? action.targetObject
        : typeof action.objectCode === 'string'
          ? action.objectCode
          : undefined;
    let targetRecordId: string | null = null;
    let version: number | null = null;
    if (Object.keys(updates).length > 0) {
      if (!targetObject) {
        throw new AppException(
          ERROR_CODES.AUTO_ACTION_FAILED,
          'webhook.fetch 写回需要 targetObject',
          400,
        );
      }
      const selector: JsonObject = { objectCode: targetObject };
      if (typeof action.recordId === 'string') selector.recordId = action.recordId;
      if (action.match !== undefined) selector.match = action.match;
      const target = await this.resolveTargetRecord(auth, selector);
      const updated = await this.updateWithRetry(auth, targetObject, target.id, updates);
      targetRecordId = target.id;
      version = updated.version;
    }
    return {
      type: 'webhook.fetch',
      status: response.status,
      targetRecordId,
      mapped: Object.keys(updates),
      updated: targetRecordId !== null,
      version,
      response: response.text.slice(0, 2000),
    };
  }

  private async updateWithRetry(
    auth: AuthContext,
    objectCode: string,
    recordId: string,
    data: JsonObject,
  ) {
    let lastError: unknown;
    for (let attempt = 0; attempt < MAX_RECORD_CONFLICT_RETRIES; attempt += 1) {
      const current = await this.repository.findRecord(auth.tenant.id, objectCode, recordId);
      if (!current) break;
      try {
        return await this.records.update(auth, objectCode, current.id, {
          version: current.version,
          data,
        });
      } catch (error) {
        lastError = error;
        if (!(error instanceof AppException) || error.code !== ERROR_CODES.META_VERSION_CONFLICT) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 10 + attempt * 10));
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new AppException(ERROR_CODES.META_VERSION_CONFLICT, '记录并发更新冲突', 409);
  }

  private async resolveTargetRecord(
    auth: AuthContext,
    action: JsonObject,
  ): Promise<{ id: string }> {
    const objectCode = this.requiredString(action.objectCode, 'action.objectCode');
    if (typeof action.recordId === 'string' && action.recordId) {
      const record = await this.repository.findRecord(auth.tenant.id, objectCode, action.recordId);
      if (!record) {
        throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '目标记录不存在', 404);
      }
      return record;
    }
    const match = asObject(action.match);
    if (match && typeof match.field === 'string') {
      const record = await this.repository.findRecordByField(
        auth.tenant.id,
        objectCode,
        match.field,
        match.value,
      );
      if (!record) {
        throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '未找到匹配的目标记录', 404);
      }
      return record;
    }
    throw new AppException(
      ERROR_CODES.AUTO_ACTION_FAILED,
      'record.update/transition 需要 recordId 或 match',
      400,
    );
  }

  private async resolveRecipients(
    auth: AuthContext,
    action: JsonObject,
    context: TriggerContext,
  ): Promise<string[]> {
    const raw = Array.isArray(action.recipients)
      ? action.recipients
      : action.recipients
        ? [action.recipients]
        : [];
    const userIds: string[] = [];
    for (const item of raw) {
      const recipient = asObject(item);
      if (!recipient) continue;
      const type = typeof recipient.type === 'string' ? recipient.type : '';
      if (type === 'user') {
        if (typeof recipient.userId === 'string') userIds.push(recipient.userId);
        if (Array.isArray(recipient.userIds)) {
          userIds.push(...recipient.userIds.filter((id): id is string => typeof id === 'string'));
        }
      } else if (type === 'role' && typeof recipient.roleCode === 'string') {
        userIds.push(
          ...(await this.repository.loadRoleUserIds(auth.tenant.id, recipient.roleCode)),
        );
      } else if (type === 'org_leader') {
        const leaderId = await this.repository.loadOrgLeaderId(auth.tenant.id, {
          ...(typeof recipient.orgCode === 'string' ? { code: recipient.orgCode } : {}),
          ...(typeof recipient.orgUnitId === 'string' ? { id: recipient.orgUnitId } : {}),
        });
        if (leaderId) userIds.push(leaderId);
      } else if (type === 'form_user' && typeof recipient.field === 'string') {
        const recordId =
          typeof recipient.recordId === 'string'
            ? recipient.recordId
            : (context.trigger.recordId ?? '');
        const objectCode =
          typeof recipient.objectCode === 'string'
            ? recipient.objectCode
            : (context.trigger.objectCode ?? '');
        if (!recordId || !objectCode) continue;
        const record = await this.repository.findRecord(auth.tenant.id, objectCode, recordId);
        const value = record ? (record.data as JsonObject)[recipient.field] : undefined;
        if (typeof value === 'string') userIds.push(value);
        if (Array.isArray(value)) {
          userIds.push(...value.filter((id): id is string => typeof id === 'string'));
        }
      }
    }
    return [...new Set(userIds.filter(Boolean))];
  }

  private async callWebhook(rawUrl: string, action: JsonObject): Promise<JsonObject> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, 'Webhook URL 不合法', 400);
    }
    if (!['http:', 'https:'].includes(url.protocol) || isPrivateHost(url.hostname)) {
      throw new AppException(
        ERROR_CODES.AUTO_ACTION_FAILED,
        'Webhook 禁止访问内网或元数据地址',
        400,
      );
    }
    const headers = asObject(action.headers) ?? {};
    const body =
      typeof action.body === 'string'
        ? action.body
        : action.body === undefined
          ? undefined
          : JSON.stringify(action.body);
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const response = await fetch(url, {
          method: typeof action.method === 'string' ? action.method : 'POST',
          headers: {
            'content-type': 'application/json',
            ...Object.fromEntries(
              Object.entries(headers)
                .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
                .map(([key, value]) => [key, value]),
            ),
          },
          ...(body === undefined ? {} : { body }),
          signal: controller.signal,
        });
        const text = (await response.text()).slice(0, 2000);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${text}`);
        }
        return { status: response.status, response: text };
      } catch (error) {
        lastError = error;
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, [10_000, 60_000][attempt] ?? 0));
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new AppException(
      ERROR_CODES.AUTO_ACTION_FAILED,
      `Webhook 调用失败：${errorMessage(lastError)}`,
      502,
    );
  }

  private async buildTriggerContext(event: DomainEventRow): Promise<TriggerContext['trigger']> {
    const payload = event.payload;
    let data = asObject(payload.data) ?? {};
    const recordId =
      typeof payload.recordId === 'string'
        ? payload.recordId
        : event.aggregateType === 'record'
          ? event.aggregateId
          : undefined;
    const objectCode = typeof payload.objectCode === 'string' ? payload.objectCode : undefined;
    if (recordId && objectCode && (!payload.data || event.eventType === 'record.updated')) {
      const record = await this.repository.findRecord(event.tenantId, objectCode, recordId);
      if (record) data = { ...(record.data as JsonObject), status: record.status };
    }
    return {
      eventType: event.eventType,
      depth: event.depth,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      recordId,
      objectCode,
      flowCode: typeof payload.flowCode === 'string' ? payload.flowCode : undefined,
      data: { ...data, ...payload },
      payload,
    };
  }

  private idempotencyKeyFor(automation: AutomationRow, event: DomainEventRow): string {
    if (automation.triggerType === 'schedule') {
      const minute =
        typeof event.payload.scheduledMinute === 'string' ? event.payload.scheduledMinute : '';
      const recordId = typeof event.payload.recordId === 'string' ? event.payload.recordId : '';
      return `sched:${automation.id}:${minute}${recordId ? `:${recordId}` : ''}`;
    }
    return `event:${event.id}`;
  }

  private triggerTypeFor(eventType: string): string {
    if (eventType === 'record.status_changed') return 'record.updated';
    if (eventType === 'automation.schedule') return 'schedule';
    if (eventType === 'automation.webhook') return 'webhook';
    return eventType;
  }

  private matchesTrigger(automation: AutomationRow, event: DomainEventRow): boolean {
    const config = automation.triggerConfig;
    const payload = event.payload;
    if (automation.triggerType === 'schedule') {
      return payload.automationId === automation.id;
    }
    if (automation.triggerType === 'webhook') {
      return payload.automationId === automation.id;
    }
    if (automation.triggerType.startsWith('record.')) {
      if (config.objectCode !== payload.objectCode) return false;
      if (automation.triggerType === 'record.updated') {
        const watched = Array.isArray(config.watchFields)
          ? config.watchFields.filter((field): field is string => typeof field === 'string')
          : [];
        if (watched.length === 0) return true;
        if (event.eventType === 'record.status_changed') return watched.includes('status');
        const before = asObject(payload.before) ?? {};
        const after = asObject(payload.after) ?? {};
        const changed = new Set([...Object.keys(before), ...Object.keys(after)]);
        return watched.some((field) => changed.has(field));
      }
      return true;
    }
    if (automation.triggerType.startsWith('flow.')) {
      return config.flowCode === payload.flowCode;
    }
    return event.eventType === automation.triggerType;
  }

  private async systemAuth(tenantId: string): Promise<AuthContext> {
    const tenant = await this.repository.loadTenant(tenantId);
    const user = await this.repository.loadSystemUser(tenantId);
    if (!tenant || !user) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '自动化缺少租户或系统账号', 500);
    }
    const now = new Date();
    return {
      user,
      tenant,
      session: {
        id: `worker:${randomUUID()}`,
        tenantId,
        userId: user.id,
        tokenHash: 'worker',
        clientType: 'worker',
        deviceInfo: 'atlas-worker',
        ip: null,
        expiresAt: new Date(now.getTime() + 60_000),
        lastActiveAt: now,
        revokedAt: null,
        createdAt: now,
      },
      currentUser: {
        id: user.id,
        username: user.username,
        name: user.name,
        employeeNo: user.employeeNo ?? undefined,
        isConfigAdmin: true,
        permissions: ['*'],
        dataScope: 'all',
        configVersion: tenant.configVersion,
        mustChangePassword: false,
      },
      via: 'bearer',
    };
  }

  private notificationCategory(value: string): 'todo' | 'flow' | 'record' | 'guide' | 'system' {
    return ['todo', 'flow', 'record', 'guide', 'system'].includes(value)
      ? (value as 'todo' | 'flow' | 'record' | 'guide' | 'system')
      : 'todo';
  }

  private async alertLoop(
    tenantId: string,
    automation: AutomationRow,
    event: DomainEventRow,
  ): Promise<void> {
    const admins = await this.repository.listConfigAdminIds(tenantId);
    await this.notifications.publish({
      tenantId,
      userIds: admins,
      category: 'system',
      title: '自动化死循环已熔断',
      body: `规则 ${automation.name}（${automation.code}）在第 ${event.depth} 层被强制中止，错误码 AUTO_LOOP_DETECTED。`,
      target: { targetType: 'automation', id: automation.id },
    });
  }

  private defaultTarget(context: TriggerContext): JsonObject {
    if (context.trigger.recordId) {
      return { targetType: 'record', id: context.trigger.recordId };
    }
    return { targetType: 'automation', id: context.trigger.aggregateId };
  }

  private eventFromRun(run: AutomationRunRow): DomainEventRow | null {
    const input = asObject(run.inputJson);
    const event = asObject(input?.event);
    if (!event) return null;
    const id = typeof event.id === 'string' ? event.id : '';
    const tenantId = typeof event.tenantId === 'string' ? event.tenantId : run.tenantId;
    const eventType = typeof event.eventType === 'string' ? event.eventType : '';
    const aggregateType = typeof event.aggregateType === 'string' ? event.aggregateType : '';
    const aggregateId = typeof event.aggregateId === 'string' ? event.aggregateId : '';
    if (!id || !eventType || !aggregateType || !aggregateId) return null;
    return {
      id,
      tenantId,
      eventType,
      aggregateType,
      aggregateId,
      payload: asObject(event.payload) ?? {},
      depth: typeof event.depth === 'number' ? event.depth : 0,
      dispatchedAt: null,
      createdAt: new Date(),
    };
  }

  private serializeEvent(event: DomainEventRow): JsonObject {
    return {
      id: event.id,
      tenantId: event.tenantId,
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      payload: event.payload,
      depth: event.depth,
    };
  }

  private toRunView(row: AutomationRunRow) {
    return {
      id: row.id,
      automationId: row.automationId,
      idempotencyKey: row.idempotencyKey,
      eventId: row.eventId,
      status: row.status,
      input: row.inputJson,
      output: row.outputJson,
      errorMessage: row.errorMessage,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
    };
  }

  private requiredString(value: unknown, name: string): string {
    if (typeof value !== 'string' || !value) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `${name} 不能为空`, 400);
    }
    return value;
  }

  private assertConfigAdmin(auth: AuthContext): void {
    if (!auth.currentUser.isConfigAdmin) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅配置管理员可管理自动化规则', 403);
    }
  }
}
