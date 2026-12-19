import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { AlertCircle, Check, Loader2, ShieldCheck, X } from 'lucide-react';
import { ConfirmDialog, FormField, Input, StatusTag, Textarea } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { systemApi } from '@/features/system/api';
import { getStatusMeta } from '@/config/status';
import { formatCurrency } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';

export default function H5TaskPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [comment, setComment] = useState('');
  const [patch, setPatch] = useState<Record<string, string>>({});
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [actionError, setActionError] = useState('');
  const [result, setResult] = useState<'APPROVED' | 'REJECTED' | null>(null);

  const task = useQuery({
    queryKey: queryKeys.h5(token),
    queryFn: () => systemApi.h5Task(token),
    enabled: Boolean(token),
  });

  const action = useMutation({
    mutationFn: (input: {
      action: 'approve' | 'reject';
      comment?: string;
      formPatch?: Record<string, unknown>;
    }) => systemApi.h5Action(token, input),
    onSuccess: (data) => {
      setActionError('');
      setRejectOpen(false);
      setResult(data.status);
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试或重新打开链接');
    },
  });

  if (task.isLoading) {
    return (
      <main className="grid min-h-screen place-items-center px-4">
        <div className="flex items-center gap-2 text-sm text-ink-2">
          <Loader2 className="h-4 w-4 animate-spin" /> 正在加载待办详情…
        </div>
      </main>
    );
  }

  if (task.isError || !task.data) {
    return (
      <main className="grid min-h-screen place-items-center px-4">
        <Card className="w-full max-w-md p-6 text-center">
          <p className="text-sm font-medium text-danger">链接已失效或无权访问</p>
          <p className="mt-2 text-xs leading-6 text-ink-2">
            微信 H5 短链为一次性令牌，5 分钟内有效；请在微信中重新打开通知卡片。
          </p>
        </Card>
      </main>
    );
  }

  const payload = task.data;
  const done = result !== null || payload.task.status !== 'PENDING';
  const requiredFields = payload.task.requiredFields ?? [];
  const missingFields = requiredFields.filter((f) => !patch[f.code]?.trim());

  const handleApprove = () => {
    setActionError('');
    if (missingFields.length > 0) {
      setActionError(`请先填写必填项：${missingFields.map((f) => f.label).join('、')}`);
      return;
    }
    const req: { action: 'approve'; comment?: string; formPatch?: Record<string, unknown> } = {
      action: 'approve',
      comment,
    };
    if (requiredFields.length > 0) {
      req.formPatch = patch;
    }
    action.mutate(req);
  };

  return (
    <main className="min-h-screen px-4 py-6">
      <div className="mx-auto max-w-md space-y-4">
        <header className="flex items-center gap-2.5 text-sm font-semibold text-ink">
          <span className="grid h-8 w-8 place-items-center rounded-full bg-primary text-sm font-bold text-primary-foreground shadow-sm">
            A
          </span>
          Atlas 待办
          <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-success">
            <ShieldCheck className="h-3.5 w-3.5" /> 安全链接
          </span>
        </header>

        <Card className="p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="num text-xs text-ink-3">{payload.task.code}</p>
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
                <dt className="w-20 shrink-0 text-xs text-ink-2">{field.label}</dt>
                <dd className="text-sm leading-6 text-ink">{field.value}</dd>
              </div>
            ))}
            {payload.task.amount !== undefined ? (
              <div className="flex items-center justify-between rounded-control bg-muted px-3 py-2.5">
                <span className="text-xs font-medium text-ink-2">申请金额</span>
                <span className="num text-base font-semibold text-ink">
                  {formatCurrency(payload.task.amount)}
                </span>
              </div>
            ) : null}
          </dl>

          <div className="mt-5 rounded-control bg-muted px-3 py-2 text-xs leading-5 text-ink-2">
            当前节点：{payload.task.currentNode} · 链接有效期至{' '}
            <span className="num">{payload.expiresAt}</span>
          </div>

          {actionError ? (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-control border border-danger/25 bg-danger/10 px-3 py-2.5 text-xs leading-5 text-danger"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{actionError}</span>
            </div>
          ) : null}

          {done ? (
            <div
              className={cn(
                'mt-4 rounded-control px-3 py-3 text-center text-sm font-medium',
                (result ?? payload.task.status) === 'APPROVED'
                  ? 'bg-success/10 text-success'
                  : 'bg-danger/10 text-danger',
              )}
            >
              {(result ?? payload.task.status) === 'APPROVED' ? '已通过该待办' : '已驳回该待办'}
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              {requiredFields.map((field) => (
                <FormField
                  key={field.code}
                  label={field.label}
                  required
                  htmlFor={`h5-required-${field.code}`}
                >
                  <Input
                    id={`h5-required-${field.code}`}
                    aria-label={field.label}
                    value={patch[field.code] ?? ''}
                    onChange={(event) =>
                      setPatch((prev) => ({ ...prev, [field.code]: event.target.value }))
                    }
                  />
                </FormField>
              ))}
              <FormField label="审批意见" htmlFor="h5-comment">
                <Textarea
                  id="h5-comment"
                  aria-label="审批意见"
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  rows={2}
                  placeholder="通过可不填；驳回时请在确认弹窗补充原因"
                />
              </FormField>
              <div className="grid grid-cols-2 gap-3 pt-1">
                <Button
                  variant="outline"
                  className="h-11 border-danger/40 text-danger hover:bg-danger/10"
                  disabled={action.isPending}
                  onClick={() => {
                    setActionError('');
                    setRejectReason(comment);
                    setRejectOpen(true);
                  }}
                >
                  <X className="h-4 w-4" /> 驳回
                </Button>
                <Button
                  className="h-11"
                  disabled={action.isPending}
                  onClick={handleApprove}
                >
                  <Check className="h-4 w-4" /> {action.isPending ? '处理中…' : '通过'}
                </Button>
              </div>
            </div>
          )}
        </Card>

        <p className="text-center text-xs leading-5 text-ink-3">
          本页面由微信通道安全下发，仅用于当前待办的一次性查看与处理。
        </p>
      </div>

      <ConfirmDialog
        open={rejectOpen}
        title="确认驳回该待办？"
        description="驳回后将退回给发起人重新修改提交。"
        summary={{
          label: payload.task.title,
          value:
            payload.task.amount !== undefined
              ? formatCurrency(payload.task.amount)
              : payload.task.currentNode,
        }}
        confirmLabel="确认驳回"
        tone="danger"
        loading={action.isPending}
        confirmDisabled={!rejectReason.trim()}
        onClose={() => setRejectOpen(false)}
        onConfirm={() => action.mutate({ action: 'reject', comment: rejectReason.trim() })}
      >
        <FormField label="驳回原因" required htmlFor="h5-reject-reason">
          <Textarea
            id="h5-reject-reason"
            aria-label="驳回原因"
            rows={2}
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            placeholder="请填写驳回原因…"
          />
        </FormField>
      </ConfirmDialog>
    </main>
  );
}
