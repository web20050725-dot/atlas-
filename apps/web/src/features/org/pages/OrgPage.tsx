import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Archive,
  Building2,
  ChevronDown,
  ChevronRight,
  Factory,
  Network,
  Pencil,
  Plus,
  Users,
} from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  Select,
  StatusTag,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { configApi } from '@/features/config/api';
import { orgApi } from '@/features/org/api';
import { queryKeys } from '@/lib/query';
import type { OrgUnit } from '@/types/domain';
import { cn } from '@/lib/utils';

type OrgTypeMeta = {
  label: string;
  icon: typeof Building2;
  tone: 'info' | 'success' | 'neutral' | 'warning';
};

const typeMeta: Record<string, OrgTypeMeta> = {
  group: { label: '集团', icon: Building2, tone: 'info' },
  company: { label: '公司', icon: Building2, tone: 'info' },
  factory: { label: '工厂', icon: Factory, tone: 'success' },
  dept: { label: '部门', icon: Network, tone: 'neutral' },
  department: { label: '部门', icon: Network, tone: 'neutral' },
  workshop: { label: '车间', icon: Factory, tone: 'success' },
  line: { label: '产线', icon: Network, tone: 'neutral' },
  team: { label: '班组', icon: Users, tone: 'warning' },
  station: { label: '工位', icon: Users, tone: 'warning' },
  warehouse: { label: '仓库', icon: Building2, tone: 'neutral' },
};

const CREATABLE_ORG_TYPES = [
  { value: 'dept', label: '部门' },
  { value: 'workshop', label: '车间' },
  { value: 'line', label: '产线' },
  { value: 'team', label: '班组' },
  { value: 'warehouse', label: '仓库' },
  { value: 'factory', label: '工厂' },
] as const;

const fallbackMeta: OrgTypeMeta = { label: '组织', icon: Building2, tone: 'neutral' };

function metaOf(type: string | undefined): OrgTypeMeta {
  if (!type) return fallbackMeta;
  return typeMeta[type] ?? fallbackMeta;
}

function makeOrgCode(typeCode: string): string {
  return `${typeCode}_${Date.now().toString(36).slice(-5)}`;
}

function OrgNode({
  node,
  units,
  depth,
  selectedId,
  collapsedIds,
  onToggleCollapse,
  onSelect,
}: {
  node: OrgUnit;
  units: OrgUnit[];
  depth: number;
  selectedId: string;
  collapsedIds: Set<string>;
  onToggleCollapse: (id: string) => void;
  onSelect: (unit: OrgUnit) => void;
}) {
  const meta = metaOf(node.type);
  const Icon = meta.icon;
  const children = units.filter((unit) => unit.parentId === node.id);
  const hasChildren = children.length > 0;
  const isCollapsed = collapsedIds.has(node.id);

  return (
    <div>
      <div
        style={{ paddingLeft: `${depth * 16 + 6}px` }}
        className={cn(
          'flex w-full items-center gap-1 rounded-control py-1.5 pr-2 text-sm transition-colors',
          selectedId === node.id ? 'bg-primary/10 text-primary' : 'text-ink hover:bg-muted',
        )}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-label={isCollapsed ? '展开下级组织' : '收起下级组织'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse(node.id);
            }}
            className="grid h-5 w-5 shrink-0 place-items-center rounded text-ink-3 hover:bg-muted hover:text-ink"
          >
            {isCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        ) : (
          <span className="h-5 w-5 shrink-0" />
        )}
        <button
          type="button"
          onClick={() => onSelect(node)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          <span className="num text-xs text-ink-3">{node.headcount}</span>
        </button>
      </div>
      {hasChildren &&
        !isCollapsed &&
        children.map((child) => (
          <OrgNode
            key={child.id}
            node={child}
            units={units}
            depth={depth + 1}
            selectedId={selectedId}
            collapsedIds={collapsedIds}
            onToggleCollapse={onToggleCollapse}
            onSelect={onSelect}
          />
        ))}
    </div>
  );
}

