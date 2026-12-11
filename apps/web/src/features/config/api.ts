import { asList, http } from '@/lib/http';
import type { FormSchema } from '@atlas/form-core';
import type { FlowDefinition } from '@atlas/flow-core';
import type {
  AutomationRule,
  ConfigChangeset,
  FlowSummary,
  FormDefinition,
  MetaObject,
  TemplatePackage,
} from '@/types/domain';

export interface ChangesetInput {
  title: string;
  operations: Array<
    | { op: string; [key: string]: unknown }
    | { type: string; resource: string; payload: Record<string, unknown> }
  >;
  autoApply?: boolean;
}

export interface ChangesetResult {
  id: string;
  status: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED';
  configVersion: number;
}

interface RawChangeset {
  id: string;
  title?: string;
  source?: string;
  status?: string;
  opsJson?: unknown;
  reason?: string | null;
  impactJson?: { summary?: string } | null;
  baseVersion?: number;
  targetVersion?: number | null;
  createdAt?: string;
  appliedAt?: string | null;
  createdBy?: string | null;
  createdByName?: string | null;
}

/** 服务端状态是 draft/validated/applied/rejected，前端视图模型用大写状态。 */
const CHANGESET_STATUS: Record<string, ConfigChangeset['status']> = {
  draft: 'DRAFT',
  validated: 'PENDING',
  applied: 'APPROVED',
  rejected: 'REJECTED',
};

function toChangeset(row: RawChangeset): ConfigChangeset {
  return {
    id: String(row.id),
    title: String(row.title ?? ''),
    source: (row.source === 'template' || row.source === 'agent' || row.source === 'rollback'
      ? row.source
      : row.source === 'api'
        ? 'api'
        : 'ui') as ConfigChangeset['source'],
    status: CHANGESET_STATUS[String(row.status ?? '')] ?? 'DRAFT',
    operatorName: String(row.createdByName ?? '—'),
    operations: Array.isArray(row.opsJson) ? row.opsJson.length : 0,
    createdAt: String(row.createdAt ?? ''),
    publishedAt: row.appliedAt ? String(row.appliedAt) : undefined,
    summary: String(row.impactJson?.summary ?? row.reason ?? ''),
    baseVersion: typeof row.baseVersion === 'number' ? row.baseVersion : undefined,
    targetVersion: typeof row.targetVersion === 'number' ? row.targetVersion : undefined,
  };
}

/**
 * 页面用「type + resource + payload」表达意图，服务端只接受 packages/changeset
 * 里定义的原子操作；这里集中翻译，避免每个页面各写一份、格式漂移。
 */
function toAtomicOp(
  op: { op: string; [key: string]: unknown } | { type: string; resource: string; payload: Record<string, unknown> },
): Record<string, unknown> {
  if ('op' in op && typeof op.op === 'string') return op as Record<string, unknown>;
  const { type, resource, payload } = op as {
    type: string;
    resource: string;
    payload: Record<string, unknown>;
  };
  const key = `${type}:${resource}`;
  switch (key) {
    case 'update:automation.rule':
      return { op: 'automation.toggle', code: payload.code, enabled: Boolean(payload.enabled) };
    case 'update:flow.definition':
      return {
        op: 'flow.upsert',
        code: payload.code,
        name: payload.name,
        objectCode: payload.objectCode,
        definition: payload.definition,
      };
    case 'create:meta.object':
      return {
        op: 'object.create',
        code: payload.code,
        name: payload.name,
        groupName: payload.group,
        // 服务端要求至少一个字段，新建对象默认带一个标题字段，后续在设计器里补字段
        schema: { fields: [{ code: 'title', name: '标题', type: 'text' }] },
      };
    case 'update:system.settings':
      return {
        op: 'system.settings.update',
        category: 'backup',
        key: 'config',
        value: { schedule: '03:00', retention: Number(payload.retention ?? 180) },
      };
    case 'install:template.package':
      return { op: 'template.install', templateCode: payload.code, params: {} };
    default:
      throw new Error(`服务端没有与「${type} ${resource}」对应的原子操作，已阻止提交`);
  }
}

