import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Clock3, PlayCircle, Zap } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
import type { AutomationRule } from '@/types/domain';

export default function AutomationPage() {
  const queryClient = useQueryClient();
  const rules = useQuery({
    queryKey: queryKeys.config.automations,
    queryFn: configApi.automations,
  });
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  const toggle = useMutation({
    mutationFn: (rule: AutomationRule) =>
      configApi.createChangeset({
        title: `${rule.enabled ? '停用' : '启用'}自动化规则 ${rule.name}`,
        operations: [
          {
            type: 'update',
            resource: 'automation.rule',
            payload: { code: rule.code, enabled: !rule.enabled },
          },
        ],
        autoApply: false,
      }),
    onSuccess: (result, rule) => {
      setOverrides((prev) => ({ ...prev, [rule.id]: !rule.enabled }));
      toast.success(`变更集 ${result.id} 已创建`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="自动化规则"
        description="事件触发、条件判断与动作执行全部由 Worker 承载；启停同样走变更集。"
      />

      <div className="grid gap-4 md:grid-cols-2">
        {(rules.data ?? []).map((rule) => {
          const enabled = overrides[rule.id] ?? rule.enabled;
          return (
            <Card key={rule.id}>
              <CardHeader className="flex-row items-start justify-between space-y-0">
                <div className="flex gap-3">
                  <span className="grid h-10 w-10 place-items-center rounded-control bg-primary/10 text-primary">
                    <Zap className="h-5 w-5" />
                  </span>
                  <div>
                    <CardTitle className="text-base">{rule.name}</CardTitle>
                    <CardDescription className="mt-1">触发：{rule.triggerSummary}</CardDescription>
                  </div>
                </div>
                <StatusTag
                  label={enabled ? '启用' : '停用'}
                  tone={enabled ? 'success' : 'neutral'}
                />
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="rounded-control bg-muted px-3 py-2 text-xs leading-5 text-ink-2">
                  <p className="font-medium text-ink">动作</p>
                  <p className="mt-0.5">{rule.actionSummary}</p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
                  <span className="inline-flex items-center gap-1">
                    <Clock3 className="h-3.5 w-3.5" /> 最近执行：{rule.lastRunAt ?? '尚未执行'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <PlayCircle className="h-3.5 w-3.5" /> 成功率 {rule.successRate}%
                  </span>
                </div>
                <div className="flex justify-end">
                  <Button
                    variant={enabled ? 'outline' : 'primary'}
                    disabled={toggle.isPending}
                    onClick={() => toggle.mutate({ ...rule, enabled })}
                  >
                    {enabled ? '停用规则' : '启用规则'}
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
