import { randomUUID } from 'node:crypto';
import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import {
  flowDefinitionSchema,
  simulateFlow,
  type FlowDefinition,
  type FlowNode,
  type FlowSettings,
} from '@atlas/flow-core';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import {
  getTenantContext,
  withTenantTransaction,
  type TenantTx,
} from '../../common/db/tenant-context';
import { appendDomainEvent } from '../../common/events/domain-event-bus';
import { flowDefs, flowInstances, flowLogs, flowTasks } from '../../common/db/schema/flow';
import { objectDefs } from '../../common/db/schema/meta';
import { users } from '../../common/db/schema/auth';
import type { AuthContext } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { IamService } from '../iam/iam.service';
import { RecordService } from '../record/record.service';
import { FlowAssigneeService } from './flow.assignee';
import {
  asFlowDefinition,
  findNode,
  readRuntimeState,
  selectBranch,
  uniqueUserIds,
  type FlowRuntimeState,
} from './flow.domain';
import { FlowRepository } from './flow.repository';
import type {
  FlowAddSignInput,
  FlowApproveInput,
  FlowBatchApproveInput,
  FlowDelegationInput,
  FlowRejectInput,
  FlowSimulateInput,
  FlowStartInput,
  FlowTaskQueryInput,
  FlowTransferInput,
} from './flow.schemas';

type InstanceRow = typeof flowInstances.$inferSelect;
type DefinitionRow = typeof flowDefs.$inferSelect;

interface LoadedDefinition {
  row: DefinitionRow;
  definition: FlowDefinition;
  settings: FlowSettings;
}

interface AdvanceOptions {
  definition: FlowDefinition;
  state: FlowRuntimeState;
  recordData: Record<string, unknown>;
  starterChoices?: Record<string, string[]>;
}

const MAX_ADVANCE_STEPS = 500;
const URGE_INTERVAL_MS = 30 * 60 * 1000;

