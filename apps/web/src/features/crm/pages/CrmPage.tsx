import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  Button,
  ConfirmDialog,
  DataTable,
  FilterBar,
  FormDrawer,
  FormField,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusTag,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
  type StatusTone,
} from '@atlas/ui-web';
import { Card, CardContent } from '@/components/ui/card';
import { crmApi, type CrmPoolLog, type CrmPublicCustomer, type CrmRecordView } from '@/features/crm/api';
import { queryKeys } from '@/lib/query';

const LEAD_STATUS_MAP: Record<string, { label: string; tone: StatusTone }> = {
  new: { label: '新线索', tone: 'info' },
  following: { label: '跟进中', tone: 'warning' },
  converted: { label: '已转化', tone: 'success' },
  invalid: { label: '无效线索', tone: 'neutral' },
};

const CONTRACT_STATUS_MAP: Record<string, { label: string; tone: StatusTone }> = {
  draft: { label: '审批中', tone: 'neutral' },
  effective: { label: '已生效', tone: 'info' },
  completed: { label: '已完成', tone: 'success' },
  terminated: { label: '已终止', tone: 'danger' },
};

const PAYMENT_STATUS_MAP: Record<string, { label: string; tone: StatusTone }> = {
  unpaid: { label: '未回款', tone: 'danger' },
  partial: { label: '部分回款', tone: 'warning' },
  paid: { label: '已回款', tone: 'success' },
};

const INVOICE_STATUS_MAP: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: '待开票', tone: 'warning' },
  issued: { label: '已开票', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
};

const LOG_ACTION_LABEL: Record<string, string> = {
  claim: '领取客户',
  release: '释放回公海',
  recycle: '超期自动回收',
  convert: '线索转化',
};

const PAYMENT_METHOD_LABEL: Record<string, string> = {
  bank: '银行转账',
  wechat: '微信',
  alipay: '支付宝',
  cash: '现金',
  other: '其他',
};

const INVOICE_TYPE_LABEL: Record<string, string> = {
  general: '增值税普通发票',
  special: '增值税专用发票',
  e_invoice: '电子发票',
};

type SubView = 'leads' | 'pool' | 'contracts' | 'payments' | 'invoices';
type PoolSubTab = 'public' | 'private' | 'logs';
type ActiveDrawer = 'lead' | 'contract' | 'payment' | 'invoice' | null;

