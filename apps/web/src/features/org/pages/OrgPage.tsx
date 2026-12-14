import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Building2, ChevronDown, Factory, Network, Users } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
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

/** 未知类型兜底，避免后端新增组织类型时整页白屏。 */
const fallbackMeta: OrgTypeMeta = { label: '组织', icon: Building2, tone: 'neutral' };

function metaOf(type: string | undefined): OrgTypeMeta {
  if (!type) return fallbackMeta;
  return typeMeta[type] ?? fallbackMeta;
}

function OrgNode({
  node,
  units,
  depth,
  selectedId,
  onSelect,
}: {
  node: OrgUnit;
  units: OrgUnit[];
  depth: number;
  selectedId: string;
  onSelect: (unit: OrgUnit) => void;
}) {
  const meta = metaOf(node.type);
  const Icon = meta.icon;
  const children = units.filter((unit) => unit.parentId === node.id);

  return (
    <div>
      <button
        type="button"
        onClick={() => onSelect(node)}
        style={{ paddingLeft: `${depth * 18 + 10}px` }}
        className={cn(
          'flex w-full items-center gap-2 rounded-control py-2 pr-2 text-left text-sm transition-colors',
          selectedId === node.id ? 'bg-primary/10 text-primary' : 'text-ink hover:bg-muted',
        )}
      >
        {depth > 0 ? <ChevronDown className="h-3.5 w-3.5 -rotate-90 text-ink-3" /> : null}
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        <span className="text-xs text-ink-3">{node.headcount}</span>
      </button>
      {children.map((child) => (
        <OrgNode
          key={child.id}
          node={child}
          units={units}
          depth={depth + 1}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

export default function OrgPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const units = useQuery({ queryKey: queryKeys.org.units, queryFn: orgApi.units });

  const roots = (units.data ?? []).filter((unit) => !unit.parentId);
  const selectedId = searchParams.get('unit');
  const selected = (units.data ?? []).find((unit) => unit.id === selectedId) ?? null;
  const current = selected ?? roots[0] ?? null;
  const selectUnit = (unit: OrgUnit) => {
    const next = new URLSearchParams(searchParams);
    next.set('unit', unit.id);
    setSearchParams(next, { replace: true });
  };
  const children = current ? (units.data ?? []).filter((unit) => unit.parentId === current.id) : [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="组织架构"
        description="公司、工厂、部门、班组统一建模；人员任职与数据范围都挂在这棵树上。"
      />

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>组织树</CardTitle>
            <CardDescription>{units.data?.length ?? 0} 个组织节点</CardDescription>
          </CardHeader>
          <CardContent>
            {units.isLoading ? (
              <div className="space-y-2">
                {[0, 1, 2, 3].map((item) => (
                  <div key={item} className="h-8 animate-pulse rounded-control bg-muted" />
                ))}
              </div>
            ) : (
              <div className="space-y-0.5">
                {roots.map((root) => (
                  <OrgNode
                    key={root.id}
                    node={root}
                    units={units.data ?? []}
                    depth={0}
                    selectedId={current?.id ?? ''}
                    onSelect={selectUnit}
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {current ? (
          <Card>
            <CardHeader className="flex-row items-start justify-between space-y-0">
              <div>
                <CardTitle>{current.name}</CardTitle>
                <CardDescription>
                  {current.code} · 负责人 {current.leaderName || '未指定'}
                </CardDescription>
              </div>
              <StatusTag label={metaOf(current.type).label} tone={metaOf(current.type).tone} />
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-control bg-muted p-3">
                  <p className="text-xs text-ink-3">在编人数</p>
                  <p className="mt-1 text-2xl font-semibold text-ink num">{current.headcount}</p>
                </div>
                <div className="rounded-control bg-muted p-3">
                  <p className="text-xs text-ink-3">下级组织</p>
                  <p className="mt-1 text-2xl font-semibold text-ink num">{children.length}</p>
                </div>
                <div className="rounded-control bg-muted p-3">
                  <p className="text-xs text-ink-3">组织状态</p>
                  <p className="mt-1 text-sm font-medium text-ink">
                    {current.status === 'ACTIVE' ? '启用' : '停用'}
                  </p>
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
                        className="flex items-center justify-between rounded-control border border-line px-3 py-2 text-left text-sm hover:bg-muted"
                      >
                        <span>{child.name}</span>
                        <span className="text-xs text-ink-3">{child.headcount} 人</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-ink-3">当前为末级组织。</p>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-sm font-medium text-ink">组织说明</h3>
                <p className="text-sm leading-6 text-ink-2">
                  {metaOf(current.type).label}节点，编码 {current.code}，当前在编{' '}
                  {current.headcount} 人。 下级组织、人员任职与数据范围都以此节点为边界。
                </p>
              </div>
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
