import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Package, Sparkles } from 'lucide-react';
import { Button, PageHeader, StatusTag } from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
import type { TemplatePackage } from '@/types/domain';
import { cn } from '@/lib/utils';

export default function TemplateCenterPage() {
  const queryClient = useQueryClient();
  const templates = useQuery({
    queryKey: queryKeys.config.templates,
    queryFn: configApi.templates,
  });
  /* 仅记录本次会话已生成待发布草稿的模板 ID，绝不反转已安装状态 */
  const [draftedIds, setDraftedIds] = useState<Record<string, string>>({});
  const [category, setCategory] = useState('全部');

  const install = useMutation({
    mutationFn: (template: TemplatePackage) =>
      template.installed
        ? configApi.upgradeTemplate(template.code)
        : configApi.installTemplate(template.code),
    onSuccess: (result, template) => {
      setDraftedIds((prev) => ({ ...prev, [template.id]: result.id }));
      toast.success(
        `${template.installed ? '升级' : '安装'}变更集 ${result.id} 已创建，请在「配置版本」确认发布`,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  const categories = [
    '全部',
    ...Array.from(new Set((templates.data ?? []).map((item) => item.category))),
  ];
  const rows = (templates.data ?? []).filter(
    (item) => category === '全部' || item.category === category,
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="模板中心"
        description="企业办公、工厂制造与行业预设以模板包交付；安装或升级均先生成变更集，不直接覆盖线上配置。"
      />

      <div className="inline-flex flex-wrap rounded-control border border-line bg-muted/60 p-1">
        {categories.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setCategory(item)}
            className={cn(
              'rounded-md px-3 py-1.5 text-[13px] font-medium transition',
              category === item ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink',
            )}
          >
            {item}
          </button>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((template) => {
          const pendingChangesetId = draftedIds[template.id];
          return (
            <Card key={template.id} className="flex flex-col">
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <span className="grid h-10 w-10 place-items-center rounded-xl bg-primary/10 text-primary">
                    <Package className="h-5 w-5" />
                  </span>
                  <div className="flex items-center gap-1.5">
                    {pendingChangesetId ? <StatusTag label="有待发布变更" tone="warning" /> : null}
                    <StatusTag
                      label={template.installed ? '已安装' : '未安装'}
                      tone={template.installed ? 'success' : 'neutral'}
                    />
                  </div>
                </div>
                <CardTitle className="mt-2">{template.name}</CardTitle>
                <CardDescription>
                  {template.category} · <span className="num">v{template.version}</span>
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-3">
                <p className="text-sm leading-6 text-ink-2">{template.description}</p>
                <ul className="space-y-1.5">
                  {template.includes.map((item) => (
                    <li key={item} className="flex items-center gap-1.5 text-xs text-ink-2">
                      <Check className="h-3.5 w-3.5 shrink-0 text-success" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-auto flex justify-end pt-2">
                  <Button
                    variant={template.installed ? 'outline' : 'primary'}
                    disabled={install.isPending}
                    onClick={() => install.mutate(template)}
                  >
                    <Sparkles className="h-4 w-4" />
                    {template.installed ? '升级模板' : '安装模板'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
