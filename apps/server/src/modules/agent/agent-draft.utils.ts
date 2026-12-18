import type { FormSchema } from '@atlas/form-core';
import { extractDate } from './agent.action.extract';

export interface DraftAttachment {
  fileId: string;
  filename: string;
  size?: number;
  mimeType?: string;
}

export interface DraftEditableField {
  code: string;
  label: string;
  type: 'text' | 'number' | 'date';
  value: string | number;
  required?: boolean;
}

export interface ConfigDiffItem {
  label: string;
  before: string;
  after: string;
}

const SKIP_EDIT_TYPES = new Set(['user', 'org', 'position', 'file', 'image', 'lookup', 'relation']);
const SKIP_EDIT_CODES = new Set(['applicant', 'applicant_id', 'org_unit_id', 'department_id']);

const FALLBACK_FIELD_LABELS: Record<string, { label: string; type: 'text' | 'number' | 'date' }> = {
  amount: { label: '金额（元）', type: 'number' },
  total_amount: { label: '金额（元）', type: 'number' },
  reason: { label: '事由', type: 'text' },
  title: { label: '标题', type: 'text' },
  remark: { label: '备注', type: 'text' },
  expense_date: { label: '发生日期', type: 'date' },
  apply_date: { label: '申请日期', type: 'date' },
  start_date: { label: '开始日期', type: 'date' },
  report_date: { label: '报工日期', type: 'date' },
  days: { label: '请假天数', type: 'number' },
  line: { label: '产线', type: 'text' },
  good_qty: { label: '合格数', type: 'number' },
  defect_qty: { label: '不良数', type: 'number' },
  defect_reason: { label: '不良原因', type: 'text' },
};

function mapFieldType(rawType: string): 'text' | 'number' | 'date' {
  if (rawType === 'number' || rawType === 'money' || rawType === 'percent' || rawType === 'decimal') {
    return 'number';
  }
  if (rawType === 'date' || rawType === 'datetime') return 'date';
  return 'text';
}

export function buildDraftEditableFields(
  schema: FormSchema | null | undefined,
  data: Record<string, unknown>,
): DraftEditableField[] {
  const result: DraftEditableField[] = [];
  const seen = new Set<string>();

  if (schema?.fields?.length) {
    for (const field of schema.fields) {
      if (SKIP_EDIT_TYPES.has(field.type) || SKIP_EDIT_CODES.has(field.code)) continue;
      const raw = data[field.code];
      if (!field.required && (raw === undefined || raw === null || raw === '')) continue;
      const type = mapFieldType(field.type);
      const value =
        type === 'number'
          ? typeof raw === 'number'
            ? raw
            : raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw))
              ? Number(raw)
              : ''
          : raw !== undefined && raw !== null
            ? String(raw)
            : '';
      result.push({
        code: field.code,
        label: field.name,
        type,
        value,
        ...(field.required ? { required: true } : {}),
      });
      seen.add(field.code);
    }
  }

  for (const [key, raw] of Object.entries(data)) {
    if (seen.has(key) || SKIP_EDIT_CODES.has(key) || key === 'attachments') continue;
    if (raw === undefined || raw === null || typeof raw === 'object') continue;
    const meta = FALLBACK_FIELD_LABELS[key];
    if (!meta && result.length >= 6) continue;
    result.push({
      code: key,
      label: meta?.label ?? key,
      type: meta?.type ?? (typeof raw === 'number' ? 'number' : 'text'),
      value: typeof raw === 'number' ? raw : String(raw),
    });
    seen.add(key);
  }

  return result.slice(0, 8);
}

export function computeDraftMissingFields(
  schema: FormSchema | null | undefined,
  data: Record<string, unknown>,
): string[] {
  if (!schema?.fields?.length) return [];
  return schema.fields
    .filter((field) => field.required && !SKIP_EDIT_TYPES.has(field.type))
    .filter((field) => {
      const val = data[field.code];
      return val === undefined || val === null || String(val).trim() === '';
    })
    .map((field) => field.name);
}

export function buildDraftSummary(
  objectName: string,
  fields: DraftEditableField[],
  attachments: DraftAttachment[] = [],
): string {
  const parts: string[] = [objectName];
  for (const field of fields) {
    if (field.value === '' || field.value === null || field.value === undefined) continue;
    if (/amount/.test(field.code)) {
      parts.push(`金额 ${field.value} 元`);
    } else if (field.code === 'days') {
      parts.push(`${field.value} 天`);
    } else if (field.code === 'good_qty') {
      parts.push(`合格 ${field.value}`);
    } else if (field.code === 'defect_qty') {
      parts.push(`不良 ${field.value}`);
    } else {
      parts.push(`${field.label}：${field.value}`);
    }
  }
  if (attachments.length > 0) {
    parts.push(`附件 ${attachments.length} 个`);
  }
  return parts.join(' · ');
}

