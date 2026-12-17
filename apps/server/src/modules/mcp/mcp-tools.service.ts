import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { mcpRecordDrafts } from '../../common/db/schema/mcp';
import { PermissionCacheService } from '../../common/security/permission-cache.service';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { FlowService } from '../flow/flow.service';
import { IamService } from '../iam/iam.service';
import { KbService } from '../kb/kb.service';
import { MetaService } from '../meta/meta.service';
import { InventoryService } from '../plugin/inventory.service';
import { RecordService } from '../record/record.service';
import { ReportService } from '../report/report.service';
import { reportQuerySchema } from '../report/report.schemas';

export interface McpToolApiKeyRef {
  id: string;
  keyId: string;
  allowedTools: string[];
}

export interface McpToolContext {
  auth: AuthContext;
  apiKey: McpToolApiKeyRef;
  traceId: string | null;
}

export interface McpToolDescriptor {
  name: string;
  title: string;
  description: string;
  write: boolean;
  inputSchema: Record<string, unknown>;
}

export interface McpTool extends McpToolDescriptor {
  parse: (args: unknown) => unknown;
  handler: (ctx: McpToolContext, args: unknown) => Promise<unknown>;
}

const objectCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, '业务对象编码格式不合法');

function defineTool<S extends z.ZodTypeAny>(config: {
  name: string;
  title: string;
  description: string;
  write?: boolean;
  inputSchema: Record<string, unknown>;
  schema: S;
  handler: (ctx: McpToolContext, args: z.infer<S>) => Promise<unknown>;
}): McpTool {
  return {
    name: config.name,
    title: config.title,
    description: config.description,
    write: config.write ?? false,
    inputSchema: config.inputSchema,
    parse: (args) => config.schema.parse(args),
    handler: (ctx, args) => config.handler(ctx, args as z.infer<S>),
  };
}

const emptySchema = z.object({}).strict();
const emptyInputSchema = { type: 'object', properties: {}, additionalProperties: false };

const DRAFT_TTL_MS = 15 * 60 * 1000;
const IDEMPOTENCY_TTL_SECONDS = 15 * 60;

/**
 * MCP Server 工具目录。
 * 所有工具都复用现有业务服务并用绑定用户的 AuthContext 执行，因此数据范围、字段权限、
 * 业务校验与审计与原页面请求完全一致。目录内不提供任何配置发布/变更集工具。
 */
@Injectable()
export class McpToolsService {
  private readonly registry: Map<string, McpTool>;
  private readonly inflightIdempotency = new Map<
    string,
    { payloadHash: string; promise: Promise<unknown> }
  >();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(MetaService) private readonly meta: MetaService,
    @Inject(RecordService) private readonly records: RecordService,
    @Inject(FlowService) private readonly flow: FlowService,
    @Inject(ReportService) private readonly report: ReportService,
    @Inject(KbService) private readonly kb: KbService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(IamService) private readonly iam: IamService,
    @Inject(PermissionCacheService) private readonly cache: PermissionCacheService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {
    this.registry = new Map(this.buildTools().map((tool) => [tool.name, tool]));
  }

  list(): McpTool[] {
    return [...this.registry.values()];
  }

  describe(): McpToolDescriptor[] {
    return this.list().map(({ name, title, description, write, inputSchema }) => ({
      name,
      title,
      description,
      write,
      inputSchema,
    }));
  }

  get(name: string): McpTool | null {
    return this.registry.get(name) ?? null;
  }