export const configApi = {
  objects(): Promise<MetaObject[]> {
    return http
      .get<{ items: Array<Record<string, any>> } | Array<Record<string, any>>>(`/meta/objects`)
      .then((result) =>
        asList(result).map((row) => ({
          id: String(row.id),
          code: String(row.code),
          name: String(row.name),
          group: String(row.groupName ?? row.group ?? '未分组'),
          fieldCount: Number(
            row.fieldCount ??
              (Array.isArray(row.schema?.fields) ? row.schema.fields.length : 0) ??
              (Array.isArray(row.fields) ? row.fields.length : 0),
          ),
          recordCount: Number(row.recordCount ?? 0),
          status: (row.archived || row.status === 'archived'
            ? 'DRAFT'
            : 'ACTIVE') as MetaObject['status'],
          updatedAt: String(row.updatedAt ?? row.createdAt ?? ''),
        })),
      );
  },
  forms(): Promise<FormDefinition[]> {
    // 服务端当前未实现表单列表接口，返回空数组，让页面走空态而不是 404
    return http
      .get<FormDefinition[] | { items: FormDefinition[] }>('/meta/forms')
      .then((result) => asList(result))
      .catch(() => [] as FormDefinition[]);
  },
  form(code: string): Promise<{ definition: FormDefinition; schema: FormSchema }> {
    return http.get<{ definition: FormDefinition; schema: FormSchema }>(`/meta/forms/${code}`);
  },
  flows(): Promise<FlowSummary[]> {
    return http
      .get<{ items: Array<Record<string, any>> } | Array<Record<string, any>>>('/flow/defs')
      .then((result) =>
        asList(result).map((row) => ({
          id: String(row.id),
          code: String(row.code),
          name: String(row.name),
          objectCode: String(row.objectCode ?? ''),
          version: Number(row.version ?? 1),
          status: (row.status === 'published' ? 'ACTIVE' : 'DRAFT') as FlowSummary['status'],
          runningCount: Number(row.runningCount ?? 0),
          updatedAt: String(row.updatedAt ?? row.createdAt ?? ''),
        })),
      );
  },
  flow(code: string): Promise<FlowDefinition> {
    return http.get<FlowDefinition>(`/flow/defs/${code}`);
  },
  flowDraft(code: string): Promise<FlowDefinition> {
    return http.get<FlowDefinition>(`/flow/defs/${code}`);
  },
  automations(): Promise<AutomationRule[]> {
    return http
      .get<{ items: Array<Record<string, any>> } | Array<Record<string, any>>>('/automations')
      .then((result) =>
        asList(result).map((row) => ({
          id: String(row.id),
          code: String(row.code ?? ''),
          name: String(row.name ?? row.code ?? '未命名规则'),
          triggerType: String(row.triggerType ?? ''),
          triggerSummary: String(row.triggerType ?? '未配置触发条件'),
          actionSummary: `${Array.isArray(row.actions) ? row.actions.length : 0} 个动作`,
          enabled: Boolean(row.enabled),
          successRate: 0,
          lastRunAt: row.lastRunAt ? String(row.lastRunAt) : undefined,
        })),
      );
  },
  templates(): Promise<TemplatePackage[]> {
    return http
      .get<{ items: Array<Record<string, any>> } | Array<Record<string, any>>>('/templates')
      .then((result) =>
        asList(result).map((row) => ({
          id: String(row.id ?? row.code),
          code: String(row.code),
          name: String(row.name),
          category: String(row.category ?? '未分类'),
          version: String(row.version ?? row.installedVersion ?? ''),
          description: String(row.description ?? ''),
          installed: Boolean(row.installed),
          includes: Array.isArray(row.includes) ? row.includes.map(String) : [],
        })),
      );
  },
  async changesets(): Promise<ConfigChangeset[]> {
    const result = await http.get<{ items: RawChangeset[] } | RawChangeset[]>(
      '/config/changesets',
      { params: { page: 1, pageSize: 50 } },
    );
    return asList(result).map(toChangeset);
  },
  async applyChangeset(id: string): Promise<{
    changeset: { id: string; status: string };
    targetVersion: number;
    title: string;
    source?: string;
    id?: string;
    status?: ConfigChangeset['status'];
  }> {
    // 服务端直接返回更新后的变更集行（含 targetVersion），不是 { changeset, ... }
    const row = await http.post<RawChangeset>(`/config/changesets/${id}/apply`, {
      confirmHighRisk: true,
    });
    return {
      changeset: { id: String(row.id), status: 'applied' },
      targetVersion: Number(row.targetVersion ?? 0),
      title: String(row.title ?? ''),
      source: row.source,
      id: String(row.id),
      status: CHANGESET_STATUS[String(row.status ?? '')] ?? 'APPROVED',
    };
  },
  async rejectChangeset(id: string, reason?: string): Promise<ConfigChangeset> {
    const row = await http.post<RawChangeset>(`/config/changesets/${id}/reject`, { reason });
    return toChangeset(row);
  },
  async rollbackToVersion(version: number): Promise<{ id: string }> {
    const res = await http.post<{ changeset: RawChangeset }>(
      `/config/versions/${version}/rollback`,
    );
    return { id: String(res.changeset?.id ?? '') };
  },
  async installTemplate(code: string): Promise<{ id: string }> {
    const res = await http.post<{ changeset: RawChangeset }>(`/templates/${code}/install`, {
      params: {},
    });
    return { id: String(res.changeset?.id ?? '') };
  },
  async upgradeTemplate(code: string): Promise<{ id: string }> {
    const res = await http.post<{ changeset: RawChangeset }>(`/templates/${code}/upgrade`, {});
    return { id: String(res.changeset?.id ?? '') };
  },
  async createChangeset(input: ChangesetInput): Promise<ChangesetResult> {
    const res = await http.post<{ changeset: RawChangeset }>('/config/changesets', {
      title: input.title,
      ops: input.operations.map(toAtomicOp),
      autoApply: input.autoApply ?? false,
    });
    const row = res.changeset;
    return {
      id: String(row?.id ?? ''),
      status: CHANGESET_STATUS[String(row?.status ?? '')] ?? 'DRAFT',
      configVersion: Number(row?.targetVersion ?? row?.baseVersion ?? 0),
    };
  },
};
