import { ArrowUpRight, ClipboardList, Clock3, Users } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { StatusTag } from '@/components/domain/status-tag';

const metrics = [
  { label: '待我审批', value: '0', hint: '审批流接入后显示', icon: ClipboardList },
  { label: '今日待办', value: '0', hint: '待办中心接入后显示', icon: Clock3 },
  { label: '活跃成员', value: '1', hint: '演示账号', icon: Users },
];

export default function DashboardPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="工作台"
        description="Atlas 底座已就绪。下面展示的是 WP-01 脚手架状态，业务数据会随模块接入逐步出现。"
      />

      <div className="grid gap-4 md:grid-cols-3">
        {metrics.map((metric) => {
          const Icon = metric.icon;
          return (
            <Card key={metric.label}>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardDescription>{metric.label}</CardDescription>
                  <CardTitle className="mt-2 text-3xl num">{metric.value}</CardTitle>
                </div>
                <span className="grid h-10 w-10 place-items-center rounded-control bg-muted text-ink-2">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
              </CardHeader>
              <CardContent>
                <p className="text-xs text-ink-3">{metric.hint}</p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.4fr_0.6fr]">
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle>当前阶段：M1 · 底座与内核</CardTitle>
              <CardDescription className="mt-1">
                WP-01 负责 monorepo、服务端健康检查、电脑端 React 脚手架与本地基础设施。
              </CardDescription>
            </div>
            <StatusTag status="PENDING" />
          </CardHeader>
          <CardContent className="space-y-3">
            {[
              ['01', 'Monorepo 与基础设施', 'pnpm + Turborepo + NestJS/Fastify + React/Vite'],
              ['02', '数据库迁移与仓储', 'Drizzle + PostgreSQL 16 + pgvector'],
              ['03', '共享纯函数包', 'expr / card / form-core / flow-core / changeset'],
            ].map(([index, title, description]) => (
              <div
                key={index}
                className="flex items-start gap-3 rounded-control border border-line p-3"
              >
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-ink-2">
                  {index}
                </span>
                <div>
                  <p className="text-sm font-medium text-ink">{title}</p>
                  <p className="mt-1 text-xs leading-5 text-ink-2">{description}</p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>快速入口</CardTitle>
            <CardDescription>菜单由 config/modules.ts 统一生成。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {['组织与权限', '元数据与表单', '流程与自动化', '智能体中心'].map((label) => (
              <div
                key={label}
                className="flex items-center justify-between rounded-control bg-muted px-3 py-2 text-sm text-ink-2"
              >
                <span>{label}</span>
                <ArrowUpRight className="h-4 w-4 text-ink-3" aria-hidden="true" />
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
