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
      toast.success(`变更集 ${result.id} 已创建，发布后表单规则生效`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="表单与视图"
        description="左侧切换表单，中间实时预览，右侧配置显示/必填条件；保存只生成变更集。"
        actions={
          <Button disabled={!form.data || save.isPending} onClick={() => save.mutate()}>
            <Save className="h-4 w-4" /> {save.isPending ? '正在生成…' : '保存变更集'}
          </Button>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[220px_1fr_340px]">
        <Card>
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
                  'w-full rounded-control px-3 py-2 text-left text-sm',
                  selected === item.code ? 'bg-primary/10 text-primary' : 'text-ink hover:bg-muted',
                )}
              >
                <p className="font-medium">{item.name}</p>
                <p className="mt-0.5 font-mono text-[10px] text-ink-3">
                  {item.code} · v{item.version}
                </p>
              </button>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{form.data?.definition.name ?? '表单预览'}</CardTitle>
            <CardDescription>预览值不会提交到后端，编辑态由 FormRenderer 接管。</CardDescription>
          </CardHeader>
          <CardContent>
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

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">条件规则</CardTitle>
              <CardDescription>金额大于阈值时要求填写大额说明</CardDescription>
            </CardHeader>
            <CardContent>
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

          <Card>
            <CardHeader>
              <CardTitle className="text-base">字段清单</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {(form.data?.definition.fields ?? []).map((field) => (
                <div key={field.code} className="flex items-center justify-between text-xs">
                  <span className="text-ink">{field.name}</span>
                  <span className="font-mono text-ink-3">
                    {field.type}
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
