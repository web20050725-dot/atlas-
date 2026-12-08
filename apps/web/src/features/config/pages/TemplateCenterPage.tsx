import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Package, Sparkles } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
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
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [category, setCategory] = useState('全部');

  const install = useMutation({
    mutationFn: (template: TemplatePackage) =>
      configApi.createChangeset({
        title: `${template.installed ? '升级' : '安装'}模板 ${template.name}`,
        operations: [
          {
            type: 'install',
            resource: 'template.package',
            payload: { code: template.code, version: template.version },
          },
        ],
        autoApply: false,
      }),
    onSuccess: (result, template) => {
      setOverrides((prev) => ({ ...prev, [template.id]: !template.installed }));
      toast.success(`变更集 ${result.id} 已创建，配置管理员发布后生效`);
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
        description="企业办公、工厂制造与行业预设以模板包交付；安装/升级先创建变更集，不直接覆盖线上配置。"
        actions={<StatusTag label="演示环境" tone="info" />}
      />

      <div className="flex flex-wrap gap-2">
        {categories.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setCategory(item)}
            className={cn(
              'rounded-full border px-3 py-1 text-xs',
              category === item
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-line bg-surface text-ink-2 hover:bg-muted',
            )}
          >
            {item}
          </button>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((template) => {
          const installed = overrides[template.id] ?? template.installed;
          return (
            <Card key={template.id} className="flex flex-col">
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <span className="grid h-10 w-10 place-items-center rounded-control bg-primary/10 text-primary">
                    <Package className="h-5 w-5" />
                  </span>
                  {installed ? (
                    <StatusTag label="已安装" tone="success" />
                  ) : (
                    <StatusTag label="未安装" tone="neutral" />
                  )}
                </div>
                <CardTitle className="mt-2 text-base">{template.name}</CardTitle>
                <CardDescription>
                  {template.category} · v{template.version}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-3">
                <p className="text-sm leading-6 text-ink-2">{template.description}</p>
                <div className="space-y-1">
                  {template.includes.map((item) => (
                    <p key={item} className="inline-flex items-center gap-1 text-xs text-ink-2">
                      <Check className="h-3.5 w-3.5 text-success" /> {item}
                    </p>
                  ))}
                </div>
                <div className="mt-auto flex justify-end">
                  <Button
                    variant={installed ? 'outline' : 'primary'}
                    disabled={install.isPending}
                    onClick={() => install.mutate({ ...template, installed })}
                  >
                    <Sparkles className="h-4 w-4" />
                    {installed ? '升级模板' : '安装模板'}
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
