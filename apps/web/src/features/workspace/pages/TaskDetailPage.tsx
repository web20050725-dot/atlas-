import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, Check, Circle, X } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { workspaceApi } from '@/features/workspace/api';
import { getStatusMeta } from '@/config/status';
import { formatCurrency } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';

export default function TaskDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [comment, setComment] = useState('');
  const [patch, setPatch] = useState<Record<string, string>>({});

  const task = useQuery({
    queryKey: queryKeys.task(id),
    queryFn: () => workspaceApi.task(id),
  });

  const action = useMutation({
    mutationFn: (input: {
      action: 'approve' | 'reject';
      comment: string;
      formPatch?: Record<string, unknown>;
    }) => workspaceApi.act(id, input),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKeys.task(id), next);
      void queryClient.invalidateQueries({ queryKey: queryKeys.tasks() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.success(next.status === 'APPROVED' ? '已通过该任务' : '已驳回该任务');
      navigate('/flow/tasks');
    },
    onError: (error) => toast.error(error.message),
  });

  if (task.isLoading) {
    return <div className="h-64 animate-pulse rounded-card border border-line bg-surface" />;
  }

  if (task.isError || !task.data) {
    return (
      <Card>
        <CardContent className="space-y-3 py-12 text-center">
          <p className="text-sm text-danger">
            {task.error instanceof Error ? task.error.message : '任务加载失败'}
          </p>
          <Button variant="outline" onClick={() => navigate('/flow/tasks')}>
            返回待办列表
          </Button>
        </CardContent>
      </Card>
    );
  }

  const data = task.data;
  const canAct = data.status === 'PENDING';

  return (
    <div className="space-y-5">
      <PageHeader
        title={data.title}
        description={`${data.code} · ${data.applicantName} · ${data.orgUnitName} · ${data.createdAt}`}
        actions={
          <Button variant="outline" onClick={() => navigate('/flow/tasks')}>
            <ArrowLeft className="h-4 w-4" /> 返回列表
          </Button>
        }
      />

      <div className="flex items-center gap-2 text-xs text-ink-2">
        <Link to="/dashboard" className="hover:text-primary">
          工作台
        </Link>
        <span>/</span>
        <Link to="/flow/tasks" className="hover:text-primary">
          我的待办
        </Link>
        <span>/</span>
        <span className="text-ink">{data.code}</span>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.4fr_0.8fr]">
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle>申请信息</CardTitle>
              <CardDescription>由元数据表单快照生成，字段权限已在服务端裁剪。</CardDescription>
            </div>
            <StatusTag {...getStatusMeta(data.status)} />
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {data.fields.map((field) => (
              <div key={field.label} className="rounded-control border border-line p-3">
                <p className="text-xs text-ink-3">{field.label}</p>
                <p className="mt-1 text-sm text-ink">{field.value}</p>
              </div>
            ))}
            {data.amount !== undefined ? (
              <div className="rounded-control border border-line p-3">
                <p className="text-xs text-ink-3">申请金额</p>
                <p className="mt-1 text-lg font-semibold text-ink num">
                  {formatCurrency(data.amount)}
                </p>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>审批轨迹</CardTitle>
            <CardDescription>当前节点：{data.currentNode}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-0">
            {data.timeline.map((item, index) => (
              <div key={item.id} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <span
                    className={cn(
                      'grid h-7 w-7 place-items-center rounded-full border',
                      item.state === 'done'
                        ? 'border-success bg-success text-white'
                        : item.state === 'current'
                          ? 'border-warning bg-warning text-white'
                          : 'border-line bg-surface text-ink-3',
                    )}
                  >
                    {item.state === 'done' ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Circle className="h-3 w-3" />
                    )}
                  </span>
                  {index < data.timeline.length - 1 ? <span className="h-10 w-px bg-line" /> : null}
                </div>
                <div className="pb-4">
                  <p className="text-sm font-medium text-ink">{item.title}</p>
                  <p className="mt-0.5 text-xs text-ink-3">
                    {item.operator} · {item.at}
                  </p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {canAct ? (
        <Card>
          <CardHeader>
            <CardTitle>处理任务</CardTitle>
            <CardDescription>审批意见会写入流程日志与审计日志。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {(data.requiredFields ?? []).map((field) => (
              <label key={field.code} className="block space-y-1">
                <span className="text-xs text-ink-2">{field.label}（必填）</span>
                <input
                  aria-label={field.label}
                  value={patch[field.code] ?? ''}
                  onChange={(event) =>
                    setPatch((prev) => ({ ...prev, [field.code]: event.target.value }))
                  }
                  className="w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-primary"
                />
              </label>
            ))}
            <label className="block space-y-1">
              <span className="text-xs text-ink-2">审批意见</span>
              <textarea
                aria-label="审批意见"
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                rows={3}
                placeholder="通过可不填；驳回时请说明原因"
                className="w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-primary"
              />
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={action.isPending}
                onClick={() => action.mutate({ action: 'reject', comment })}
              >
                <X className="h-4 w-4" /> 驳回
              </Button>
              <Button
                disabled={
                  action.isPending ||
                  (data.requiredFields ?? []).some((field) => !patch[field.code])
                }
                onClick={() => action.mutate({ action: 'approve', comment, formPatch: patch })}
              >
                <Check className="h-4 w-4" /> {action.isPending ? '处理中…' : '通过'}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="py-5 text-sm text-ink-2">
            该任务已处理完成，结果：{getStatusMeta(data.status).label}。
          </CardContent>
        </Card>
      )}
    </div>
  );
}
