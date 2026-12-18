import { randomUUID } from 'node:crypto';
import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import * as XLSX from 'xlsx';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import {
  formSchemaSchema,
  validateForm,
  type FieldDefinition,
  type FormData,
  type FormSchema,
  type SubtableData,
} from '@atlas/form-core';
import { evaluateCondition } from '@atlas/expr';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { appendDomainEvent } from '../../common/events/domain-event-bus';
import { withTenantTransaction, type TenantTx } from '../../common/db/tenant-context';
import { recordLines, records } from '../../common/db/schema/meta';
import { automations } from '../../common/db/schema/automation';
import { flowInstances, flowTasks } from '../../common/db/schema/flow';
import { assertPermission, hasPermission } from '../../common/auth/permissions';
import type { AuthContext } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { sanitizeRecordData } from '../iam/iam.data-scope';
import { IamService } from '../iam/iam.service';
import { MetaRepository } from '../meta/meta.repository';
import { PermissionCacheService } from '../../common/security/permission-cache.service';
import { LicenseService } from '../system/license.service';
import { RecordRepository } from './record.repository';
import { FlowService } from '../flow/flow.service';
import {
  applyFieldDefaults,
  bucketKeyFor,
  buildRuntimeContext,
  computeSubtableFormulas,
  diffObjects,
  filterSchemaFields,
  formatSerial,
  renderRecordTitle,
  sanitizeImportCell,
  stripDataByFieldAccess,
  stripUnknownFields,
} from './record.domain';
import { compileRecordFilter, compileRecordSort, type FilterContext } from './record.query';
import {
  findPrintTemplate,
  renderPrintHtml,
  requestPdfRender,
  type PrintTemplate,
} from './record.print';
import type {
  RecordActionInput,
  RecordCommentInput,
  RecordCreateInput,
  RecordExportInput,
  RecordImportCommitInput,
  RecordImportPreviewInput,
  RecordPrintInput,
  RecordQueryInput,
  RecordUpdateInput,
} from './record.schemas';
import { env } from '../../common/config/env';

type ObjectRow = NonNullable<Awaited<ReturnType<MetaRepository['findObject']>>>;
type RecordRow = typeof records.$inferSelect;
type FieldAccessMap = Map<string, import('../iam/iam.data-scope').FieldAccess>;

interface LoadedObject {
  object: ObjectRow;
  schema: FormSchema;
}

export interface RecordView {
  id: string;
  objectCode: string;
  serialNo: string | null;
  title: string | null;
  data: Record<string, unknown>;
  status: string;
  flowStatus: string;
  ownerUserId: string;
  ownerOrgId: string | null;
  schemaVersion: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  subtables: Record<string, Array<Record<string, unknown>>>;
  actions: Array<{ code: string; label: string; to: string }>;
  flowSummary: Record<string, unknown> | null;
}

interface PreparedWrite {
  data: FormData;
  subtables: SubtableData;
}

const MAX_IMPORT_ROWS = 5000;
const EXPORT_TTL_SECONDS = 1800;

