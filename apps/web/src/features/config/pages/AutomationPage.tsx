import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Clock3, PlayCircle, Plus, Zap } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  StatusTag,
  Textarea,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
import type { AutomationRule } from '@/types/domain';

export default function AutomationPage() {
  const queryClient = useQueryClient();
  const rules = useQuery({
    queryKey: queryKeys.config.automations,
    queryFn: configApi.automations,
  });

  /* 仅标记已有待发布草稿的规则，不虚假覆盖线上启停状态 */
  const [draftedIds, setDraftedIds] = useState<Record<string, string>>({});
  const [toggleConfirmRule, setToggleConfirmRule] = useState<AutomationRule | null>(null);
  const [activeRule, setActiveRule] = useState<AutomationRule | null>(null);

  /* 新建自动化规则抽屉 */
  const [createOpen, setCreateOpen] = useState(false);
  const [newForm, setNewForm] = useState({ name: '', code: '', triggerSummary: '', actionSummary: '' });

  const toggle = useMutation({
    mutationFn: (rule: AutomationRule) =>
      configApi.createChangeset({
        title: `${rule.enabled ? '停用' : '启用'}自动化规则「${rule.name}」`,
        operations: [
          {
            type: 'update',
            resource: 'automation.rule',
            payload: { code: rule.code, enabled: !rule.enabled },
          },
        ],
        autoApply: false,
      }),
    onSuccess: (result, rule) => {
      setDraftedIds((prev) => ({ ...prev, [rule.id]: result.id }));
      setToggleConfirmRule(null);
      toast.success(`变更集 ${result.id} 已保存，请在「配置版本」确认发布生效`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  const createRule = useMutation({
    mutationFn: () =>
      configApi.createChangeset({
        title: `新建自动化规则「${newForm.name.trim()}」`,
        operations: [
          {
            type: 'create',
            resource: 'automation.rule',
            payload: {
              code: newForm.code.trim() || `auto_${Date.now().toString(36).slice(-5)}`,
              name: newForm.name.trim(),
              triggerSummary: newForm.triggerSummary.trim(),
              actionSummary: newForm.actionSummary.trim(),
              enabled: true,
            },
          },
        ],
        autoApply: false,
      }),
    onSuccess: (result) => {
      toast.success(`新建规则草稿 ${result.id} 已保存，确认发布后生效`);
      setCreateOpen(false);
      setNewForm({ name: '', code: '', triggerSummary: '', actionSummary: '' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="自动化规则"
        description="按业务事件触发条件判断并自动执行通知、流转或台账联动；所有启停与调整均走版本发布。"
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" /> 新建规则
          </Button>
        }
      />

      <div className="grid gap-4 md:grid-cols-2">
        {(rules.data ?? []).map((rule) => {
          const pendingChangeset = draftedIds[rule.id];
          return (
            <Card key={rule.id}>
              <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
                <div className="flex min-w-0 gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <Zap className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <CardTitle>{rule.name}</CardTitle>
                    <CardDescription className="mt-1">触发：{rule.triggerSummary}</CardDescription>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {pendingChangeset ? <StatusTag label="待发布变更" tone="warning" /> : null}
                  <StatusTag
                    label={rule.enabled ? '已启用' : '已停用'}
                    tone={rule.enabled ? 'success' : 'neutral'}
                  />
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="rounded-xl border border-line bg-muted/45 px-3.5 py-2.5 text-xs leading-5 text-ink-2">
                  <p className="font-medium text-ink">执行动作</p>
                  <p className="mt-0.5">{rule.actionSummary}</p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
                  <span className="num inline-flex items-center gap-1">
                    <Clock3 className="h-3.5 w-3.5" /> 最近执行：{rule.lastRunAt ?? '尚未执行'}
                  </span>
                  <span className="num inline-flex items-center gap-1">
                    <PlayCircle className="h-3.5 w-3.5" /> 成功率 {rule.successRate}%
                  </span>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setActiveRule(rule)}>
                    运行详情
                  </Button>
                  <Button
                    size="sm"
                    variant={rule.enabled ? 'outline' : 'primary'}
                    disabled={toggle.isPending}
                    onClick={() => setToggleConfirmRule(rule)}
                  >
                    {rule.enabled ? '停用规则' : '启用规则'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* 规则运行详情抽屉 */}
      <FormDrawer
        open={Boolean(activeRule)}
        title={activeRule?.name ?? '规则详情'}
        description={activeRule ? `规则编码：${activeRule.code}` : undefined}
        width="md"
        onClose={() => setActiveRule(null)}
      >
        {activeRule && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-line bg-muted/45 p-3">
                <p className="text-xs text-ink-3">当前状态</p>
                <div className="mt-1.5">
                  <StatusTag
                    label={activeRule.enabled ? '已启用' : '已停用'}
                    tone={activeRule.enabled ? 'success' : 'neutral'}
                  />
                </div>
              </div>
              <div className="rounded-xl border border-line bg-muted/45 p-3">
                <p className="text-xs text-ink-3">历史执行成功率</p>
                <p className="num mt-1 text-lg font-semibold text-ink">{activeRule.successRate}%</p>
              </div>
            </div>
            <div className="space-y-2 rounded-xl border border-line bg-surface p-4 text-sm">
              <p className="text-[13px] font-semibold text-ink">触发条件</p>
              <p className="text-ink-2">{activeRule.triggerSummary}</p>
            </div>
            <div className="space-y-2 rounded-xl border border-line bg-surface p-4 text-sm">
              <p className="text-[13px] font-semibold text-ink">执行动作</p>
              <p className="text-ink-2">{activeRule.actionSummary}</p>
            </div>
            <p className="num text-xs text-ink-3">最近一次触发时间：{activeRule.lastRunAt ?? '尚未触发'}</p>
          </div>
        )}
      </FormDrawer>

      {/* 新建自动化规则抽屉 */}
      <FormDrawer
        open={createOpen}
        title="新建自动化规则"
        description="规则提交后会生成变更集草稿，确认发布后自动开始监听业务事件。"
        width="md"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              disabled={
                createRule.isPending ||
                !newForm.name.trim() ||
                !newForm.triggerSummary.trim() ||
                !newForm.actionSummary.trim()
              }
              onClick={() => createRule.mutate()}
            >
              {createRule.isPending ? '保存中…' : '保存草稿'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="规则名称" required>
            <Input
              placeholder="例如：大额采购单审批通过自动通知财务"
              value={newForm.name}
              onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
            />
          </FormField>
          <FormField label="规则编码" hint="留空时系统自动生成">
            <Input
              className="num"
              placeholder="auto_purchase_notify"
              value={newForm.code}
              onChange={(e) => setNewForm({ ...newForm, code: e.target.value })}
            />
          </FormField>
          <FormField label="触发事件说明" required>
            <Textarea
              rows={3}
              placeholder="例如：当采购申请单审批通过且金额大于 50,000 元时"
              value={newForm.triggerSummary}
              onChange={(e) => setNewForm({ ...newForm, triggerSummary: e.target.value })}
            />
          </FormField>
          <FormField label="执行动作说明" required>
            <Textarea
              rows={3}
              placeholder="例如：向财务经理推送站内与微信提醒，并抄送采购主管"
              value={newForm.actionSummary}
              onChange={(e) => setNewForm({ ...newForm, actionSummary: e.target.value })}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 启停规则确认弹窗 */}
      <ConfirmDialog
        open={Boolean(toggleConfirmRule)}
        title={toggleConfirmRule?.enabled ? '确认停用自动化规则' : '确认启用自动化规则'}
        description={
          toggleConfirmRule
            ? `将为「${toggleConfirmRule.name}」生成${toggleConfirmRule.enabled ? '停用' : '启用'}变更集草稿，前往「配置版本」发布后正式生效。`
            : ''
        }
        tone={toggleConfirmRule?.enabled ? 'danger' : 'primary'}
        confirmLabel="生成变更草稿"
        loading={toggle.isPending}
        onClose={() => setToggleConfirmRule(null)}
        onConfirm={() => {
          if (toggleConfirmRule) toggle.mutate(toggleConfirmRule);
        }}
      />
    </div>
  );
}
