import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ShieldCheck } from 'lucide-react';
import { FormDrawer, StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { orgApi } from '@/features/org/api';
import { MODULES } from '@/config/modules';
import { queryKeys } from '@/lib/query';
import type { Role } from '@/types/domain';

const dataScopeLabels: Record<string, string> = {
  ALL: '全公司',
  ORG: '本组织',
  ORG_SUBTREE: '本组织及下级',
  DEPT: '本部门',
  DEPT_SUBTREE: '本部门及下级',
  SELF: '仅本人',
};

export default function IamPage() {
  const queryClient = useQueryClient();
  const roles = useQuery({ queryKey: queryKeys.org.roles, queryFn: orgApi.roles });
  const [editing, setEditing] = useState<Role | null>(null);
  const [selected, setSelected] = useState<string[]>([]);

  const permissionCatalog = useMemo(() => {
    const fromModules = MODULES.flatMap((module) => module.children.map((item) => item.permission));
    return Array.from(new Set([...fromModules, 'config:changeset:create', 'audit:log:read']));
  }, []);

  const save = useMutation({
    mutationFn: () =>
      configApi.createChangeset({
        title: `调整角色 ${editing?.name ?? ''} 的权限`,
        operations: [
          {
            type: 'update',
            resource: 'iam.role',
            payload: { code: editing?.code, permissions: selected },
          },
        ],
        autoApply: false,
      }),
    onSuccess: (result) => {
      toast.success(`变更集 ${result.id} 已创建，等待配置管理员发布`);
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="角色与权限"
        description="角色绑定权限码和数据范围；任何权限调整都先形成变更集，不直接改线上配置。"
      />

      <div className="rounded-control border border-line bg-muted/40 px-4 py-3 text-xs leading-6 text-ink-2">
        权限模型为 RBAC +
        数据范围。服务端做最终鉴权，前端菜单与路由守卫只负责减少误操作，不能替代后端校验。
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {(roles.data ?? []).map((role) => (
          <Card key={role.id}>
            <CardHeader className="flex-row items-start justify-between space-y-0">
              <div>
                <CardTitle className="text-base">{role.name}</CardTitle>
                <CardDescription>{role.code}</CardDescription>
              </div>
              <StatusTag label="启用" tone="success" />
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-ink-3">数据范围</span>
                <span className="text-ink">
                  {dataScopeLabels[role.dataScope] ?? role.dataScope}
                </span>
              </div>
              <div>
                <p className="mb-1 text-xs text-ink-3">权限码（{role.permissions.length}）</p>
                <div className="flex flex-wrap gap-1">
                  {role.permissions.slice(0, 4).map((permission) => (
                    <code
                      key={permission}
                      className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-ink-2"
                    >
                      {permission}
                    </code>
                  ))}
                  {role.permissions.length > 4 ? (
                    <span className="text-[11px] text-ink-3">+{role.permissions.length - 4}</span>
                  ) : null}
                </div>
              </div>
              <Button
                variant="outline"
                className="w-full"
                onClick={() => {
                  setEditing(role);
                  setSelected(role.permissions);
                }}
              >
                <ShieldCheck className="h-4 w-4" /> 编辑权限
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>

      <FormDrawer
        open={Boolean(editing)}
        title={`编辑权限 · ${editing?.name ?? ''}`}
        description="保存后生成 DRAFT 变更集，由配置管理员发布后生效。"
        width="lg"
        onClose={() => setEditing(null)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button
              disabled={save.isPending || selected.length === 0}
              onClick={() => save.mutate()}
            >
              {save.isPending ? '正在生成…' : '生成变更集'}
            </Button>
          </div>
        }
      >
        <div className="grid gap-2 sm:grid-cols-2">
          {permissionCatalog.map((permission) => (
            <label
              key={permission}
              className="flex items-center gap-2 rounded-control border border-line px-3 py-2 text-xs"
            >
              <input
                type="checkbox"
                checked={selected.includes(permission)}
                onChange={(event) =>
                  setSelected((prev) =>
                    event.target.checked
                      ? [...prev, permission]
                      : prev.filter((item) => item !== permission),
                  )
                }
              />
              <code className="text-ink-2">{permission}</code>
            </label>
          ))}
        </div>
      </FormDrawer>
    </div>
  );
}
