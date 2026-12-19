import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  ArrowRight,
  ClipboardCheck,
  FileSpreadsheet,
  Loader2,
  Receipt,
  Search,
  Send,
  Wrench,
} from 'lucide-react';
import { FormDrawer, FormRenderer } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import { workspaceApi, type WorkspaceObjectSummary } from '../api';

function pickObjectIcon(code: string) {
  if (/expense|ticket|payment|invoice/.test(code)) return Receipt;
  if (/mfg|production|work_order|quality|downtime/.test(code)) return Wrench;
  if (/leave|travel|overtime|seal|purchase/.test(code)) return ClipboardCheck;
  return FileSpreadsheet;
}

export default function ApplyPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [keyword, setKeyword] = useState('');
  const [activeGroup, setActiveGroup] = useState('全部');

  const selectedCode = searchParams.get('object') ?? '';
  const [formValue, setFormValue] = useState<Record<string, unknown>>({});
  const [subtables, setSubtables] = useState<Record<string, Array<Record<string, unknown>>>>({});

  const objectsQuery = useQuery({
    queryKey: queryKeys.workspace.objects,
    queryFn: workspaceApi.availableObjects,
  });

  const creatableObjects = useMemo(
    () => (objectsQuery.data ?? []).filter((item) => item.canCreate),
    [objectsQuery.data],
  );

  const groups = useMemo(() => {
    const names = Array.from(new Set(creatableObjects.map((item) => item.groupName)));
    return ['全部', ...names];
  }, [creatableObjects]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return creatableObjects.filter((item) => {
      if (activeGroup !== '全部' && item.groupName !== activeGroup) return false;
      if (!kw) return true;
      return (
        item.name.toLowerCase().includes(kw) ||
        item.groupName.toLowerCase().includes(kw) ||
        (item.description ?? '').toLowerCase().includes(kw)
      );
    });
  }, [creatableObjects, activeGroup, keyword]);

  const detailQuery = useQuery({
    queryKey: queryKeys.workspace.objectSchema(selectedCode),
    queryFn: () => workspaceApi.objectSchema(selectedCode),
    enabled: Boolean(selectedCode),
  });

  useEffect(() => {
    setFormValue({});
    setSubtables({});
  }, [selectedCode]);

  const submitMutation = useMutation({
    mutationFn: (submit: boolean) => {
      if (!selectedCode) throw new Error('请先选择需要办理的单据');
      const fields = detailQuery.data?.schema.fields ?? [];
      if (submit) {
        const missing = fields
          .filter((field) => field.required)
          .filter((field) => {
            const val = formValue[field.code];
            return val === undefined || val === null || String(val).trim() === '';
          });
        if (missing.length > 0) {
          throw new Error(`请先填写必填项：${missing.map((f) => f.name).join('、')}`);
        }
      }
      return workspaceApi.submitRecord(selectedCode, {
        data: formValue,
        subtables,
        submit,
      });
    },
    onSuccess: (created, submit) => {
      const name = detailQuery.data?.name ?? '申请单';
      const no = created.serialNo ? `（单号 ${created.serialNo}）` : '';
      toast.success(
        submit
          ? `已提交「${name}」${no}，已进入审批流程`
          : `已保存「${name}」草稿${no}`,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspace.records(selectedCode) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      closeDrawer();
      if (submit) {
        navigate(`/workspace/applications?object=${encodeURIComponent(selectedCode)}`);
      }
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : '提交失败，请检查表单内容后重试');
    },
  });

  function openObject(item: WorkspaceObjectSummary) {
    const next = new URLSearchParams(searchParams);
    next.set('object', item.code);
    setSearchParams(next, { replace: true });
  }

  function closeDrawer() {
    const next = new URLSearchParams(searchParams);
    next.delete('object');
    setSearchParams(next, { replace: true });
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="发起申请"
        description="选择需要办理的业务单据，填写后点击提交即自动进入审批；也可以点右上角用智能体一句话发起。"
        actions={
          <Button variant="outline" onClick={() => navigate('/workspace/applications')}>
            查看我的申请
          </Button>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap gap-1 rounded-[8px] border border-line/80 bg-white/55 p-1 dark:bg-muted">
          {groups.map((group) => (
            <button
              key={group}
              type="button"
              onClick={() => setActiveGroup(group)}
              className={cn(
                'rounded-[6px] px-3 py-1 text-xs font-medium transition-all',
                activeGroup === group
                  ? 'bg-surface font-semibold text-ink shadow-sm'
                  : 'text-ink-2 hover:text-ink',
              )}
            >
              {group}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索报销、请假、采购、报工…"
            className="pl-9"
          />
        </div>
      </div>

      {objectsQuery.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((idx) => (
            <div
              key={idx}
              className="h-32 animate-pulse rounded-card border border-line bg-surface"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <p className="text-sm font-medium text-ink">暂时没有可发起的业务单据</p>
            <p className="text-xs text-ink-3">
              如果公司刚启用系统，请管理员先在「行业功能包」或「配置对话」中启用报销、请假等常用单据。
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((item) => {
            const Icon = pickObjectIcon(item.code);
            return (
              <button
                key={item.code}
                type="button"
                onClick={() => openObject(item)}
                className="group text-left"
              >
                <Card className="h-full transition-all hover:border-primary/25 hover:bg-white/85 dark:hover:border-primary/40 dark:hover:bg-surface">
                  <CardHeader className="flex-row items-start justify-between space-y-0">
                    <div className="flex items-start gap-3">
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[8px] border border-white/80 bg-primary/[0.06] text-ink transition-colors group-hover:bg-primary group-hover:text-primary-foreground dark:border-line dark:bg-primary/15 dark:text-primary dark:group-hover:bg-primary dark:group-hover:text-white">
                        <Icon className="h-5 w-5" />
                      </span>
                      <div>
                        <CardTitle className="text-[15px]">
                          {item.name}
                        </CardTitle>
                        <CardDescription className="mt-0.5 text-xs">
                          {item.groupName}
                        </CardDescription>
                      </div>
                    </div>
                    <ArrowRight className="h-4 w-4 text-ink-3 transition group-hover:translate-x-0.5 group-hover:text-ink dark:group-hover:text-primary" />
                  </CardHeader>
                  <CardContent>
                    <p className="text-xs leading-5 text-ink-2">
                      {item.description ?? `填写并提交${item.name}，提交后自动流转给对应审批人。`}
                    </p>
                  </CardContent>
                </Card>
              </button>
            );
          })}
        </div>
      )}

      <FormDrawer
        open={Boolean(selectedCode)}
        title={`发起 · ${detailQuery.data?.name ?? '业务申请'}`}
        description="带红色星号为必填项；点击「提交审批」后将自动发送给审批人，可在「我的申请」实时查看进度。"
        width="lg"
        onClose={closeDrawer}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-ink-3">带 * 为必填项，提交后自动流转</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                className="bg-transparent shadow-none hover:bg-muted/80"
                onClick={closeDrawer}
                disabled={submitMutation.isPending}
              >
                取消
              </Button>
              <Button
                variant="outline"
                disabled={!detailQuery.data || submitMutation.isPending}
                onClick={() => submitMutation.mutate(false)}
              >
                保存草稿
              </Button>
              <Button
                disabled={!detailQuery.data || submitMutation.isPending}
                onClick={() => submitMutation.mutate(true)}
              >
                {submitMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                {submitMutation.isPending ? '正在提交…' : '提交审批'}
              </Button>
            </div>
          </div>
        }
      >
        {detailQuery.isLoading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-ink-2">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在加载表单…
          </div>
        ) : detailQuery.isError || !detailQuery.data ? (
          <div className="rounded-[8px] border border-line px-4 py-3 text-sm text-danger">
            表单加载失败，请稍后重试或联系管理员。
          </div>
        ) : (
          <FormRenderer
            schema={detailQuery.data.schema}
            value={formValue}
            subtableValue={subtables}
            hideSubmit
            onChange={(nextData, nextSubtables) => {
              setFormValue(nextData);
              setSubtables(nextSubtables);
            }}
          />
        )}
      </FormDrawer>
    </div>
  );
}
