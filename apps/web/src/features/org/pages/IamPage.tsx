import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2, ShieldCheck } from 'lucide-react';
import { Button, FormDrawer, Input, PageHeader, StatusTag } from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
  obj: '业务单据',
  expense_reimbursement: '费用报销单',
  office_expense: '费用报销单',
  office_leave: '请假申请',
  office_purchase_req: '采购申请',
  purchase_order: '采购订单',
  mfg_production_report: '生产报工',
  production_work_order: '生产工单',
};

function groupKeyOf(code: string): string {
  const parts = code.split(':');
  return parts[0] || 'other';
}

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
  const [permSearch, setPermSearch] = useState('');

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

  const permissions = useMemo(() => catalog.data ?? [], [catalog.data]);
  const list = roles.data ?? [];

  /* 按模块分组并支持关键词搜索 */
  const groupedPermissions = useMemo(() => {
    const kw = permSearch.trim().toLowerCase();
    const map = new Map<string, string[]>();
    for (const perm of permissions) {
      const label = labelForPermission(perm);
      if (kw && !label.toLowerCase().includes(kw) && !perm.toLowerCase().includes(kw)) {
        continue;
      }
      const key = groupKeyOf(perm);
      map.set(key, [...(map.get(key) ?? []), perm]);
    }
    return Array.from(map.entries()).map(([key, items]) => ({
      key,
      label: PERM_MODULE_LABELS[key] ?? key,
      items,
    }));
  }, [permissions, permSearch]);

  const toggleGroup = (items: string[]) => {
    const allChecked = items.every((p) => selected.includes(p));
    setSelected((prev) =>
      allChecked
        ? prev.filter((p) => !items.includes(p))
        : Array.from(new Set([...prev, ...items])),
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="角色与权限"
        description="管理不同角色可见的功能与数据范围；保存后进入配置版本审核发布，防止误改影响全员。"
      />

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
                  <CardTitle>{role.name}</CardTitle>
                  <CardDescription className="num">{role.code}</CardDescription>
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
                    <p className="text-xs text-ink-3">授权项</p>
                    <p className="num font-medium text-ink">
                      {role.code === 'super_admin' ? '全部' : `${role.permissionCount} 项`}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-ink-3">已授予成员</p>
                    <p className="num font-medium text-ink">{role.assignmentCount} 人</p>
                  </div>
                </div>
                <Button
                  variant="outline"
                  className="w-full"
                  disabled={role.code === 'super_admin'}
                  title={role.code === 'super_admin' ? '超级管理员固定拥有全部权限' : undefined}
                  onClick={() => {
                    setSelected([]);
                    setPermSearch('');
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
        description="按业务模块勾选权限，保存后会生成待发布草稿并在发布后立即生效。"
        width="lg"
        onClose={() => setEditing(null)}
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="num text-xs text-ink-3">
              已选 {selected.length} / {permissions.length} 项
            </span>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => setEditing(null)}>
                取消
              </Button>
              <Button disabled={save.isPending || detail.isLoading} onClick={() => save.mutate()}>
                {save.isPending ? '正在保存…' : '保存修改草稿'}
              </Button>
            </div>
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
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="搜索权限项"
                className="flex-1"
                placeholder="搜索模块或权限名称…"
                value={permSearch}
                onChange={(e) => setPermSearch(e.target.value)}
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSelected(permissions)}
              >
                全选
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
                清空
              </Button>
            </div>

            <div className="space-y-3">
              {groupedPermissions.map((group) => {
                const allChecked = group.items.every((p) => selected.includes(p));
                return (
                  <div key={group.key} className="space-y-2 rounded-xl border border-line bg-muted/40 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-semibold text-ink">
                        {group.label}（<span className="num">{group.items.length}</span>）
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleGroup(group.items)}
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        {allChecked ? '取消本组' : '全选本组'}
                      </button>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {group.items.map((permission) => {
                        const checked = selected.includes(permission);
                        return (
                          <label
                            key={permission}
                            className={`flex cursor-pointer items-start gap-2 rounded-control border px-3 py-2 text-xs transition ${
                              checked
                                ? 'border-primary/40 bg-primary/8 text-ink'
                                : 'border-line bg-surface text-ink-2 hover:bg-muted'
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={checked}
                              onChange={(event) =>
                                setSelected((prev) =>
                                  event.target.checked
                                    ? [...prev, permission]
                                    : prev.filter((item) => item !== permission),
                                )
                              }
                            />
                            <span className="min-w-0">
                              <span className="block font-medium text-ink">
                                {labelForPermission(permission)}
                              </span>
                              <span className="num block truncate text-xs text-ink-3">{permission}</span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {groupedPermissions.length === 0 && (
                <p className="py-6 text-center text-sm text-ink-3">没有匹配的权限项</p>
              )}
            </div>
          </div>
        )}
      </FormDrawer>
    </div>
  );
}