export function attachFilesToRecordData(
  schema: FormSchema | null | undefined,
  data: Record<string, unknown>,
  attachments: DraftAttachment[],
): Record<string, unknown> {
  if (attachments.length === 0) return data;
  const fileIds = attachments.map((item) => item.fileId);
  const next = { ...data };
  const fileField = schema?.fields?.find(
    (field) => field.type === 'file' || field.type === 'image',
  );
  if (fileField) {
    next[fileField.code] = fileIds;
  } else {
    next.attachments = fileIds;
  }
  return next;
}

/**
 * 解析用户在办事草稿生成后的口语纠正，例如：
 * - 「金额写错了，是 96」 / 「改成 96 元」 / 「报销金额改为 120.5」
 * - 「天数改成 3 天」 / 「事由改成打车去高铁站」 / 「合格改成 500」
 */
export function parseInlineDraftCorrection(
  content: string,
  currentData: Record<string, unknown>,
): { patch: Record<string, unknown>; changes: string[] } | null {
  const text = content.trim();
  const hasCorrectionCue =
    /(写错了|填错了|弄错了|搞错了|不对|改一下|改成|改为|换成|调整为|修正为|其实是|应该是|金额.*是|钱.*是|天数.*是|事由.*是)/.test(
      text,
    );
  if (!hasCorrectionCue) return null;

  const patch: Record<string, unknown> = {};
  const changes: string[] = [];

  const amountMatch =
    /(?:金额|费用|报销|钱|总价|单价)?(?:写错了|填错了|不对|改成|改为|换成|调整为|是|为)\s*[，,：:]?\s*(?:是|为)?\s*(\d+(?:\.\d+)?)\s*(?:元|块|块钱)?/.exec(
      text,
    );
  const hasDayMention = /(\d+(?:\.\d+)?)\s*天/.test(text);
  const hasQtyMention = /(合格|良品|不良|报废|次品)\s*(?:改成|改为|是|为|写错了[，,]?是)?\s*(\d+)/.test(
    text,
  );

  if (amountMatch?.[1] && !hasDayMention && !hasQtyMention) {
    const val = Number(amountMatch[1]);
    if (Number.isFinite(val) && val >= 0) {
      if ('total_amount' in currentData) patch.total_amount = val;
      if ('amount' in currentData || !('total_amount' in currentData)) patch.amount = val;
      changes.push(`金额更新为 ${val} 元`);
    }
  }

  const dayMatch = /(?:天数|请假)?(?:写错了|改成|改为|换成|是|为)?\s*(\d+(?:\.\d+)?)\s*天/.exec(text);
  if (dayMatch?.[1] && ('days' in currentData || /天|假/.test(text))) {
    const val = Number(dayMatch[1]);
    if (Number.isFinite(val) && val > 0) {
      patch.days = val;
      changes.push(`天数更新为 ${val} 天`);
    }
  }

  const goodMatch = /(?:合格|良品)\s*(?:数|数量)?\s*(?:写错了|改成|改为|是|为)\s*[，,：:]?\s*(?:是|为)?\s*(\d+)/.exec(
    text,
  );
  if (goodMatch?.[1]) {
    patch.good_qty = Number(goodMatch[1]);
    changes.push(`合格数更新为 ${goodMatch[1]}`);
  }

  const defectMatch = /(?:不良|次品|报废)\s*(?:数|数量)?\s*(?:写错了|改成|改为|是|为)\s*[，,：:]?\s*(?:是|为)?\s*(\d+)/.exec(
    text,
  );
  if (defectMatch?.[1]) {
    patch.defect_qty = Number(defectMatch[1]);
    changes.push(`不良数更新为 ${defectMatch[1]}`);
  }

  const reasonMatch = /(?:事由|原因|备注|说明|标题)\s*(?:写错了|改成|改为|换成|是|为)\s*[，,：:]?\s*(?:是|为)?\s*([^，,。！!]+)/.exec(
    text,
  );
  if (reasonMatch?.[1]) {
    const cleaned = reasonMatch[1].trim();
    if (cleaned) {
      const targetKey = 'reason' in currentData ? 'reason' : 'title' in currentData ? 'title' : 'reason';
      patch[targetKey] = cleaned;
      changes.push(`事由更新为「${cleaned}」`);
    }
  }

  const extractedDate = extractDate(text);
  if (extractedDate && /(日期|时间|昨天|今天|明天|\d{4}-\d{2}-\d{2})/.test(text)) {
    const dateKey =
      (['expense_date', 'report_date', 'apply_date', 'start_date'] as const).find(
        (key) => key in currentData,
      ) ?? 'expense_date';
    patch[dateKey] = extractedDate;
    changes.push(`日期更新为 ${extractedDate}`);
  }

  if (Object.keys(patch).length === 0) return null;
  return { patch, changes };
}

