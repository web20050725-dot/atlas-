import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bot, MessageSquare, Wrench } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { systemApi } from '@/features/system/api';
import { queryKeys } from '@/lib/query';
import type { AgentProfile } from '@/types/domain';

export default function AgentCenterPage() {
  const queryClient = useQueryClient();
  const agents = useQuery({ queryKey: queryKeys.system.agents, queryFn: systemApi.agents });
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  const toggle = useMutation({
    mutationFn: (agent: AgentProfile) =>
      configApi.createChangeset({
        title: `${agent.status === 'ACTIVE' ? '停用' : '启用'}智能体 ${agent.name}`,
        operations: [
          {
            type: 'update',
            resource: 'agent.profile',
            payload: { id: agent.id, status: agent.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' },
          },
        ],
        autoApply: false,
      }),
    onSuccess: (result, agent) => {
      setOverrides((prev) => ({ ...prev, [agent.id]: agent.status !== 'ACTIVE' }));
      toast.success(`变更集 ${result.id} 已创建`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="智能体中心"
        description="智能体只通过受控工具访问 Atlas 能力；工具权限与启停同样走配置变更集。"
      />

      <div className="rounded-control border border-line bg-muted/40 px-4 py-3 text-xs leading-6 text-ink-2">
        智能体默认最小权限：只能看到被授予的工具与数据范围。对话入口复用 OpenClaw
        微信通道或电脑端浮窗，不另建账号体系。
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {(agents.data ?? []).map((agent) => {
          const active = overrides[agent.id] ?? agent.status === 'ACTIVE';
          return (
            <Card key={agent.id}>
              <CardHeader className="flex-row items-start justify-between space-y-0">
                <span className="grid h-10 w-10 place-items-center rounded-control bg-primary/10 text-primary">
                  <Bot className="h-5 w-5" />
                </span>
                <StatusTag
                  label={active ? '运行中' : '已停用'}
                  tone={active ? 'success' : 'neutral'}
                />
              </CardHeader>
              <CardContent className="space-y-3">
                <div>
                  <CardTitle className="text-base">{agent.name}</CardTitle>
                  <CardDescription className="mt-1 leading-6">{agent.description}</CardDescription>
                </div>
                <div className="flex flex-wrap gap-1">
                  {agent.tools.map((tool) => (
                    <span
                      key={tool}
                      className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-ink-2"
                    >
                      <Wrench className="h-3 w-3" /> {tool}
                    </span>
                  ))}
                </div>
                <div className="flex items-center justify-between text-xs text-ink-3">
                  <span className="inline-flex items-center gap-1">
                    <MessageSquare className="h-3.5 w-3.5" /> {agent.conversations} 次对话
                  </span>
                  <Button
                    size="sm"
                    variant={active ? 'outline' : 'primary'}
                    disabled={toggle.isPending}
                    onClick={() =>
                      toggle.mutate({ ...agent, status: active ? 'ACTIVE' : 'INACTIVE' })
                    }
                  >
                    {active ? '停用' : '启用'}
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