function text(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function formatMoney(value: unknown): string {
  const num = Number(value ?? 0);
  return Number.isFinite(num)
    ? `¥${num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '—';
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

export default function CrmPage() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<SubView>('leads');
  const [poolSubTab, setPoolSubTab] = useState<PoolSubTab>('public');
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>(null);
  const [dupModalOpen, setDupModalOpen] = useState(false);

  /* 高危确认弹窗状态 */
  const [convertConfirmLead, setConvertConfirmLead] = useState<CrmRecordView | null>(null);
  const [releaseConfirmCustomer, setReleaseConfirmCustomer] = useState<CrmRecordView | null>(null);

  /* 各视图筛选态 */
  const [leadFilters, setLeadFilters] = useState<FilterValues>({ keyword: '', status: '' });
  const [contractFilters, setContractFilters] = useState<FilterValues>({ keyword: '', paymentStatus: '' });
  const [searchKeyword, setSearchKeyword] = useState('');

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['crm'] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.config.all });
  };

  /* 按需查询数据 */
  const summaryQuery = useQuery({ queryKey: ['crm', 'summary'], queryFn: crmApi.summary, retry: false });
  const poolQuery = useQuery({
    queryKey: ['crm', 'public-pool'],
    queryFn: crmApi.publicPool,
    retry: false,
    enabled: view === 'pool',
  });
  const leadsQuery = useQuery({
    queryKey: ['crm', 'records', 'crm_lead'],
    queryFn: () => crmApi.queryRecords('crm_lead', { pageSize: 100 }),
    retry: false,
    enabled: view === 'leads',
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
    enabled: view === 'contracts' || view === 'payments' || view === 'invoices',
  });
  const paymentsQuery = useQuery({
    queryKey: ['crm', 'records', 'crm_payment'],
    queryFn: () => crmApi.queryRecords('crm_payment', { pageSize: 50 }),
    retry: false,
    enabled: view === 'payments',
  });
  const invoicesQuery = useQuery({
    queryKey: ['crm', 'records', 'crm_invoice'],
    queryFn: () => crmApi.queryRecords('crm_invoice', { pageSize: 50 }),
    retry: false,
    enabled: view === 'invoices',
  });

  const customers = useMemo(() => customersQuery.data?.items ?? [], [customersQuery.data?.items]);
  const contracts = useMemo(() => contractsQuery.data?.items ?? [], [contractsQuery.data?.items]);
  const leads = useMemo(() => leadsQuery.data?.items ?? [], [leadsQuery.data?.items]);
  const privateCustomers = useMemo(
    () => customers.filter((item) => text(item.data, 'pool_status') !== 'public'),
    [customers],
  );
  const customerNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of customers) map.set(item.id, item.title);
    return map;
  }, [customers]);
  const contractNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of contracts) map.set(item.id, item.title);
    return map;
  }, [contracts]);

  /* ---------------- 表单状态 ---------------- */
  const [dupForm, setDupForm] = useState({ name: '', phone: '', taxNo: '' });
  const [leadForm, setLeadForm] = useState({
    name: '',
    company_name: '',
    contact_name: '',
    phone: '',
    source: 'web',
    intent_level: 'B',
  });
  const [contractForm, setContractForm] = useState({
    title: '',
    customer_id: '',
    contract_type: 'contract',
    contract_amount: '',
  });
  const [paymentForm, setPaymentForm] = useState({
    title: '',
    customer_id: '',
    contract_id: '',
    amount: '',
    method: 'bank',
    status: 'confirmed',
  });
  const [invoiceForm, setInvoiceForm] = useState({
    invoice_title: '',
    customer_id: '',
    contract_id: '',
    invoice_amount: '',
    invoice_type: 'general',
  });

  /* ---------------- 变更操作 ---------------- */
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
      setActiveDrawer(null);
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
      toast.success(result.duplicate ? '线索已转化过，已定位客户' : '线索已转化为正式客户并创建初始商机');
      setConvertConfirmLead(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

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
      toast.success('客户已释放回公海池');
      setReleaseConfirmCustomer(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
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
      toast.success('合同已创建并提交审批，可在「我的待办」中跟踪进度');
      setContractForm({ title: '', customer_id: '', contract_type: 'contract', contract_amount: '' });
      setActiveDrawer(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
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
      toast.success('回款已登记，合同已回款额与待回款余额已自动重算');
      setPaymentForm({ title: '', customer_id: '', contract_id: '', amount: '', method: 'bank', status: 'confirmed' });
      setActiveDrawer(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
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
      setActiveDrawer(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  /* 合同行内快捷预填登记回款/申请开票 */
  const openPaymentForContract = (contract: CrmRecordView) => {
    const customerId = text(contract.data, 'customer_id');
    setPaymentForm({
      title: `${contract.title} 回款`,
      customer_id: customerId,
      contract_id: contract.id,
      amount: String(contract.data.unpaid_amount ?? ''),
      method: 'bank',
      status: 'confirmed',
    });
    setActiveDrawer('payment');
  };

  const openInvoiceForContract = (contract: CrmRecordView) => {
    const customerId = text(contract.data, 'customer_id');
    setInvoiceForm({
      invoice_title: customerNameById.get(customerId) ?? '',
      customer_id: customerId,
      contract_id: contract.id,
      invoice_amount: String(contract.data.contract_amount ?? ''),
      invoice_type: 'special',
    });
    setActiveDrawer('invoice');
  };

  /* ---------------- 过滤数据 ---------------- */
  const filteredLeads = useMemo(() => {
    const kw = (leadFilters.keyword ?? '').trim().toLowerCase();
    return leads.filter((l) => {
      if (leadFilters.status && text(l.data, 'status') !== leadFilters.status) return false;
      if (
        kw &&
        !l.title.toLowerCase().includes(kw) &&
        !text(l.data, 'company_name').toLowerCase().includes(kw) &&
        !text(l.data, 'phone').toLowerCase().includes(kw)
      ) {
        return false;
      }
      return true;
    });
  }, [leads, leadFilters]);

  const filteredContracts = useMemo(() => {
    const kw = (contractFilters.keyword ?? '').trim().toLowerCase();
    return contracts.filter((c) => {
      if (contractFilters.paymentStatus && text(c.data, 'payment_status') !== contractFilters.paymentStatus) {
        return false;
      }
      const customerName = (customerNameById.get(text(c.data, 'customer_id')) ?? '').toLowerCase();
      if (kw && !c.title.toLowerCase().includes(kw) && !customerName.includes(kw)) return false;
      return true;
    });
  }, [contracts, contractFilters, customerNameById]);

  const filteredPayments = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase();
    return (paymentsQuery.data?.items ?? []).filter(
      (p) =>
        !kw ||
        p.title.toLowerCase().includes(kw) ||
        (contractNameById.get(text(p.data, 'contract_id')) ?? '').toLowerCase().includes(kw),
    );
  }, [paymentsQuery.data, searchKeyword, contractNameById]);

  const filteredInvoices = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase();
    return (invoicesQuery.data?.items ?? []).filter(
      (inv) =>
        !kw ||
        inv.title.toLowerCase().includes(kw) ||
        (contractNameById.get(text(inv.data, 'contract_id')) ?? '').toLowerCase().includes(kw),
    );
  }, [invoicesQuery.data, searchKeyword, contractNameById]);

  /* ---------------- 列定义（全量 DataTable） ---------------- */
  const leadColumns: Array<DataTableColumn<CrmRecordView>> = [
    { id: 'serialNo', header: '编号', cell: ({ row }) => <span className="num text-xs text-ink-3">{row.original.serialNo ?? '—'}</span> },
    { id: 'title', header: '线索名称', cell: ({ row }) => <span className="font-medium text-ink">{row.original.title}</span> },
    { id: 'company', header: '公司名称', cell: ({ row }) => <span className="text-ink-2">{text(row.original.data, 'company_name') || '—'}</span> },
    { id: 'contact', header: '联系人', cell: ({ row }) => <span className="text-ink-2">{text(row.original.data, 'contact_name') || '—'}</span> },
    { id: 'phone', header: '联系电话', cell: ({ row }) => <span className="num text-ink-2">{text(row.original.data, 'phone') || '—'}</span> },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => {
        const raw = text(row.original.data, 'status');
        const meta = LEAD_STATUS_MAP[raw] ?? { label: raw || '—', tone: 'neutral' as StatusTone };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) =>
        text(row.original.data, 'status') === 'converted' ? (
          <span className="text-xs text-success">已转化</span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={convertMutation.isPending}
            onClick={() => setConvertConfirmLead(row.original)}
          >
            转化为客户
          </Button>
        ),
    },
  ];

  const publicPoolColumns: Array<DataTableColumn<CrmPublicCustomer>> = [
    { id: 'title', header: '客户名称', cell: ({ row }) => <span className="font-medium text-ink">{row.original.title}</span> },
    { id: 'phone', header: '联系电话', cell: ({ row }) => <span className="num text-ink-2">{text(row.original.data, 'phone') || '—'}</span> },
    { id: 'enteredAt', header: '进入公海时间', cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(text(row.original.data, 'pool_entered_at'))}</span> },
    { id: 'reason', header: '回收原因', cell: ({ row }) => <span className="text-ink-2">{text(row.original.data, 'recycle_reason') || '—'}</span> },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <Button size="sm" disabled={claimMutation.isPending} onClick={() => claimMutation.mutate(row.original.id)}>
          领取客户
        </Button>
      ),
    },
  ];

  const privateColumns: Array<DataTableColumn<CrmRecordView>> = [
    { id: 'serialNo', header: '编号', cell: ({ row }) => <span className="num text-xs text-ink-3">{row.original.serialNo ?? '—'}</span> },
    { id: 'title', header: '客户名称', cell: ({ row }) => <span className="font-medium text-ink">{row.original.title}</span> },
    { id: 'phone', header: '联系电话', cell: ({ row }) => <span className="num text-ink-2">{text(row.original.data, 'phone') || '—'}</span> },
    { id: 'lastFollow', header: '最近跟进', cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(text(row.original.data, 'last_follow_at'))}</span> },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <Button
          size="sm"
          variant="outline"
          disabled={releaseMutation.isPending}
          onClick={() => setReleaseConfirmCustomer(row.original)}
        >
          释放至公海
        </Button>
      ),
    },
  ];

  const logColumns: Array<DataTableColumn<CrmPoolLog>> = [
    { id: 'action', header: '流转动作', cell: ({ row }) => <StatusTag tone="info" label={LOG_ACTION_LABEL[row.original.action] ?? row.original.action} /> },
    { id: 'from', header: '原负责人', cell: ({ row }) => <span className="text-ink-2">{row.original.fromUserName ?? '—'}</span> },
    { id: 'to', header: '新负责人', cell: ({ row }) => <span className="text-ink">{row.original.toUserName ?? '公海池'}</span> },
    { id: 'reason', header: '说明', cell: ({ row }) => <span className="text-ink-2">{row.original.reason ?? '—'}</span> },
    { id: 'time', header: '时间', cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(row.original.createdAt)}</span> },
  ];

  const contractColumns: Array<DataTableColumn<CrmRecordView>> = [
    { id: 'title', header: '合同 / 订单', cell: ({ row }) => <span className="font-medium text-ink">{row.original.title}</span> },
    { id: 'customer', header: '客户', cell: ({ row }) => <span className="text-ink-2">{customerNameById.get(text(row.original.data, 'customer_id')) ?? '—'}</span> },
    { id: 'amount', header: '合同总额', cell: ({ row }) => <span className="num font-medium text-ink">{formatMoney(row.original.data.contract_amount)}</span> },
    { id: 'paid', header: '已回款', cell: ({ row }) => <span className="num text-success">{formatMoney(row.original.data.paid_amount)}</span> },
    { id: 'unpaid', header: '待回款余额', cell: ({ row }) => <span className="num text-warning">{formatMoney(row.original.data.unpaid_amount)}</span> },
    {
      id: 'paymentStatus',
      header: '回款状态',
      cell: ({ row }) => {
        const raw = text(row.original.data, 'payment_status');
        const meta = PAYMENT_STATUS_MAP[raw] ?? { label: raw || '—', tone: 'neutral' as StatusTone };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'contractStatus',
      header: '合同状态',
      cell: ({ row }) => {
        const raw = text(row.original.data, 'contract_status');
        const meta = CONTRACT_STATUS_MAP[raw] ?? { label: raw || '—', tone: 'neutral' as StatusTone };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'actions',
      header: '快捷操作',
      cell: ({ row }) => (
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => openPaymentForContract(row.original)}>
            登记回款
          </Button>
          <Button size="sm" variant="ghost" onClick={() => openInvoiceForContract(row.original)}>
            申请开票
          </Button>
        </div>
      ),
    },
  ];

  const paymentColumns: Array<DataTableColumn<CrmRecordView>> = [
    { id: 'title', header: '回款说明', cell: ({ row }) => <span className="font-medium text-ink">{row.original.title}</span> },
    { id: 'contract', header: '关联合同', cell: ({ row }) => <span className="text-ink-2">{contractNameById.get(text(row.original.data, 'contract_id')) ?? '—'}</span> },
    { id: 'method', header: '收款方式', cell: ({ row }) => <span className="text-ink-2">{PAYMENT_METHOD_LABEL[text(row.original.data, 'method')] ?? '—'}</span> },
    { id: 'amount', header: '回款金额', cell: ({ row }) => <span className="num font-semibold text-success">{formatMoney(row.original.data.amount)}</span> },
    {
      id: 'status',
      header: '确认状态',
      cell: ({ row }) => (
        <StatusTag
          tone={text(row.original.data, 'status') === 'confirmed' ? 'success' : 'warning'}
          label={text(row.original.data, 'status') === 'confirmed' ? '已确认' : '待确认'}
        />
      ),
    },
  ];

  const invoiceColumns: Array<DataTableColumn<CrmRecordView>> = [
    { id: 'title', header: '开票抬头', cell: ({ row }) => <span className="font-medium text-ink">{row.original.title}</span> },
    { id: 'contract', header: '关联合同', cell: ({ row }) => <span className="text-ink-2">{contractNameById.get(text(row.original.data, 'contract_id')) ?? '—'}</span> },
    { id: 'type', header: '发票类型', cell: ({ row }) => <span className="text-ink-2">{INVOICE_TYPE_LABEL[text(row.original.data, 'invoice_type')] ?? '—'}</span> },
    { id: 'amount', header: '开票金额', cell: ({ row }) => <span className="num font-semibold text-ink">{formatMoney(row.original.data.invoice_amount)}</span> },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => {
        const raw = text(row.original.data, 'status');
        const meta = INVOICE_STATUS_MAP[raw] ?? { label: raw || '—', tone: 'neutral' as StatusTone };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
  ];

  const leadFilterFields: FilterField[] = [
    { key: 'keyword', label: '搜索线索', placeholder: '搜索线索名、公司或手机号…' },
    {
      key: 'status',
      label: '状态',
      type: 'select',
      options: Object.entries(LEAD_STATUS_MAP).map(([value, meta]) => ({ value, label: meta.label })),
    },
  ];

  const contractFilterFields: FilterField[] = [
    { key: 'keyword', label: '搜索合同', placeholder: '搜索合同名称或客户名称…' },
    {
      key: 'paymentStatus',
      label: '回款状态',
      type: 'select',
      options: Object.entries(PAYMENT_STATUS_MAP).map(([value, meta]) => ({ value, label: meta.label })),
    },
  ];

  const summary = summaryQuery.data;

  /* 顶部动态主操作按钮 */
  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" onClick={() => setDupModalOpen(true)}>
        <Search className="h-4 w-4" /> 客户查重
      </Button>
      {view === 'leads' && (
        <Button onClick={() => setActiveDrawer('lead')}>
          <Plus className="h-4 w-4" /> 录入线索
        </Button>
      )}
      {view === 'contracts' && (
        <Button onClick={() => setActiveDrawer('contract')}>
          <Plus className="h-4 w-4" /> 新建合同
        </Button>
      )}
      {view === 'payments' && (
        <Button onClick={() => setActiveDrawer('payment')}>
          <Plus className="h-4 w-4" /> 登记回款
        </Button>
      )}
      {view === 'invoices' && (
        <Button onClick={() => setActiveDrawer('invoice')}>
          <Plus className="h-4 w-4" /> 申请开票
        </Button>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="客户与销售"
        description="线索转化、客户公海池流转、合同订单审批、回款核销与开票申请全闭环台账。"
        actions={headerActions}
      />

      {summaryQuery.isError && (
        <div className="rounded-card border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-ink">
          尚未启用轻量 CRM 业务包，请前往「模板中心」安装并启用后刷新本页。
        </div>
      )}

      {/* 5 个清晰分段子视图 */}
      <div className="inline-flex flex-wrap rounded-control border border-line bg-muted/60 p-1">
        {(
          [
            ['leads', '线索管理'],
            ['pool', '客户与公海'],
            ['contracts', '合同订单'],
            ['payments', '回款记录'],
            ['invoices', '开票申请'],
          ] as Array<[SubView, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setView(key);
              setSearchKeyword('');
            }}
            className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
              view === key ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 视图 1：线索管理 */}
      {view === 'leads' && (
        <div className="space-y-4">
          <FilterBar
            fields={leadFilterFields}
            value={leadFilters}
            onChange={setLeadFilters}
            onReset={() => setLeadFilters({ keyword: '', status: '' })}
          />
          <DataTable
            columns={leadColumns}
            data={filteredLeads}
            rowKey={(row) => row.id}
            loading={leadsQuery.isLoading}
            emptyTitle="暂无线索记录"
            emptyDescription="点击右上角「录入线索」登记新商机线索。"
          />
        </div>
      )}

      {/* 视图 2：客户与公海 */}
      {view === 'pool' && (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardContent className="py-4">
                <p className="text-xs text-ink-3">公海池可领客户</p>
                <p className="num mt-1 text-2xl font-bold text-ink">
                  {poolQuery.data?.items.length ?? summary?.pool.public ?? 0}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-4">
                <p className="text-xs text-ink-3">我的私海持有 / 上限</p>
                <p className="num mt-1 text-2xl font-bold text-primary">
                  {poolQuery.data?.holdings ?? summary?.holdings ?? 0}
                  <span className="ml-1 text-sm font-normal text-ink-3">
                    / {poolQuery.data?.maxHold ?? summary?.maxHold ?? '—'}
                  </span>
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-4">
                <p className="text-xs text-ink-3">超期自动回收规则</p>
                <p className="mt-1.5 text-sm font-semibold text-ink">
                  <span className="num">{poolQuery.data?.recycleDays ?? summary?.settings.recycleDays ?? 30}</span> 天未跟进自动回收
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-4">
                <p className="text-xs text-ink-3">客户档案总数</p>
                <p className="num mt-1 text-2xl font-bold text-ink">{customers.length}</p>
              </CardContent>
            </Card>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['public', `公海池（${poolQuery.data?.items.length ?? 0}）`],
                ['private', `我的私海客户（${privateCustomers.length}）`],
                ['logs', '流转记录'],
              ] as Array<[PoolSubTab, string]>
            ).map(([key, label]) => (
              <Button
                key={key}
                size="sm"
                variant={poolSubTab === key ? 'primary' : 'outline'}
                onClick={() => setPoolSubTab(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          {poolSubTab === 'public' && (
            <DataTable
              columns={publicPoolColumns}
              data={poolQuery.data?.items ?? []}
              rowKey={(row) => row.id}
              loading={poolQuery.isLoading}
              emptyTitle="公海池暂无可领取客户"
              emptyDescription="超期未跟进或手动释放的客户将自动进入公海池供销售领取。"
            />
          )}
          {poolSubTab === 'private' && (
            <DataTable
              columns={privateColumns}
              data={privateCustomers}
              rowKey={(row) => row.id}
              loading={customersQuery.isLoading}
              emptyTitle="暂无私海客户"
              emptyDescription="可前往公海池领取客户或将线索转化为正式客户。"
            />
          )}
          {poolSubTab === 'logs' && (
            <DataTable
              columns={logColumns}
              data={poolQuery.data?.recentLogs ?? summary?.recentLogs ?? []}
              rowKey={(row) => row.id}
              loading={poolQuery.isLoading}
              emptyTitle="暂无公海流转记录"
            />
          )}
        </div>
      )}

      {/* 视图 3：合同订单 */}
      {view === 'contracts' && (
        <div className="space-y-4">
          <FilterBar
            fields={contractFilterFields}
            value={contractFilters}
            onChange={setContractFilters}
            onReset={() => setContractFilters({ keyword: '', paymentStatus: '' })}
            extra={
              <Link className="text-xs font-medium text-primary hover:underline" to="/flow/tasks">
                前往「我的待办」审批合同 →
              </Link>
            }
          />
          <DataTable
            columns={contractColumns}
            data={filteredContracts}
            rowKey={(row) => row.id}
            loading={contractsQuery.isLoading}
            emptyTitle="暂无合同或订单"
            emptyDescription="点击右上角「新建合同」发起合同审批，行内支持一键登记回款与开票。"
          />
        </div>
      )}

      {/* 视图 4：回款记录 */}
      {view === 'payments' && (
        <div className="space-y-4">
          <FilterBar
            fields={[{ key: 'keyword', label: '搜索回款', placeholder: '搜索回款说明或合同名称…' }]}
            value={{ keyword: searchKeyword }}
            onChange={(v) => setSearchKeyword(v.keyword ?? '')}
            onReset={() => setSearchKeyword('')}
          />
          <DataTable
            columns={paymentColumns}
            data={filteredPayments}
            rowKey={(row) => row.id}
            loading={paymentsQuery.isLoading}
            emptyTitle="暂无回款记录"
          />
        </div>
      )}

      {/* 视图 5：开票申请 */}
      {view === 'invoices' && (
        <div className="space-y-4">
          <FilterBar
            fields={[{ key: 'keyword', label: '搜索开票', placeholder: '搜索开票抬头或合同名称…' }]}
            value={{ keyword: searchKeyword }}
            onChange={(v) => setSearchKeyword(v.keyword ?? '')}
            onReset={() => setSearchKeyword('')}
          />
          <DataTable
            columns={invoiceColumns}
            data={filteredInvoices}
            rowKey={(row) => row.id}
            loading={invoicesQuery.isLoading}
            emptyTitle="暂无开票申请"
          />
        </div>
      )}

      {/* 居中弹窗：客户查重 */}
      <Modal
        open={dupModalOpen}
        title="客户与线索查重"
        description="输入公司名称、手机号或税号，快速校验是否已存在档案。"
        onClose={() => setDupModalOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setDupModalOpen(false)}>
              关闭
            </Button>
            <Button
              disabled={
                duplicateMutation.isPending ||
                (!dupForm.name.trim() && !dupForm.phone.trim() && !dupForm.taxNo.trim())
              }
              onClick={() => duplicateMutation.mutate()}
            >
              {duplicateMutation.isPending ? '查询中…' : '开始查重'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="客户 / 公司名称">
            <Input
              placeholder="输入关键词模糊匹配"
              value={dupForm.name}
              onChange={(e) => setDupForm({ ...dupForm, name: e.target.value })}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="联系电话">
              <Input
                className="num"
                placeholder="手机号或座机"
                value={dupForm.phone}
                onChange={(e) => setDupForm({ ...dupForm, phone: e.target.value })}
              />
            </FormField>
            <FormField label="纳税人识别号">
              <Input
                className="num"
                placeholder="税号（可选）"
                value={dupForm.taxNo}
                onChange={(e) => setDupForm({ ...dupForm, taxNo: e.target.value })}
              />
            </FormField>
          </div>
          {duplicateMutation.data && (
            <div className="space-y-2 rounded-xl border border-line bg-muted/45 p-3.5 text-sm">
              {duplicateMutation.data.count === 0 ? (
                <p className="text-success">未发现重复客户或线索，可放心录入。</p>
              ) : (
                duplicateMutation.data.duplicates.map((item) => (
                  <div key={item.recordId} className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-ink">
                      {item.title}（{item.objectCode === 'crm_customer' ? '正式客户' : '线索'}）
                    </span>
                    <span className="text-warning">命中：{item.matchedFields.join('、') || '—'}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* 抽屉 1：录入线索 */}
      <FormDrawer
        open={activeDrawer === 'lead'}
        title="录入线索"
        description="录入后可一键转化为正式客户、主联系人与初始商机。"
        width="md"
        onClose={() => setActiveDrawer(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setActiveDrawer(null)}>
              取消
            </Button>
            <Button
              disabled={createLeadMutation.isPending || !leadForm.name.trim()}
              onClick={() => createLeadMutation.mutate()}
            >
              {createLeadMutation.isPending ? '保存中…' : '保存线索'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="线索名称" required>
            <Input
              placeholder="例如：苏州精工自动化改造需求"
              value={leadForm.name}
              onChange={(e) => setLeadForm({ ...leadForm, name: e.target.value })}
            />
          </FormField>
          <FormField label="客户 / 公司名称">
            <Input
              placeholder="公司全称"
              value={leadForm.company_name}
              onChange={(e) => setLeadForm({ ...leadForm, company_name: e.target.value })}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="联系人">
              <Input
                placeholder="姓名"
                value={leadForm.contact_name}
                onChange={(e) => setLeadForm({ ...leadForm, contact_name: e.target.value })}
              />
            </FormField>
            <FormField label="联系电话">
              <Input
                className="num"
                placeholder="手机号"
                value={leadForm.phone}
                onChange={(e) => setLeadForm({ ...leadForm, phone: e.target.value })}
              />
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="线索来源">
              <Select value={leadForm.source} onChange={(e) => setLeadForm({ ...leadForm, source: e.target.value })}>
                <option value="web">官网表单</option>
                <option value="phone">电话来电</option>
                <option value="referral">老客户转介绍</option>
                <option value="exhibition">展会活动</option>
                <option value="ads">广告投放</option>
                <option value="other">其他</option>
              </Select>
            </FormField>
            <FormField label="意向等级">
              <Select
                value={leadForm.intent_level}
                onChange={(e) => setLeadForm({ ...leadForm, intent_level: e.target.value })}
              >
                <option value="A">A 高意向</option>
                <option value="B">B 中意向</option>
                <option value="C">C 低意向</option>
              </Select>
            </FormField>
          </div>
        </div>
      </FormDrawer>

      {/* 抽屉 2：新建合同 */}
      <FormDrawer
        open={activeDrawer === 'contract'}
        title="新建合同 / 订单"
        description="提交后自动进入销售经理审批流程，审批通过后生效并生成应收账款。"
        width="md"
        onClose={() => setActiveDrawer(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setActiveDrawer(null)}>
              取消
            </Button>
            <Button
              disabled={
                createContractMutation.isPending ||
                !contractForm.title.trim() ||
                !contractForm.customer_id ||
                !contractForm.contract_amount
              }
              onClick={() => createContractMutation.mutate()}
            >
              {createContractMutation.isPending ? '提交中…' : '创建并提交审批'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="合同名称" required>
            <Input
              placeholder="例如：华东精密 2027 年度主轴供货合同"
              value={contractForm.title}
              onChange={(e) => setContractForm({ ...contractForm, title: e.target.value })}
            />
          </FormField>
          <FormField label="签约客户" required>
            <Select
              value={contractForm.customer_id}
              onChange={(e) => setContractForm({ ...contractForm, customer_id: e.target.value })}
            >
              <option value="">请选择客户</option>
              {customers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="单据类型" required>
              <Select
                value={contractForm.contract_type}
                onChange={(e) => setContractForm({ ...contractForm, contract_type: e.target.value })}
              >
                <option value="contract">正式合同</option>
                <option value="order">销售订单</option>
              </Select>
            </FormField>
            <FormField label="合同金额（元）" required>
              <Input
                type="number"
                min="0"
                step="0.01"
                className="num"
                placeholder="0.00"
                value={contractForm.contract_amount}
                onChange={(e) => setContractForm({ ...contractForm, contract_amount: e.target.value })}
              />
            </FormField>
          </div>
        </div>
      </FormDrawer>

      {/* 抽屉 3：登记回款 */}
      <FormDrawer
        open={activeDrawer === 'payment'}
        title="登记回款"
        description="保存后自动回写合同已回款额、待回款余额与回款状态。"
        width="md"
        onClose={() => setActiveDrawer(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setActiveDrawer(null)}>
              取消
            </Button>
            <Button
              disabled={
                createPaymentMutation.isPending ||
                !paymentForm.title.trim() ||
                !paymentForm.customer_id ||
                !paymentForm.contract_id ||
                !paymentForm.amount
              }
              onClick={() => createPaymentMutation.mutate()}
            >
              {createPaymentMutation.isPending ? '保存中…' : '确认录入回款'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="回款说明" required>
            <Input
              placeholder="例如：首期预付款"
              value={paymentForm.title}
              onChange={(e) => setPaymentForm({ ...paymentForm, title: e.target.value })}
            />
          </FormField>
          <FormField label="关联合同" required>
            <Select
              value={paymentForm.contract_id}
              onChange={(e) => {
                const contractId = e.target.value;
                const contract = contracts.find((item) => item.id === contractId);
                setPaymentForm({
                  ...paymentForm,
                  contract_id: contractId,
                  customer_id: contract ? text(contract.data, 'customer_id') : paymentForm.customer_id,
                });
              }}
            >
              <option value="">请选择合同</option>
              {contracts.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}（{formatMoney(item.data.contract_amount)}）
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="付款客户" required>
            <Select
              value={paymentForm.customer_id}
              onChange={(e) => setPaymentForm({ ...paymentForm, customer_id: e.target.value })}
            >
              <option value="">请选择客户</option>
              {customers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="回款金额（元）" required>
            <Input
              type="number"
              min="0"
              step="0.01"
              className="num"
              value={paymentForm.amount}
              onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="收款方式">
              <Select
                value={paymentForm.method}
                onChange={(e) => setPaymentForm({ ...paymentForm, method: e.target.value })}
              >
                {Object.entries(PAYMENT_METHOD_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="到账确认状态">
              <Select
                value={paymentForm.status}
                onChange={(e) => setPaymentForm({ ...paymentForm, status: e.target.value })}
              >
                <option value="confirmed">已确认到账</option>
                <option value="pending">待财务确认</option>
              </Select>
            </FormField>
          </div>
        </div>
      </FormDrawer>

      {/* 抽屉 4：申请开票 */}
      <FormDrawer
        open={activeDrawer === 'invoice'}
        title="申请开票"
        description="累计开票金额不可超过合同总额，超额将被系统自动拦截。"
        width="md"
        onClose={() => setActiveDrawer(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setActiveDrawer(null)}>
              取消
            </Button>
            <Button
              disabled={
                createInvoiceMutation.isPending ||
                !invoiceForm.invoice_title.trim() ||
                !invoiceForm.customer_id ||
                !invoiceForm.contract_id ||
                !invoiceForm.invoice_amount
              }
              onClick={() => createInvoiceMutation.mutate()}
            >
              {createInvoiceMutation.isPending ? '提交中…' : '提交开票申请'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="开票抬头" required>
            <Input
              placeholder="企业全称"
              value={invoiceForm.invoice_title}
              onChange={(e) => setInvoiceForm({ ...invoiceForm, invoice_title: e.target.value })}
            />
          </FormField>
          <FormField label="关联合同" required>
            <Select
              value={invoiceForm.contract_id}
              onChange={(e) => {
                const contractId = e.target.value;
                const contract = contracts.find((item) => item.id === contractId);
                setInvoiceForm({
                  ...invoiceForm,
                  contract_id: contractId,
                  customer_id: contract ? text(contract.data, 'customer_id') : invoiceForm.customer_id,
                });
              }}
            >
              <option value="">请选择合同</option>
              {contracts.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}（{formatMoney(item.data.contract_amount)}）
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="客户名称" required>
            <Select
              value={invoiceForm.customer_id}
              onChange={(e) => setInvoiceForm({ ...invoiceForm, customer_id: e.target.value })}
            >
              <option value="">请选择客户</option>
              {customers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="开票金额（元）" required>
              <Input
                type="number"
                min="0"
                step="0.01"
                className="num"
                value={invoiceForm.invoice_amount}
                onChange={(e) => setInvoiceForm({ ...invoiceForm, invoice_amount: e.target.value })}
              />
            </FormField>
            <FormField label="发票类型">
              <Select
                value={invoiceForm.invoice_type}
                onChange={(e) => setInvoiceForm({ ...invoiceForm, invoice_type: e.target.value })}
              >
                {Object.entries(INVOICE_TYPE_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
        </div>
      </FormDrawer>

      {/* 线索转化确认弹窗 */}
      <ConfirmDialog
        open={Boolean(convertConfirmLead)}
        title="确认将线索转化为正式客户"
        description={
          convertConfirmLead
            ? `将为「${convertConfirmLead.title}」创建正式客户档案、主联系人与初始商机，确认继续？`
            : ''
        }
        confirmLabel="确认转化"
        loading={convertMutation.isPending}
        onClose={() => setConvertConfirmLead(null)}
        onConfirm={() => {
          if (convertConfirmLead) convertMutation.mutate(convertConfirmLead);
        }}
      />

      {/* 释放客户至公海确认弹窗 */}
      <ConfirmDialog
        open={Boolean(releaseConfirmCustomer)}
        title="确认释放客户回公海池"
        description={
          releaseConfirmCustomer
            ? `释放「${releaseConfirmCustomer.title}」后，该客户将不再归属于您，其他销售成员可自由领取跟进。`
            : ''
        }
        tone="danger"
        confirmLabel="确认释放"
        loading={releaseMutation.isPending}
        onClose={() => setReleaseConfirmCustomer(null)}
        onConfirm={() => {
          if (releaseConfirmCustomer) releaseMutation.mutate(releaseConfirmCustomer.id);
        }}
      />
    </div>
  );
}
