import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, Check, Circle, X } from 'lucide-react';
import { ConfirmDialog, StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { workspaceApi } from '@/features/workspace/api';
import { getStatusMeta } from '@/config/status';
import { formatCurrency } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';

const QUICK_REJECT_REASONS = ['缺少比价单或附件', '金额需复核', '填写信息不完整'];

export default function TaskDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [comment, setComment] = useState('');
  const [patch, setPatch] = useState<Record<string, string>>({});
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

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
      setRejectModalOpen(false);
      queryClient.setQueryData(queryKeys.task(id), next);
      void queryClient.invalidateQueries({ queryKey: queryKeys.tasks() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.success(next.status === 'APPROVED' ? '已通过该任务' : '已驳回该任务');
      navigate('/flow/tasks');
    },
    onError: (error) => toast.error(error.message),
  });

  if (task.isLoading) {
    return <div className="h-64 animate-pulse rounded-card border border-line bg-surface/60" />;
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

  const openRejectModal = () => {
    setRejectReason(comment);
    setRejectModalOpen(true);
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 text-xs text-ink-3">
        <Link to="/dashboard" className="transition-colors hover:text-ink">
          工作台
        </Link>
        <span>/</span>
        <Link to="/flow/tasks" className="transition-colors hover:text-ink">
          我的待办
        </Link>
        <span>/</span>
        <span className="num text-ink">{data.code}</span>
      </div>

      <PageHeader
        title={data.title}
        description={`${data.code} · ${data.applicantName} · ${data.orgUnitName} · ${data.createdAt}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => navigate('/flow/tasks')}>
              <ArrowLeft className="h-4 w-4" /> 返回列表
            </Button>
            {canAct ? (
              <>
                <Button variant="outline" disabled={action.isPending} onClick={openRejectModal}>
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
              </>
            ) : null}
          </div>
        }
      />

      <div className="grid grid-cols-12 items-start gap-4">
        <div className="col-span-12 space-y-4 lg:col-span-8">
          <Card className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
            <div>
              <p className="text-[11.5px] text-ink-3">申请金额</p>
              <p className="num mt-1 text-lg font-semibold text-ink">
                {data.amount !== undefined ? formatCurrency(data.amount) : '—'}
              </p>
            </div>
            <div>
              <p className="text-[11.5px] text-ink-3">申请人</p>
              <p className="mt-1 text-sm font-medium text-ink">
                {data.applicantName} · {data.orgUnitName}
              </p>
            </div>
            <div>
              <p className="text-[11.5px] text-ink-3">当前节点</p>
              <p className="mt-1 text-sm font-medium text-ink">{data.currentNode}</p>
            </div>
            <div>
              <p className="text-[11.5px] text-ink-3">提交时间</p>
              <p className="num mt-1 text-sm text-ink-2">{data.createdAt}</p>
            </div>
          </Card>

          <Card>
            <CardHeader className="flex-row items-start justify-between space-y-0">
              <div>
                <CardTitle>申请信息</CardTitle>
                <CardDescription>由元数据表单快照生成，字段权限已在服务端裁剪。</CardDescription>
              </div>
              <StatusTag {...getStatusMeta(data.status)} />
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              {data.fields.map((field) => (
                <div
                  key={field.label}
                  className="rounded-[8px] border border-line/80 bg-white/65 px-3.5 py-2.5 dark:bg-canvas/50"
                >
                  <p className="text-[11.5px] text-ink-3">{field.label}</p>
                  <p className="mt-1 text-sm text-ink">{field.value}</p>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>

        <div className="col-span-12 space-y-4 lg:col-span-4">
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
                        'grid h-6 w-6 place-items-center rounded-full border',
                        item.state === 'done'
                          ? 'border-ink bg-ink text-white dark:border-success dark:bg-success'
                          : item.state === 'current'
                            ? 'border-ink bg-white text-ink ring-4 ring-ink/10 dark:border-warning dark:bg-warning/15 dark:text-warning dark:ring-warning/15'
                            : 'border-line bg-surface text-ink-3',
                      )}
                    >
                      {item.state === 'done' ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Circle className="h-2.5 w-2.5 fill-current" />
                      )}
                    </span>
                    {index < data.timeline.length - 1 ? (
                      <span className="h-9 w-px bg-line" />
                    ) : null}
                  </div>
                  <div className="pb-4">
                    <p className="text-[13px] font-medium text-ink">{item.title}</p>
                    <p className="num mt-0.5 text-[11.5px] text-ink-3">
                      {item.operator} · {item.at}
                    </p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {canAct ? (
            <Card>
              <CardHeader>
                <CardTitle>处理任务</CardTitle>
                <CardDescription>审批意见会写入流程日志与审计日志。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {(data.requiredFields ?? []).map((field) => (
                  <label key={field.code} className="block space-y-1.5">
                    <span className="text-xs font-medium text-ink-2">
                      {field.label} <span className="text-danger">*</span>
                    </span>
                    <input
                      aria-label={field.label}
                      value={patch[field.code] ?? ''}
                      onChange={(event) =>
                        setPatch((prev) => ({ ...prev, [field.code]: event.target.value }))
                      }
                      className="h-9 w-full rounded-[8px] border border-line bg-white/80 px-3 text-sm text-ink outline-none transition-all focus:border-primary/40 focus:bg-white focus:ring-2 focus:ring-primary/10 dark:bg-surface dark:focus:border-primary"
                    />
                  </label>
                ))}
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-ink-2">审批意见</span>
                  <textarea
                    aria-label="审批意见"
                    value={comment}
                    onChange={(event) => setComment(event.target.value)}
                    rows={3}
                    placeholder="通过可不填；驳回时将在确认弹窗中填写原因"
                    className="w-full rounded-[8px] border border-line bg-white/80 px-3 py-2 text-sm text-ink outline-none transition-all focus:border-primary/40 focus:bg-white focus:ring-2 focus:ring-primary/10 dark:bg-surface dark:focus:border-primary"
                  />
                </label>
                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <Button variant="outline" disabled={action.isPending} onClick={openRejectModal}>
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
      </div>

      <ConfirmDialog
        open={rejectModalOpen}
        title="确认驳回该审批申请？"
        description={`驳回后，单据 ${data.code} 将退回至发起人 ${data.applicantName} 修改并重新发起审批。`}
        summary={{
          label: data.title,
          value: data.amount !== undefined ? formatCurrency(data.amount) : data.currentNode,
        }}
        confirmLabel="确认驳回"
        tone="danger"
        loading={action.isPending}
        confirmDisabled={!rejectReason.trim()}
        onClose={() => setRejectModalOpen(false)}
        onConfirm={() => action.mutate({ action: 'reject', comment: rejectReason.trim() })}
      >
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-ink-2">
            驳回原因 <span className="text-danger">*</span>
          </span>
          <textarea
            aria-label="驳回原因"
            rows={3}
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            placeholder="请说明退回修改的具体原因…"
            className="w-full rounded-[8px] border border-line bg-white/85 px-3 py-2 text-[13.5px] leading-relaxed text-ink outline-none transition-all placeholder:text-ink-3 focus:border-primary/40 focus:bg-white focus:ring-2 focus:ring-primary/10 dark:bg-surface dark:focus:border-primary"
          />
        </label>
        <div className="flex flex-wrap gap-1.5">
          {QUICK_REJECT_REASONS.map((reason) => (
            <button
              key={reason}
              type="button"
              onClick={() => setRejectReason(reason)}
              className="rounded-[6px] border border-line bg-muted/60 px-2.5 py-1 text-[11.5px] text-ink-2 transition-colors hover:border-primary/30 hover:bg-muted hover:text-ink"
            >
              {reason}
            </button>
          ))}
        </div>
      </ConfirmDialog>
    </div>
  );
}
