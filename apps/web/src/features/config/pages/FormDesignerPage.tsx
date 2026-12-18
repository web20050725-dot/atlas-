import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FieldDefinition, FieldType, FormSchema } from '@atlas/form-core';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { ConditionBuilder, FormDrawer, FormRenderer, StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';

type ConditionValue = ComponentProps<typeof ConditionBuilder>['value'];

const FIELD_TYPE_LABEL: Record<string, string> = {
  text: '单行文本',
  textarea: '多行文本',
  number: '数字',
  money: '金额',
  decimal: '金额/小数',
  percent: '百分比',
  select: '下拉选择',
  multi_select: '多选',
  date: '日期',
  datetime: '日期时间',
  boolean: '开关',
  file: '附件',
  image: '图片',
  user: '人员',
  org: '部门/组织',
  subtable: '明细表',
  relation: '关联单据',
};

const EDITABLE_FIELD_TYPES: Array<{ value: FieldType; label: string }> = [
  { value: 'text', label: '单行文本' },
  { value: 'textarea', label: '多行文本' },
  { value: 'number', label: '数字' },
  { value: 'money', label: '金额' },
  { value: 'date', label: '日期' },
  { value: 'select', label: '下拉选择' },
  { value: 'boolean', label: '开关（是/否）' },
  { value: 'file', label: '附件上传' },
];

function mapConditionFieldType(type: string): 'text' | 'number' | 'date' | 'select' {
  if (type === 'number' || type === 'money' || type === 'percent') return 'number';
  if (type === 'date' || type === 'datetime') return 'date';
  if (type === 'select' || type === 'multi_select') return 'select';
  return 'text';
}

function makeFieldCode(): string {
  return `f_${Date.now().toString(36).slice(-5)}`;
}

function cloneSchema(schema: FormSchema): FormSchema {
  return JSON.parse(JSON.stringify(schema)) as FormSchema;
}

function syncLayoutOrder(schema: FormSchema, nextFields: FieldDefinition[]): FormSchema {
  const visibleCodes = nextFields.filter((f) => !f.hidden).map((f) => f.code);
  if (visibleCodes.length === 0) return { ...schema, fields: nextFields };
  const firstGroup = schema.layout?.groups?.[0];
  return {
    ...schema,
    fields: nextFields,
    layout: {
      groups: [
        {
          id: firstGroup?.id ?? 'basic',
          title: firstGroup?.title ?? '基本信息',
          columns: firstGroup?.columns ?? 2,
          items: visibleCodes,
        },
      ],
    },
  };
}

export default function FormDesignerPage() {
  const queryClient = useQueryClient();
  const forms = useQuery({ queryKey: queryKeys.config.forms, queryFn: configApi.forms });
  const [searchParams, setSearchParams] = useSearchParams();
  const selected = searchParams.get('code') ?? forms.data?.[0]?.code ?? 'expense_reimbursement';

  const form = useQuery({
    queryKey: queryKeys.config.form(selected),
    queryFn: () => configApi.form(selected),
    enabled: (forms.data?.length ?? 0) > 0 && Boolean(selected),
  });

  const [draftSchema, setDraftSchema] = useState<FormSchema | null>(null);
  const [dirty, setDirty] = useState(false);
  const [condition, setCondition] = useState<ConditionValue>({
    logic: 'and',
    conditions: [{ field: 'amount', op: 'gt', value: 5000 }],
  } as ConditionValue);
  const [ruleAction, setRuleAction] = useState<'require' | 'show'>('require');
  const [ruleTargetField, setRuleTargetField] = useState('');
  const [ruleTouched, setRuleTouched] = useState(false);

  const [previewValue, setPreviewValue] = useState<Record<string, unknown>>({});
  const [previewSubtables, setPreviewSubtables] = useState<
    Record<string, Array<Record<string, unknown>>>
  >({
    items: [{ itemName: '高铁票', itemAmount: 640 }],
  });

  // 新增 / 编辑字段抽屉状态
  const [fieldDrawerOpen, setFieldDrawerOpen] = useState(false);
  const [editingFieldCode, setEditingFieldCode] = useState<string | null>(null);
  const [fieldName, setFieldName] = useState('');
  const [fieldCode, setFieldCode] = useState('');
  const [fieldType, setFieldType] = useState<FieldType>('text');
  const [fieldRequired, setFieldRequired] = useState(false);
  const [fieldPlaceholder, setFieldPlaceholder] = useState('');
  const [fieldOptionsText, setFieldOptionsText] = useState('');

  useEffect(() => {
    if (!form.data) return;
    const cloned = cloneSchema(form.data.schema);
    setDraftSchema(cloned);
    setDirty(false);
    setRuleTouched(false);
    setPreviewValue({});
    setPreviewSubtables({ items: [{ itemName: '高铁票', itemAmount: 640 }] });
    const firstField = cloned.fields[0]?.code ?? 'amount';
    const numericField = cloned.fields.find((f) => f.type === 'number' || f.type === 'money')?.code;
    setCondition({
      logic: 'and',
      conditions: [{ field: numericField ?? firstField, op: 'gt', value: 5000 }],
    } as ConditionValue);
    setRuleTargetField(cloned.fields[cloned.fields.length - 1]?.code ?? firstField);
  }, [form.data]);

  const visibleFields = useMemo(
    () => (draftSchema?.fields ?? []).filter((f) => !f.hidden),
    [draftSchema],
  );

  const conditionFields = useMemo(
    () =>
      visibleFields.map((f) => ({
        value: f.code,
        label: f.name,
        type: mapConditionFieldType(f.type),
      })),
    [visibleFields],
  );

  const openAddField = () => {
    setEditingFieldCode(null);
    setFieldName('');
    setFieldCode(makeFieldCode());
    setFieldType('text');
    setFieldRequired(false);
    setFieldPlaceholder('');
    setFieldOptionsText('');
    setFieldDrawerOpen(true);
  };

  const openEditField = (field: FieldDefinition) => {
    setEditingFieldCode(field.code);
    setFieldName(field.name);
    setFieldCode(field.code);
    setFieldType(field.type);
    setFieldRequired(Boolean(field.required));
    setFieldPlaceholder(field.placeholder ?? '');
    const opts = Array.isArray((field.config as { options?: Array<{ label?: string }> } | undefined)?.options)
      ? ((field.config as { options: Array<{ label?: string }> }).options ?? [])
          .map((o) => o.label ?? '')
          .filter(Boolean)
          .join('，')
      : '';
    setFieldOptionsText(opts);
    setFieldDrawerOpen(true);
  };

  const applyFieldDrawer = () => {
    if (!draftSchema) return;
    const trimmedName = fieldName.trim();
    if (!trimmedName) {
      toast.error('请输入字段中文名称');
      return;
    }
    const rawCode = editingFieldCode ?? (fieldCode.trim() || makeFieldCode());
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(rawCode)) {
      toast.error('字段标识需以字母开头，仅含字母、数字或下划线');
      return;
    }
    if (!editingFieldCode && draftSchema.fields.some((f) => f.code === rawCode)) {
      toast.error(`字段标识「${rawCode}」已存在，请换一个`);
      return;
    }

    const parsedOptions = fieldOptionsText
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (fieldType === 'select' && parsedOptions.length === 0) {
      toast.error('下拉选择字段请至少填写 1 个选项（用逗号分隔）');
      return;
    }

    const nextConfig: Record<string, unknown> | undefined =
      fieldType === 'select'
        ? {
            options: parsedOptions.map((label, idx) => ({
              value: `opt_${idx + 1}`,
              label,
            })),
          }
        : undefined;

    const nextField: FieldDefinition = {
      code: rawCode,
      name: trimmedName,
      type: fieldType,
      required: fieldRequired,
      ...(fieldPlaceholder.trim() ? { placeholder: fieldPlaceholder.trim() } : {}),
      ...(nextConfig ? { config: nextConfig } : {}),
    };

    const nextFields = editingFieldCode
      ? draftSchema.fields.map((f) => (f.code === editingFieldCode ? { ...f, ...nextField } : f))
      : [...draftSchema.fields, nextField];

    setDraftSchema(syncLayoutOrder(draftSchema, nextFields));
    setDirty(true);
    setFieldDrawerOpen(false);
    toast.success(editingFieldCode ? `已修改字段「${trimmedName}」` : `已添加字段「${trimmedName}」`);
  };

  const moveField = (code: string, direction: -1 | 1) => {
    if (!draftSchema) return;
    const idx = draftSchema.fields.findIndex((f) => f.code === code);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= draftSchema.fields.length) return;
    const nextFields = [...draftSchema.fields];
    const [moved] = nextFields.splice(idx, 1);
    if (!moved) return;
    nextFields.splice(targetIdx, 0, moved);
    setDraftSchema(syncLayoutOrder(draftSchema, nextFields));
    setDirty(true);
  };

  const removeField = (field: FieldDefinition) => {
    if (!draftSchema) return;
    if (visibleFields.length <= 1) {
      toast.error('表单至少需要保留 1 个可见字段');
      return;
    }
    const nextFields = draftSchema.fields.map((f) =>
      f.code === field.code ? { ...f, hidden: true } : f,
    );
    setDraftSchema(syncLayoutOrder(draftSchema, nextFields));
    setDirty(true);
    toast.success(`已隐藏字段「${field.name}」，保存发布后生效`);
  };

  const buildChangesetOps = (): Array<{ op: string; [key: string]: unknown }> => {
    if (!form.data || !draftSchema) return [];
    const origMap = new Map(form.data.schema.fields.map((f) => [f.code, f]));
    const ops: Array<{ op: string; [key: string]: unknown }> = [];

    for (const field of draftSchema.fields) {
      const orig = origMap.get(field.code);
      if (!orig) {
        if (!field.hidden) {
          ops.push({ op: 'field.add', objectCode: selected, field });
        }
        continue;
      }
      if (field.hidden && !orig.hidden) {
        ops.push({ op: 'field.hide', objectCode: selected, fieldCode: field.code });
        continue;
      }
      if (
        field.name !== orig.name ||
        Boolean(field.required) !== Boolean(orig.required) ||
        field.type !== orig.type ||
        (field.placeholder ?? '') !== (orig.placeholder ?? '') ||
        JSON.stringify(field.config ?? null) !== JSON.stringify(orig.config ?? null)
      ) {
        ops.push({
          op: 'field.update',
          objectCode: selected,
          fieldCode: field.code,
          patch: {
            name: field.name,
            type: field.type,
            required: Boolean(field.required),
            ...(field.placeholder ? { placeholder: field.placeholder } : {}),
            ...(field.config ? { config: field.config } : {}),
          },
        });
      }
    }

    const origOrder = form.data.schema.fields.filter((f) => !f.hidden).map((f) => f.code);
    const nextOrder = draftSchema.fields.filter((f) => !f.hidden).map((f) => f.code);
    if (JSON.stringify(origOrder) !== JSON.stringify(nextOrder) && draftSchema.layout) {
      ops.push({
        op: 'layout.update',
        objectCode: selected,
        layout: draftSchema.layout,
      });
    }

    if (ruleTouched || ops.length === 0) {
      const targetCode = ruleTargetField || nextOrder[0] || 'reason';
      ops.push({
        op: 'rule.upsert',
        objectCode: selected,
        rule: {
          id: `rule_${selected}_cond`,
          name: ruleAction === 'require' ? '满足条件时设为必填' : '满足条件时显示字段',
          when: condition,
          effects: [{ type: ruleAction, fields: [targetCode] }],
        },
      });
    }
    return ops;
  };

  const saveMutation = useMutation({
    mutationFn: async (publishNow: boolean) => {
      const operations = buildChangesetOps();
      if (operations.length === 0) throw new Error('当前没有待保存的表单改动');
      const created = await configApi.createChangeset({
        title: `调整表单「${form.data?.definition.name ?? selected}」（${operations.length} 项改动）`,
        operations,
        autoApply: false,
      });
      if (publishNow) {
        await configApi.applyChangeset(created.id);
      }
      return { id: created.id, publishNow };
    },
    onSuccess: ({ id, publishNow }) => {
      toast.success(
        publishNow
          ? '表单修改已发布生效，员工在「发起申请」中可立即使用新字段'
          : `修改草稿 ${id} 已保存，可在「配置版本」确认发布`,
      );
      setDirty(false);
      setRuleTouched(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.forms });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.form(selected) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspace.objectSchema(selected) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspace.objects });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : '保存失败，请稍后重试'),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="表单与视图"
        description="左侧切换表单，中间实时预览填写效果，下方自由增删改与排序字段、配置动态条件规则；保存发布后员工填单立即生效。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {dirty ? (
              <Button
                variant="outline"
                onClick={() => {
                  if (form.data) {
                    setDraftSchema(cloneSchema(form.data.schema));
                    setDirty(false);
                    setRuleTouched(false);
                  }
                }}
              >
                <RotateCcw className="h-4 w-4" /> 还原改动
              </Button>
            ) : null}
            <Button
              variant="outline"
              disabled={!draftSchema || saveMutation.isPending}
              onClick={() => saveMutation.mutate(false)}
            >
              <Save className="h-4 w-4" /> 保存草稿
            </Button>
            <Button
              disabled={!draftSchema || saveMutation.isPending}
              onClick={() => saveMutation.mutate(true)}
            >
              <CheckCircle2 className="h-4 w-4" />
              {saveMutation.isPending ? '正在保存…' : '保存并发布'}
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[200px_minmax(0,1fr)] 2xl:grid-cols-[220px_minmax(0,1fr)_360px]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">表单清单</CardTitle>
            <CardDescription>{forms.data?.length ?? 0} 个表单</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1">
            {(forms.data ?? []).map((item) => (
              <button
                key={item.code}
                type="button"
                onClick={() => {
                  const next = new URLSearchParams(searchParams);
                  next.set('code', item.code);
                  setSearchParams(next, { replace: true });
                }}
                className={cn(
                  'w-full rounded-control px-3 py-2 text-left text-sm transition',
                  selected === item.code ? 'bg-primary/10 text-primary' : 'text-ink hover:bg-muted',
                )}
              >
                <p className="truncate font-medium">{item.name}</p>
                <p className="mt-0.5 text-[11px] text-ink-3">版本 v{item.version}</p>
              </button>
            ))}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
            <div>
              <CardTitle>{form.data?.definition.name ?? '表单预览'}</CardTitle>
              <CardDescription>
                实时预览员工填单效果；新增或调整字段会立即在此呈现，不会写入真实单据。
              </CardDescription>
            </div>
            {dirty ? <StatusTag label="有未保存修改" tone="warning" /> : null}
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {draftSchema ? (
              <FormRenderer
                schema={draftSchema}
                value={previewValue}
                subtableValue={previewSubtables}
                onChange={(data, nextSubtables) => {
                  setPreviewValue(data);
                  setPreviewSubtables(nextSubtables);
                }}
              />
            ) : (
              <div className="h-48 animate-pulse rounded-control bg-muted" />
            )}
          </CardContent>
        </Card>

        <div className="grid min-w-0 gap-4 md:grid-cols-2 lg:col-span-2 2xl:col-span-1 2xl:grid-cols-1 2xl:content-start">
          <Card className="min-w-0">
            <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
              <div>
                <CardTitle className="text-base">字段管理</CardTitle>
                <CardDescription>共 {visibleFields.length} 个可见字段</CardDescription>
              </div>
              <Button size="sm" onClick={openAddField} disabled={!draftSchema}>
                <Plus className="h-3.5 w-3.5" /> 新增字段
              </Button>
            </CardHeader>
            <CardContent className="space-y-1.5">
              {visibleFields.map((field, index) => (
                <div
                  key={field.code}
                  className="flex items-center justify-between gap-2 rounded-control border border-line bg-canvas px-2.5 py-1.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink">
                      {field.name}
                      {field.required ? <span className="ml-1 text-danger">*</span> : null}
                    </p>
                    <p className="text-[11px] text-ink-3">
                      {FIELD_TYPE_LABEL[field.type] ?? field.type}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      aria-label={`上移 ${field.name}`}
                      disabled={index === 0}
                      onClick={() => moveField(field.code, -1)}
                      className="rounded p-1 text-ink-3 hover:bg-muted hover:text-ink disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`下移 ${field.name}`}
                      disabled={index === visibleFields.length - 1}
                      onClick={() => moveField(field.code, 1)}
                      className="rounded p-1 text-ink-3 hover:bg-muted hover:text-ink disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`编辑 ${field.name}`}
                      onClick={() => openEditField(field)}
                      className="rounded p-1 text-ink-3 hover:bg-muted hover:text-primary"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`隐藏 ${field.name}`}
                      onClick={() => removeField(field)}
                      className="rounded p-1 text-ink-3 hover:bg-muted hover:text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader>
              <CardTitle className="text-base">动态条件规则</CardTitle>
              <CardDescription>根据当前表单字段设置显隐或必填联动</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 overflow-x-auto">
              {conditionFields.length > 0 ? (
                <ConditionBuilder
                  value={condition}
                  onChange={(next) => {
                    setCondition(next);
                    setRuleTouched(true);
                    setDirty(true);
                  }}
                  fields={conditionFields}
                />
              ) : null}
              <div className="grid gap-2 border-t border-line pt-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs text-ink-2">
                  满足条件时
                  <select
                    aria-label="联动动作"
                    value={ruleAction}
                    onChange={(event) => {
                      setRuleAction(event.target.value as 'require' | 'show');
                      setRuleTouched(true);
                      setDirty(true);
                    }}
                    className="h-8 w-full rounded-control border border-line bg-surface px-2 text-xs text-ink"
                  >
                    <option value="require">将目标字段设为必填</option>
                    <option value="show">显示目标字段</option>
                  </select>
                </label>
                <label className="block space-y-1 text-xs text-ink-2">
                  目标字段
                  <select
                    aria-label="目标字段"
                    value={ruleTargetField}
                    onChange={(event) => {
                      setRuleTargetField(event.target.value);
                      setRuleTouched(true);
                      setDirty(true);
                    }}
                    className="h-8 w-full rounded-control border border-line bg-surface px-2 text-xs text-ink"
                  >
                    {visibleFields.map((field) => (
                      <option key={field.code} value={field.code}>
                        {field.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <FormDrawer
        open={fieldDrawerOpen}
        title={editingFieldCode ? `编辑字段 · ${fieldName}` : '新增表单字段'}
        description="添加后会实时出现在中间预览区；完成后点击右上角「保存并发布」即对全员生效。"
        onClose={() => setFieldDrawerOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setFieldDrawerOpen(false)}>
              取消
            </Button>
            <Button onClick={applyFieldDrawer}>
              {editingFieldCode ? '应用修改' : '添加到表单'}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <label className="block space-y-1 text-xs text-ink-2">
            字段中文名称 *
            <input
              aria-label="字段名称"
              value={fieldName}
              onChange={(event) => setFieldName(event.target.value)}
              placeholder="例如：项目编号、出差城市、客户名称"
              className="h-9 w-full rounded-control border border-line bg-surface px-3 text-sm text-ink"
            />
          </label>
          <label className="block space-y-1 text-xs text-ink-2">
            字段类型
            <select
              aria-label="字段类型"
              value={fieldType}
              onChange={(event) => setFieldType(event.target.value as FieldType)}
              className="h-9 w-full rounded-control border border-line bg-surface px-3 text-sm text-ink"
            >
              {EDITABLE_FIELD_TYPES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {fieldType === 'select' ? (
            <label className="block space-y-1 text-xs text-ink-2">
              下拉选项（用逗号或换行分隔）*
              <textarea
                aria-label="下拉选项"
                rows={3}
                value={fieldOptionsText}
                onChange={(event) => setFieldOptionsText(event.target.value)}
                placeholder="例如：高铁，飞机，自驾"
                className="w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
          ) : null}
          <label className="flex items-center gap-2 rounded-control border border-line bg-canvas px-3 py-2 text-xs text-ink">
            <input
              type="checkbox"
              aria-label="设为必填字段"
              checked={fieldRequired}
              onChange={(event) => setFieldRequired(event.target.checked)}
            />
            <span>设为必填项（员工提交时必须填写）</span>
          </label>
          <label className="block space-y-1 text-xs text-ink-2">
            填写提示语（可选）
            <input
              aria-label="填写提示语"
              value={fieldPlaceholder}
              onChange={(event) => setFieldPlaceholder(event.target.value)}
              placeholder="例如：请输入内部立项编号"
              className="h-9 w-full rounded-control border border-line bg-surface px-3 text-sm text-ink"
            />
          </label>
          {!editingFieldCode ? (
            <label className="block space-y-1 text-xs text-ink-2">
              字段标识（自动生成，可按需修改）
              <input
                aria-label="字段标识"
                value={fieldCode}
                onChange={(event) => setFieldCode(event.target.value)}
                className="h-9 w-full rounded-control border border-line bg-surface px-3 font-mono text-xs text-ink-2"
              />
            </label>
          ) : null}
        </div>
      </FormDrawer>
    </div>
  );
}
