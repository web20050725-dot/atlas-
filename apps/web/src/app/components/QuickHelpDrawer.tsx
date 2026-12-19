import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { BookOpen, MessageSquareText, Rocket, User, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useSessionStore } from '@/stores/session';
import { cn } from '@/lib/utils';

type HelpTab = 'employee' | 'agent' | 'admin';

export function QuickHelpDrawer({
  open,
  onClose,
  onOpenAgent,
}: {
  open: boolean;
  onClose: () => void;
  onOpenAgent: (mode: 'action' | 'qa' | 'config') => void;
}) {
  const navigate = useNavigate();
  const isConfigAdmin = Boolean(useSessionStore((state) => state.user?.isConfigAdmin));
  const [tab, setTab] = useState<HelpTab>(isConfigAdmin ? 'admin' : 'employee');

  const go = (path: string) => {
    onClose();
    navigate(path);
  };

  if (!open) return null;

  const tabs: Array<{ key: HelpTab; label: string; icon: typeof User }> = [
    ...(isConfigAdmin ? [{ key: 'admin' as const, label: '管理员上手', icon: Rocket }] : []),
    { key: 'employee', label: '员工指南', icon: User },
    { key: 'agent', label: '智能体句式', icon: MessageSquareText },
  ];

  const activeTab: HelpTab = tab === 'admin' && !isConfigAdmin ? 'employee' : tab;

  const content = (
    <div className="fixed inset-0 z-50 !mt-0 flex justify-end" role="dialog" aria-modal="true" aria-label="快速上手帮助">
      <button
        type="button"
        aria-label="关闭帮助"
        className="absolute inset-0 bg-[#18191C]/[0.18] backdrop-blur-[2px] dark:bg-black/60 dark:backdrop-blur-[2px]"
        onClick={onClose}
      />
      <aside className="atlas-frosted-drawer relative flex h-full w-full max-w-[440px] flex-col overflow-hidden rounded-l-[16px]">
        <header className="space-y-3 border-b border-line/80 bg-white/75 px-5 py-4 backdrop-blur-md dark:bg-surface dark:backdrop-blur-none">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-[8px] bg-primary/[0.08] text-ink dark:bg-primary/15 dark:text-primary">
                <BookOpen className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-ink">Atlas 快速上手</h2>
                <p className="text-[11px] text-ink-3">不讲技术术语，3 分钟看懂怎么用</p>
              </div>
            </div>
            <Button variant="ghost" size="sm" className="h-8 w-8 rounded-[8px] px-0" aria-label="关闭帮助" onClick={onClose}>
              <X className="h-4 w-4" />
            </Button>
          </div>
          <div
            role="tablist"
            className="grid gap-1 rounded-[8px] border border-line/70 bg-muted/80 p-1"
            style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
          >
            {tabs.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.key)}
                  className={cn(
                    'flex items-center justify-center gap-1.5 rounded-[6px] px-2 py-1.5 text-xs font-medium transition',
                    active ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </header>

        <div className="flex-1 space-y-3.5 overflow-y-auto bg-canvas/35 p-5 text-sm leading-6 text-ink-2 dark:bg-transparent">
          {activeTab === 'admin' && (
            <>
              <div className="rounded-[12px] border border-line/80 bg-white/80 p-4 dark:bg-surface">
                <p className="font-semibold text-ink">1. 用 3 个问题自动搭好公司</p>
                <p className="mt-1 text-xs">
                  进入「配置对话」，告诉助手公司行业、主要部门/车间和最想先管好的事，系统会自动生成部门和常用单据，确认发布才生效。
                </p>
                <Button size="sm" className="mt-3" onClick={() => go('/studio/chat')}>
                  去配置对话
                </Button>
              </div>
              <div className="rounded-[12px] border border-line/80 bg-white/80 p-4 dark:bg-surface">
                <p className="font-semibold text-ink">2. 开启行业功能包并添加同事</p>
                <p className="mt-1 text-xs">
                  在「模板中心」按需开启财务报销、工厂报工、库存、CRM 或考勤模块；在「人员与任职」中批量导入员工或邀请注册。
                </p>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => go('/templates')}>
                    打开模板中心
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => go('/people')}>
                    添加同事
                  </Button>
                </div>
              </div>
              <div className="rounded-[12px] border border-line/80 bg-white/80 p-4 dark:bg-surface">
                <p className="font-semibold text-ink">3. 改错了随时一键撤回</p>
                <p className="mt-1 text-xs">
                  所有流程、表单和权限调整都会保留历史版本。在「配置对话」直接说「改回上一版」，或在「配置版本」点击「一键撤回」即可恢复。
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-3"
                  onClick={() => go('/system/changesets')}
                >
                  查看配置版本
                </Button>
              </div>
            </>
          )}

          {activeTab === 'employee' && (
            <>
              <div className="rounded-[12px] border border-line/80 bg-white/80 p-4 dark:bg-surface">
                <p className="font-semibold text-ink">1. 怎么提交报销、请假或采购？</p>
                <p className="mt-1 text-xs">
                  点击左侧「发起申请」，选好单据类型填完点「提交审批」即可；也可以点右上角「智能体 ⌘J」，直接说「打车钱 86 帮我报了」生成草稿后确认提交。
                </p>
                <Button size="sm" className="mt-3" onClick={() => go('/workspace/apply')}>
                  去发起申请
                </Button>
              </div>
              <div className="rounded-[12px] border border-line/80 bg-white/80 p-4 dark:bg-surface">
                <p className="font-semibold text-ink">2. 怎么看审批到哪一步了？</p>
                <p className="mt-1 text-xs">
                  点击左侧「我的申请」，可以看到每一张单据当前停在哪个审批节点；审批中的单据支持一键撤回。
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-3"
                  onClick={() => go('/workspace/applications')}
                >
                  查看我的申请
                </Button>
              </div>
              <div className="rounded-[12px] border border-line/80 bg-white/80 p-4 dark:bg-surface">
                <p className="font-semibold text-ink">3. 怎么审批同事发来的单据？</p>
                <p className="mt-1 text-xs">
                  点击左侧「我的待办」查看所有待你审批的任务；绑定微信后也能在手机上直接查看详情并审批。
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-3"
                  onClick={() => go('/flow/tasks')}
                >
                  打开我的待办
                </Button>
              </div>
            </>
          )}

          {activeTab === 'agent' && (
            <>
              <p className="text-xs text-ink-3">
                用日常大白话就能和智能体沟通；所有提交、审批和改配置都会先出确认卡片，你点头后才会生效。
              </p>
              <div className="space-y-2 rounded-[12px] border border-line/80 bg-white/80 p-4 text-xs dark:bg-surface">
                <p className="font-semibold text-ink">日常办事（办事助手）</p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>打车钱 86 帮我报了</li>
                  <li>明天家里有事请两天假</li>
                  <li>A 线今天做了 480 个，坏了 6 个，划伤的</li>
                  <li>我上次那个报销批了没</li>
                  <li>画个柱状图看看近 7 天各产线合格率</li>
                </ul>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  onClick={() => {
                    onClose();
                    onOpenAgent('action');
                  }}
                >
                  打开办事助手试试
                </Button>
              </div>
              <div className="space-y-2 rounded-[12px] border border-line/80 bg-white/80 p-4 text-xs dark:bg-surface">
                <p className="font-semibold text-ink">查公司制度（制度问答）</p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>出差住酒店一晚最多能报多少？</li>
                  <li>年假有几天？病假怎么扣工资？</li>
                </ul>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  onClick={() => {
                    onClose();
                    onOpenAgent('qa');
                  }}
                >
                  打开制度问答
                </Button>
              </div>
              {isConfigAdmin && (
                <div className="space-y-2 rounded-[12px] border border-line/80 bg-white/80 p-4 text-xs dark:bg-surface">
                  <p className="font-semibold text-ink">改流程与表单（配置助手）</p>
                  <ul className="list-disc space-y-1 pl-4">
                    <li>以后买东西少于五千就别找老板批了</li>
                    <li>把报销单里的凭证号隐藏</li>
                    <li>厂里刚开了个喷涂车间，帮我加上</li>
                    <li>改回上一版</li>
                  </ul>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    onClick={() => {
                      onClose();
                      onOpenAgent('config');
                    }}
                  >
                    打开配置助手
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
