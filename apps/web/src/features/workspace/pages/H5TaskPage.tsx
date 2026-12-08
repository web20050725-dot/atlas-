import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { Check, Loader2, ShieldCheck, X } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { systemApi } from '@/features/system/api';
import { getStatusMeta } from '@/config/status';
import { formatCurrency } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';

export default function H5TaskPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [comment, setComment] = useState('');
  const [result, setResult] = useState<'APPROVED' | 'REJECTED' | null>(null);

  const task = useQuery({
    queryKey: queryKeys.h5(token),
    queryFn: () => systemApi.h5Task(token),
    enabled: Boolean(token),
  });

  const action = useMutation({
    mutationFn: (input: { action: 'approve' | 'reject'; comment?: string }) =>
      systemApi.h5Action(token, input),
    onSuccess: (data) => setResult(data.status),
  });

  if (task.isLoading) {
    return (
      <main className="grid min-h-screen place-items-center bg-canvas px-4">
        <div className="flex items-center gap-2 text-sm text-ink-2">
          <Loader2 className="h-4 w-4 animate-spin" /> 正在加载待办详情…
        </div>
      </main>
    );
  }

  if (task.isError || !task.data) {
    return (
      <main className="grid min-h-screen place-items-center bg-canvas px-4">
        <div className="w-full max-w-md rounded-card border border-line bg-surface p-6 text-center shadow-card">
          <p className="text-sm font-medium text-danger">链接已失效或无权访问</p>
          <p className="mt-2 text-xs leading-6 text-ink-2">
            OpenClaw H5 短链为一次性令牌，5 分钟内有效；请在微信中重新打开通知卡片。
          </p>
        </div>
      </main>
    );
  }

  const payload = task.data;
  const done = result !== null || payload.task.status !== 'PENDING';

  return (
    <main className="min-h-screen bg-canvas px-4 py-6">
      <div className="mx-auto max-w-md space-y-4">
        <header className="flex items-center gap-2 text-sm font-semibold text-ink">
          <span className="grid h-8 w-8 place-items-center rounded-control bg-primary text-primary-foreground">
            A
          </span>
          Atlas 待办
          <span className="ml-auto inline-flex items-center gap-1 text-[11px] font-normal text-success">
            <ShieldCheck className="h-3.5 w-3.5" /> 安全链接
          </span>
        </header>

        <section className="rounded-card border border-line bg-surface p-5 shadow-card">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-mono text-[11px] text-ink-3">{payload.task.code}</p>
              <h1 className="mt-1 text-lg font-semibold leading-7 text-ink">
                {payload.task.title}
              </h1>
              <p className="mt-1 text-xs text-ink-2">
                {payload.task.applicantName} · {payload.task.orgUnitName}
              </p>
            </div>
            <StatusTag {...getStatusMeta(result ?? payload.task.status)} />
          </div>

          <dl className="mt-5 space-y-3">
            {payload.task.fields.map((field) => (
              <div
                key={field.label}
                className="flex gap-3 border-b border-line pb-3 last:border-0 last:pb-0"
              >
                <dt className="w-20 shrink-0 text-xs text-ink-3">{field.label}</dt>
                <dd className="text-sm leading-6 text-ink">{field.value}</dd>
              </div>
            ))}
            {payload.task.amount !== undefined ? (
              <div className="flex items-center justify-between rounded-control bg-muted px-3 py-2">
                <span className="text-xs text-ink-2">申请金额</span>
                <span className="text-base font-semibold text-ink num">
                  {formatCurrency(payload.task.amount)}
                </span>
              </div>
            ) : null}
          </dl>

          <div className="mt-5 rounded-control bg-muted px-3 py-2 text-[11px] leading-5 text-ink-2">
            当前节点：{payload.task.currentNode} · 链接有效期至 {payload.expiresAt}
          </div>

          {done ? (
            <div
              className={cn(
                'mt-4 rounded-control px-3 py-3 text-center text-sm',
                (result ?? payload.task.status) === 'APPROVED'
                  ? 'bg-success/10 text-success'
                  : 'bg-danger/10 text-danger',
              )}
            >
              {(result ?? payload.task.status) === 'APPROVED' ? '已通过该待办' : '已驳回该待办'}
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              <textarea
                aria-label="审批意见"
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                rows={2}
                placeholder="审批意见（驳回时建议填写）"
                className="w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-primary"
              />
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={action.isPending}
                  onClick={() => action.mutate({ action: 'reject', comment })}
                  className="inline-flex h-11 items-center justify-center gap-1 rounded-control border border-danger text-sm font-medium text-danger disabled:opacity-50"
                >
                  <X className="h-4 w-4" /> 驳回
                </button>
                <button
                  type="button"
                  disabled={action.isPending}
                  onClick={() => action.mutate({ action: 'approve', comment })}
                  className="inline-flex h-11 items-center justify-center gap-1 rounded-control bg-primary text-sm font-medium text-primary-foreground disabled:opacity-50"
                >
                  <Check className="h-4 w-4" /> {action.isPending ? '处理中…' : '通过'}
                </button>
              </div>
            </div>
          )}
        </section>

        <p className="text-center text-[11px] leading-5 text-ink-3">
          本页面由 OpenClaw 微信通道下发，仅用于当前待办的一次性查看与处理。
        </p>
      </div>
    </main>
  );
}
