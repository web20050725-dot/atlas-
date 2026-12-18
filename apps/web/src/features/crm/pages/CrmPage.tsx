import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BarChart3,
  CheckCircle2,
  HandCoins,
  Inbox,
  Plus,
  RefreshCw,
  Search,
  Target,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { crmApi, type CrmRecordView } from '@/features/crm/api';
import { queryKeys } from '@/lib/query';

const inputClass =
  'w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-slate-400';

const LEAD_STATUS_LABEL: Record<string, string> = {
  new: '新线索',
  following: '跟进中',
  converted: '已转化',
  invalid: '无效线索',
};
const CONTRACT_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  effective: '已生效',
  completed: '已完成',
  terminated: '已终止',
};
const PAYMENT_STATUS_LABEL: Record<string, string> = {
  unpaid: '未回款',
  partial: '部分回款',
  paid: '已回款',
};
const INVOICE_STATUS_LABEL: Record<string, string> = {
  pending: '待开票',
  issued: '已开票',
  rejected: '已驳回',
};
const LOG_ACTION_LABEL: Record<string, string> = {
  claim: '领取',
  release: '释放',
  recycle: '自动回收',
  convert: '线索转化',
};

type TabKey = 'leads' | 'pool' | 'contracts' | 'performance';

function text(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function formatMoney(value: unknown): string {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? `¥${num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}


export default function CrmPage({ initialTab = 'leads' }: { initialTab?: TabKey }) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<TabKey>(initialTab);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['crm'] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.config.all });
  };

  const summaryQuery = useQuery({
    queryKey: ['crm', 'summary'],
    queryFn: crmApi.summary,
    retry: false,
  });
  const poolQuery = useQuery({
    queryKey: ['crm', 'public-pool'],
    queryFn: crmApi.publicPool,
    retry: false,
  });
  const leadsQuery = useQuery({
    queryKey: ['crm', 'records', 'crm_lead'],
    queryFn: () => crmApi.queryRecords('crm_lead', { pageSize: 100 }),
    retry: false,
  });
  const customersQuery = useQuery({
    queryKey: ['crm', 'records', 'crm_customer'],
    queryFn: () => crmApi.queryRecords('crm_customer', { pageSize: 100 }),
    retry: false,
  });
  const contractsQuery = useQuery({
    queryKey: ['crm', 'records', 'crm_contract'],
    queryFn: () => crmApi.queryRecords('crm_contract', { pageSize: 100 }),
    retry: false,
  });
  const paymentsQuery = useQuery({
    queryKey: ['crm', 'records', 'crm_payment'],
    queryFn: () => crmApi.queryRecords('crm_payment', { pageSize: 50 }),
    retry: false,
  });
  const invoicesQuery = useQuery({
    queryKey: ['crm', 'records', 'crm_invoice'],
    queryFn: () => crmApi.queryRecords('crm_invoice', { pageSize: 50 }),
    retry: false,
  });
  const performanceQuery = useQuery({
    queryKey: ['crm', 'performance'],
    queryFn: crmApi.performance,
    retry: false,
    enabled: tab === 'performance',
  });

  const customers = customersQuery.data?.items ?? [];
  const contracts = contractsQuery.data?.items ?? [];
  const leads = leadsQuery.data?.items ?? [];
  const privateCustomers = useMemo(
    () => customers.filter((item) => text(item.data, 'pool_status') !== 'public'),
    [customers],
  );
  const customerNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of customers) map.set(item.id, item.title);
    return map;
  }, [customers]);

  /* ------------------------------------------------ 线索查重 / 新建 / 转化 */
  const [dupForm, setDupForm] = useState({ name: '', phone: '', taxNo: '' });
  const duplicateMutation = useMutation({
    mutationFn: () =>
      crmApi.checkDuplicates({
        name: dupForm.name.trim() || undefined,
        phone: dupForm.phone.trim() || undefined,
        taxNo: dupForm.taxNo.trim() || undefined,
      }),
    onSuccess: (result) => {
      if (result.count === 0) toast.success('未发现重复客户或线索');
      else toast.warning(`发现 ${result.count} 条疑似重复记录`);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const [leadForm, setLeadForm] = useState({
    name: '',
    company_name: '',
    contact_name: '',
    phone: '',
    source: 'web',
    intent_level: 'B',
  });
  const createLeadMutation = useMutation({
    mutationFn: () =>
      crmApi.createRecord('crm_lead', {
        data: {
          name: leadForm.name.trim(),
          company_name: leadForm.company_name.trim() || undefined,
          contact_name: leadForm.contact_name.trim() || undefined,
          phone: leadForm.phone.trim() || undefined,
          source: leadForm.source,
          intent_level: leadForm.intent_level,
        },
      }),
    onSuccess: () => {
      toast.success('线索已录入');
      setLeadForm({ name: '', company_name: '', contact_name: '', phone: '', source: 'web', intent_level: 'B' });
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const convertMutation = useMutation({
    mutationFn: (lead: CrmRecordView) =>
      crmApi.convertLead(lead.id, {
        customerName: text(lead.data, 'company_name') || lead.title,
        contactName: text(lead.data, 'contact_name') || undefined,
        phone: text(lead.data, 'phone') || undefined,
      }),
    onSuccess: (result) => {
      toast.success(result.duplicate ? '线索已转化过，已定位客户' : '线索已转化为客户并创建初始商机');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  /* ------------------------------------------------ 公海领取 / 释放 */
  const claimMutation = useMutation({
    mutationFn: (id: string) => crmApi.claimCustomer(id),
    onSuccess: (result) => {
      toast.success(`领取成功，当前持有 ${result.holdings}/${result.maxHold} 个私海客户`);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const releaseMutation = useMutation({
    mutationFn: (id: string) => crmApi.releaseCustomer(id, '手动释放至公海池'),
    onSuccess: () => {
      toast.success('客户已释放至公海池');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  /* ------------------------------------------------ 合同 / 回款 / 开票 */
  const [contractForm, setContractForm] = useState({
    title: '',
    customer_id: '',
    contract_type: 'contract',
    contract_amount: '',
  });
  const createContractMutation = useMutation({
    mutationFn: () =>
      crmApi.createRecord('crm_contract', {
        submit: true,
        data: {
          title: contractForm.title.trim(),
          customer_id: contractForm.customer_id,
          contract_type: contractForm.contract_type,
          contract_amount: Number(contractForm.contract_amount),
        },
      }),
    onSuccess: () => {
      toast.success('合同已创建并提交销售经理审批，可在「我的待办」中审批');
      setContractForm({ title: '', customer_id: '', contract_type: 'contract', contract_amount: '' });
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const [paymentForm, setPaymentForm] = useState({
    title: '',
    customer_id: '',
    contract_id: '',
    amount: '',
    method: 'bank',
    status: 'confirmed',
  });
  const createPaymentMutation = useMutation({
    mutationFn: () =>
      crmApi.createRecord('crm_payment', {
        data: {
          title: paymentForm.title.trim(),
          customer_id: paymentForm.customer_id,
          contract_id: paymentForm.contract_id,
          amount: Number(paymentForm.amount),
          method: paymentForm.method,
          status: paymentForm.status,
        },
      }),
    onSuccess: () => {
      toast.success('回款已录入，合同已回款额与待回款余额已自动重算');
      setPaymentForm({ title: '', customer_id: '', contract_id: '', amount: '', method: 'bank', status: 'confirmed' });
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const [invoiceForm, setInvoiceForm] = useState({
    invoice_title: '',
    customer_id: '',
    contract_id: '',
    invoice_amount: '',
    invoice_type: 'general',
  });
  const createInvoiceMutation = useMutation({
    mutationFn: () =>
      crmApi.createRecord('crm_invoice', {
        data: {
          invoice_title: invoiceForm.invoice_title.trim(),
          customer_id: invoiceForm.customer_id,
          contract_id: invoiceForm.contract_id,
          invoice_amount: Number(invoiceForm.invoice_amount),
          invoice_type: invoiceForm.invoice_type,
        },
      }),
    onSuccess: () => {
      toast.success('开票申请已提交');
      setInvoiceForm({ invoice_title: '', customer_id: '', contract_id: '', invoice_amount: '', invoice_type: 'general' });
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const summary = summaryQuery.data;
  const performance = performanceQuery.data;

  const installHint = summaryQuery.isError ? (
    <Card className="border-amber-200 bg-amber-50">
      <CardContent className="py-4 text-sm text-amber-900">
        尚未安装或启用 CRM 业务包：请先到「模板中心」安装「轻量 CRM 销售业务包（crm_sales）」，再安装并应用「轻量 CRM（plugin_crm）」插件。安装后刷新本页。
      </CardContent>
    </Card>
  ) : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title={initialTab === 'performance' ? '销售业绩看板' : '轻量 CRM'}
        description="线索、客户公海池、联系人、商机、跟进、合同/订单、回款与开票申请；看板严格按数据范围（本人 / 本部门及下级 / 全部）统计。"
      />

      {installHint}

      <div className="flex flex-wrap gap-2">
        {(
          [
            ['leads', '线索与查重', Target],
            ['pool', '客户公海池', Inbox],
            ['contracts', '合同 · 回款 · 开票', HandCoins],
            ['performance', '销售漏斗与业绩排行', BarChart3],
          ] as Array<[TabKey, string, typeof Target]>
        ).map(([key, label, Icon]) => (
          <Button
            key={key}
            type="button"
            variant={tab === key ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setTab(key)}
          >
            <Icon className="mr-1.5 h-4 w-4" />
            {label}
          </Button>
        ))}
      </div>

      {tab === 'leads' && (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Search className="h-4 w-4" /> 客户查重
                </CardTitle>
                <CardDescription>按名称、手机号或税号检查客户档案与线索是否存在重复。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <input className={inputClass} placeholder="客户/公司名称" value={dupForm.name} onChange={(e) => setDupForm({ ...dupForm, name: e.target.value })} />
                <input className={inputClass} placeholder="手机号" value={dupForm.phone} onChange={(e) => setDupForm({ ...dupForm, phone: e.target.value })} />
                <input className={inputClass} placeholder="税号" value={dupForm.taxNo} onChange={(e) => setDupForm({ ...dupForm, taxNo: e.target.value })} />
                <Button
                  className="w-full"
                  variant="outline"
                  disabled={duplicateMutation.isPending || (!dupForm.name.trim() && !dupForm.phone.trim() && !dupForm.taxNo.trim())}
                  onClick={() => duplicateMutation.mutate()}
                >
                  开始查重
                </Button>
                {duplicateMutation.data && (
                  <div className="space-y-1 text-xs text-slate-600">
                    {duplicateMutation.data.count === 0 ? (
                      <p>未发现重复记录。</p>
                    ) : (
                      duplicateMutation.data.duplicates.map((item) => (
                        <p key={item.recordId}>
                          <span className="font-medium text-slate-800">{item.title}</span>（{item.objectCode === 'crm_customer' ? '客户' : '线索'}，命中：{item.matchedFields.join('、') || '—'}）
                        </p>
                      ))
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Plus className="h-4 w-4" /> 录入线索
                </CardTitle>
                <CardDescription>线索录入后可一键转化为客户、主联系人与初始商机。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-3 md:grid-cols-2">
                  <input className={inputClass} placeholder="线索名称 *" value={leadForm.name} onChange={(e) => setLeadForm({ ...leadForm, name: e.target.value })} />
                  <input className={inputClass} placeholder="公司名称" value={leadForm.company_name} onChange={(e) => setLeadForm({ ...leadForm, company_name: e.target.value })} />
                  <input className={inputClass} placeholder="联系人" value={leadForm.contact_name} onChange={(e) => setLeadForm({ ...leadForm, contact_name: e.target.value })} />
                  <input className={inputClass} placeholder="联系电话" value={leadForm.phone} onChange={(e) => setLeadForm({ ...leadForm, phone: e.target.value })} />
                  <select className={inputClass} value={leadForm.source} onChange={(e) => setLeadForm({ ...leadForm, source: e.target.value })}>
                    <option value="web">官网表单</option>
                    <option value="phone">电话来电</option>
                    <option value="referral">老客户转介绍</option>
                    <option value="exhibition">展会活动</option>
                    <option value="ads">广告投放</option>
                    <option value="other">其他</option>
                  </select>
                  <select className={inputClass} value={leadForm.intent_level} onChange={(e) => setLeadForm({ ...leadForm, intent_level: e.target.value })}>
                    <option value="A">A 高意向</option>
                    <option value="B">B 中意向</option>
                    <option value="C">C 低意向</option>
                  </select>
                </div>
                <Button
                  disabled={createLeadMutation.isPending || !leadForm.name.trim()}
                  onClick={() => createLeadMutation.mutate()}
                >
                  保存线索
                </Button>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">线索列表（{leadsQuery.data?.total ?? 0}）</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr className="border-b">
                    <th className="py-2 pr-4">编号</th>
                    <th className="py-2 pr-4">线索名称</th>
                    <th className="py-2 pr-4">公司</th>
                    <th className="py-2 pr-4">联系人</th>
                    <th className="py-2 pr-4">电话</th>
                    <th className="py-2 pr-4">状态</th>
                    <th className="py-2">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((lead) => (
                    <tr key={lead.id} className="border-b last:border-0">
                      <td className="py-2 pr-4 text-xs text-slate-500">{lead.serialNo ?? '—'}</td>
                      <td className="py-2 pr-4 font-medium">{lead.title}</td>
                      <td className="py-2 pr-4">{text(lead.data, 'company_name') || '—'}</td>
                      <td className="py-2 pr-4">{text(lead.data, 'contact_name') || '—'}</td>
                      <td className="py-2 pr-4">{text(lead.data, 'phone') || '—'}</td>
                      <td className="py-2 pr-4">{LEAD_STATUS_LABEL[text(lead.data, 'status')] ?? text(lead.data, 'status') ?? '—'}</td>
                      <td className="py-2">
                        {text(lead.data, 'status') === 'converted' ? (
                          <span className="inline-flex items-center gap-1 text-xs text-emerald-600">
                            <CheckCircle2 className="h-3.5 w-3.5" /> 已转化
                          </span>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={convertMutation.isPending}
                            onClick={() => convertMutation.mutate(lead)}
                          >
                            转化为客户
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {leads.length === 0 && (
                    <tr><td colSpan={7} className="py-6 text-center text-slate-400">暂无线索</td></tr>
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === 'pool' && (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-4">
            <Card><CardContent className="py-4"><p className="text-xs text-slate-500">公海池客户</p><p className="mt-1 text-2xl font-semibold">{poolQuery.data?.items.length ?? summary?.pool.public ?? 0}</p></CardContent></Card>
            <Card><CardContent className="py-4"><p className="text-xs text-slate-500">当前我的私海持有</p><p className="mt-1 text-2xl font-semibold">{poolQuery.data?.holdings ?? summary?.holdings ?? 0} / {poolQuery.data?.maxHold ?? summary?.maxHold ?? '—'}</p></CardContent></Card>
            <Card><CardContent className="py-4"><p className="text-xs text-slate-500">自动回收规则</p><p className="mt-1 text-sm font-medium">{poolQuery.data?.recycleDays ?? summary?.settings.recycleDays ?? 30} 天未跟进自动回收</p></CardContent></Card>
            <Card><CardContent className="py-4"><p className="text-xs text-slate-500">客户总数</p><p className="mt-1 text-2xl font-semibold">{customers.length}</p></CardContent></Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">公海池客户</CardTitle>
              <CardDescription>领取时受个人持有上限校验；超期未跟进由 Worker 定时自动回收。</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr className="border-b">
                    <th className="py-2 pr-4">客户</th>
                    <th className="py-2 pr-4">电话</th>
                    <th className="py-2 pr-4">进入公海时间</th>
                    <th className="py-2 pr-4">回收原因</th>
                    <th className="py-2">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {(poolQuery.data?.items ?? []).map((item) => (
                    <tr key={item.id} className="border-b last:border-0">
                      <td className="py-2 pr-4 font-medium">{item.title}</td>
                      <td className="py-2 pr-4">{text(item.data, 'phone') || '—'}</td>
                      <td className="py-2 pr-4">{formatTime(text(item.data, 'pool_entered_at'))}</td>
                      <td className="py-2 pr-4">{text(item.data, 'recycle_reason') || '—'}</td>
                      <td className="py-2">
                        <Button size="sm" disabled={claimMutation.isPending} onClick={() => claimMutation.mutate(item.id)}>
                          领取
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {(poolQuery.data?.items.length ?? 0) === 0 && (
                    <tr><td colSpan={5} className="py-6 text-center text-slate-400">公海池暂无可领取客户</td></tr>
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">我的私海客户</CardTitle>
              <CardDescription>可将不再跟进的客户手动释放回公海池，释放后其他人可领取。</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr className="border-b">
                    <th className="py-2 pr-4">客户</th>
                    <th className="py-2 pr-4">编号</th>
                    <th className="py-2 pr-4">最近跟进</th>
                    <th className="py-2">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {privateCustomers.map((item) => (
                    <tr key={item.id} className="border-b last:border-0">
                      <td className="py-2 pr-4 font-medium">{item.title}</td>
                      <td className="py-2 pr-4 text-xs text-slate-500">{item.serialNo ?? '—'}</td>
                      <td className="py-2 pr-4">{formatTime(text(item.data, 'last_follow_at'))}</td>
                      <td className="py-2">
                        <Button size="sm" variant="outline" disabled={releaseMutation.isPending} onClick={() => releaseMutation.mutate(item.id)}>
                          释放至公海
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {privateCustomers.length === 0 && (
                    <tr><td colSpan={4} className="py-6 text-center text-slate-400">暂无可见私海客户</td></tr>
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">公海流转记录</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              {(poolQuery.data?.recentLogs ?? summary?.recentLogs ?? []).map((log) => (
                <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0 last:pb-0">
                  <span>
                    <span className="font-medium">{LOG_ACTION_LABEL[log.action] ?? log.action}</span>
                    {log.toUserName ? ` → ${log.toUserName}` : ''}
                    {log.fromUserName ? `（原负责人：${log.fromUserName}）` : ''}
                    {log.reason ? `：${log.reason}` : ''}
                  </span>
                  <span className="text-xs text-slate-400">{formatTime(log.createdAt)}</span>
                </div>
              ))}
              {(poolQuery.data?.recentLogs ?? summary?.recentLogs ?? []).length === 0 && (
                <p className="text-slate-400">暂无流转记录</p>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {tab === 'contracts' && (
        <div className="space-y-4">
          <div className="grid gap-4 xl:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">新建合同 / 订单</CardTitle>
                <CardDescription>创建即提交销售经理审批；审批通过后合同自动生效并初始化待回款余额。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <input className={inputClass} placeholder="合同名称 *" value={contractForm.title} onChange={(e) => setContractForm({ ...contractForm, title: e.target.value })} />
                <select className={inputClass} value={contractForm.customer_id} onChange={(e) => setContractForm({ ...contractForm, customer_id: e.target.value })}>
                  <option value="">选择客户 *</option>
                  {customers.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
                </select>
                <select className={inputClass} value={contractForm.contract_type} onChange={(e) => setContractForm({ ...contractForm, contract_type: e.target.value })}>
                  <option value="contract">合同</option>
                  <option value="order">订单</option>
                </select>
                <input className={inputClass} type="number" min="0" step="0.01" placeholder="合同金额 *" value={contractForm.contract_amount} onChange={(e) => setContractForm({ ...contractForm, contract_amount: e.target.value })} />
                <Button
                  className="w-full"
                  disabled={createContractMutation.isPending || !contractForm.title.trim() || !contractForm.customer_id || !contractForm.contract_amount}
                  onClick={() => createContractMutation.mutate()}
                >
                  创建并提交审批
                </Button>
                <p className="text-xs text-slate-500">
                  审批入口：<Link className="text-slate-900 underline" to="/flow/tasks">我的待办</Link>
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">登记回款</CardTitle>
                <CardDescription>保存后自动聚合回写合同已回款额、待回款余额与回款状态。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <input className={inputClass} placeholder="回款说明 *" value={paymentForm.title} onChange={(e) => setPaymentForm({ ...paymentForm, title: e.target.value })} />
                <select className={inputClass} value={paymentForm.customer_id} onChange={(e) => setPaymentForm({ ...paymentForm, customer_id: e.target.value })}>
                  <option value="">选择客户 *</option>
                  {customers.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
                </select>
                <select className={inputClass} value={paymentForm.contract_id} onChange={(e) => {
                  const contractId = e.target.value;
                  const contract = contracts.find((item) => item.id === contractId);
                  setPaymentForm({
                    ...paymentForm,
                    contract_id: contractId,
                    customer_id: paymentForm.customer_id || (contract ? text(contract.data, 'customer_id') : ''),
                  });
                }}>
                  <option value="">选择合同 *</option>
                  {contracts.map((item) => <option key={item.id} value={item.id}>{item.title}（{formatMoney(item.data.contract_amount)}）</option>)}
                </select>
                <input className={inputClass} type="number" min="0" step="0.01" placeholder="回款金额 *" value={paymentForm.amount} onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })} />
                <div className="grid grid-cols-2 gap-2">
                  <select className={inputClass} value={paymentForm.method} onChange={(e) => setPaymentForm({ ...paymentForm, method: e.target.value })}>
                    <option value="bank">银行转账</option>
                    <option value="wechat">微信</option>
                    <option value="alipay">支付宝</option>
                    <option value="cash">现金</option>
                    <option value="other">其他</option>
                  </select>
                  <select className={inputClass} value={paymentForm.status} onChange={(e) => setPaymentForm({ ...paymentForm, status: e.target.value })}>
                    <option value="confirmed">已确认</option>
                    <option value="pending">待确认</option>
                  </select>
                </div>
                <Button
                  className="w-full"
                  disabled={createPaymentMutation.isPending || !paymentForm.title.trim() || !paymentForm.customer_id || !paymentForm.contract_id || !paymentForm.amount}
                  onClick={() => createPaymentMutation.mutate()}
                >
                  录入回款
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">开票申请</CardTitle>
                <CardDescription>开票金额超过合同金额将被自动化校验拦截，无法提交。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <input className={inputClass} placeholder="开票抬头 *" value={invoiceForm.invoice_title} onChange={(e) => setInvoiceForm({ ...invoiceForm, invoice_title: e.target.value })} />
                <select className={inputClass} value={invoiceForm.customer_id} onChange={(e) => setInvoiceForm({ ...invoiceForm, customer_id: e.target.value })}>
                  <option value="">选择客户 *</option>
                  {customers.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
                </select>
                <select className={inputClass} value={invoiceForm.contract_id} onChange={(e) => {
                  const contractId = e.target.value;
                  const contract = contracts.find((item) => item.id === contractId);
                  setInvoiceForm({
                    ...invoiceForm,
                    contract_id: contractId,
                    customer_id: invoiceForm.customer_id || (contract ? text(contract.data, 'customer_id') : ''),
                  });
                }}>
                  <option value="">选择合同 *</option>
                  {contracts.map((item) => <option key={item.id} value={item.id}>{item.title}（{formatMoney(item.data.contract_amount)}）</option>)}
                </select>
                <input className={inputClass} type="number" min="0" step="0.01" placeholder="开票金额 *" value={invoiceForm.invoice_amount} onChange={(e) => setInvoiceForm({ ...invoiceForm, invoice_amount: e.target.value })} />
                <select className={inputClass} value={invoiceForm.invoice_type} onChange={(e) => setInvoiceForm({ ...invoiceForm, invoice_type: e.target.value })}>
                  <option value="general">增值税普通发票</option>
                  <option value="special">增值税专用发票</option>
                  <option value="e_invoice">电子发票</option>
                </select>
                <Button
                  className="w-full"
                  disabled={createInvoiceMutation.isPending || !invoiceForm.invoice_title.trim() || !invoiceForm.customer_id || !invoiceForm.contract_id || !invoiceForm.invoice_amount}
                  onClick={() => createInvoiceMutation.mutate()}
                >
                  提交开票申请
                </Button>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">合同 / 订单</CardTitle>
              <CardDescription>合同状态、已回款额、待回款余额与回款状态。</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr className="border-b">
                    <th className="py-2 pr-4">合同</th>
                    <th className="py-2 pr-4">客户</th>
                    <th className="py-2 pr-4">合同金额</th>
                    <th className="py-2 pr-4">已回款</th>
                    <th className="py-2 pr-4">待回款余额</th>
                    <th className="py-2 pr-4">回款状态</th>
                    <th className="py-2">合同状态</th>
                  </tr>
                </thead>
                <tbody>
                  {contracts.map((item) => (
                    <tr key={item.id} className="border-b last:border-0">
                      <td className="py-2 pr-4 font-medium">{item.title}</td>
                      <td className="py-2 pr-4">{customerNameById.get(text(item.data, 'customer_id')) ?? '—'}</td>
                      <td className="py-2 pr-4">{formatMoney(item.data.contract_amount)}</td>
                      <td className="py-2 pr-4">{formatMoney(item.data.paid_amount)}</td>
                      <td className="py-2 pr-4">{formatMoney(item.data.unpaid_amount)}</td>
                      <td className="py-2 pr-4">{PAYMENT_STATUS_LABEL[text(item.data, 'payment_status')] ?? text(item.data, 'payment_status') ?? '—'}</td>
                      <td className="py-2">{CONTRACT_STATUS_LABEL[text(item.data, 'contract_status')] ?? text(item.data, 'contract_status') ?? '—'}</td>
                    </tr>
                  ))}
                  {contracts.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-slate-400">暂无合同</td></tr>}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader><CardTitle className="text-base">回款记录</CardTitle></CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs uppercase text-slate-500">
                    <tr className="border-b"><th className="py-2 pr-4">说明</th><th className="py-2 pr-4">合同</th><th className="py-2 pr-4">金额</th><th className="py-2">确认状态</th></tr>
                  </thead>
                  <tbody>
                    {(paymentsQuery.data?.items ?? []).map((item) => (
                      <tr key={item.id} className="border-b last:border-0">
                        <td className="py-2 pr-4">{item.title}</td>
                        <td className="py-2 pr-4">{contracts.find((c) => c.id === text(item.data, 'contract_id'))?.title ?? '—'}</td>
                        <td className="py-2 pr-4">{formatMoney(item.data.amount)}</td>
                        <td className="py-2">{text(item.data, 'status') === 'confirmed' ? '已确认' : '待确认'}</td>
                      </tr>
                    ))}
                    {(paymentsQuery.data?.items.length ?? 0) === 0 && <tr><td colSpan={4} className="py-6 text-center text-slate-400">暂无回款</td></tr>}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-base">开票申请</CardTitle></CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs uppercase text-slate-500">
                    <tr className="border-b"><th className="py-2 pr-4">抬头</th><th className="py-2 pr-4">合同</th><th className="py-2 pr-4">开票金额</th><th className="py-2">状态</th></tr>
                  </thead>
                  <tbody>
                    {(invoicesQuery.data?.items ?? []).map((item) => (
                      <tr key={item.id} className="border-b last:border-0">
                        <td className="py-2 pr-4">{item.title}</td>
                        <td className="py-2 pr-4">{contracts.find((c) => c.id === text(item.data, 'contract_id'))?.title ?? '—'}</td>
                        <td className="py-2 pr-4">{formatMoney(item.data.invoice_amount)}</td>
                        <td className="py-2">{INVOICE_STATUS_LABEL[text(item.data, 'status')] ?? text(item.data, 'status') ?? '—'}</td>
                      </tr>
                    ))}
                    {(invoicesQuery.data?.items.length ?? 0) === 0 && <tr><td colSpan={4} className="py-6 text-center text-slate-400">暂无开票申请</td></tr>}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {tab === 'performance' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-600">
              数据范围：
              {performance
                ? performance.scope.unrestricted
                  ? '全部数据（不受部门限制）'
                  : `本部门及下级（归属组织 ${performance.scope.orgIds.length} 个）`
                : '加载中…'}
            </p>
            <Button size="sm" variant="outline" onClick={() => void performanceQuery.refetch()}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> 刷新
            </Button>
          </div>

          {performanceQuery.isError && (
            <Card className="border-rose-200 bg-rose-50">
              <CardContent className="py-4 text-sm text-rose-800">
                看板加载失败：{(performanceQuery.error as Error).message}
              </CardContent>
            </Card>
          )}

          <div className="grid gap-4 md:grid-cols-4">
            <Card><CardContent className="py-4"><p className="text-xs text-slate-500">已审批合同数</p><p className="mt-1 text-2xl font-semibold">{performance?.summary.contractCount ?? 0}</p></CardContent></Card>
            <Card><CardContent className="py-4"><p className="text-xs text-slate-500">合同总额</p><p className="mt-1 text-2xl font-semibold">{formatMoney(performance?.summary.contractAmount ?? 0)}</p></CardContent></Card>
            <Card><CardContent className="py-4"><p className="text-xs text-slate-500">已回款额</p><p className="mt-1 text-2xl font-semibold text-emerald-700">{formatMoney(performance?.summary.paidAmount ?? 0)}</p></CardContent></Card>
            <Card><CardContent className="py-4"><p className="text-xs text-slate-500">待回款余额</p><p className="mt-1 text-2xl font-semibold text-amber-700">{formatMoney(performance?.summary.unpaidAmount ?? 0)}</p></CardContent></Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">销售漏斗（按商机阶段）</CardTitle>
              <CardDescription>商机数量与预计金额，按当前用户数据范围过滤。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {(performance?.funnel ?? []).map((stage) => {
                const maxCount = Math.max(1, ...(performance?.funnel ?? []).map((item) => item.count));
                const width = Math.max(4, Math.round((stage.count / maxCount) * 100));
                return (
                  <div key={stage.stage} className="space-y-1">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium">{stage.label}</span>
                      <span className="text-slate-600">{stage.count} 个 / {formatMoney(stage.amount)}</span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-slate-100">
                      <div className="h-2.5 rounded-full bg-slate-700" style={{ width: `${width}%` }} />
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>

          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader><CardTitle className="text-base">部门业绩排行</CardTitle><CardDescription>按合同归属部门统计，金额与真实合同/回款一致。</CardDescription></CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs uppercase text-slate-500">
                    <tr className="border-b"><th className="py-2 pr-4">部门</th><th className="py-2 pr-4">合同数</th><th className="py-2 pr-4">合同额</th><th className="py-2 pr-4">已回款</th><th className="py-2 pr-4">待回款</th><th className="py-2">回款率</th></tr>
                  </thead>
                  <tbody>
                    {(performance?.deptRanking ?? []).map((row) => (
                      <tr key={row.orgId ?? 'unassigned'} className="border-b last:border-0">
                        <td className="py-2 pr-4 font-medium">{row.orgName}</td>
                        <td className="py-2 pr-4">{row.contractCount}</td>
                        <td className="py-2 pr-4">{formatMoney(row.contractAmount)}</td>
                        <td className="py-2 pr-4">{formatMoney(row.paidAmount)}</td>
                        <td className="py-2 pr-4">{formatMoney(row.unpaidAmount)}</td>
                        <td className="py-2">{row.collectionRate}%</td>
                      </tr>
                    ))}
                    {(performance?.deptRanking.length ?? 0) === 0 && <tr><td colSpan={6} className="py-6 text-center text-slate-400">暂无部门业绩</td></tr>}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-base">人员业绩排行</CardTitle><CardDescription>按合同负责人统计，支持销售经理查看本部门及下级人员。</CardDescription></CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs uppercase text-slate-500">
                    <tr className="border-b"><th className="py-2 pr-4">人员</th><th className="py-2 pr-4">合同数</th><th className="py-2 pr-4">合同额</th><th className="py-2 pr-4">已回款</th><th className="py-2 pr-4">待回款</th><th className="py-2">回款率</th></tr>
                  </thead>
                  <tbody>
                    {(performance?.userRanking ?? []).map((row) => (
                      <tr key={row.userId ?? 'unassigned'} className="border-b last:border-0">
                        <td className="py-2 pr-4 font-medium">{row.userName}</td>
                        <td className="py-2 pr-4">{row.contractCount}</td>
                        <td className="py-2 pr-4">{formatMoney(row.contractAmount)}</td>
                        <td className="py-2 pr-4">{formatMoney(row.paidAmount)}</td>
                        <td className="py-2 pr-4">{formatMoney(row.unpaidAmount)}</td>
                        <td className="py-2">{row.collectionRate}%</td>
                      </tr>
                    ))}
                    {(performance?.userRanking.length ?? 0) === 0 && <tr><td colSpan={6} className="py-6 text-center text-slate-400">暂无人员业绩</td></tr>}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}