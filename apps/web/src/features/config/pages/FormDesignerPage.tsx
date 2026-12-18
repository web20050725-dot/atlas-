import { useEffect, useState, type ComponentProps } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Save } from 'lucide-react';
import { ConditionBuilder, FormRenderer } from '@atlas/ui-web';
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
  decimal: '金额/小数',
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

const initialCondition = {
  logic: 'and',
  conditions: [{ field: 'amount', op: 'gt', value: 5000 }],
} as ConditionValue;

export default function FormDesignerPage() {
  const queryClient = useQueryClient();
  const forms = useQuery({ queryKey: queryKeys.config.forms, queryFn: configApi.forms });
  const [searchParams, setSearchParams] = useSearchParams();
  const selected = searchParams.get('code') ?? 'expense_reimbursement';
  const [condition, setCondition] = useState<ConditionValue>(initialCondition);
  const [value, setValue] = useState<Record<string, unknown>>({});
  const [subtables, setSubtables] = useState<Record<string, Array<Record<string, unknown>>>>({
    items: [{ itemName: '高铁票', itemAmount: 640 }],
  });

  const form = useQuery({
    queryKey: queryKeys.config.form(selected),
    queryFn: () => configApi.form(selected),
    // 表单列表接口尚未实现时不要盲请求详情，避免每页两个 404
    enabled: (forms.data?.length ?? 0) > 0 && Boolean(selected),
  });

  useEffect(() => {
    if (!form.data) return;
    setValue({});
    setSubtables({ items: [{ itemName: '高铁票', itemAmount: 640 }] });
  }, [form.data]);

  const save = useMutation({
    mutationFn: () =>
      configApi.createChangeset({
        title: `表单 ${form.data?.definition.name ?? selected} 调整条件规则`,
        operations: [
          {
            type: 'update',
            resource: 'meta.form',
            payload: { code: selected, condition },
          },
        ],
        autoApply: false,
      }),
    onSuccess: (result) => {
      toast.success(`修改草稿 ${result.id} 已保存，确认发布后表单规则生效`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="表单与视图"
        description="左侧切换表单，中间预览填写效果，右侧设置显示与必填条件；保存后需确认发布才生效。"
        actions={
          <Button disabled={!form.data || save.isPending} onClick={() => save.mutate()}>
            <Save className="h-4 w-4" /> {save.isPending ? '正在保存…' : '保存修改草稿'}
          </Button>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[200px_minmax(0,1fr)] 2xl:grid-cols-[220px_minmax(0,1fr)_320px]">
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
          <CardHeader>
            <CardTitle>{form.data?.definition.name ?? '表单预览'}</CardTitle>
            <CardDescription>此处仅预览填写效果，不会产生真实业务单据。</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {form.data ? (
              <FormRenderer
                schema={form.data.schema}
                value={value}
                subtableValue={subtables}
                onChange={(data, nextSubtables) => {
                  setValue(data);
                  setSubtables(nextSubtables);
                }}
              />
            ) : (
              <div className="h-48 animate-pulse rounded-control bg-muted" />
            )}
          </CardContent>
        </Card>

        <div className="grid min-w-0 gap-4 md:grid-cols-2 lg:col-span-2 2xl:col-span-1 2xl:grid-cols-1 2xl:content-start">
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle className="text-base">条件规则</CardTitle>
              <CardDescription>金额大于阈值时要求填写大额说明</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <ConditionBuilder
                value={condition}
                onChange={setCondition}
                fields={[
                  { value: 'amount', label: '报销金额', type: 'number' },
                  { value: 'category', label: '费用类型', type: 'select' },
                  { value: 'expenseDate', label: '发生日期', type: 'date' },
                ]}
              />
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader>
              <CardTitle className="text-base">字段清单</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {(form.data?.definition.fields ?? []).map((field) => (
                <div key={field.code} className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate text-ink">{field.name}</span>
                  <span className="shrink-0 text-ink-3">
                    {FIELD_TYPE_LABEL[field.type] ?? field.type}
                    {field.required ? ' · 必填' : ''}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