  /** 执行写工具前校验幂等键（绑定参数指纹并防并发重入，重复请求返回首次结果）。 */
  private async withIdempotency<T>(
    ctx: McpToolContext,
    toolName: string,
    idempotencyKey: string,
    payload: unknown,
    run: () => Promise<T>,
  ): Promise<T> {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify(payload ?? null))
      .digest('hex');
    const cacheKey = `mcp:idem:${ctx.auth.tenant.id}:${ctx.apiKey.id}:${toolName}:${idempotencyKey}`;
    const cached = await this.cache.get<{ payloadHash?: string; result: T }>(cacheKey);
    if (cached) {
      if (cached.payloadHash && cached.payloadHash !== payloadHash) {
        throw new AppException(
          ERROR_CODES.CONFLICT,
          '幂等键已被其他请求参数使用，请更换新的 idempotencyKey',
          409,
        );
      }
      return cached.result;
    }
    const inflight = this.inflightIdempotency.get(cacheKey);
    if (inflight) {
      if (inflight.payloadHash !== payloadHash) {
        throw new AppException(
          ERROR_CODES.CONFLICT,
          '幂等键正在被不同参数请求占用，请更换新的 idempotencyKey',
          409,
        );
      }
      return inflight.promise as Promise<T>;
    }
    const promise = (async () => {
      const result = await run();
      await this.cache.set(cacheKey, { payloadHash, result }, IDEMPOTENCY_TTL_SECONDS);
      return result;
    })();
    this.inflightIdempotency.set(cacheKey, { payloadHash, promise });
    try {
      return await promise;
    } finally {
      this.inflightIdempotency.delete(cacheKey);
    }
  }

  private buildTools(): McpTool[] {
    return [
      defineTool({
        name: 'who_am_i',
        title: '当前身份',
        description: '返回 MCP 绑定用户的身份、角色权限概览与配置版本（只读）。',
        inputSchema: emptyInputSchema,
        schema: emptySchema,
        handler: async ({ auth }) => ({
          user: {
            id: auth.currentUser.id,
            username: auth.currentUser.username,
            name: auth.currentUser.name,
            employeeNo: auth.currentUser.employeeNo ?? null,
            isConfigAdmin: auth.currentUser.isConfigAdmin,
            dataScope: auth.currentUser.dataScope,
          },
          tenant: {
            id: auth.tenant.id,
            name: auth.tenant.name,
            configVersion: auth.tenant.configVersion,
          },
          permissions: auth.currentUser.permissions,
        }),
      }),

      defineTool({
        name: 'my_data_scope',
        title: '我的数据范围',
        description:
          '返回绑定用户在指定业务对象（缺省为全部对象）上的数据范围计划与字段权限（只读）。',
        inputSchema: {
          type: 'object',
          properties: {
            objectCode: { type: 'string', description: '业务对象编码，可选；缺省返回全局数据范围' },
          },
          additionalProperties: false,
        },
        schema: z.object({ objectCode: objectCodeSchema.optional() }).strict(),
        handler: async ({ auth }, args) => {
          const objectCode = args.objectCode ?? '*';
          const plan = await this.iam.getDataScopePlan(
            auth.tenant.id,
            auth.currentUser.id,
            objectCode,
          );
          const fieldAccess = args.objectCode
            ? await this.iam.getFieldAccessMap(auth.tenant.id, auth.currentUser.id, args.objectCode)
            : null;
          return {
            objectCode,
            unrestricted: plan.unrestricted,
            matchedScopes: plan.matchedScopes,
            orgIds: plan.access.orgIds,
            roleIds: plan.access.roleIds,
            isSuperAdmin: plan.access.isSuperAdmin,
            ...(fieldAccess ? { fieldAccess: Object.fromEntries(fieldAccess) } : {}),
          };
        },
      }),

      defineTool({
        name: 'object_list',
        title: '业务对象列表',
        description: '列出当前用户有读取权限的业务对象（只读）。',
        inputSchema: emptyInputSchema,
        schema: emptySchema,
        handler: async ({ auth }) => {
          const result = await this.meta.listObjects(auth, false);
          return {
            items: result.items.map((item) => ({
              code: item.code,
              name: item.name,
              groupName: item.groupName,
              description: item.description,
              flowCode: item.flowCode,
              permissions: item.permissions,
            })),
          };
        },
      }),

      defineTool({
        name: 'object_schema',
        title: '业务对象结构',
        description: '返回指定业务对象的字段结构、状态机与当前用户权限（只读）。',
        inputSchema: {
          type: 'object',
          properties: { objectCode: { type: 'string', description: '业务对象编码' } },
          required: ['objectCode'],
          additionalProperties: false,
        },
        schema: z.object({ objectCode: objectCodeSchema }).strict(),
        handler: async ({ auth }, args) => {
          const detail = await this.meta.getObject(auth, args.objectCode);
          return {
            objectCode: detail.code,
            name: detail.name,
            flowCode: detail.flowCode,
            permissions: detail.permissions,
            schema: detail.schema,
          };
        },
      }),

      defineTool({
        name: 'record_list',
        title: '业务记录查询',
        description: '按业务对象查询记录列表，自动应用绑定用户的数据范围与字段脱敏（只读）。',
        inputSchema: {
          type: 'object',
          properties: {
            objectCode: { type: 'string', description: '业务对象编码' },
            q: { type: 'string', description: '关键词' },
            page: { type: 'integer', minimum: 1, default: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
            sorts: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  field: { type: 'string' },
                  direction: { type: 'string', enum: ['asc', 'desc'] },
                },
                required: ['field'],
              },
            },
            filterAst: { description: '可选过滤 AST，与页面查询一致' },
          },
          required: ['objectCode'],
          additionalProperties: false,
        },
        schema: z
          .object({
            objectCode: objectCodeSchema,
            q: z.string().trim().max(200).optional(),
            page: z.number().int().min(1).default(1),
            pageSize: z.number().int().min(1).max(50).default(20),
            sorts: z
              .array(
                z
                  .object({
                    field: z.string().trim().min(1).max(64),
                    direction: z.enum(['asc', 'desc']).default('desc'),
                  })
                  .strict(),
              )
              .max(10)
              .optional(),
            filterAst: z.unknown().optional(),
          })
          .strict(),
        handler: async ({ auth }, args) =>
          this.records.query(auth, args.objectCode, {
            q: args.q,
            page: args.page,
            pageSize: args.pageSize,
            sorts: args.sorts,
            filterAst: args.filterAst,
          }),
      }),

      defineTool({
        name: 'record_get',
        title: '业务记录详情',
        description: '按 ID 读取单条业务记录详情，自动校验数据范围并脱敏字段（只读）。',
        inputSchema: {
          type: 'object',
          properties: {
            objectCode: { type: 'string', description: '业务对象编码' },
            id: { type: 'string', format: 'uuid', description: '记录 ID' },
          },
          required: ['objectCode', 'id'],
          additionalProperties: false,
        },
        schema: z.object({ objectCode: objectCodeSchema, id: z.string().uuid() }).strict(),
        handler: async ({ auth }, args) => this.records.getDetail(auth, args.objectCode, args.id),
      }),

      defineTool({
        name: 'record_create_draft',
        title: '创建业务记录草稿',
        description:
          '写入边界：仅生成 15 分钟有效的待确认草稿，不直接落库；需再调用 record_confirm_draft 才会创建并提交。',
        write: true,
        inputSchema: {
          type: 'object',
          properties: {
            objectCode: { type: 'string', description: '业务对象编码' },
            data: { type: 'object', description: '字段值对象' },
            subtables: {
              type: 'object',
              description: '子表数据：子表编码 -> 行数组',
              additionalProperties: { type: 'array', items: { type: 'object' } },
            },
          },
          required: ['objectCode', 'data'],
          additionalProperties: false,
        },
        schema: z
          .object({
            objectCode: objectCodeSchema,
            data: z.record(z.unknown()),
            subtables: z.record(z.array(z.record(z.unknown())).max(1000)).optional(),
          })
          .strict(),
        handler: async ({ auth, apiKey }, args) => {
          const detail = await this.meta.getObject(auth, args.objectCode);
          if (!detail.permissions.create) {
            throw new AppException(
              ERROR_CODES.IAM_FORBIDDEN,
              `缺少功能权限：obj:${args.objectCode}:create`,
              403,
            );
          }
          const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);
          const rows = await this.db
            .insert(mcpRecordDrafts)
            .values({
              tenantId: auth.tenant.id,
              userId: auth.currentUser.id,
              apiKeyId: apiKey.id,
              objectCode: args.objectCode,
              payloadJson: { data: args.data, subtables: args.subtables ?? {} },
              expiresAt,
            })
            .returning();
          const draft = rows[0];
          if (!draft) throw new Error('创建 MCP 记录草稿失败');
          return {
            draftId: draft.id,
            objectCode: args.objectCode,
            status: draft.status,
            expiresAt: draft.expiresAt.toISOString(),
            requiresConfirmation: true,
            confirmTool: 'record_confirm_draft',
          };
        },
      }),

      defineTool({
        name: 'record_confirm_draft',
        title: '确认提交业务记录草稿',
        description:
          '写入边界：显式确认并提交 record_create_draft 生成的草稿（一次性、15 分钟内有效，重复确认会被拒绝）。',
        write: true,
        inputSchema: {
          type: 'object',
          properties: {
            draftId: { type: 'string', format: 'uuid', description: '草稿 ID' },
          },
          required: ['draftId'],
          additionalProperties: false,
        },
        schema: z.object({ draftId: z.string().uuid() }).strict(),
        handler: async ({ auth }, args) => {
          const now = new Date();
          const claimedRows = await this.db
            .update(mcpRecordDrafts)
            .set({ status: 'processing' })
            .where(
              and(
                eq(mcpRecordDrafts.id, args.draftId),
                eq(mcpRecordDrafts.tenantId, auth.tenant.id),
                eq(mcpRecordDrafts.userId, auth.currentUser.id),
                eq(mcpRecordDrafts.status, 'pending'),
                gt(mcpRecordDrafts.expiresAt, now),
              ),
            )
            .returning();
          const draft = claimedRows[0];
          if (!draft) {
            const existingRows = await this.db
              .select()
              .from(mcpRecordDrafts)
              .where(
                and(
                  eq(mcpRecordDrafts.id, args.draftId),
                  eq(mcpRecordDrafts.tenantId, auth.tenant.id),
                  eq(mcpRecordDrafts.userId, auth.currentUser.id),
                ),
              )
              .limit(1);
            const existing = existingRows[0];
            if (!existing) {
              throw new AppException(ERROR_CODES.NOT_FOUND, '草稿不存在', 404);
            }
            if (existing.status === 'confirmed') {
              throw new AppException(ERROR_CODES.CONFLICT, '草稿已确认提交，不能重复提交', 409);
            }
            if (existing.status === 'processing') {
              throw new AppException(ERROR_CODES.CONFLICT, '草稿正在处理中', 409);
            }
            if (existing.status === 'expired' || existing.expiresAt.getTime() <= now.getTime()) {
              throw new AppException(ERROR_CODES.CONFLICT, '草稿已过期，请重新生成草稿', 409);
            }
            throw new AppException(ERROR_CODES.CONFLICT, '草稿提交失败，请重新生成草稿', 409);
          }
          const payload = draft.payloadJson as {
            data?: Record<string, unknown>;
            subtables?: Record<string, Array<Record<string, unknown>>>;
          };
          try {
            const record = await this.records.create(auth, draft.objectCode, {
              data: payload.data ?? {},
              ...(payload.subtables ? { subtables: payload.subtables } : {}),
              submit: true,
            });
            await this.db
              .update(mcpRecordDrafts)
              .set({ status: 'confirmed', usedAt: new Date() })
              .where(eq(mcpRecordDrafts.id, draft.id));
            return { draftId: draft.id, status: 'confirmed', objectCode: draft.objectCode, record };
          } catch (error) {
            await this.db
              .update(mcpRecordDrafts)
              .set({ status: 'failed', usedAt: new Date() })
              .where(eq(mcpRecordDrafts.id, draft.id));
            throw error;
          }
        },
      }),

      defineTool({
        name: 'task_list',
        title: '待办与已办列表',
        description: '查询当前用户的流程任务（待办/已办/发起/抄送），自动按指派人过滤（只读）。',
        inputSchema: {
          type: 'object',
          properties: {
            tab: { type: 'string', enum: ['pending', 'done', 'started', 'cc'], default: 'pending' },
            objectCode: { type: 'string' },
            q: { type: 'string' },
            page: { type: 'integer', minimum: 1, default: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
          },
          additionalProperties: false,
        },
        schema: z
          .object({
            tab: z.enum(['pending', 'done', 'started', 'cc']).default('pending'),
            objectCode: z.string().trim().max(64).optional(),
            q: z.string().trim().max(200).optional(),
            page: z.number().int().min(1).default(1),
            pageSize: z.number().int().min(1).max(50).default(20),
          })
          .strict(),
        handler: async ({ auth }, args) => this.flow.listTasks(auth, args),
      }),

      defineTool({
        name: 'task_get',
        title: '任务详情',
        description: '按任务 ID 读取流程任务详情（仅任务处理人或配置管理员，只读）。',
        inputSchema: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
          additionalProperties: false,
        },
        schema: z.object({ id: z.string().uuid() }).strict(),
        handler: async ({ auth }, args) => this.flow.getTask(auth, args.id),
      }),

      defineTool({
        name: 'task_approve',
        title: '同意审批任务',
        description:
          '写入边界：同意当前用户待办任务；必须提供 idempotencyKey，重复调用返回首次结果，不产生重复审批。',
        write: true,
        inputSchema: {
          type: 'object',
          properties: {
            taskId: { type: 'string', format: 'uuid' },
            comment: { type: 'string', maxLength: 2000 },
            idempotencyKey: { type: 'string', minLength: 8, maxLength: 128 },
          },
          required: ['taskId', 'idempotencyKey'],
          additionalProperties: false,
        },
        schema: z
          .object({
            taskId: z.string().uuid(),
            comment: z.string().trim().max(2000).optional(),
            idempotencyKey: z.string().trim().min(8).max(128),
          })
          .strict(),
        handler: async (ctx, args) =>
          this.withIdempotency(
            ctx,
            'task_approve',
            args.idempotencyKey,
            { taskId: args.taskId, comment: args.comment ?? null },
            () => this.flow.approve(ctx.auth, args.taskId, { comment: args.comment }),
          ),
      }),

      defineTool({
        name: 'task_reject',
        title: '驳回审批任务',
        description:
          '写入边界：驳回当前用户待办任务；必须提供 idempotencyKey，重复调用返回首次结果，不产生重复审批。',
        write: true,
        inputSchema: {
          type: 'object',
          properties: {
            taskId: { type: 'string', format: 'uuid' },
            comment: { type: 'string', minLength: 1, maxLength: 2000 },
            returnTarget: { type: 'string', enum: ['starter', 'prev', 'node'], default: 'starter' },
            targetNodeId: { type: 'string' },
            idempotencyKey: { type: 'string', minLength: 8, maxLength: 128 },
          },
          required: ['taskId', 'comment', 'idempotencyKey'],
          additionalProperties: false,
        },
        schema: z
          .object({
            taskId: z.string().uuid(),
            comment: z.string().trim().min(1).max(2000),
            returnTarget: z.enum(['starter', 'prev', 'node']).default('starter'),
            targetNodeId: z.string().trim().min(1).max(128).optional(),
            idempotencyKey: z.string().trim().min(8).max(128),
          })
          .strict(),
        handler: async (ctx, args) =>
          this.withIdempotency(
            ctx,
            'task_reject',
            args.idempotencyKey,
            {
              taskId: args.taskId,
              comment: args.comment,
              returnTarget: args.returnTarget,
              targetNodeId: args.targetNodeId ?? null,
            },
            () =>
              this.flow.reject(ctx.auth, args.taskId, {
                comment: args.comment,
                returnTarget: args.returnTarget,
                targetNodeId: args.targetNodeId,
              }),
          ),
      }),

      defineTool({
        name: 'report_query',
        title: '报表聚合查询',
        description: '按维度与指标聚合查询业务数据，自动应用数据范围与字段权限（只读）。',
        inputSchema: {
          type: 'object',
          properties: {
            objectCode: { type: 'string' },
            dimensions: { type: 'array', items: { type: 'object' } },
            metrics: { type: 'array', items: { type: 'object' } },
            filterAst: {},
            dateRange: { type: 'object' },
            limit: { type: 'integer', minimum: 1, maximum: 2000, default: 500 },
          },
          required: ['objectCode', 'metrics'],
          additionalProperties: false,
        },
        schema: reportQuerySchema.strict(),
        handler: async ({ auth }, args) => this.report.query(auth, args),
      }),

      defineTool({
        name: 'kb_search',
        title: '知识库检索',
        description: '检索当前用户有权限的知识库分类，返回命中片段与受限分类提示（只读）。',
        inputSchema: {
          type: 'object',
          properties: {
            question: { type: 'string', minLength: 1, maxLength: 1000 },
            limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
          },
          required: ['question'],
          additionalProperties: false,
        },
        schema: z
          .object({
            question: z.string().trim().min(1).max(1000),
            limit: z.number().int().min(1).max(20).default(5),
          })
          .strict(),
        handler: async ({ auth }, args) => {
          const retrieval = await this.kb.retrieve(auth, args.question);
          return {
            hits: retrieval.hits.slice(0, args.limit).map((hit) => ({
              docId: hit.docId,
              title: hit.title,
              category: hit.category,
              sectionTitle: hit.sectionTitle,
              content: hit.content.slice(0, 800),
              score: Number(hit.score.toFixed(4)),
            })),
            restrictedCategories: retrieval.restrictedCategories,
            keywordHitCount: retrieval.keywordHitCount,
          };
        },
      }),

      defineTool({
        name: 'inventory_balances',
        title: '库存余额查询',
        description: '查询库存余额（需启用进销存插件并具备仓库读取权限，只读）。',
        inputSchema: {
          type: 'object',
          properties: {
            warehouseId: { type: 'string', format: 'uuid' },
            materialId: { type: 'string', format: 'uuid' },
            limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 },
          },
          additionalProperties: false,
        },
        schema: z
          .object({
            warehouseId: z.string().uuid().optional(),
            materialId: z.string().uuid().optional(),
            limit: z.number().int().min(1).max(200).default(100),
          })
          .strict(),
        handler: async ({ auth }, args) => ({
          items: await this.inventory.balances(auth, args),
        }),
      }),

      defineTool({
        name: 'inventory_ledger',
        title: '库存流水查询',
        description: '查询库存出入库流水（需启用进销存插件并具备仓库读取权限，只读）。',
        inputSchema: {
          type: 'object',
          properties: {
            warehouseId: { type: 'string', format: 'uuid' },
            materialId: { type: 'string', format: 'uuid' },
            limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 },
          },
          additionalProperties: false,
        },
        schema: z
          .object({
            warehouseId: z.string().uuid().optional(),
            materialId: z.string().uuid().optional(),
            limit: z.number().int().min(1).max(200).default(100),
          })
          .strict(),
        handler: async ({ auth }, args) => ({
          items: await this.inventory.ledger(auth, args),
        }),
      }),
    ];
  }

  /** 写工具成功/失败都写业务审计（channel=mcp），供管理端追溯外部 AI 操作。 */
  async auditToolCall(
    ctx: McpToolContext,
    toolName: string,
    ok: boolean,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.tryRecord({
      tenantId: ctx.auth.tenant.id,
      userId: ctx.auth.currentUser.id,
      channel: 'mcp',
      action: `mcp.tool.${toolName}`,
      targetType: 'mcp_tool',
      targetId: toolName,
      detail: { apiKeyId: ctx.apiKey.id, keyId: ctx.apiKey.keyId, ...detail },
      result: ok ? 'ok' : 'failed',
      ip: ctx.auth.session.ip,
      traceId: ctx.traceId,
    });
  }

  newTraceId(): string {
    return randomUUID();
  }
}
