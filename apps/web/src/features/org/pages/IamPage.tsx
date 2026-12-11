import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2, ShieldCheck } from 'lucide-react';
import { FormDrawer, StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { orgApi, type IamRole } from '@/features/org/api';
import { queryKeys } from '@/lib/query';

export default function IamPage() {
  const queryClient = useQueryClient();
  const roles = useQuery({ queryKey: queryKeys.org.roles, queryFn: orgApi.roles });
  const catalog = useQuery({
    queryKey: ['iam', 'permission-catalog'],
    queryFn: orgApi.permissionCatalog,
  });
  const [editing, setEditing] = useState<IamRole | null>(null);
  const [selected, setSelected] = useState<string[]>([]);

  const detail = useQuery({
    queryKey: ['iam', 'role', editing?.id],
    queryFn: () => orgApi.roleDetail(editing!.id),
    enabled: Boolean(editing),
  });

  const original = useMemo(
    () => (detail.data?.permissions ?? []).filter((permission) => permission !== '*'),
    [detail.data],
  );

  useEffect(() => {
    if (detail.data) {
      setSelected(original);
    }
  }, [detail.data, original]);

  const save = useMutation({
    mutationFn: () => {
      const grant = selected.filter((permission) => !original.includes(permission));
      const revoke = original.filter((permission) => !selected.includes(permission));
      return configApi.createChangeset({
        title: `调整角色 ${editing?.name ?? ''} 的权限`,
        operations: [
          {
            op: 'role.perm.set',
            roleCode: editing?.code ?? '',
            grant,
            revoke,
          },
        ],
        autoApply: false,
      });
    },
    onSuccess: (result) => {
      toast.success(`变更集 ${result.id} 已创建，等待配置管理员发布`);
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  const permissions = catalog.data ?? [];
  const list = roles.data ?? [];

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

      {roles.isLoading ? (
        <div className="flex items-center gap-2 text-sm text-ink-2">
          <Loader2 className="h-4 w-4 animate-spin" /> 正在加载角色…
        </div>
      ) : roles.isError ? (
        <div className="rounded-control border border-line px-4 py-3 text-sm text-danger">
          角色加载失败：{(roles.error as Error).message}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {list.map((role) => (
            <Card key={role.id}>
              <CardHeader className="flex-row items-start justify-between space-y-0">
                <div>
                  <CardTitle className="text-base">{role.name}</CardTitle>
                  <CardDescription>{role.code}</CardDescription>
                </div>
                <div className="flex items-center gap-1">
                  {role.isBuiltin ? <StatusTag label="内置" tone="info" /> : null}
                  <StatusTag
                    label={role.status === 'active' ? '启用' : role.status}
                    tone={role.status === 'active' ? 'success' : 'neutral'}
                  />
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {role.description ? (
                  <p className="text-sm leading-6 text-ink-2">{role.description}</p>
                ) : null}
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <p className="text-xs text-ink-3">权限码</p>
                    <p className="text-ink">
                      {role.code === 'super_admin' ? '全部' : `${role.permissionCount} 项`}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-ink-3">已授予成员</p>
                    <p className="text-ink">{role.assignmentCount} 人</p>
                  </div>
                </div>
                <Button
                  variant="outline"
                  className="w-full"
                  disabled={role.code === 'super_admin'}
                  title={role.code === 'super_admin' ? '超级管理员固定拥有全部权限' : undefined}
                  onClick={() => {
                    setSelected([]);
                    setEditing(role);
                  }}
                >
                  <ShieldCheck className="h-4 w-4" /> 编辑权限
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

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
            <Button disabled={save.isPending || detail.isLoading} onClick={() => save.mutate()}>
              {save.isPending ? '正在生成…' : '生成变更集'}
            </Button>
          </div>
        }
      >
        {detail.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-ink-2">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在加载角色权限…
          </div>
        ) : detail.isError ? (
          <div className="text-sm text-danger">
            权限加载失败：{(detail.error as Error).message}
          </div>
        ) : (
          <>
            <p className="mb-3 text-xs text-ink-3">
              已选 {selected.length} / {permissions.length} 项，仅提交与当前权限的差异（grant / revoke）。
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {permissions.map((permission) => (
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
          </>
        )}
      </FormDrawer>
    </div>
  );
}