@Injectable()
export class RecordService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(RecordRepository) private readonly repository: RecordRepository,
    @Inject(MetaRepository) private readonly metaRepository: MetaRepository,
    @Inject(IamService) private readonly iam: IamService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PermissionCacheService) private readonly cache: PermissionCacheService,
    @Inject(forwardRef(() => FlowService)) private readonly flow: FlowService,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {}

  async query(auth: AuthContext, objectCode: string, input: RecordQueryInput) {
    const { object, schema } = await this.loadObject(auth, objectCode);
    this.assertPermission(auth, object, 'read');
    const fieldAccess = await this.getFieldAccess(auth, objectCode);
    const fields = filterSchemaFields(schema, fieldAccess);
    const context = this.filterContext(schema, auth.tenant.id, fields);

    const { rows, total } = await this.runQuery(auth, object, input, context, fields, {
      page: input.page,
      pageSize: input.pageSize,
    });

    return {
      items: rows.map((row) => this.toListView(row, fields, fieldAccess)),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  async getDetail(auth: AuthContext, objectCode: string, id: string) {
    const { schema } = await this.loadObject(auth, objectCode, true);
    const canRead = hasPermission(auth.currentUser, `obj:${objectCode}:read`);
    const flowParticipant = canRead ? false : await this.hasFlowTaskAccess(auth, id);
    if (!canRead && !flowParticipant) {
      throw new AppException(
        ERROR_CODES.IAM_FORBIDDEN,
        `缺少功能权限：obj:${objectCode}:read`,
        403,
        { permission: `obj:${objectCode}:read` },
      );
    }
    const fieldAccess = await this.getFieldAccess(auth, objectCode);
    const row = flowParticipant
      ? await this.repository.findRecord(auth.tenant.id, objectCode, id)
      : await this.loadRecordWithScope(auth, objectCode, id);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '记录不存在', 404);
    return this.describeRecord(auth, schema, row, fieldAccess);
  }

  async create(
    auth: AuthContext,
    objectCode: string,
    input: RecordCreateInput,
  ): Promise<RecordView> {
    await this.licenses.assertWriteAllowed(auth.tenant.id);
    const { object, schema } = await this.loadObject(auth, objectCode);
    this.assertPermission(auth, object, 'create');
    if (object.status !== 'active') {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '已归档业务对象禁止新建记录', 409);
    }

    const fieldAccess = await this.getFieldAccess(auth, objectCode);
    const runtime = buildRuntimeContext(
      { id: auth.currentUser.id, name: auth.currentUser.name },
      await this.primaryOrgId(auth),
    );
    const prepared = await this.prepareWrite(auth, schema, input, fieldAccess, runtime);
    await this.validatePrepared(auth, object, schema, prepared, undefined, runtime);
    const recordId = randomUUID();
    const now = new Date();
    const iamAccess = await this.iamAccess(auth);
    let serialNo: string | null = null;
    let title = object.name;

    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        await this.runPreWriteValidations(
          tx,
          auth,
          objectCode,
          ['record.before_create', 'record.created'],
          { ...prepared.data, status: schema.stateMachine?.initial ?? 'draft' },
        );
        serialNo = schema.serialRule
          ? formatSerial(
              schema.serialRule,
              await this.nextSequence(tx, auth, objectCode, schema, now),
              now,
            )
          : null;
        title = renderRecordTitle(schema, prepared.data, serialNo, object.name, auth.currentUser);
        const ownerOrgId = this.resolveOwnerOrg(prepared.data, schema, iamAccess);
        await tx.insert(records).values({
          id: recordId,
          tenantId: auth.tenant.id,
          objectCode,
          serialNo,
          title,
          data: prepared.data,
          status: schema.stateMachine?.initial ?? 'draft',
          ownerUserId: auth.currentUser.id,
          ownerOrgId,
          schemaVersion: object.version,
          version: 1,
          createdBy: auth.currentUser.id,
          updatedBy: auth.currentUser.id,
        });
        for (const [subtableCode, rows] of Object.entries(prepared.subtables)) {
          if (rows.length === 0) continue;
          await tx.insert(recordLines).values(
            rows.map((row, index) => ({
              tenantId: auth.tenant.id,
              recordId,
              subtableCode,
              seq: index + 1,
              data: row,
            })),
          );
        }
        await this.repository.insertHistory(tx, {
          tenantId: auth.tenant.id,
          recordId,
          actorId: auth.currentUser.id,
          action: 'create',
          diffJson: { after: prepared.data },
        });
        await appendDomainEvent(tx, {
          tenantId: auth.tenant.id,
          eventType: 'record.created',
          aggregateType: 'record',
          aggregateId: recordId,
          payload: {
            objectCode,
            recordId,
            serialNo,
            title,
            data: prepared.data,
            ownerUserId: auth.currentUser.id,
            ownerOrgId,
          },
        });
        if (input.submit && object.flowCode) {
          await this.flow.startForRecordInTx(tx, auth, {
            flowCode: object.flowCode,
            recordId,
            objectCode,
            starterChoices: input.starterChoices,
          });
        }
      },
      this.db,
    );

    await this.recordAudit(auth, objectCode, recordId, 'record.create', {
      serialNo,
      title,
    });
    return this.getDetail(auth, objectCode, recordId);
  }

  async update(
    auth: AuthContext,
    objectCode: string,
    id: string,
    input: RecordUpdateInput,
  ): Promise<RecordView> {
    const { object, schema } = await this.loadObject(auth, objectCode, true);
    this.assertPermission(auth, object, 'update');
    if (object.status !== 'active') {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '已归档业务对象禁止修改记录', 409);
    }
    const row = await this.loadRecordWithScope(auth, objectCode, id);
    if (row.version !== input.version) {
      throw new AppException(
        ERROR_CODES.META_VERSION_CONFLICT,
        '记录已被其他用户修改，请刷新后重试',
        409,
        { expected: row.version, received: input.version },
      );
    }

    const fieldAccess = await this.getFieldAccess(auth, objectCode);
    const runtime = buildRuntimeContext(
      { id: auth.currentUser.id, name: auth.currentUser.name },
      row.ownerOrgId,
    );
    const existingLines = await this.loadSubtableData(auth, id);
    const prepared = await this.prepareUpdate(
      auth,
      schema,
      input,
      fieldAccess,
      runtime,
      row.data,
      existingLines,
    );
    await this.validatePrepared(auth, object, schema, prepared, id, runtime);
    await this.assertUnique(auth.tenant.id, objectCode, schema, prepared.data, id);
    const title = renderRecordTitle(schema, prepared.data, row.serialNo, object.name, auth.currentUser);

    const updated = await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        await this.runPreWriteValidations(
          tx,
          auth,
          objectCode,
          ['record.before_update', 'record.updated'],
          { ...prepared.data, status: row.status },
        );
        const [next] = await tx
          .update(records)
          .set({
            data: prepared.data,
            title,
            version: row.version + 1,
            updatedBy: auth.currentUser.id,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(records.tenantId, auth.tenant.id),
              eq(records.objectCode, objectCode),
              eq(records.id, id),
              eq(records.version, input.version),
              isNull(records.deletedAt),
            ),
          )
          .returning();
        if (!next) {
          throw new AppException(
            ERROR_CODES.META_VERSION_CONFLICT,
            '记录已被其他用户修改，请刷新后重试',
            409,
          );
        }

        await tx
          .delete(recordLines)
          .where(
            and(
              eq(recordLines.tenantId, auth.tenant.id),
              eq(recordLines.recordId, id),
              inArray(recordLines.subtableCode, Object.keys(prepared.subtables)),
            ),
          );
        for (const [subtableCode, rows] of Object.entries(prepared.subtables)) {
          if (rows.length === 0) continue;
          await tx.insert(recordLines).values(
            rows.map((line, index) => ({
              tenantId: auth.tenant.id,
              recordId: id,
              subtableCode,
              seq: index + 1,
              data: line,
            })),
          );
        }

        const diff = diffObjects(row.data, prepared.data);
        await this.repository.insertHistory(tx, {
          tenantId: auth.tenant.id,
          recordId: id,
          actorId: auth.currentUser.id,
          action: 'update',
          diffJson: diff,
        });
        await appendDomainEvent(tx, {
          tenantId: auth.tenant.id,
          eventType: 'record.updated',
          aggregateType: 'record',
          aggregateId: id,
          payload: {
            objectCode,
            recordId: id,
            before: diff.before,
            after: diff.after,
            data: prepared.data,
          },
        });
        return next;
      },
      this.db,
    );

    await this.recordAudit(auth, objectCode, id, 'record.update', {
      version: updated.version,
    });
    return this.getDetail(auth, objectCode, id);
  }

  /** 写入前同步执行 data.validate 规则：条件命中且校验失败时抛 422，事务回滚不落库。 */
  private async runPreWriteValidations(
    tx: TenantTx,
    auth: AuthContext,
    objectCode: string,
    triggerTypes: string[],
    data: Record<string, unknown>,
  ): Promise<void> {
    const rows = await tx
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.tenantId, auth.tenant.id),
          eq(automations.enabled, true),
          inArray(automations.triggerType, triggerTypes),
        ),
      );
    const now = new Date();
    const context = {
      now: now.toISOString(),
      today: now.toISOString().slice(0, 10),
      currentUser: { id: auth.currentUser.id, name: auth.currentUser.name },
    };
    for (const automation of rows) {
      const triggerConfig = (automation.triggerConfig ?? {}) as Record<string, unknown>;
      if (triggerConfig.objectCode !== objectCode) continue;
      const condition = automation.conditionAst as Record<string, unknown> | null;
      if (condition && Object.keys(condition).length > 0) {
        let matched = false;
        try {
          matched = evaluateCondition(condition as never, data, context);
        } catch {
          matched = false;
        }
        if (!matched) continue;
      }
      const actions = Array.isArray(automation.actionsJson)
        ? (automation.actionsJson as Array<Record<string, unknown>>)
        : [];
      for (const action of actions) {
        if (!action || action.type !== 'data.validate') continue;
        if (action.when !== undefined && action.when !== null) {
          let allowed = true;
          try {
            allowed = evaluateCondition(action.when as never, data, context);
          } catch {
            allowed = true;
          }
          if (!allowed) continue;
        }
        const message =
          typeof action.message === 'string' && action.message.trim()
            ? action.message.trim()
            : `数据校验未通过：${automation.name}`;
        throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, message, 422, {
          automationCode: automation.code,
          ...(typeof action.field === 'string' ? { field: action.field } : {}),
        });
      }
    }
  }

  async remove(auth: AuthContext, objectCode: string, id: string) {
    const { object } = await this.loadObject(auth, objectCode, true);
    this.assertPermission(auth, object, 'delete');
    if (object.status !== 'active') {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '已归档业务对象禁止删除记录', 409);
    }
    const row = await this.loadRecordWithScope(auth, objectCode, id);
    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        const [deleted] = await tx
          .update(records)
          .set({
            deletedAt: new Date(),
            version: row.version + 1,
            updatedBy: auth.currentUser.id,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(records.tenantId, auth.tenant.id),
              eq(records.objectCode, objectCode),
              eq(records.id, id),
              eq(records.version, row.version),
              isNull(records.deletedAt),
            ),
          )
          .returning({ id: records.id });
        if (!deleted) {
          throw new AppException(
            ERROR_CODES.META_VERSION_CONFLICT,
            '记录已被其他用户修改，请刷新后重试',
            409,
          );
        }
        await this.repository.insertHistory(tx, {
          tenantId: auth.tenant.id,
          recordId: id,
          actorId: auth.currentUser.id,
          action: 'delete',
          diffJson: { before: row.data },
        });
        await appendDomainEvent(tx, {
          tenantId: auth.tenant.id,
          eventType: 'record.deleted',
          aggregateType: 'record',
          aggregateId: id,
          payload: { objectCode, recordId: id },
        });
      },
      this.db,
    );
    await this.recordAudit(auth, objectCode, id, 'record.delete', {});
    return { deleted: true };
  }

  async action(auth: AuthContext, objectCode: string, id: string, input: RecordActionInput) {
    const { object, schema } = await this.loadObject(auth, objectCode, true);
    this.assertPermission(auth, object, 'update');
    if (object.status !== 'active') {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '已归档业务对象禁止执行动作', 409);
    }
    if (!schema.stateMachine) {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '业务对象未定义状态机', 400);
    }
    const row = await this.loadRecordWithScope(auth, objectCode, id);
    const transition = schema.stateMachine.transitions.find((item) => item.code === input.action);
    if (!transition) {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        `未定义的业务动作：${input.action}`,
        400,
      );
    }
    if (!transition.from.includes(row.status)) {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        `当前状态 ${row.status} 不能执行动作 ${transition.code}`,
        409,
      );
    }
    if (
      !auth.currentUser.isConfigAdmin &&
      transition.allowedRoles &&
      transition.allowedRoles.length > 0
    ) {
      const access = await this.iamAccess(auth);
      const roleCodes = access.roleCodes;
      if (!transition.allowedRoles.some((role) => roleCodes.includes(role))) {
        throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '当前角色无权执行该业务动作', 403, {
          allowedRoles: transition.allowedRoles,
        });
      }
    }
    if (transition.when) {
      try {
        const matched = evaluateCondition(transition.when, row.data, {
          currentUser: { id: auth.currentUser.id, name: auth.currentUser.name },
          currentOrg: row.ownerOrgId ? { id: row.ownerOrgId } : undefined,
          today: new Date().toISOString().slice(0, 10),
          now: new Date().toISOString(),
        });
        if (!matched) {
          throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '业务动作条件不满足', 409);
        }
      } catch (error) {
        if (error instanceof AppException) throw error;
        throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '业务动作条件求值失败', 400);
      }
    }

    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        const [next] = await tx
          .update(records)
          .set({
            status: transition.to,
            version: row.version + 1,
            updatedBy: auth.currentUser.id,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(records.tenantId, auth.tenant.id),
              eq(records.objectCode, objectCode),
              eq(records.id, id),
              eq(records.version, row.version),
              isNull(records.deletedAt),
            ),
          )
          .returning({ id: records.id });
        if (!next) {
          throw new AppException(
            ERROR_CODES.META_VERSION_CONFLICT,
            '记录已被其他用户修改，请刷新后重试',
            409,
          );
        }
        await this.repository.insertHistory(tx, {
          tenantId: auth.tenant.id,
          recordId: id,
          actorId: auth.currentUser.id,
          action: 'status_change',
          diffJson: { from: row.status, to: transition.to, action: transition.code },
        });
        await appendDomainEvent(tx, {
          tenantId: auth.tenant.id,
          eventType: 'record.status_changed',
          aggregateType: 'record',
          aggregateId: id,
          payload: {
            objectCode,
            recordId: id,
            from: row.status,
            to: transition.to,
            action: transition.code,
          },
        });
      },
      this.db,
    );
    await this.recordAudit(auth, objectCode, id, 'record.action', {
      action: transition.code,
      from: row.status,
      to: transition.to,
    });
    return this.getDetail(auth, objectCode, id);
  }

  async listComments(auth: AuthContext, objectCode: string, id: string, page = 1, pageSize = 20) {
    const { object } = await this.loadObject(auth, objectCode, true);
    this.assertPermission(auth, object, 'read');
    await this.loadRecordWithScope(auth, objectCode, id);
    const items = await this.repository.listComments(auth.tenant.id, id, page, pageSize);
    return { items, page, pageSize };
  }

  async addComment(auth: AuthContext, objectCode: string, id: string, input: RecordCommentInput) {
    const { object } = await this.loadObject(auth, objectCode, true);
    this.assertPermission(auth, object, 'update');
    await this.loadRecordWithScope(auth, objectCode, id);
    const comment = await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) =>
        this.repository.insertComment(tx, {
          tenantId: auth.tenant.id,
          recordId: id,
          userId: auth.currentUser.id,
          content: input.content,
          mentionIds: input.mentionIds,
          attachments: input.attachments,
        }),
      this.db,
    );
    await this.recordAudit(auth, objectCode, id, 'record.comment', {});
    return comment;
  }

  async listHistories(auth: AuthContext, objectCode: string, id: string, page = 1, pageSize = 20) {
    const { object } = await this.loadObject(auth, objectCode, true);
    this.assertPermission(auth, object, 'read');
    await this.loadRecordWithScope(auth, objectCode, id);
    const fieldAccess = await this.getFieldAccess(auth, objectCode);
    const items = await this.repository.listHistories(auth.tenant.id, id, page, pageSize);
    return {
      items: items.map((item) => ({
        ...item,
        diffJson: this.sanitizeHistoryDiff(item.diffJson, fieldAccess),
      })),
      page,
      pageSize,
    };
  }

  async exportExcel(auth: AuthContext, objectCode: string, input: RecordExportInput) {
    const { object, schema } = await this.loadObject(auth, objectCode, true);
    this.assertPermission(auth, object, 'export');
    const fieldAccess = await this.getFieldAccess(auth, objectCode);
    const fields = filterSchemaFields(schema, fieldAccess);
    const context = this.filterContext(schema, auth.tenant.id, fields);
    const { rows } = await this.runQuery(
      auth,
      object,
      {
        viewCode: input.viewCode,
        filterAst: input.filterAst,
        q: input.q,
        sorts: input.sorts,
        page: 1,
        pageSize: input.limit,
      },
      context,
      fields,
      { page: 1, pageSize: input.limit, hardLimit: input.limit },
    );

    const header = ['编号', '标题', '状态', '创建时间', ...fields.map((field) => field.name)];
    const body = rows.map((row) => {
      const visible = stripDataByFieldAccess(
        (row.data ?? {}) as Record<string, unknown>,
        fields,
        fieldAccess,
      );
      return [
        row.serialNo ?? '',
        row.title ?? '',
        row.status,
        row.createdAt.toISOString(),
        ...fields.map((field) => this.exportCell(visible[field.code])),
      ];
    });
    const sheet = XLSX.utils.aoa_to_sheet([header, ...body]);
    sheet['!cols'] = header.map(() => ({ wch: 18 }));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, '记录');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const taskId = randomUUID();
    const filename = `${object.name}-导出-${new Date().toISOString().slice(0, 10)}.xlsx`;
    await this.cache.set(
      `record:export:${auth.tenant.id}:${taskId}`,
      { userId: auth.currentUser.id, filename, buffer: buffer.toString('base64') },
      EXPORT_TTL_SECONDS,
    );
    return {
      taskId,
      status: 'completed',
      filename,
      downloadUrl: `/api/v1/records/exports/${taskId}`,
      expiresIn: EXPORT_TTL_SECONDS,
    };
  }

  async downloadExport(auth: AuthContext, taskId: string) {
    const payload = await this.cache.get<{
      userId: string;
      filename: string;
      buffer: string;
    }>(`record:export:${auth.tenant.id}:${taskId}`);
    if (!payload || payload.userId !== auth.currentUser.id) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '导出任务不存在或已过期', 404);
    }
    return {
      buffer: Buffer.from(payload.buffer, 'base64'),
      filename: payload.filename,
    };
  }

  async previewImport(auth: AuthContext, objectCode: string, input: RecordImportPreviewInput) {
    const { object, schema } = await this.loadObject(auth, objectCode);
    this.assertPermission(auth, object, 'create');
    const fieldAccess = await this.getFieldAccess(auth, objectCode);
    const rows = this.parseImportRows(input.contentBase64 ?? '', schema);
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        `单次导入最多 ${MAX_IMPORT_ROWS} 行，请分批导入`,
        400,
      );
    }
    const runtime = buildRuntimeContext(
      { id: auth.currentUser.id, name: auth.currentUser.name },
      await this.primaryOrgId(auth),
    );
    const errors: Array<{ row: number; field?: string; message: string }> = [];
    const validRows: Array<{ row: number; data: FormData }> = [];
    for (const [index, raw] of rows.entries()) {
      const rowNumber = index + 2;
      try {
        const prepared = this.prepareImportData(schema, raw, fieldAccess, runtime);
        const result = validateForm(schema, prepared, {}, this.formContext(runtime));
        if (!result.valid) {
          for (const error of result.errors) {
            errors.push({
              row: rowNumber,
              field: error.field,
              message: error.message,
            });
          }
          continue;
        }
        const uniqueError = await this.findUniqueConflict(
          auth.tenant.id,
          objectCode,
          schema,
          result.data,
        );
        if (uniqueError) {
          errors.push({ row: rowNumber, field: uniqueError, message: '字段值已存在' });
          continue;
        }
        validRows.push({ row: rowNumber, data: result.data });
      } catch (error) {
        errors.push({
          row: rowNumber,
          message: error instanceof Error ? error.message : '行数据校验失败',
        });
      }
    }

    const token = randomUUID();
    await this.cache.set(
      `record:import:${auth.tenant.id}:${token}`,
      {
        objectCode,
        userId: auth.currentUser.id,
        validRows,
        errors,
        total: rows.length,
      },
      EXPORT_TTL_SECONDS,
    );
    return {
      token,
      total: rows.length,
      passed: validRows.length,
      failed: rows.length - validRows.length,
      errors,
      expiresIn: EXPORT_TTL_SECONDS,
    };
  }

  async commitImport(auth: AuthContext, objectCode: string, input: RecordImportCommitInput) {
    const payload = await this.cache.get<{
      objectCode: string;
      userId: string;
      validRows: Array<{ row: number; data: FormData }>;
      errors: Array<{ row: number; field?: string; message: string }>;
      total: number;
    }>(`record:import:${auth.tenant.id}:${input.token}`);
    if (!payload || payload.userId !== auth.currentUser.id || payload.objectCode !== objectCode) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '导入预览不存在或已过期', 404);
    }
    if (payload.errors.length > 0) {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        '预览存在错误行，请修正后重新上传',
        400,
        payload.errors,
      );
    }
    const created: string[] = [];
    const failed: Array<{ row: number; message: string }> = [];
    for (const row of payload.validRows) {
      try {
        const record = await this.create(auth, objectCode, {
          data: row.data,
          subtables: {},
          submit: false,
        });
        created.push(record.id);
      } catch (error) {
        failed.push({
          row: row.row,
          message: error instanceof Error ? error.message : '写入失败',
        });
      }
    }
    await this.cache.delete(`record:import:${auth.tenant.id}:${input.token}`);
    return { created: created.length, failed: failed.length, errors: failed, recordIds: created };
  }

  async print(auth: AuthContext, objectCode: string, id: string, input: RecordPrintInput) {
    const { object, schema } = await this.loadObject(auth, objectCode, true);
    this.assertPermission(auth, object, 'print');
    const fieldAccess = await this.getFieldAccess(auth, objectCode);
    const fields = filterSchemaFields(schema, fieldAccess);
    const row = await this.loadRecordWithScope(auth, objectCode, id);
    const template = findPrintTemplate(
      schema.printTemplates,
      input.templateCode,
    ) as PrintTemplate | null;
    if (!template) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '打印模板不存在', 404);
    }
    const html = renderPrintHtml(template, {
      tenantName: auth.tenant.name,
      record: {
        id: row.id,
        serialNo: row.serialNo,
        title: row.title,
        status: row.status,
        data: stripDataByFieldAccess(row.data, fields, fieldAccess),
      },
    });
    if (input.format === 'html') {
      return { format: 'html', templateCode: template.code, html };
    }
    const buffer = await requestPdfRender(html, template, env.PDF_RENDER_URL);
    return {
      format: 'pdf',
      templateCode: template.code,
      filename: `${row.serialNo ?? row.id}.pdf`,
      buffer,
    };
  }

  /** 开放接口幂等创建：同一 API Key + Idempotency-Key 返回首次结果。 */
  async createIdempotent(
    auth: AuthContext,
    objectCode: string,
    input: RecordCreateInput,
    apiKeyId: string,
    idempotencyKey?: string,
  ) {
    if (!idempotencyKey) return this.create(auth, objectCode, input);
    const key = `record:idem:${auth.tenant.id}:${apiKeyId}:${idempotencyKey}`;
    const existing = await this.cache.get<{ recordId: string }>(key);
    if (existing?.recordId) {
      return this.getDetail(auth, objectCode, existing.recordId);
    }
    const created = await this.create(auth, objectCode, input);
    await this.cache.set(key, { recordId: created.id }, 24 * 3600);
    return created;
  }

  /**
   * 审批办理节点写入字段：仅允许流程节点声明的必填字段，绕过审批人自身的字段写权限，
   * 但仍执行表单校验、公式重算、唯一性检查与乐观锁更新。
   */
  async applyFlowPatchInTx(
    tx: TenantTx,
    auth: AuthContext,
    objectCode: string,
    recordId: string,
    patch: Record<string, unknown>,
    requiredFields: readonly string[],
  ): Promise<{ version: number; data: Record<string, unknown> }> {
    const { object, schema } = await this.loadObject(auth, objectCode, true);
    if (object.status !== 'active') {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '已归档业务对象禁止修改记录', 409);
    }
    const row = await this.repository.lockRecordInTx(tx, auth.tenant.id, recordId);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '记录不存在', 404);

    const allowed = new Set(requiredFields);
    const cleaned = stripUnknownFields(schema, patch);
    const outside = Object.keys(cleaned).filter((field) => !allowed.has(field));
    if (outside.length > 0) {
      throw new AppException(
        ERROR_CODES.IAM_FIELD_READONLY,
        '办理节点只能填写节点声明的必填字段',
        403,
        { fields: outside },
      );
    }
    const computed = new Set(
      schema.fields
        .filter(
          (field) => field.type === 'formula' || field.type === 'rollup' || field.type === 'lookup',
        )
        .map((field) => field.code),
    );
    const hidden = new Set(
      schema.fields
        .filter(
          (field) =>
            field.hidden === true ||
            (field as FieldDefinition & { status?: string }).status === 'hidden',
        )
        .map((field) => field.code),
    );
    const blocked = Object.keys(cleaned).filter(
      (field) => computed.has(field) || hidden.has(field),
    );
    if (blocked.length > 0) {
      throw new AppException(ERROR_CODES.IAM_FIELD_READONLY, '字段不允许由办理节点写入', 403, {
        fields: blocked,
      });
    }

    const lines = await this.repository.listLinesInTx(tx, auth.tenant.id, recordId);
    const subtables: SubtableData = {};
    for (const line of lines) (subtables[line.subtableCode] ??= []).push(line.data);
    const runtime = buildRuntimeContext(
      { id: auth.currentUser.id, name: auth.currentUser.name },
      row.ownerOrgId,
    );
    const prepared: PreparedWrite = {
      data: { ...row.data, ...cleaned },
      subtables,
    };
    await this.validatePrepared(auth, object, schema, prepared, recordId, runtime);
    for (const field of requiredFields) {
      const value = prepared.data[field];
      if (
        value === undefined ||
        value === null ||
        value === '' ||
        (Array.isArray(value) && value.length === 0)
      ) {
        throw new AppException(
          ERROR_CODES.META_VALIDATION_FAILED,
          `办理节点必填字段 ${field} 未填写`,
          400,
          {
            field,
          },
        );
      }
    }

    const [updated] = await tx
      .update(records)
      .set({
        data: prepared.data,
        version: row.version + 1,
        updatedBy: auth.currentUser.id,
        updatedAt: new Date(),
      })
      .where(and(eq(records.tenantId, auth.tenant.id), eq(records.id, recordId)))
      .returning();
    if (!updated) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '办理字段写入失败', 500);
    }
    await this.repository.insertHistory(tx, {
      tenantId: auth.tenant.id,
      recordId,
      actorId: auth.currentUser.id,
      action: 'flow_patch',
      diffJson: diffObjects(row.data, prepared.data),
    });
    await appendDomainEvent(tx, {
      tenantId: auth.tenant.id,
      eventType: 'record.updated',
      aggregateType: 'record',
      aggregateId: recordId,
      payload: { objectCode, recordId, source: 'flow_handle', version: updated.version },
    });
    return { version: updated.version, data: prepared.data };
  }

  private async hasFlowTaskAccess(auth: AuthContext, recordId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: flowTasks.id })
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, auth.tenant.id),
          eq(flowTasks.recordId, recordId),
          eq(flowTasks.assigneeId, auth.currentUser.id),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  private async prepareWrite(
    auth: AuthContext,
    schema: FormSchema,
    input: RecordCreateInput,
    fieldAccess: FieldAccessMap,
    runtime: ReturnType<typeof buildRuntimeContext>,
  ): Promise<PreparedWrite> {
    const data = this.prepareMainData(schema, input.data ?? {}, fieldAccess, runtime, true);
    const subtables = await this.prepareSubtables(schema, input.subtables ?? {}, fieldAccess, data);
    await this.resolveLookups(auth, schema, data);
    return { data, subtables };
  }

  private async prepareUpdate(
    auth: AuthContext,
    schema: FormSchema,
    input: RecordUpdateInput,
    fieldAccess: FieldAccessMap,
    runtime: ReturnType<typeof buildRuntimeContext>,
    existingData: Record<string, unknown>,
    existingSubtables: SubtableData,
  ): Promise<PreparedWrite> {
    const patch = this.prepareMainData(schema, input.data ?? {}, fieldAccess, runtime, false);
    const data = { ...existingData, ...patch };
    const subtables = { ...existingSubtables };
    if (input.subtables) {
      const next = await this.prepareSubtables(schema, input.subtables, fieldAccess, data);
      Object.assign(subtables, next);
    }
    await this.resolveLookups(auth, schema, data);
    return { data, subtables };
  }

  private prepareMainData(
    schema: FormSchema,
    raw: Record<string, unknown>,
    fieldAccess: FieldAccessMap,
    runtime: ReturnType<typeof buildRuntimeContext>,
    applyDefaults: boolean,
  ): FormData {
    const unknown = stripUnknownFields(schema, raw);
    for (const field of schema.fields) {
      if (field.type === 'formula' || field.type === 'rollup' || field.type === 'lookup') {
        delete unknown[field.code];
      }
    }
    this.assertHiddenSchemaFields(schema, unknown);
    this.iam.assertFieldsWritable(unknown, fieldAccess);
    return applyDefaults ? applyFieldDefaults(schema, unknown, runtime) : unknown;
  }

  private prepareImportData(
    schema: FormSchema,
    raw: Record<string, unknown>,
    fieldAccess: FieldAccessMap,
    runtime: ReturnType<typeof buildRuntimeContext>,
  ): FormData {
    const data: Record<string, unknown> = {};
    for (const field of schema.fields) {
      if (field.type === 'formula' || field.type === 'rollup' || field.type === 'lookup') {
        continue;
      }
      const cell = raw[field.code];
      const value = sanitizeImportCell(field, cell);
      if (value !== undefined) data[field.code] = value;
    }
    this.assertHiddenSchemaFields(schema, data);
    this.iam.assertFieldsWritable(data, fieldAccess);
    return applyFieldDefaults(schema, data, runtime);
  }

  private assertHiddenSchemaFields(schema: FormSchema, data: FormData): void {
    const hidden = new Set(
      schema.fields
        .filter(
          (field) =>
            field.hidden === true ||
            (field as FieldDefinition & { status?: string }).status === 'hidden',
        )
        .map((field) => field.code),
    );
    const attempted = Object.keys(data).filter((field) => hidden.has(field));
    if (attempted.length > 0) {
      throw new AppException(ERROR_CODES.IAM_FIELD_READONLY, '提交字段包含已隐藏字段', 403, {
        fields: attempted,
      });
    }
  }

  private async prepareSubtables(
    schema: FormSchema,
    raw: Record<string, Array<Record<string, unknown>>>,
    fieldAccess: FieldAccessMap,
    mainData: FormData,
  ): Promise<SubtableData> {
    const definitions = new Map(
      (schema.subtables ?? []).map((subtable) => [subtable.code, subtable]),
    );
    const output: SubtableData = {};
    for (const [subtableCode, rows] of Object.entries(raw)) {
      const definition = definitions.get(subtableCode);
      if (!definition) {
        throw new AppException(
          ERROR_CODES.META_VALIDATION_FAILED,
          `未知子表：${subtableCode}`,
          400,
        );
      }
      const allowed = new Set((definition.fields as FieldDefinition[]).map((field) => field.code));
      const normalized = rows.map((row) => {
        const next = Object.fromEntries(Object.entries(row).filter(([key]) => allowed.has(key)));
        for (const field of definition.fields as FieldDefinition[]) {
          if (field.type === 'formula' || field.type === 'lookup') delete next[field.code];
          const status = (field as FieldDefinition & { status?: string }).status;
          if ((field.hidden === true || status === 'hidden') && field.code in next) {
            throw new AppException(
              ERROR_CODES.IAM_FIELD_READONLY,
              `子表 ${subtableCode} 字段 ${field.code} 已隐藏`,
              403,
            );
          }
        }
        this.iam.assertFieldsWritable(next, fieldAccess);
        return next;
      });
      const withFormulas = computeSubtableFormulas(
        definition.fields as FieldDefinition[],
        normalized,
        mainData,
        { ...output, [subtableCode]: normalized },
      );
      output[subtableCode] = withFormulas;
    }
    return output;
  }

  private async resolveLookups(
    auth: AuthContext,
    schema: FormSchema,
    data: FormData,
  ): Promise<void> {
    const lookupFields = schema.fields.filter((field) => field.type === 'lookup');
    if (lookupFields.length === 0) return;
    const relationFields = new Map(schema.fields.map((field) => [field.code, field]));
    for (const lookup of lookupFields) {
      const relationField = String(lookup.config?.relationField ?? '');
      const targetField = String(lookup.config?.targetField ?? '');
      const relation = relationFields.get(relationField);
      if (!relation || relation.type !== 'relation' || !targetField) continue;
      const targetObject = String(relation.config?.targetObject ?? '');
      if (!targetObject) continue;
      if (!hasPermission(auth.currentUser, `obj:${targetObject}:read`)) {
        throw new AppException(ERROR_CODES.IAM_FORBIDDEN, `无权读取关联对象 ${targetObject}`, 403);
      }
      const relationValue = data[relationField];
      const ids = (Array.isArray(relationValue) ? relationValue : [relationValue]).filter(
        (value): value is string => typeof value === 'string' && this.isUuid(value),
      );
      if (ids.length === 0) {
        data[lookup.code] = relation.config?.multiple === true ? [] : null;
        continue;
      }
      const plan = await this.iam.getDataScopePlan(
        auth.tenant.id,
        auth.currentUser.id,
        targetObject,
      );
      const rows = await this.db
        .select({ id: records.id, data: records.data })
        .from(records)
        .where(
          and(
            eq(records.tenantId, auth.tenant.id),
            eq(records.objectCode, targetObject),
            isNull(records.deletedAt),
            inArray(records.id, ids),
            plan.condition,
          ),
        );
      const values = new Map(rows.map((row) => [row.id, row.data[targetField]]));
      if (Array.isArray(relationValue)) {
        data[lookup.code] = ids.map((id) => values.get(id) ?? null);
      } else {
        data[lookup.code] = values.get(ids[0] ?? '') ?? null;
      }
    }
  }

  private async validatePrepared(
    auth: AuthContext,
    object: ObjectRow,
    schema: FormSchema,
    prepared: PreparedWrite,
    excludeId: string | undefined,
    runtime: ReturnType<typeof buildRuntimeContext>,
  ): Promise<void> {
    const result = validateForm(
      schema,
      prepared.data,
      prepared.subtables,
      this.formContext(runtime),
    );
    if (!result.valid) {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '记录字段校验失败', 400, {
        errors: result.errors,
      });
    }
    prepared.data = result.data;
    prepared.subtables = result.subtables;
    await this.assertUnique(auth.tenant.id, object.code, schema, prepared.data, excludeId);
  }

  private async assertUnique(
    tenantId: string,
    objectCode: string,
    schema: FormSchema,
    data: FormData,
    excludeId?: string,
  ): Promise<void> {
    const conflict = await this.findUniqueConflict(tenantId, objectCode, schema, data, excludeId);
    if (conflict) {
      throw new AppException(ERROR_CODES.META_UNIQUE_CONFLICT, `字段 ${conflict} 的值已存在`, 409, {
        field: conflict,
      });
    }
  }

  private async findUniqueConflict(
    tenantId: string,
    objectCode: string,
    schema: FormSchema,
    data: FormData,
    excludeId?: string,
  ): Promise<string | null> {
    for (const field of schema.fields) {
      if (!field.unique) continue;
      const value = data[field.code];
      if (value === null || value === undefined || value === '') continue;
      if (Array.isArray(value) || typeof value === 'object') continue;
      const exists = await this.repository.uniqueValueExists(
        tenantId,
        objectCode,
        field.code,
        value,
        excludeId,
      );
      if (exists) return field.code;
    }
    return null;
  }

  private async nextSequence(
    tx: TenantTx,
    auth: AuthContext,
    objectCode: string,
    schema: FormSchema,
    now: Date,
  ): Promise<number> {
    if (!schema.serialRule) return 0;
    const bucket = bucketKeyFor(schema.serialRule, now);
    return this.repository.nextSerial(tx, auth.tenant.id, objectCode, bucket);
  }

  private resolveOwnerOrg(
    data: FormData,
    schema: FormSchema,
    access: Awaited<ReturnType<IamService['getDataScopePlan']>>['access'],
  ): string | null {
    const orgField = schema.fields.find((field) => field.type === 'org');
    if (orgField) {
      const value = data[orgField.code];
      if (typeof value === 'string' && this.isUuid(value)) return value;
      if (Array.isArray(value) && typeof value[0] === 'string' && this.isUuid(value[0])) {
        return value[0];
      }
    }
    return (
      access.employments.find((employment) => employment.isPrimary)?.orgUnitId ??
      access.employments[0]?.orgUnitId ??
      null
    );
  }

  private async describeRecord(
    auth: AuthContext,
    schema: FormSchema,
    row: RecordRow,
    fieldAccess: FieldAccessMap,
  ): Promise<RecordView> {
    const fields = filterSchemaFields(schema, fieldAccess);
    const lines = await this.loadSubtableData(auth, row.id);
    const sanitizedSubtables: Record<string, Array<Record<string, unknown>>> = {};
    for (const subtable of schema.subtables ?? []) {
      const subtableFields = (subtable.fields as FieldDefinition[]).filter(
        (field) =>
          !field.hidden && (field as FieldDefinition & { status?: string }).status !== 'hidden',
      );
      sanitizedSubtables[subtable.code] = (lines[subtable.code] ?? []).map((line) =>
        stripDataByFieldAccess(line, subtableFields, fieldAccess),
      );
    }
    const actions = await this.availableActions(auth, schema, row);
    return {
      id: row.id,
      objectCode: row.objectCode,
      serialNo: row.serialNo,
      title: row.title,
      data: stripDataByFieldAccess(row.data, fields, fieldAccess),
      status: row.status,
      flowStatus: row.flowStatus,
      ownerUserId: row.ownerUserId,
      ownerOrgId: row.ownerOrgId,
      schemaVersion: row.schemaVersion,
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      subtables: sanitizedSubtables,
      actions,
      flowSummary: await this.flowSummary(row),
    };
  }

  private async availableActions(
    auth: AuthContext,
    schema: FormSchema,
    row: RecordRow,
  ): Promise<Array<{ code: string; label: string; to: string }>> {
    if (!schema.stateMachine) return [];
    const access = await this.iamAccess(auth);
    const result: Array<{ code: string; label: string; to: string }> = [];
    for (const transition of schema.stateMachine.transitions) {
      if (!transition.from.includes(row.status)) continue;
      if (
        !auth.currentUser.isConfigAdmin &&
        transition.allowedRoles &&
        transition.allowedRoles.length > 0 &&
        !transition.allowedRoles.some((role) => access.roleCodes.includes(role))
      ) {
        continue;
      }
      if (transition.when) {
        try {
          const matched = evaluateCondition(transition.when, row.data, {
            currentUser: { id: auth.currentUser.id, name: auth.currentUser.name },
            currentOrg: row.ownerOrgId ? { id: row.ownerOrgId } : undefined,
            today: new Date().toISOString().slice(0, 10),
            now: new Date().toISOString(),
          });
          if (!matched) continue;
        } catch {
          continue;
        }
      }
      result.push({ code: transition.code, label: transition.label, to: transition.to });
    }
    return result;
  }

  private async flowSummary(row: RecordRow): Promise<Record<string, unknown> | null> {
    if (!row.flowInstanceId) return null;
    const rows = await this.db
      .select({
        id: flowInstances.id,
        flowCode: flowInstances.flowCode,
        status: flowInstances.status,
        currentNodeIds: flowInstances.currentNodeIds,
        startedAt: flowInstances.startedAt,
        endedAt: flowInstances.endedAt,
      })
      .from(flowInstances)
      .where(
        and(eq(flowInstances.tenantId, row.tenantId), eq(flowInstances.id, row.flowInstanceId)),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  private async loadSubtableData(auth: AuthContext, recordId: string): Promise<SubtableData> {
    const lines = await this.repository.listLines(auth.tenant.id, recordId);
    const output: SubtableData = {};
    for (const line of lines) {
      (output[line.subtableCode] ??= []).push(line.data);
    }
    return output;
  }

  private async runQuery(
    auth: AuthContext,
    object: ObjectRow,
    input: RecordQueryInput | RecordExportInput,
    context: FilterContext,
    _fields: FieldDefinition[],
    pagination: { page: number; pageSize: number; hardLimit?: number },
  ): Promise<{ rows: RecordRow[]; total: number }> {
    const conditions: SQL[] = [
      eq(records.tenantId, auth.tenant.id),
      eq(records.objectCode, object.code),
      isNull(records.deletedAt),
    ];
    let filters: SQL[] = [];
    let sorts = input.sorts;
    let keyword = input.q;
    if (input.viewCode) {
      const view = await this.metaRepository.findView(auth.tenant.id, object.code, input.viewCode);
      if (!view || (!view.isPublic && view.ownerUserId !== auth.currentUser.id)) {
        throw new AppException(ERROR_CODES.NOT_FOUND, '视图不存在', 404);
      }
      const config = view.configJson as Record<string, unknown>;
      if (config.filterAst !== undefined) {
        filters.push(compileRecordFilter(config.filterAst, context));
      }
      if (!sorts && Array.isArray(config.sorts)) {
        sorts = config.sorts as Array<{ field: string; direction: 'asc' | 'desc' }>;
      }
      if (!keyword && typeof config.q === 'string' && config.q.trim()) {
        keyword = config.q.trim();
      }
    }
    if (input.filterAst !== undefined) {
      filters.push(compileRecordFilter(input.filterAst, context));
    }
    if (filters.length > 0) conditions.push(and(...filters) as SQL);
    if (keyword) {
      const pattern = `%${keyword.replace(/[%_]/g, '\\$&')}%`;
      conditions.push(
        sql`(${records.title} ILIKE ${pattern} OR ${records.serialNo} ILIKE ${pattern})`,
      );
    }
    const plan = await this.iam.getDataScopePlan(auth.tenant.id, auth.currentUser.id, object.code);
    conditions.push(plan.condition);

    const where = and(...conditions);
    const totalRows = await this.db.select({ value: count() }).from(records).where(where);
    const effectiveSorts =
      sorts && sorts.length > 0 ? sorts : [{ field: 'created_at', direction: 'desc' as const }];
    const order = compileRecordSort(effectiveSorts, context);

    const pageSize = pagination.hardLimit ?? pagination.pageSize;
    const rows = await this.db
      .select()
      .from(records)
      .where(where)
      .orderBy(...order, desc(records.createdAt))
      .limit(pageSize)
      .offset((pagination.page - 1) * pageSize);

    return {
      rows,
      total: Number(totalRows[0]?.value ?? 0),
    };
  }

  private toListView(row: RecordRow, fields: FieldDefinition[], fieldAccess: FieldAccessMap) {
    return {
      id: row.id,
      objectCode: row.objectCode,
      serialNo: row.serialNo,
      title: row.title,
      data: stripDataByFieldAccess(
        (row.data ?? {}) as Record<string, unknown>,
        fields,
        fieldAccess,
      ),
      status: row.status,
      flowStatus: row.flowStatus,
      ownerUserId: row.ownerUserId,
      ownerOrgId: row.ownerOrgId,
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private exportCell(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (Array.isArray(value)) return value.map((item) => this.exportCell(item)).join('、');
    if (typeof value === 'object') {
      const object = value as Record<string, unknown>;
      return String(object.name ?? object.label ?? JSON.stringify(object));
    }
    return String(value);
  }

  private parseImportRows(
    contentBase64: string,
    schema: FormSchema,
  ): Array<Record<string, unknown>> {
    let workbook: XLSX.WorkBook;
    try {
      const buffer = Buffer.from(contentBase64, 'base64');
      if (buffer.length === 0) throw new Error('空文件');
      workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    } catch {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        '无法解析 Excel 文件，请使用对象导入模板',
        400,
      );
    }
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, 'Excel 文件没有工作表', 400);
    }
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, 'Excel 工作表为空', 400);
    }
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
    });
    const header = (matrix[0] ?? []).map((cell) => String(cell).trim());
    if (header.length === 0) {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, 'Excel 缺少表头', 400);
    }
    const fieldByHeader = new Map<string, string>();
    for (const field of schema.fields) {
      fieldByHeader.set(field.code, field.code);
      fieldByHeader.set(field.name, field.code);
    }
    const mapped = matrix
      .slice(1)
      .filter((row) => row.some((cell) => String(cell).trim() !== ''))
      .map((row) => {
        const data: Record<string, unknown> = {};
        for (const [index, cell] of row.entries()) {
          const fieldCode = fieldByHeader.get(header[index] ?? '');
          if (fieldCode) data[fieldCode] = cell;
        }
        return data;
      });
    if (mapped.length === 0) {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, 'Excel 没有数据行', 400);
    }
    return mapped;
  }

  private sanitizeHistoryDiff(
    diff: Record<string, unknown>,
    fieldAccess: FieldAccessMap,
  ): Record<string, unknown> {
    const output: Record<string, unknown> = {};
    for (const key of ['before', 'after'] as const) {
      const value = diff[key];
      if (!value || typeof value !== 'object') {
        output[key] = value;
        continue;
      }
      output[key] = sanitizeRecordData(value as Record<string, unknown>, fieldAccess);
        continue;
    }
    for (const [key, value] of Object.entries(diff)) {
      if (key !== 'before' && key !== 'after') output[key] = value;
    }
    return output;
  }

  private filterContext(
    schema: FormSchema,
    tenantId: string,
    fields: FieldDefinition[] = schema.fields,
  ): FilterContext {
    return {
      fields: new Map(fields.map((field) => [field.code, field])),
      alias: 'records',
      tenantId,
    };
  }

  private formContext(runtime: ReturnType<typeof buildRuntimeContext>) {
    return {
      currentUser: runtime.currentUser,
      currentOrg: runtime.currentOrg ?? undefined,
      today: runtime.today,
      now: runtime.now,
      variables: {
        currentUser: runtime.currentUser,
        currentOrg: runtime.currentOrg ?? null,
      },
    };
  }

  private async getFieldAccess(auth: AuthContext, objectCode: string): Promise<FieldAccessMap> {
    return this.iam.getFieldAccessMap(auth.tenant.id, auth.currentUser.id, objectCode);
  }

  private async loadObject(
    auth: AuthContext,
    code: string,
    allowArchived = false,
  ): Promise<LoadedObject> {
    const object = await this.metaRepository.findObject(auth.tenant.id, code);
    if (!object) throw new AppException(ERROR_CODES.META_OBJECT_NOT_FOUND, '业务对象不存在', 404);
    if (!allowArchived && object.status !== 'active') {
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '业务对象已归档，禁止写入', 409);
    }
    const parsed = formSchemaSchema.safeParse(object.schemaJson);
    if (!parsed.success) {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        '业务对象模式配置不合法，请联系配置管理员',
        500,
        parsed.error.issues,
      );
    }
    return { object, schema: parsed.data };
  }

  private async loadRecordWithScope(
    auth: AuthContext,
    objectCode: string,
    id: string,
  ): Promise<RecordRow> {
    const plan = await this.iam.getDataScopePlan(auth.tenant.id, auth.currentUser.id, objectCode);
    const rows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.objectCode, objectCode),
          eq(records.id, id),
          isNull(records.deletedAt),
          plan.condition,
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '记录不存在或无权访问', 404);
    return row;
  }

  private assertPermission(auth: AuthContext, object: ObjectRow, action: string): void {
    assertPermission(auth.currentUser, `obj:${object.code}:${action}`);
  }

  private async iamAccess(auth: AuthContext) {
    const plan = await this.iam.getDataScopePlan(auth.tenant.id, auth.currentUser.id, '*');
    return plan.access;
  }

  private async primaryOrgId(auth: AuthContext): Promise<string | null> {
    const access = await this.iamAccess(auth);
    return (
      access.employments.find((employment) => employment.isPrimary)?.orgUnitId ??
      access.employments[0]?.orgUnitId ??
      null
    );
  }

  private async recordAudit(
    auth: AuthContext,
    objectCode: string,
    recordId: string,
    action: string,
    detail: Record<string, unknown>,
  ) {
    const apiKeyId =
      auth.session.clientType === 'api' && auth.session.id.startsWith('api-key:')
        ? auth.session.id.slice('api-key:'.length)
        : undefined;
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action,
      targetType: 'record',
      targetId: recordId,
      detail: { objectCode, ...(apiKeyId ? { apiKeyId } : {}), ...detail },
      result: 'ok',
      ip: auth.session.ip,
    });
  }

  private isUuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  }
}
