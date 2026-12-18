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
import { humanizeErrorMessage } from '@/lib/http';
import { queryKeys } from '@/lib/query';

const PERM_ACTION_LABELS: Record<string, string> = {
  '*': '全部权限',
  read: '查看',
  write: '编辑/写入',
  create: '发起/新增',
  update: '修改',
  delete: '删除',
  approve: '审批',
  manage: '管理',
  export: '导出',
  apply: '发布',
};

const PERM_MODULE_LABELS: Record<string, string> = {
  system: '系统设置',
  org: '组织架构',
  people: '人员与任职',
  iam: '角色与权限',
  meta: '单据与表单',
  flow: '审批流程',
  config: '系统配置',
  template: '行业功能包',
  agent: '智能体助手',
  kb: '公司制度库',
  report: '数据报表',
  inventory: '库存管理',
  crm: '客户与销售',
  hr: '考勤与绩效',
  collab: '协同办公',
  mcp: '外部扩展网关',
  expense_reimbursement: '费用报销单',
  office_expense: '费用报销单',
  office_leave: '请假申请',
  office_purchase_req: '采购申请',
  purchase_order: '采购订单',
  mfg_production_report: '生产报工',
  production_work_order: '生产工单',
};

function labelForPermission(code: string): string {
  if (code === '*') return '全部系统权限';
  const parts = code.split(':');
  if (parts[0] === 'obj' && parts.length >= 3) {
    const objName = PERM_MODULE_LABELS[parts[1] ?? ''] ?? parts[1];
    const action = PERM_ACTION_LABELS[parts[2] ?? ''] ?? parts[2];
    return `${objName} · ${action}`;
  }
  const mod = PERM_MODULE_LABELS[parts[0] ?? ''] ?? parts[0];
  const last = parts[parts.length - 1] ?? '';
  const action = PERM_ACTION_LABELS[last] ?? last;
  return parts.length >= 2 ? `${mod} · ${action}` : code;
}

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
    queryFn: () => orgApi.roleDetail(editing?.id ?? ''),
    enabled: Boolean(editing?.id),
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
      toast.success(`权限修改草稿（${result.id}）已保存，确认发布后立即生效`);
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(humanizeErrorMessage(error.message)),
  });

  const permissions = catalog.data ?? [];
  const list = roles.data ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="角色与权限"
        description="管理不同角色可见的功能与数据范围；保存后需确认发布才生效，避免误改影响全员。"
      />

      <div className="rounded-control border border-line bg-muted/40 px-4 py-3 text-xs leading-6 text-ink-2">
        权限由服务端统一把关：每个角色分别控制可用功能和可见数据范围，调整后会先存为待发布修改。
      </div>

      {roles.isLoading ? (
        <div className="flex items-center gap-2 text-sm text-ink-2">
          <Loader2 className="h-4 w-4 animate-spin" /> 正在加载角色…
        </div>
      ) : roles.isError ? (
        <div className="rounded-control border border-line px-4 py-3 text-sm text-danger">
          角色列表加载失败，请刷新重试或联系管理员。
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
        description="保存后会生成待发布修改，确认发布后权限立即生效。"
        width="lg"
        onClose={() => setEditing(null)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button disabled={save.isPending || detail.isLoading} onClick={() => save.mutate()}>
              {save.isPending ? '正在保存…' : '保存修改草稿'}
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
            权限加载失败：{humanizeErrorMessage((detail.error as Error)?.message)}
          </div>
        ) : (
          <>
            <p className="mb-3 text-xs text-ink-3">
              已勾选 {selected.length} / {permissions.length} 项权限，保存时会自动对比并仅提交有变动的项。
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {permissions.map((permission) => (
                <label
                  key={permission}
                  className="flex items-start gap-2 rounded-control border border-line px-3 py-2 text-xs"
                >
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={selected.includes(permission)}
                    onChange={(event) =>
                      setSelected((prev) =>
                        event.target.checked
                          ? [...prev, permission]
                          : prev.filter((item) => item !== permission),
                      )
                    }
                  />
                  <span className="min-w-0">
                    <span className="block font-medium text-ink">{labelForPermission(permission)}</span>
                    <span className="block truncate text-[10px] text-ink-3">{permission}</span>
                  </span>
                </label>
              ))}
            </div>
          </>
        )}
      </FormDrawer>
    </div>
  );
}