export default function OrgPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const units = useQuery({ queryKey: queryKeys.org.units, queryFn: orgApi.units });
  const people = useQuery({ queryKey: queryKeys.org.people({}), queryFn: () => orgApi.people({}) });

  const [treeSearch, setTreeSearch] = useState('');
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [archiveConfirmUnit, setArchiveConfirmUnit] = useState<OrgUnit | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newType, setNewType] = useState<string>('dept');
  const [newParentCode, setNewParentCode] = useState('');
  const [newLeaderId, setNewLeaderId] = useState('');

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editLeaderId, setEditLeaderId] = useState('');

  const allUnits = useMemo(() => units.data ?? [], [units.data]);
  const kw = treeSearch.trim().toLowerCase();
  const filteredUnits = useMemo(
    () => (kw ? allUnits.filter((u) => u.name.toLowerCase().includes(kw) || u.code.toLowerCase().includes(kw)) : allUnits),
    [allUnits, kw],
  );
  const roots = allUnits.filter((unit) => !unit.parentId);
  const selectedId = searchParams.get('unit');
  const selected = allUnits.find((unit) => unit.id === selectedId) ?? null;
  const current = selected ?? roots[0] ?? null;

  const selectUnit = (unit: OrgUnit) => {
    const next = new URLSearchParams(searchParams);
    next.set('unit', unit.id);
    setSearchParams(next, { replace: true });
  };
  const children = current ? allUnits.filter((unit) => unit.parentId === current.id) : [];

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openCreateDrawer = (parent?: OrgUnit | null) => {
    setNewName('');
    setNewType('workshop');
    setNewCode(makeOrgCode('workshop'));
    setNewParentCode(parent?.code ?? current?.code ?? '');
    setNewLeaderId('');
    setCreateOpen(true);
  };

  const openEditDrawer = (unit: OrgUnit) => {
    setEditName(unit.name);
    const matchedLeader = (people.data ?? []).find((p) => p.name === unit.leaderName);
    setEditLeaderId(matchedLeader?.id ?? '');
    setEditOpen(true);
  };

  const createMutation = useMutation({
    mutationFn: async (publishNow: boolean) => {
      const code = newCode.trim() || makeOrgCode(newType);
      const name = newName.trim();
      if (!name) throw new Error('请输入组织或车间名称');
      const created = await configApi.createChangeset({
        title: `新增${metaOf(newType).label}「${name}」`,
        operations: [
          {
            op: 'org.unit.create',
            code,
            name,
            typeCode: newType,
            ...(newParentCode ? { parentCode: newParentCode } : {}),
            ...(newLeaderId ? { leaderId: newLeaderId } : {}),
          },
        ],
        autoApply: false,
      });
      if (publishNow) {
        await configApi.applyChangeset(created.id);
      }
      return { publishNow, name };
    },
    onSuccess: ({ publishNow, name }) => {
      toast.success(
        publishNow
          ? `已新增并发布「${name}」，组织架构已实时更新`
          : `已保存新增「${name}」草稿，可在「配置版本」确认发布`,
      );
      setCreateOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.org.units });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : '保存失败，请重试'),
  });

  const editMutation = useMutation({
    mutationFn: async (publishNow: boolean) => {
      if (!current) throw new Error('请先选择要编辑的组织');
      const name = editName.trim();
      if (!name) throw new Error('组织名称不能为空');
      const created = await configApi.createChangeset({
        title: `修改组织「${name}」信息`,
        operations: [
          {
            op: 'org.unit.update',
            code: current.code,
            patch: {
              name,
              ...(editLeaderId ? { leaderId: editLeaderId } : {}),
            },
          },
        ],
        autoApply: false,
      });
      if (publishNow) {
        await configApi.applyChangeset(created.id);
      }
      return { publishNow, name };
    },
    onSuccess: ({ publishNow, name }) => {
      toast.success(
        publishNow ? `已更新并发布「${name}」` : `已保存「${name}」修改草稿，发布后生效`,
      );
      setEditOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.org.units });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : '更新失败，请重试'),
  });

  const archiveMutation = useMutation({
    mutationFn: async (unit: OrgUnit) => {
      const created = await configApi.createChangeset({
        title: `停用组织「${unit.name}」`,
        operations: [{ op: 'org.unit.archive', code: unit.code }],
        autoApply: false,
      });
      await configApi.applyChangeset(created.id);
      return unit.name;
    },
    onSuccess: (name) => {
      toast.success(`已停用「${name}」，如需恢复可在「配置版本」一键撤回`);
      setArchiveConfirmUnit(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.org.units });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : '停用失败，请重试'),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="组织架构"
        description="维护公司、工厂、部门、车间与班组结构；支持直接新增、编辑负责人与版本化撤回。"
        actions={
          <Button onClick={() => openCreateDrawer(current)}>
            <Plus className="h-4 w-4" /> 新增下级组织
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>组织树</CardTitle>
            <CardDescription>
              共 <span className="num">{allUnits.length}</span> 个组织节点
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Input
              aria-label="搜索组织节点"
              placeholder="搜索部门、车间名称或编码…"
              value={treeSearch}
              onChange={(e) => setTreeSearch(e.target.value)}
            />
            {units.isLoading ? (
              <div className="space-y-2">
                {[0, 1, 2, 3].map((item) => (
                  <div key={item} className="h-8 animate-pulse rounded-control bg-muted" />
                ))}
              </div>
            ) : kw ? (
              <div className="space-y-1">
                {filteredUnits.map((unit) => {
                  const Icon = metaOf(unit.type).icon;
                  return (
                    <button
                      key={unit.id}
                      type="button"
                      onClick={() => selectUnit(unit)}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-control px-2.5 py-2 text-left text-sm transition-colors',
                        current?.id === unit.id ? 'bg-primary/10 text-primary' : 'text-ink hover:bg-muted',
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{unit.name}</span>
                      <span className="num text-xs text-ink-3">{unit.headcount}</span>
                    </button>
                  );
                })}
                {filteredUnits.length === 0 && <p className="py-3 text-center text-xs text-ink-3">无匹配组织节点</p>}
              </div>
            ) : (
              <div className="space-y-0.5">
                {roots.map((root) => (
                  <OrgNode
                    key={root.id}
                    node={root}
                    units={allUnits}
                    depth={0}
                    selectedId={current?.id ?? ''}
                    collapsedIds={collapsedIds}
                    onToggleCollapse={toggleCollapse}
                    onSelect={selectUnit}
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {current ? (
          <Card>
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
              <div>
                <div className="flex items-center gap-2">
                  <CardTitle>{current.name}</CardTitle>
                  <StatusTag label={metaOf(current.type).label} tone={metaOf(current.type).tone} />
                </div>
                <CardDescription className="mt-1">
                  负责人：{current.leaderName || '暂未指定'} · 编码 <span className="num">{current.code}</span>
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => openEditDrawer(current)}>
                  <Pencil className="h-3.5 w-3.5" /> 编辑名称/负责人
                </Button>
                <Button size="sm" variant="outline" onClick={() => openCreateDrawer(current)}>
                  <Plus className="h-3.5 w-3.5" /> 添加下级
                </Button>
                {current.parentId && current.status === 'ACTIVE' ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={archiveMutation.isPending}
                    onClick={() => setArchiveConfirmUnit(current)}
                  >
                    <Archive className="h-3.5 w-3.5" /> 停用
                  </Button>
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-line bg-muted/45 p-3">
                  <p className="text-xs text-ink-3">在编人数</p>
                  <p className="num mt-1 text-2xl font-semibold text-ink">{current.headcount}</p>
                </div>
                <div className="rounded-xl border border-line bg-muted/45 p-3">
                  <p className="text-xs text-ink-3">下级组织</p>
                  <p className="num mt-1 text-2xl font-semibold text-ink">{children.length}</p>
                </div>
                <div className="rounded-xl border border-line bg-muted/45 p-3">
                  <p className="text-xs text-ink-3">组织状态</p>
                  <div className="mt-1.5">
                    <StatusTag
                      tone={current.status === 'ACTIVE' ? 'success' : 'neutral'}
                      label={current.status === 'ACTIVE' ? '启用' : '停用'}
                    />
                  </div>
                </div>
              </div>

              <div>
                <h3 className="mb-2 text-sm font-medium text-ink">下级组织</h3>
                {children.length ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {children.map((child) => (
                      <button
                        key={child.id}
                        type="button"
                        onClick={() => selectUnit(child)}
                        className="flex items-center justify-between rounded-control border border-line bg-surface px-3 py-2 text-left text-sm transition hover:bg-muted"
                      >
                        <span>{child.name}</span>
                        <span className="num text-xs text-ink-3">{child.headcount} 人</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-ink-3">
                    当前为末级组织，可点击上方「添加下级」继续细分为车间、产线或班组。
                  </p>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-sm font-medium text-ink">组织说明</h3>
                <p className="text-sm leading-6 text-ink-2">
                  {metaOf(current.type).label}节点，当前在编 {current.headcount} 人。人员任职、审批中的「部门负责人」与数据可见范围都以该节点为边界。
                </p>
              </div>
            </CardContent>
          </Card>
        ) : null}
      </div>

      <FormDrawer
        open={createOpen}
        title="新增下级组织 / 车间"
        description="支持直接发布立即生效，也可先保存草稿到「配置版本」统一复核。"
        onClose={() => setCreateOpen(false)}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              variant="secondary"
              disabled={!newName.trim() || createMutation.isPending}
              onClick={() => createMutation.mutate(false)}
            >
              仅存草稿
            </Button>
            <Button
              disabled={!newName.trim() || createMutation.isPending}
              onClick={() => createMutation.mutate(true)}
            >
              {createMutation.isPending ? '正在保存…' : '保存并发布'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="上级组织">
            <Select aria-label="上级组织" value={newParentCode} onChange={(e) => setNewParentCode(e.target.value)}>
              <option value="">顶级组织</option>
              {allUnits.map((unit) => (
                <option key={unit.id} value={unit.code}>
                  {unit.name}（{metaOf(unit.type).label}）
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="组织类型">
            <Select
              aria-label="组织类型"
              value={newType}
              onChange={(e) => {
                setNewType(e.target.value);
                setNewCode(makeOrgCode(e.target.value));
              }}
            >
              {CREATABLE_ORG_TYPES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="组织 / 车间名称" required>
            <Input
              aria-label="组织名称"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="例如：喷涂车间、华东销售部"
            />
          </FormField>
          <FormField label="负责人（可选）">
            <Select aria-label="组织负责人" value={newLeaderId} onChange={(e) => setNewLeaderId(e.target.value)}>
              <option value="">暂不指定</option>
              {(people.data ?? []).map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}（{person.employeeNo}）
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="唯一标识" hint="系统自动生成，可按需调整">
            <Input
              aria-label="组织标识"
              className="num"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
            />
          </FormField>
        </div>
      </FormDrawer>

      <FormDrawer
        open={editOpen}
        title={`编辑组织 · ${current?.name ?? ''}`}
        description="修改名称或负责人后立即生效，并在配置版本中留痕。"
        onClose={() => setEditOpen(false)}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!editName.trim() || editMutation.isPending}
              onClick={() => editMutation.mutate(true)}
            >
              {editMutation.isPending ? '正在更新…' : '保存并发布'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="组织名称" required>
            <Input
              aria-label="编辑组织名称"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
            />
          </FormField>
          <FormField label="负责人">
            <Select
              aria-label="编辑组织负责人"
              value={editLeaderId}
              onChange={(e) => setEditLeaderId(e.target.value)}
            >
              <option value="">保持不变 / 暂不指定</option>
              {(people.data ?? []).map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}（{person.employeeNo}）
                </option>
              ))}
            </Select>
          </FormField>
        </div>
      </FormDrawer>

      <ConfirmDialog
        open={Boolean(archiveConfirmUnit)}
        title="确认停用组织节点"
        description={
          archiveConfirmUnit
            ? `停用「${archiveConfirmUnit.name}」将立即生效并记录到配置版本，停用后审批流与人员分配将不再显示该节点。如需恢复可在「配置版本」一键撤回。`
            : ''
        }
        tone="danger"
        confirmLabel="确认停用"
        loading={archiveMutation.isPending}
        onClose={() => setArchiveConfirmUnit(null)}
        onConfirm={() => {
          if (archiveConfirmUnit) archiveMutation.mutate(archiveConfirmUnit);
        }}
      />
    </div>
  );
}