@Injectable()
export class FlowService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(FlowRepository) private readonly repository: FlowRepository,
    @Inject(FlowAssigneeService) private readonly assignee: FlowAssigneeService,
    @Inject(IamService) private readonly iam: IamService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(forwardRef(() => RecordService)) private readonly record: RecordService,
  ) {}

  async listDefinitions(auth: AuthContext, includeArchived: boolean) {
    const rows = await this.repository.listDefinitions(
      auth.tenant.id,
      auth.currentUser.isConfigAdmin && includeArchived,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        objectCode: row.objectCode,
        version: row.version,
        status: row.status,
        createdAt: row.createdAt,
      })),
    };
  }

  async getDefinition(auth: AuthContext, code: string, version?: number) {
    const row = await this.repository.findDefinition(auth.tenant.id, code, version);
    if (!row || (row.status !== 'published' && !auth.currentUser.isConfigAdmin)) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '流程定义不存在', 404);
    }
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      objectCode: row.objectCode,
      version: row.version,
      status: row.status,
      definition: row.definitionJson,
      createdAt: row.createdAt,
    };
  }

  async start(auth: AuthContext, input: FlowStartInput) {
    const record = await this.repository.findRecord(auth.tenant.id, input.recordId);
    if (!record) throw new AppException(ERROR_CODES.NOT_FOUND, '记录不存在', 404);
    const instance = await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      (tx) =>
        this.startForRecordInTx(tx, auth, {
          ...input,
          objectCode: record.objectCode,
        }),
      this.db,
    );
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'flow.instance.start',
      targetType: 'flow_instance',
      targetId: instance.id,
      detail: { flowCode: instance.flowCode, recordId: instance.recordId },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.getInstance(auth, instance.id);
  }

  async startForRecordInTx(
    tx: TenantTx,
    auth: AuthContext,
    input: {
      flowCode: string;
      recordId: string;
      objectCode: string;
      starterChoices?: Record<string, string[]>;
    },
  ): Promise<InstanceRow> {
    const record = await this.repository.lockRecord(tx, auth.tenant.id, input.recordId);
    if (!record || record.objectCode !== input.objectCode) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '记录不存在', 404);
    }
    const loaded = await this.loadDefinition(auth.tenant.id, input.flowCode);
    if (loaded.row.objectCode !== input.objectCode) {
      throw new AppException(
        ERROR_CODES.CFG_VALIDATION_FAILED,
        '流程绑定对象与记录对象不一致',
        400,
      );
    }
    if (record.flowInstanceId) {
      const existing = await this.repository.lockInstance(
        tx,
        auth.tenant.id,
        record.flowInstanceId,
      );
      if (existing?.status === 'running') {
        throw new AppException(ERROR_CODES.CONFLICT, '该记录已有进行中的审批流程', 409, {
          instanceId: existing.id,
        });
      }
    }
    await this.assertStartAllowed(auth, loaded, input.objectCode);

    const now = new Date();
    const instanceId = randomUUID();
    const startedOrgId =
      (
        await this.iam.getDataScopePlan(auth.tenant.id, auth.currentUser.id, input.objectCode)
      ).access.employments.find((employment) => employment.isPrimary)?.orgUnitId ?? null;
    const [inserted] = await tx
      .insert(flowInstances)
      .values({
        id: instanceId,
        tenantId: auth.tenant.id,
        flowCode: loaded.row.code,
        flowVersion: loaded.row.version,
        recordId: input.recordId,
        objectCode: input.objectCode,
        status: 'running',
        currentNodeIds: [],
        branchState: {},
        startedBy: auth.currentUser.id,
        startedOrgId,
        startedAt: now,
      })
      .returning();
    if (!inserted) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '流程实例创建失败', 500);
    }
    const instance = inserted;

    await this.repository.updateRecordFlow(tx, auth.tenant.id, input.recordId, {
      flowStatus: 'running',
      flowInstanceId: instanceId,
    });
    await this.log(tx, instanceId, null, null, auth.currentUser.id, 'started', null, {
      flowCode: loaded.row.code,
      flowVersion: loaded.row.version,
      recordId: input.recordId,
    });
    await appendDomainEvent(tx, {
      tenantId: auth.tenant.id,
      eventType: 'flow.started',
      aggregateType: 'flow_instance',
      aggregateId: instanceId,
      payload: {
        flowCode: loaded.row.code,
        flowVersion: loaded.row.version,
        recordId: input.recordId,
        objectCode: input.objectCode,
        starterId: auth.currentUser.id,
      },
    });

    const state = readRuntimeState({});
    await this.advance(
      tx,
      auth,
      instance,
      loaded,
      {
        definition: loaded.definition,
        state,
        recordData: record.data,
        starterChoices: input.starterChoices,
      },
      loaded.definition.root,
      [],
    );
    const current = await this.repository.lockInstance(tx, auth.tenant.id, instanceId);
    return current ?? instance;
  }

  async simulate(auth: AuthContext, input: FlowSimulateInput) {
    let definition: FlowDefinition;
    let definitionRow: DefinitionRow | null = null;
    if (input.definition) {
      const parsed = flowDefinitionSchema.safeParse(input.definition);
      if (!parsed.success) {
        throw new AppException(ERROR_CODES.CFG_VALIDATION_FAILED, '流程定义结构校验失败', 400, {
          issues: parsed.error.issues,
        });
      }
      definition = parsed.data;
    } else {
      definitionRow = await this.repository.findDefinition(auth.tenant.id, input.flowCode);
      if (!definitionRow) {
        throw new AppException(ERROR_CODES.NOT_FOUND, '流程定义不存在', 404);
      }
      definition = asFlowDefinition(definitionRow.definitionJson);
    }
    const starterId =
      auth.currentUser.isConfigAdmin && input.starterId ? input.starterId : auth.currentUser.id;
    const access = await this.iam.getDataScopePlan(
      auth.tenant.id,
      starterId,
      definitionRow?.objectCode ?? 'flow',
    );
    const starterOrgId =
      access.access.employments.find((employment) => employment.isPrimary)?.orgUnitId ?? null;
    const now = new Date();
    const nodes = this.collectAssigneeNodes(definition.root);
    const resolved = new Map<string, string[]>();
    for (const node of nodes) {
      if (!('assigneeStrategy' in node)) continue;
      const result = await this.assignee.resolveForNode(
        {
          tenantId: auth.tenant.id,
          flowCode: input.flowCode,
          starterId,
          starterOrgId,
          recordData: input.formData,
          starterChoices: {},
          now,
        },
        node,
        node.assigneeStrategy,
      );
      resolved.set(node.id, result.userIds);
    }
    const adminIds = await this.assignee.listConfigAdminIds(auth.tenant.id);
    const result = simulateFlow(definition, {
      starterId,
      formData: input.formData,
      adminUserIds: adminIds,
      resolveAssignees: (_strategy, node) => resolved.get(node.id) ?? [],
    });
    return { ...result, flowCode: input.flowCode };
  }

  async listTasks(auth: AuthContext, query: FlowTaskQueryInput) {
    const result = await this.repository.listTasks(auth.tenant.id, auth.currentUser.id, query);
    if (query.tab !== 'pending' && query.tab !== 'done' && query.tab !== 'cc') return result;
    const items = await this.describeTasks(
      auth,
      (
        result.items as Array<{
          task: typeof flowTasks.$inferSelect;
          instance: InstanceRow;
          recordTitle: string | null;
          recordSerialNo: string | null;
        }>
      ).map((row) => ({
        task: row.task,
        instance: row.instance,
        recordTitle: row.recordTitle,
        recordSerialNo: row.recordSerialNo,
      })),
    );
    return { ...result, items, page: query.page, pageSize: query.pageSize };
  }

  async getTask(auth: AuthContext, id: string) {
    const task = await this.repository.findTask(auth.tenant.id, id);
    if (!task) throw new AppException(ERROR_CODES.NOT_FOUND, '任务不存在', 404);
    if (task.assigneeId !== auth.currentUser.id && !auth.currentUser.isConfigAdmin) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权查看该任务', 403);
    }
    const instance = await this.repository.findInstance(auth.tenant.id, task.instanceId);
    if (!instance) throw new AppException(ERROR_CODES.NOT_FOUND, '流程实例不存在', 404);
    const [view] = await this.describeTasks(auth, [
      {
        task,
        instance,
        recordTitle: null,
        recordSerialNo: null,
      },
    ]);
    return view;
  }

  private async describeTasks(
    auth: AuthContext,
    rows: Array<{
      task: typeof flowTasks.$inferSelect;
      instance: InstanceRow;
      recordTitle: string | null;
      recordSerialNo: string | null;
    }>,
  ) {
    if (rows.length === 0) return [];
    const objectCodes = uniqueUserIds(rows.map((row) => row.instance.objectCode));
    const objectRows = await this.db
      .select()
      .from(objectDefs)
      .where(and(eq(objectDefs.tenantId, auth.tenant.id), inArray(objectDefs.code, objectCodes)));
    const objectMap = new Map(objectRows.map((row) => [row.code, row]));
    const userIds = uniqueUserIds([
      ...rows.map((row) => row.task.assigneeId),
      ...rows.map((row) => row.instance.startedBy),
    ]);
    const userRows = await this.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.tenantId, auth.tenant.id), inArray(users.id, userIds)));
    const userMap = new Map(userRows.map((row) => [row.id, row.name]));
    return Promise.all(
      rows.map(async (row) => {
        const record = await this.record.getDetail(
          auth,
          row.instance.objectCode,
          row.instance.recordId,
        );
        const object = objectMap.get(row.instance.objectCode);
        const schema = (object?.schemaJson ?? {}) as {
          fields?: Array<{ code: string; name?: string }>;
        };
        const labels = new Map(
          (schema.fields ?? []).map((field) => [field.code, field.name ?? field.code]),
        );
        const fields = Object.entries(record.data)
          .filter(([, value]) => value !== null && value !== undefined && value !== '')
          .slice(0, 12)
          .map(([code, value]) => ({
            label: labels.get(code) ?? code,
            value: Array.isArray(value) ? value.join('、') : String(value),
          }));
        const definitionRow = await this.repository.findDefinition(
          auth.tenant.id,
          row.instance.flowCode,
          row.instance.flowVersion,
        );
        const node = definitionRow
          ? findNode(asFlowDefinition(definitionRow.definitionJson).root, row.task.nodeId)
          : null;
        const requiredFields =
          node && 'requiredFields' in node
            ? (node.requiredFields ?? []).map((code) => ({
                code,
                label: labels.get(code) ?? code,
              }))
            : [];
        const instanceTasks = await this.repository.listInstanceTasks(
          auth.tenant.id,
          row.instance.id,
        );
        const timeline = instanceTasks.map((item) => ({
          id: item.id,
          title: item.nodeName,
          operator: userMap.get(item.assigneeId) ?? '系统',
          at: (item.doneAt ?? item.createdAt).toISOString(),
          state:
            item.id === row.task.id && item.status === 'pending'
              ? ('current' as const)
              : item.status === 'pending'
                ? ('waiting' as const)
                : ('done' as const),
        }));
        return {
          id: row.task.id,
          code: row.recordSerialNo ?? row.instance.flowCode,
          title: row.recordTitle ?? record.title ?? row.instance.flowCode,
          objectCode: row.instance.objectCode,
          applicantName: userMap.get(row.instance.startedBy) ?? '发起人',
          orgUnitName: object?.name ?? row.instance.objectCode,
          status:
            row.task.status === 'pending'
              ? ('PENDING' as const)
              : row.task.action === 'reject'
                ? ('REJECTED' as const)
                : ('APPROVED' as const),
          currentNode: row.task.nodeName,
          createdAt: row.task.createdAt.toISOString(),
          urgency: (String(record.data.urgency ?? '') === 'urgent' ? 'urgent' : 'normal') as
            'normal' | 'urgent',
          fields,
          requiredFields,
          timeline,
          amount: typeof record.data.amount === 'number' ? record.data.amount : undefined,
        };
      }),
    );
  }

  async getInstance(auth: AuthContext, id: string) {
    const instance = await this.repository.findInstance(auth.tenant.id, id);
    if (!instance) throw new AppException(ERROR_CODES.NOT_FOUND, '流程实例不存在', 404);
    const participant = await this.db
      .select({ id: flowTasks.id })
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, auth.tenant.id),
          eq(flowTasks.instanceId, id),
          eq(flowTasks.assigneeId, auth.currentUser.id),
        ),
      )
      .limit(1);
    if (
      !auth.currentUser.isConfigAdmin &&
      instance.startedBy !== auth.currentUser.id &&
      participant.length === 0
    ) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权查看该流程实例', 403);
    }
    const [tasks, logs, record] = await Promise.all([
      this.repository.listInstanceTasks(auth.tenant.id, id),
      this.repository.listInstanceLogs(auth.tenant.id, id),
      this.record.getDetail(auth, instance.objectCode, instance.recordId),
    ]);
    return {
      instance,
      tasks,
      logs,
      record,
    };
  }

  async approve(auth: AuthContext, taskId: string, input: FlowApproveInput) {
    let instanceId = '';
    let recordId = '';
    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        const result = await this.approveTaskInTx(tx, auth, taskId, input);
        instanceId = result.instanceId;
        recordId = result.recordId;
      },
      this.db,
    );
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'flow.task.approve',
      targetType: 'flow_task',
      targetId: taskId,
      detail: { instanceId, recordId },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.getInstance(auth, instanceId);
  }

  async reject(auth: AuthContext, taskId: string, input: FlowRejectInput) {
    let instanceId = '';
    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        instanceId = await this.rejectTaskInTx(tx, auth, taskId, input);
      },
      this.db,
    );
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'flow.task.reject',
      targetType: 'flow_task',
      targetId: taskId,
      detail: { instanceId, returnTarget: input.returnTarget },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.getInstance(auth, instanceId);
  }

  async transfer(auth: AuthContext, taskId: string, input: FlowTransferInput) {
    let instanceId = '';
    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        instanceId = await this.transferTaskInTx(tx, auth, taskId, input.toUserId, input.comment);
      },
      this.db,
    );
    return this.getInstance(auth, instanceId);
  }

  async addSign(auth: AuthContext, taskId: string, input: FlowAddSignInput) {
    let instanceId = '';
    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        instanceId = await this.addSignInTx(tx, auth, taskId, input);
      },
      this.db,
    );
    return this.getInstance(auth, instanceId);
  }

  async batchApprove(auth: AuthContext, input: FlowBatchApproveInput) {
    const success: string[] = [];
    const failed: Array<{ taskId: string; code: string; message: string }> = [];
    for (const taskId of [...new Set(input.taskIds)]) {
      try {
        await this.approve(auth, taskId, { comment: input.comment });
        success.push(taskId);
      } catch (error) {
        failed.push({
          taskId,
          code: error instanceof AppException ? error.code : 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message : '批量同意失败',
        });
      }
    }
    return { success, failed };
  }

  async withdraw(auth: AuthContext, instanceId: string) {
    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        const instance = await this.repository.lockInstance(tx, auth.tenant.id, instanceId);
        if (!instance) throw new AppException(ERROR_CODES.NOT_FOUND, '流程实例不存在', 404);
        if (instance.startedBy !== auth.currentUser.id) {
          throw new AppException(ERROR_CODES.FLOW_CANNOT_WITHDRAW, '仅发起人可撤回流程', 403);
        }
        if (instance.status !== 'running') {
          throw new AppException(ERROR_CODES.FLOW_CANNOT_WITHDRAW, '流程已结束，无法撤回', 409);
        }
        const loaded = await this.loadDefinition(
          auth.tenant.id,
          instance.flowCode,
          instance.flowVersion,
        );
        const settings = loaded.settings;
        if (settings.allowWithdraw === false) {
          throw new AppException(ERROR_CODES.FLOW_CANNOT_WITHDRAW, '该流程不允许撤回', 403);
        }
        const rule = settings.withdrawRule ?? 'before_first_approve';
        if (rule === 'before_first_approve') {
          const done = await tx
            .select({ id: flowTasks.id })
            .from(flowTasks)
            .where(
              and(
                eq(flowTasks.tenantId, auth.tenant.id),
                eq(flowTasks.instanceId, instanceId),
                eq(flowTasks.status, 'done'),
                inArray(flowTasks.taskType, ['approve', 'handle']),
              ),
            )
            .limit(1);
          if (done.length > 0) {
            throw new AppException(
              ERROR_CODES.FLOW_CANNOT_WITHDRAW,
              '已有审批人处理，不能撤回',
              409,
            );
          }
        }
        await this.cancelTasks(tx, auth.tenant.id, instanceId);
        await this.repository.updateInstance(tx, auth.tenant.id, instanceId, {
          status: 'cancelled',
          currentNodeIds: [],
          endedAt: new Date(),
        });
        await this.repository.updateRecordFlow(tx, auth.tenant.id, instance.recordId, {
          flowStatus: 'cancelled',
          status: 'draft',
        });
        await this.log(tx, instanceId, null, null, auth.currentUser.id, 'withdrawn', null, {});
        await appendDomainEvent(tx, {
          tenantId: auth.tenant.id,
          eventType: 'flow.cancelled',
          aggregateType: 'flow_instance',
          aggregateId: instanceId,
          payload: {
            flowCode: instance.flowCode,
            recordId: instance.recordId,
            reason: 'withdrawn',
          },
        });
      },
      this.db,
    );
    return this.getInstance(auth, instanceId);
  }

  async urge(auth: AuthContext, instanceId: string) {
    const instance = await this.repository.findInstance(auth.tenant.id, instanceId);
    if (!instance) throw new AppException(ERROR_CODES.NOT_FOUND, '流程实例不存在', 404);
    if (
      !auth.currentUser.isConfigAdmin &&
      instance.startedBy !== auth.currentUser.id &&
      !(await this.repository.hasTaskForRecord(
        auth.tenant.id,
        instance.recordId,
        auth.currentUser.id,
      ))
    ) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权催办该流程', 403);
    }
    if (instance.status !== 'running') {
      throw new AppException(ERROR_CODES.CONFLICT, '流程已结束，无法催办', 409);
    }
    const lastUrge = await this.repository.findLastUrge(auth.tenant.id, instanceId);
    if (lastUrge && Date.now() - lastUrge.getTime() < URGE_INTERVAL_MS) {
      throw new AppException(ERROR_CODES.CONFLICT, '同一流程 30 分钟内仅允许催办一次', 409);
    }
    const pending = await this.db
      .select()
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, auth.tenant.id),
          eq(flowTasks.instanceId, instanceId),
          eq(flowTasks.status, 'pending'),
        ),
      );
    if (pending.length === 0) {
      throw new AppException(ERROR_CODES.CONFLICT, '当前没有待处理任务', 409);
    }
    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      async (tx) => {
        await this.log(tx, instanceId, null, null, auth.currentUser.id, 'urge', null, {
          taskIds: pending.map((task) => task.id),
          assigneeIds: uniqueUserIds(pending.map((task) => task.assigneeId)),
        });
        await appendDomainEvent(tx, {
          tenantId: auth.tenant.id,
          eventType: 'flow.urge',
          aggregateType: 'flow_instance',
          aggregateId: instanceId,
          payload: {
            flowCode: instance.flowCode,
            recordId: instance.recordId,
            taskIds: pending.map((task) => task.id),
            assigneeIds: uniqueUserIds(pending.map((task) => task.assigneeId)),
          },
        });
      },
      this.db,
    );
    return { urged: pending.length, taskIds: pending.map((task) => task.id) };
  }

  async listDelegations(auth: AuthContext, includeDisabled: boolean) {
    return {
      items: await this.repository.listDelegations(
        auth.tenant.id,
        auth.currentUser.id,
        includeDisabled,
      ),
    };
  }

  async createDelegation(auth: AuthContext, input: FlowDelegationInput) {
    if (input.toUserId === auth.currentUser.id) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '不能代理给自己', 400);
    }
    const target = await this.repository.findActiveUsers(auth.tenant.id, [input.toUserId]);
    if (target.length === 0) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '代理人不存在或已停用', 404);
    }
    const row = await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      (tx) =>
        this.repository.createDelegation(tx, {
          id: randomUUID(),
          tenantId: auth.tenant.id,
          fromUserId: auth.currentUser.id,
          toUserId: input.toUserId,
          flowCodes: input.flowCodes,
          startAt: input.startAt,
          endAt: input.endAt,
          enabled: true,
        }),
      this.db,
    );
    return row;
  }

  async deleteDelegation(auth: AuthContext, id: string) {
    const row = await this.repository.findDelegation(auth.tenant.id, id);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '代理配置不存在', 404);
    if (row.fromUserId !== auth.currentUser.id && !auth.currentUser.isConfigAdmin) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权删除他人的代理配置', 403);
    }
    await withTenantTransaction(
      { tenantId: auth.tenant.id, userId: auth.currentUser.id },
      (tx) => this.repository.deleteDelegation(tx, auth.tenant.id, id),
      this.db,
    );
    return { deleted: true };
  }

  async scanTimeouts(auth: AuthContext, limit: number) {
    const due = await this.repository.listDueTasks(auth.tenant.id, new Date(), limit);
    const result = { scanned: due.length, reminded: 0, approved: 0, transferred: 0, failed: 0 };
    for (const item of due) {
      try {
        await withTenantTransaction(
          { tenantId: auth.tenant.id, userId: auth.currentUser.id },
          async (tx) => {
            const task = await this.repository.lockTask(tx, auth.tenant.id, item.id);
            if (!task || task.status !== 'pending' || !task.dueAt) return;
            const instance = await this.repository.lockInstance(
              tx,
              auth.tenant.id,
              task.instanceId,
            );
            if (!instance || instance.status !== 'running') return;
            const loaded = await this.loadDefinition(
              auth.tenant.id,
              instance.flowCode,
              instance.flowVersion,
            );
            const node = findNode(loaded.definition.root, task.nodeId);
            if (!node || !('timeout' in node) || !node.timeout) return;
            const timeout = node.timeout;
            if (timeout.action === 'remind') {
              const now = new Date();
              const repeatHours = timeout.repeatRemindHours;
              if (task.remindedAt && repeatHours) {
                const elapsed = now.getTime() - task.remindedAt.getTime();
                if (elapsed < repeatHours * 3_600_000) return;
              }
              const nextDueAt = repeatHours
                ? new Date(now.getTime() + repeatHours * 3_600_000)
                : null;
              await tx
                .update(flowTasks)
                .set({ remindedAt: now, dueAt: nextDueAt })
                .where(eq(flowTasks.id, task.id));
              await this.log(
                tx,
                task.instanceId,
                task.nodeId,
                task.id,
                null,
                'timeout_remind',
                null,
                {
                  assigneeId: task.assigneeId,
                },
              );
              await appendDomainEvent(tx, {
                tenantId: auth.tenant.id,
                eventType: 'flow.timeout.remind',
                aggregateType: 'flow_task',
                aggregateId: task.id,
                payload: { instanceId: task.instanceId, assigneeId: task.assigneeId },
              });
              result.reminded += 1;
              return;
            }
            if (timeout.action === 'auto_approve') {
              await this.approveTaskInTx(tx, auth, task.id, {}, { asSystem: true });
              result.approved += 1;
              return;
            }
            if (timeout.action === 'transfer' && timeout.transferToUserId) {
              await this.transferTaskInTx(
                tx,
                auth,
                task.id,
                timeout.transferToUserId,
                '超时自动转交',
                true,
              );
              result.transferred += 1;
            }
          },
          this.db,
        );
      } catch {
        result.failed += 1;
      }
    }
    return result;
  }

  private async approveTaskInTx(
    tx: TenantTx,
    auth: AuthContext,
    taskId: string,
    input: FlowApproveInput,
    options: { asSystem?: boolean } = {},
  ): Promise<{ instanceId: string; recordId: string }> {
    const task = await this.repository.lockTask(tx, auth.tenant.id, taskId);
    if (!task) throw new AppException(ERROR_CODES.NOT_FOUND, '审批任务不存在', 404);
    if (!options.asSystem && task.assigneeId !== auth.currentUser.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '只能处理分配给自己的任务', 403);
    }
    if (task.status !== 'pending') {
      throw new AppException(ERROR_CODES.FLOW_TASK_ALREADY_DONE, '任务已处理，请勿重复提交', 409);
    }
    const instance = await this.repository.lockInstance(tx, auth.tenant.id, task.instanceId);
    if (!instance) throw new AppException(ERROR_CODES.NOT_FOUND, '流程实例不存在', 404);
    if (instance.status !== 'running') {
      throw new AppException(ERROR_CODES.FLOW_TASK_ALREADY_DONE, '流程已结束', 409);
    }
    const loaded = await this.loadDefinition(
      auth.tenant.id,
      instance.flowCode,
      instance.flowVersion,
    );
    const node = findNode(loaded.definition.root, task.nodeId);
    if (!node) throw new AppException(ERROR_CODES.INTERNAL_ERROR, '流程节点不存在', 500);
    if (node.type !== 'approve' && node.type !== 'handle') {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '任务节点不是审批或办理节点', 500);
    }
    const state = readRuntimeState(instance.branchState);
    const now = new Date();

    let recordData = (await this.repository.lockRecord(tx, auth.tenant.id, task.recordId))?.data;
    if (!recordData) throw new AppException(ERROR_CODES.NOT_FOUND, '关联记录不存在', 404);

    if (node.type === 'handle') {
      const required = node.requiredFields ?? [];
      const patch = input.formPatch ?? {};
      if (Object.keys(patch).length === 0 && required.length > 0) {
        throw new AppException(
          ERROR_CODES.META_VALIDATION_FAILED,
          '办理节点存在必填字段，请填写后提交',
          400,
          { fields: required },
        );
      }
      if (Object.keys(patch).length > 0) {
        const applied = await this.record.applyFlowPatchInTx(
          tx,
          auth,
          instance.objectCode,
          task.recordId,
          patch,
          required,
        );
        recordData = applied.data;
      }
    } else if (input.formPatch && Object.keys(input.formPatch).length > 0) {
      throw new AppException(ERROR_CODES.IAM_FIELD_READONLY, '审批节点不支持修改表单字段', 403);
    }

    const groupEntry = Object.entries(state.addSigns).find(([, group]) =>
      group.taskIds.includes(task.id),
    );
    if (groupEntry) {
      await tx
        .update(flowTasks)
        .set({
          status: 'done',
          action: 'approve',
          comment: input.comment ?? null,
          doneAt: now,
        })
        .where(eq(flowTasks.id, task.id));
      await this.log(
        tx,
        task.instanceId,
        task.nodeId,
        task.id,
        task.assigneeId,
        'approve',
        input.comment ?? null,
        {
          addSign: true,
        },
      );
      const [groupId, group] = groupEntry;
      group.taskIds = group.taskIds.filter((id) => id !== task.id);
      group.remaining = Math.max(0, group.remaining - 1);
      if (group.remaining > 0) {
        await this.saveState(tx, auth.tenant.id, instance.id, state);
        return { instanceId: instance.id, recordId: task.recordId };
      }
      delete state.addSigns[groupId];
      if (group.mode === 'before') {
        await tx
          .update(flowTasks)
          .set({ status: 'pending', doneAt: null })
          .where(eq(flowTasks.id, group.originalTaskId));
        await this.log(
          tx,
          task.instanceId,
          task.nodeId,
          group.originalTaskId,
          null,
          'add_sign_done',
          null,
          {
            mode: 'before',
          },
        );
        await this.saveState(tx, auth.tenant.id, instance.id, state);
        return { instanceId: instance.id, recordId: task.recordId };
      }
      await this.completeNode(tx, auth, instance, loaded, state, node, recordData, now);
      return { instanceId: instance.id, recordId: task.recordId };
    }

    await tx
      .update(flowTasks)
      .set({
        status: 'done',
        action: 'approve',
        comment: input.comment ?? null,
        doneAt: now,
      })
      .where(eq(flowTasks.id, task.id));
    await this.log(
      tx,
      task.instanceId,
      task.nodeId,
      task.id,
      task.assigneeId,
      'approve',
      input.comment ?? null,
      {
        taskType: task.taskType,
      },
    );

    const mode = (node.type === 'approve' && node.multiMode ? node.multiMode : undefined) ?? 'or';
    const sameNodeTasks = await this.repository.listNodeTasks(
      tx,
      auth.tenant.id,
      instance.id,
      task.nodeId,
    );
    if (mode === 'sequential') {
      const next = sameNodeTasks.find((row) => row.status === 'waiting' && row.seq > task.seq);
      if (next) {
        await tx.update(flowTasks).set({ status: 'pending' }).where(eq(flowTasks.id, next.id));
        await this.log(tx, instance.id, task.nodeId, next.id, null, 'sequential_activate', null, {
          assigneeId: next.assigneeId,
        });
        return { instanceId: instance.id, recordId: task.recordId };
      }
      await this.completeNode(tx, auth, instance, loaded, state, node, recordData, now);
      return { instanceId: instance.id, recordId: task.recordId };
    }
    if (mode === 'or') {
      await tx
        .update(flowTasks)
        .set({ status: 'cancelled', doneAt: now })
        .where(
          and(
            eq(flowTasks.tenantId, auth.tenant.id),
            eq(flowTasks.instanceId, instance.id),
            eq(flowTasks.nodeId, task.nodeId),
            inArray(flowTasks.status, ['pending', 'waiting']),
            sql`${flowTasks.id} <> ${task.id}`,
          ),
        );
      await this.completeNode(tx, auth, instance, loaded, state, node, recordData, now);
      return { instanceId: instance.id, recordId: task.recordId };
    }
    const remaining = sameNodeTasks.filter(
      (row) => row.id !== task.id && (row.status === 'pending' || row.status === 'waiting'),
    );
    if (remaining.length > 0) {
      await this.saveState(tx, auth.tenant.id, instance.id, state);
      return { instanceId: instance.id, recordId: task.recordId };
    }
    await this.completeNode(tx, auth, instance, loaded, state, node, recordData, now);
    return { instanceId: instance.id, recordId: task.recordId };
  }

  private async completeNode(
    tx: TenantTx,
    auth: AuthContext,
    instance: InstanceRow,
    loaded: LoadedDefinition,
    state: FlowRuntimeState,
    node: Extract<FlowNode, { type: 'approve' | 'handle' }>,
    recordData: Record<string, unknown>,
    now: Date,
  ): Promise<void> {
    const tasks = await this.repository.listNodeTasks(tx, auth.tenant.id, instance.id, node.id);
    state.lastApprovedUserIds = uniqueUserIds(
      tasks.filter((task) => task.status === 'done').map((task) => task.assigneeId),
    );
    state.lastApprovalNodeId = node.id;
    await this.log(tx, instance.id, node.id, null, null, 'node_completed', null, {
      approverIds: state.lastApprovedUserIds,
    });
    await this.advance(
      tx,
      auth,
      instance,
      loaded,
      { definition: loaded.definition, state, recordData },
      node.next ?? null,
      [...state.stack],
    );
    if (instance.status === 'running') {
      await appendDomainEvent(tx, {
        tenantId: auth.tenant.id,
        eventType: 'flow.node.completed',
        aggregateType: 'flow_instance',
        aggregateId: instance.id,
        payload: { flowCode: instance.flowCode, nodeId: node.id, recordId: instance.recordId },
      });
    }
    void now;
  }

  private async rejectTaskInTx(
    tx: TenantTx,
    auth: AuthContext,
    taskId: string,
    input: FlowRejectInput,
  ): Promise<string> {
    const task = await this.repository.lockTask(tx, auth.tenant.id, taskId);
    if (!task) throw new AppException(ERROR_CODES.NOT_FOUND, '审批任务不存在', 404);
    if (task.assigneeId !== auth.currentUser.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '只能处理分配给自己的任务', 403);
    }
    if (task.status !== 'pending') {
      throw new AppException(ERROR_CODES.FLOW_TASK_ALREADY_DONE, '任务已处理，请勿重复提交', 409);
    }
    const instance = await this.repository.lockInstance(tx, auth.tenant.id, task.instanceId);
    if (!instance) throw new AppException(ERROR_CODES.NOT_FOUND, '流程实例不存在', 404);
    if (instance.status !== 'running') {
      throw new AppException(ERROR_CODES.FLOW_TASK_ALREADY_DONE, '流程已结束', 409);
    }
    const loaded = await this.loadDefinition(
      auth.tenant.id,
      instance.flowCode,
      instance.flowVersion,
    );
    const current = findNode(loaded.definition.root, task.nodeId);
    if (!current) throw new AppException(ERROR_CODES.INTERNAL_ERROR, '流程节点不存在', 500);
    const state = readRuntimeState(instance.branchState);
    const now = new Date();
    await this.cancelNodeTasks(tx, auth.tenant.id, instance.id, task.nodeId, now, task.id);
    await tx
      .update(flowTasks)
      .set({
        status: 'done',
        action: 'reject',
        comment: input.comment,
        doneAt: now,
      })
      .where(eq(flowTasks.id, task.id));
    await this.log(
      tx,
      instance.id,
      task.nodeId,
      task.id,
      task.assigneeId,
      'reject',
      input.comment,
      {
        returnTarget: input.returnTarget,
        targetNodeId: input.targetNodeId,
      },
    );

    for (const [groupId, group] of Object.entries(state.addSigns)) {
      if (group.originalTaskId === task.id || group.taskIds.includes(task.id)) {
        delete state.addSigns[groupId];
      }
    }

    if (input.returnTarget === 'starter') {
      await this.repository.updateInstance(tx, auth.tenant.id, instance.id, {
        status: 'rejected',
        currentNodeIds: [],
        branchState: state as unknown as Record<string, unknown>,
        endedAt: now,
      });
      await this.repository.updateRecordFlow(tx, auth.tenant.id, instance.recordId, {
        flowStatus: 'rejected',
        status: 'draft',
      });
      await this.log(tx, instance.id, null, null, null, 'rejected', input.comment, {
        returnTarget: 'starter',
      });
      await appendDomainEvent(tx, {
        tenantId: auth.tenant.id,
        eventType: 'flow.rejected',
        aggregateType: 'flow_instance',
        aggregateId: instance.id,
        payload: { flowCode: instance.flowCode, recordId: instance.recordId, nodeId: task.nodeId },
      });
      return instance.id;
    }

    const currentIndex = this.lastEnteredIndex(state, task.nodeId);
    let targetIndex = -1;
    if (input.returnTarget === 'prev') {
      for (let index = currentIndex - 1; index >= 0; index -= 1) {
        const entry = state.entered[index];
        if (!entry) continue;
        if (entry.nodeType === 'approve' || entry.nodeType === 'handle') {
          targetIndex = index;
          break;
        }
      }
    } else {
      if (!input.targetNodeId) {
        throw new AppException(
          ERROR_CODES.VALIDATION_FAILED,
          '退回到指定节点时必须提供 targetNodeId',
          400,
        );
      }
      for (let index = currentIndex - 1; index >= 0; index -= 1) {
        const entry = state.entered[index];
        if (!entry) continue;
        if (
          entry.nodeId === input.targetNodeId &&
          (entry.nodeType === 'approve' || entry.nodeType === 'handle')
        ) {
          targetIndex = index;
          break;
        }
      }
    }
    if (targetIndex < 0) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '退回目标节点不存在或不是历史已通过的审批/办理节点',
        400,
      );
    }
    const target = state.entered[targetIndex];
    if (!target) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '退回目标节点不存在', 400);
    }
    state.stack = [...target.stack];
    state.entered = state.entered.slice(0, targetIndex);
    state.lastApprovedUserIds = [];
    state.lastApprovalNodeId = null;
    await this.repository.updateInstance(tx, auth.tenant.id, instance.id, {
      status: 'running',
      currentNodeIds: [],
      branchState: state as unknown as Record<string, unknown>,
    });
    await this.repository.updateRecordFlow(tx, auth.tenant.id, instance.recordId, {
      flowStatus: 'running',
    });
    const record = await this.repository.lockRecord(tx, auth.tenant.id, instance.recordId);
    const node = findNode(loaded.definition.root, target.nodeId);
    if (!node) throw new AppException(ERROR_CODES.INTERNAL_ERROR, '退回节点定义不存在', 500);
    await this.advance(
      tx,
      auth,
      instance,
      loaded,
      { definition: loaded.definition, state, recordData: record?.data ?? {} },
      node,
      [...state.stack],
    );
    await appendDomainEvent(tx, {
      tenantId: auth.tenant.id,
      eventType: 'flow.task.rejected',
      aggregateType: 'flow_instance',
      aggregateId: instance.id,
      payload: {
        flowCode: instance.flowCode,
        recordId: instance.recordId,
        nodeId: task.nodeId,
        targetNodeId: target.nodeId,
        returnTarget: input.returnTarget,
      },
    });
    return instance.id;
  }

  private async transferTaskInTx(
    tx: TenantTx,
    auth: AuthContext,
    taskId: string,
    toUserId: string,
    comment: string,
    asSystem = false,
  ): Promise<string> {
    const task = await this.repository.lockTask(tx, auth.tenant.id, taskId);
    if (!task) throw new AppException(ERROR_CODES.NOT_FOUND, '审批任务不存在', 404);
    if (!asSystem && task.assigneeId !== auth.currentUser.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '只能转交分配给自己的任务', 403);
    }
    if (task.status !== 'pending') {
      throw new AppException(ERROR_CODES.FLOW_TASK_ALREADY_DONE, '任务已处理，无法转交', 409);
    }
    if (toUserId === task.assigneeId) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '不能转交给自己', 400);
    }
    const active = await this.repository.findActiveUsers(auth.tenant.id, [toUserId]);
    if (active.length === 0) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '目标处理人不存在或已停用', 404);
    }
    const now = new Date();
    await tx
      .update(flowTasks)
      .set({ status: 'transferred', action: 'transfer', comment, doneAt: now })
      .where(eq(flowTasks.id, task.id));
    const [next] = await tx
      .insert(flowTasks)
      .values({
        id: randomUUID(),
        tenantId: auth.tenant.id,
        instanceId: task.instanceId,
        recordId: task.recordId,
        nodeId: task.nodeId,
        nodeName: task.nodeName,
        assigneeId: toUserId,
        taskType: task.taskType,
        seq: task.seq,
        status: 'pending',
        action: null,
        comment: null,
        dueAt: task.dueAt,
      })
      .returning();
    if (!next) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '转交任务创建失败', 500);
    }
    const instance = await this.repository.lockInstance(tx, auth.tenant.id, task.instanceId);
    if (instance) {
      const state = readRuntimeState(instance.branchState);
      for (const group of Object.values(state.addSigns)) {
        group.taskIds = group.taskIds.map((id) => (id === task.id ? next.id : id));
      }
      await this.saveState(tx, auth.tenant.id, instance.id, state);
    }
    await this.log(
      tx,
      task.instanceId,
      task.nodeId,
      task.id,
      asSystem ? null : task.assigneeId,
      'transfer',
      comment,
      {
        toUserId,
        newTaskId: next.id,
      },
    );
    await appendDomainEvent(tx, {
      tenantId: auth.tenant.id,
      eventType: 'flow.task.transferred',
      aggregateType: 'flow_task',
      aggregateId: task.id,
      payload: { instanceId: task.instanceId, fromUserId: task.assigneeId, toUserId },
    });
    return task.instanceId;
  }

  private async addSignInTx(
    tx: TenantTx,
    auth: AuthContext,
    taskId: string,
    input: FlowAddSignInput,
  ): Promise<string> {
    const task = await this.repository.lockTask(tx, auth.tenant.id, taskId);
    if (!task) throw new AppException(ERROR_CODES.NOT_FOUND, '审批任务不存在', 404);
    if (task.assigneeId !== auth.currentUser.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '只能对分配给自己的任务加签', 403);
    }
    if (task.status !== 'pending') {
      throw new AppException(ERROR_CODES.FLOW_TASK_ALREADY_DONE, '任务已处理，无法加签', 409);
    }
    const instance = await this.repository.lockInstance(tx, auth.tenant.id, task.instanceId);
    if (!instance) throw new AppException(ERROR_CODES.NOT_FOUND, '流程实例不存在', 404);
    const userIds = uniqueUserIds(input.userIds);
    const active = await this.repository.findActiveUsers(auth.tenant.id, userIds);
    if (active.length !== userIds.length) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '加签人不存在或已停用', 404);
    }
    const now = new Date();
    const state = readRuntimeState(instance.branchState);
    const groupId = randomUUID();
    const taskIds: string[] = [];
    for (const userId of userIds) {
      const [row] = await tx
        .insert(flowTasks)
        .values({
          id: randomUUID(),
          tenantId: auth.tenant.id,
          instanceId: task.instanceId,
          recordId: task.recordId,
          nodeId: task.nodeId,
          nodeName: task.nodeName,
          assigneeId: userId,
          taskType: 'approve',
          seq: 0,
          status: 'pending',
          action: null,
          comment: null,
          dueAt: task.dueAt,
        })
        .returning();
      if (!row) {
        throw new AppException(ERROR_CODES.INTERNAL_ERROR, '加签任务创建失败', 500);
      }
      taskIds.push(row.id);
    }
    if (input.mode === 'before') {
      await tx.update(flowTasks).set({ status: 'waiting' }).where(eq(flowTasks.id, task.id));
    } else {
      await tx
        .update(flowTasks)
        .set({ status: 'done', action: 'add_sign', comment: input.comment ?? null, doneAt: now })
        .where(eq(flowTasks.id, task.id));
    }
    state.addSigns[groupId] = {
      mode: input.mode,
      originalTaskId: task.id,
      parentTaskId: task.id,
      taskIds,
      remaining: taskIds.length,
    };
    await this.saveState(tx, auth.tenant.id, instance.id, state);
    await this.log(
      tx,
      task.instanceId,
      task.nodeId,
      task.id,
      task.assigneeId,
      'add_sign',
      input.comment ?? null,
      {
        mode: input.mode,
        userIds,
        taskIds,
      },
    );
    return task.instanceId;
  }

  private async advance(
    tx: TenantTx,
    auth: AuthContext,
    instance: InstanceRow,
    loaded: LoadedDefinition,
    options: AdvanceOptions,
    startNode: FlowNode | null,
    initialStack: string[],
  ): Promise<void> {
    const state = options.state;
    const stack = [...initialStack];
    let node = startNode;
    let steps = 0;
    const now = new Date();
    while (steps < MAX_ADVANCE_STEPS) {
      steps += 1;
      if (!node) {
        const nextId = stack.pop();
        if (nextId) {
          node = findNode(loaded.definition.root, nextId);
          continue;
        }
        await this.completeInstance(tx, auth, instance, state, loaded, now);
        return;
      }
      state.stack = [...stack];
      if (node.type === 'start') {
        await this.log(tx, instance.id, node.id, null, instance.startedBy, 'start_node', null, {});
        node = node.next ?? null;
        continue;
      }
      if (node.type === 'condition_gateway') {
        const branch = selectBranch(node, options.recordData, {
          currentUser: { id: instance.startedBy, name: '' },
          currentOrg: instance.startedOrgId ? { id: instance.startedOrgId } : undefined,
          today: now.toISOString().slice(0, 10),
          now: now.toISOString(),
        });
        state.branchChoices[node.id] = branch.id;
        await this.log(tx, instance.id, node.id, null, null, 'branch_selected', null, {
          branchId: branch.id,
          branchName: branch.name,
        });
        if (node.next) stack.push(node.next.id);
        node = branch.next;
        continue;
      }
      if (node.type === 'parallel_gateway') {
        throw new AppException(
          ERROR_CODES.CFG_VALIDATION_FAILED,
          '并行分支为 P1 能力，当前版本请使用条件分支',
          400,
          { nodeId: node.id },
        );
      }
      if (node.type === 'cc') {
        const resolution = await this.resolveNodeAssignees(instance, node, options, now);
        if (resolution.userIds.length === 0) {
          await this.log(tx, instance.id, node.id, null, null, 'cc_skipped', null, {
            reason: 'no_assignee',
          });
        } else {
          for (const userId of resolution.userIds) {
            await tx.insert(flowTasks).values({
              id: randomUUID(),
              tenantId: instance.tenantId,
              instanceId: instance.id,
              recordId: instance.recordId,
              nodeId: node.id,
              nodeName: node.name,
              assigneeId: userId,
              taskType: 'cc',
              seq: 0,
              status: 'done',
              action: 'cc',
              comment: null,
              createdAt: now,
              doneAt: now,
            });
          }
          await this.log(tx, instance.id, node.id, null, null, 'cc_created', null, {
            assigneeIds: resolution.userIds,
          });
        }
        node = node.next ?? null;
        continue;
      }
      if (node.type === 'auto_action') {
        await this.log(tx, instance.id, node.id, null, null, 'auto_action_queued', null, {
          action: node.action,
        });
        await appendDomainEvent(tx, {
          tenantId: instance.tenantId,
          eventType: 'flow.auto_action',
          aggregateType: 'flow_instance',
          aggregateId: instance.id,
          payload: {
            flowCode: instance.flowCode,
            nodeId: node.id,
            action: node.action,
            recordId: instance.recordId,
          },
        });
        node = node.next ?? null;
        continue;
      }
      if (node.type === 'end') {
        await this.completeInstance(tx, auth, instance, state, loaded, now);
        return;
      }

      const resolution = await this.resolveNodeAssignees(instance, node, options, now);
      let resolvedIds = resolution.userIds;
      let skippedReason: string | null = null;
      if (loaded.settings.dedupeConsecutiveApprover && state.lastApprovedUserIds.length > 0) {
        resolvedIds = resolvedIds.filter((userId) => !state.lastApprovedUserIds.includes(userId));
        if (resolution.userIds.length > 0 && resolvedIds.length === 0) {
          skippedReason = 'dedupe_consecutive_approver';
        }
      }
      if (
        loaded.settings.autoApproveIfSameAsStarter &&
        resolvedIds.length === 1 &&
        resolvedIds[0] === instance.startedBy
      ) {
        skippedReason = 'same_as_starter';
        resolvedIds = [];
      }
      if (resolvedIds.length === 0) {
        const fallback = await this.resolveEmptyStrategy(
          instance,
          node,
          resolvedIds,
          skippedReason,
          now,
        );
        if (fallback.skip) {
          await this.insertSkippedTask(tx, instance, node, fallback.reason, now);
          await this.log(tx, instance.id, node.id, null, null, 'node_skipped', null, {
            reason: fallback.reason,
          });
          node = node.next ?? null;
          continue;
        }
        resolvedIds = fallback.userIds;
      }
      const delegated = await this.assignee.applyDelegations(
        instance.tenantId,
        instance.flowCode,
        resolvedIds,
        now,
      );
      const finalIds = delegated.map((item) => item.userId);
      const workNode = node as Extract<FlowNode, { type: 'approve' | 'handle' }>;
      const multiMode = resolution.forcedSequential
        ? 'sequential'
        : workNode.type === 'approve' && workNode.multiMode
          ? workNode.multiMode
          : 'or';
      const timeout = workNode.timeout;
      const dueAt = timeout ? new Date(now.getTime() + timeout.hours * 3600 * 1000) : null;
      const rows: Array<typeof flowTasks.$inferInsert> = finalIds.map((userId, index) => ({
        id: randomUUID(),
        tenantId: instance.tenantId,
        instanceId: instance.id,
        recordId: instance.recordId,
        nodeId: workNode.id,
        nodeName: workNode.name,
        assigneeId: userId,
        taskType: workNode.type,
        seq: index + 1,
        status: multiMode === 'sequential' && index > 0 ? 'waiting' : 'pending',
        action: null,
        comment: null,
        dueAt,
      }));
      await this.repository.insertTasks(tx, rows);
      state.entered.push({
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        stack: [...stack],
        enteredAt: now.toISOString(),
      });
      await this.repository.updateInstance(tx, instance.tenantId, instance.id, {
        currentNodeIds: [node.id],
        branchState: state as unknown as Record<string, unknown>,
      });
      await this.log(tx, instance.id, node.id, null, null, 'node_entered', null, {
        assigneeIds: finalIds,
        originalAssigneeIds: resolution.userIds,
        delegated: delegated.filter((item) => item.delegationId),
        multiMode,
        dueAt: dueAt?.toISOString() ?? null,
      });
      await appendDomainEvent(tx, {
        tenantId: instance.tenantId,
        eventType: 'flow.task.created',
        aggregateType: 'flow_instance',
        aggregateId: instance.id,
        payload: {
          flowCode: instance.flowCode,
          nodeId: node.id,
          assigneeIds: finalIds,
          taskIds: rows.map((row) => row.id),
          recordId: instance.recordId,
        },
      });
      return;
    }
    throw new AppException(ERROR_CODES.INTERNAL_ERROR, '流程推进超过最大步数', 500, {
      instanceId: instance.id,
    });
  }

  private async resolveNodeAssignees(
    instance: InstanceRow,
    node: Extract<FlowNode, { type: 'approve' | 'handle' | 'cc' }>,
    options: AdvanceOptions,
    now: Date,
  ) {
    return this.assignee.resolveForNode(
      {
        tenantId: instance.tenantId,
        flowCode: instance.flowCode,
        starterId: instance.startedBy,
        starterOrgId: instance.startedOrgId,
        recordData: options.recordData,
        starterChoices: options.starterChoices,
        now,
      },
      node,
      node.assigneeStrategy,
    );
  }

  private async resolveEmptyStrategy(
    instance: InstanceRow,
    node: Extract<FlowNode, { type: 'approve' | 'handle' }>,
    resolvedIds: string[],
    skippedReason: string | null,
    now: Date,
  ): Promise<{ skip: true; reason: string } | { skip: false; userIds: string[] }> {
    void resolvedIds;
    void now;
    if (skippedReason) return { skip: true, reason: skippedReason };
    const strategy = node.emptyStrategy ?? 'skip';
    if (strategy === 'skip') return { skip: true, reason: 'empty_approver' };
    if (strategy === 'fallback_user' && node.fallbackUserId) {
      return { skip: false, userIds: [node.fallbackUserId] };
    }
    if (strategy === 'fallback_admin') {
      const admins = await this.assignee.listConfigAdminIds(instance.tenantId);
      if (admins.length > 0) return { skip: false, userIds: admins };
    }
    throw new AppException(
      ERROR_CODES.FLOW_NO_APPROVER,
      `节点「${node.name}」没有可用审批人`,
      400,
      { nodeId: node.id, strategy },
    );
  }

  private async insertSkippedTask(
    tx: TenantTx,
    instance: InstanceRow,
    node: Extract<FlowNode, { type: 'approve' | 'handle' }>,
    reason: string,
    now: Date,
  ): Promise<void> {
    await tx.insert(flowTasks).values({
      id: randomUUID(),
      tenantId: instance.tenantId,
      instanceId: instance.id,
      recordId: instance.recordId,
      nodeId: node.id,
      nodeName: node.name,
      assigneeId: instance.startedBy,
      taskType: node.type,
      seq: 0,
      status: 'skipped',
      action: 'skipped',
      comment: reason,
      doneAt: now,
    });
  }

  private async completeInstance(
    tx: TenantTx,
    auth: AuthContext,
    instance: InstanceRow,
    state: FlowRuntimeState,
    loaded: LoadedDefinition,
    now: Date,
  ): Promise<void> {
    await this.repository.updateInstance(tx, instance.tenantId, instance.id, {
      status: 'approved',
      currentNodeIds: [],
      branchState: state as unknown as Record<string, unknown>,
      endedAt: now,
    });
    await this.repository.updateRecordFlow(tx, instance.tenantId, instance.recordId, {
      flowStatus: 'approved',
    });
    await this.log(tx, instance.id, null, null, null, 'approved', null, {
      flowCode: instance.flowCode,
    });
    await appendDomainEvent(tx, {
      tenantId: instance.tenantId,
      eventType: 'flow.approved',
      aggregateType: 'flow_instance',
      aggregateId: instance.id,
      payload: {
        flowCode: instance.flowCode,
        recordId: instance.recordId,
        objectCode: instance.objectCode,
      },
    });
    if (loaded.settings.notifyStarterOnApprove !== false) {
      await appendDomainEvent(tx, {
        tenantId: instance.tenantId,
        eventType: 'flow.notify',
        aggregateType: 'flow_instance',
        aggregateId: instance.id,
        payload: {
          userIds: [instance.startedBy],
          template: 'flow_approved',
          flowCode: instance.flowCode,
          recordId: instance.recordId,
        },
      });
    }
    void auth;
  }

  private async cancelTasks(tx: TenantTx, tenantId: string, instanceId: string) {
    await tx
      .update(flowTasks)
      .set({ status: 'cancelled', doneAt: new Date() })
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.instanceId, instanceId),
          inArray(flowTasks.status, ['pending', 'waiting']),
        ),
      );
  }

  private async cancelNodeTasks(
    tx: TenantTx,
    tenantId: string,
    instanceId: string,
    nodeId: string,
    now: Date,
    exceptTaskId?: string,
  ) {
    await tx
      .update(flowTasks)
      .set({ status: 'cancelled', doneAt: now })
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.instanceId, instanceId),
          eq(flowTasks.nodeId, nodeId),
          inArray(flowTasks.status, ['pending', 'waiting']),
          exceptTaskId ? sql`${flowTasks.id} <> ${exceptTaskId}` : undefined,
        ),
      );
  }

  private async saveState(
    tx: TenantTx,
    tenantId: string,
    instanceId: string,
    state: FlowRuntimeState,
  ): Promise<void> {
    await this.repository.updateInstance(tx, tenantId, instanceId, {
      branchState: state as unknown as Record<string, unknown>,
    });
  }

  private lastEnteredIndex(state: FlowRuntimeState, nodeId: string): number {
    for (let index = state.entered.length - 1; index >= 0; index -= 1) {
      const entry = state.entered[index];
      if (entry?.nodeId === nodeId) return index;
    }
    return state.entered.length;
  }

  private async loadDefinition(
    tenantId: string,
    code: string,
    version?: number,
  ): Promise<LoadedDefinition> {
    const row = await this.repository.findDefinition(tenantId, code, version);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '流程定义不存在', 404);
    const parsed = flowDefinitionSchema.safeParse(row.definitionJson);
    if (!parsed.success) {
      throw new AppException(ERROR_CODES.CFG_VALIDATION_FAILED, '流程定义结构校验失败', 500, {
        issues: parsed.error.issues,
      });
    }
    return {
      row,
      definition: parsed.data,
      settings: parsed.data.settings ?? {},
    };
  }

  private async assertStartAllowed(
    auth: AuthContext,
    loaded: LoadedDefinition,
    objectCode: string,
  ): Promise<void> {
    const root = loaded.definition.root;
    if (root.type !== 'start') {
      throw new AppException(ERROR_CODES.CFG_VALIDATION_FAILED, '流程根节点必须是发起节点', 500);
    }
    const allowed = root.allowedStarters;
    if (!allowed || allowed.mode === 'all') return;
    const access = await this.iam.getDataScopePlan(auth.tenant.id, auth.currentUser.id, objectCode);
    if (allowed.mode === 'roles') {
      const codes = new Set(allowed.roleCodes ?? []);
      if (access.access.roleCodes.some((code) => codes.has(code))) return;
    }
    if (allowed.mode === 'departments') {
      const codes = new Set(allowed.orgUnitCodes ?? []);
      if (access.access.employments.some((employment) => codes.has(employment.orgCode))) return;
    }
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '您不在该流程的可发起范围内', 403);
  }

  private collectAssigneeNodes(
    root: FlowNode,
  ): Array<Extract<FlowNode, { type: 'approve' | 'handle' | 'cc' }>> {
    const output: Array<Extract<FlowNode, { type: 'approve' | 'handle' | 'cc' }>> = [];
    const seen = new Set<string>();
    const visit = (node: FlowNode | undefined) => {
      if (!node || seen.has(node.id)) return;
      seen.add(node.id);
      if (node.type === 'approve' || node.type === 'handle' || node.type === 'cc') {
        output.push(node);
      }
      if ('branches' in node) {
        for (const branch of node.branches) visit(branch.next);
      }
      if ('next' in node) visit(node.next);
    };
    visit(root);
    return output;
  }

  private async log(
    tx: TenantTx,
    instanceId: string,
    nodeId: string | null,
    taskId: string | null,
    actorId: string | null,
    action: string,
    comment: string | null,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const { tenantId } = getTenantContext();
    await tx.insert(flowLogs).values({
      id: randomUUID(),
      tenantId,
      instanceId,
      nodeId,
      taskId,
      actorId,
      action,
      comment,
      payload,
    });
  }
}