/** 将变更集原子操作转为面向老板/管理员的前后对比清单（零技术术语）。 */
export function summarizeConfigDiff(
  ops: Array<Record<string, unknown>>,
  fallbackTitle: string,
): ConfigDiffItem[] {
  const rows: ConfigDiffItem[] = [];
  for (const op of ops) {
    const opType = typeof op.op === 'string' ? op.op : typeof op.type === 'string' ? op.type : '';
    if (opType === 'org.unit.create') {
      const name = String(op.name ?? '新组织单元');
      rows.push({ label: '新增组织/车间', before: '无', after: name });
    } else if (opType === 'org.unit.update') {
      const patch = (op.patch ?? {}) as Record<string, unknown>;
      const code = String(op.code ?? '指定组织');
      if (typeof patch.name === 'string') {
        rows.push({ label: `组织名称（${code}）`, before: '原名称', after: patch.name });
      }
      if ('leaderId' in patch) {
        rows.push({
          label: `组织负责人（${code}）`,
          before: '原负责人',
          after: patch.leaderId ? '已更新负责人' : '清空负责人',
        });
      }
    } else if (opType === 'org.unit.archive') {
      rows.push({ label: `组织状态（${String(op.code ?? '')}）`, before: '启用', after: '已停用' });
    } else if (opType === 'object.create') {
      const name = String(op.name ?? '新业务单据');
      const schema = (op.schema ?? {}) as { fields?: Array<{ name?: string }> };
      const count = Array.isArray(schema.fields) ? schema.fields.length : 0;
      rows.push({
        label: '新建业务单据',
        before: '无',
        after: count > 0 ? `${name}（含 ${count} 个字段）` : name,
      });
    } else if (opType === 'field.add') {
      const field = (op.field ?? {}) as { name?: string; required?: boolean };
      rows.push({
        label: `新增字段「${field.name ?? '新字段'}」`,
        before: '无',
        after: field.required ? '必填字段' : '选填字段',
      });
    } else if (opType === 'field.hide') {
      const fieldCode = String(op.fieldCode ?? '指定字段');
      rows.push({ label: `表单字段（${fieldCode}）`, before: '显示', after: '隐藏' });
    } else if (opType === 'field.restore') {
      const fieldCode = String(op.fieldCode ?? '指定字段');
      rows.push({ label: `表单字段（${fieldCode}）`, before: '隐藏', after: '恢复显示' });
    } else if (opType === 'role.create') {
      const roleName = String(op.name ?? '新角色');
      rows.push({ label: '新增审批/业务角色', before: '无', after: roleName });
    } else if (opType === 'field.update') {
      const patch = (op.patch ?? {}) as Record<string, unknown>;
      const fieldCode = String(op.fieldCode ?? '指定字段');
      if (typeof patch.required === 'boolean') {
        rows.push({
          label: `字段必填设置（${fieldCode}）`,
          before: patch.required ? '选填' : '必填',
          after: patch.required ? '必填' : '选填',
        });
      }
      if (typeof patch.name === 'string') {
        rows.push({ label: '字段显示名称', before: fieldCode, after: patch.name });
      }
    } else if (opType === 'flow.upsert') {
      const flowName = String(op.name ?? fallbackTitle);
      rows.push({ label: `审批流「${flowName}」`, before: '原审批流/未配置', after: '按新审批节点流转' });
    } else if (opType === 'flow.node.update' || opType === 'flow.def.update') {
      rows.push({ label: '审批流规则', before: '原审批流版本', after: fallbackTitle });
    } else if (opType === 'role.perm.set') {
      const grant = Array.isArray(op.grant) ? op.grant.length : 0;
      const revoke = Array.isArray(op.revoke) ? op.revoke.length : 0;
      rows.push({
        label: '角色权限配置',
        before: '原权限范围',
        after: `新增 ${grant} 项 / 移除 ${revoke} 项`,
      });
    }
  }
  if (rows.length === 0) {
    rows.push({ label: '配置调整', before: '当前线上版本', after: fallbackTitle });
  }
  return rows.slice(0, 6);
}
