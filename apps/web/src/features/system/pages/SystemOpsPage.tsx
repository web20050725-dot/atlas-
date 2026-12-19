import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Activity,
  AlertTriangle,
  Copy,
  DatabaseBackup,
  Download,
  FileArchive,
  HardDrive,
  KeyRound,
  RefreshCcw,
  RotateCcw,
  ShieldCheck,
  UploadCloud,
  Users,
} from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
  FormDrawer,
  FormField,
  Input,
  Modal,
  PageHeader,
  StatusTag,
  Textarea,
  type DataTableColumn,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { operationsApi, type BackupView, type LicenseStatus } from '@/features/system/api';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';

const PART_SIZE = 8 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function licenseTone(mode: LicenseStatus['mode']): 'success' | 'warning' | 'danger' | 'info' {
  if (mode === 'licensed') return 'success';
  if (mode === 'trial') return 'info';
  if (mode === 'grace') return 'warning';
  return 'danger';
}

function licenseLabel(mode: LicenseStatus['mode']): string {
  return { licensed: '已授权', trial: '试用期', grace: '宽限期', expired: '已过期' }[mode];
}

const JOB_STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  running: '升级中',
  succeeded: '升级成功',
  rolled_back: '已自动回滚',
  failed: '升级失败',
};

function jobTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (status === 'succeeded') return 'success';
  if (status === 'running' || status === 'queued') return 'info';
  if (status === 'rolled_back') return 'warning';
  if (status === 'failed') return 'danger';
  return 'neutral';
}

export default function SystemOpsPage() {
  const queryClient = useQueryClient();

  // 抽屉与弹窗状态（主页面不常驻写入表单）
  const [licenseDrawerOpen, setLicenseDrawerOpen] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');

  const [restoreTarget, setRestoreTarget] = useState<BackupView | null>(null);
  const [restorePassword, setRestorePassword] = useState('');

  const [upgradeDrawerOpen, setUpgradeDrawerOpen] = useState(false);
  const [confirmApplyUpgrade, setConfirmApplyUpgrade] = useState(false);
  const [upgradeFile, setUpgradeFile] = useState<File | null>(null);
  const [upgradeSha, setUpgradeSha] = useState('');
  const [upgradeSignature, setUpgradeSignature] = useState('');
  const [upgradeVersion, setUpgradeVersion] = useState('');
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);

  const license = useQuery({ queryKey: queryKeys.system.license, queryFn: operationsApi.license });
  const metrics = useQuery({ queryKey: queryKeys.system.metrics, queryFn: operationsApi.metrics });
  const backups = useQuery({ queryKey: queryKeys.system.backups, queryFn: operationsApi.backups });
  const version = useQuery({ queryKey: queryKeys.system.version, queryFn: operationsApi.version });
  const job = useQuery({
    queryKey: queryKeys.system.upgradeJob(jobId ?? ''),
    queryFn: () => {
      if (!jobId) throw new Error('缺少升级任务 ID');
      return operationsApi.upgradeJob(jobId);
    },
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'queued' || status === 'running' ? 3_000 : false;
    },
  });

  const importLicense = useMutation({
    mutationFn: () => operationsApi.importLicense(licenseKey.trim()),
    onSuccess: (result) => {
      toast.success(
        `授权已导入：${result.customerName ?? '客户'}，上限 ${result.maxActiveUsers} 人`,
      );
      setLicenseKey('');
      setLicenseDrawerOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.license });
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.metrics });
    },
    onError: (error) => toast.error(error.message),
  });

  const createBackup = useMutation({
    mutationFn: operationsApi.createBackup,
    onSuccess: (result) => {
      toast.success(`备份完成：${result.filename}`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.backups });
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.metrics });
    },
    onError: (error) => toast.error(error.message),
  });

  const restore = useMutation({
    mutationFn: () => {
      if (!restoreTarget) throw new Error('请选择要恢复的备份');
      if (!restorePassword.trim()) throw new Error('请输入当前管理员密码进行安全校验');
      return operationsApi.restoreBackup(restoreTarget.id, restorePassword);
    },
    onSuccess: () => {
      toast.success('恢复完成，服务将按运维流程重启并重新校验健康状态');
      setRestorePassword('');
      setRestoreTarget(null);
    },
    onError: (error) => toast.error(error.message),
  });

  const startUpgrade = useMutation({
    mutationFn: async () => {
      if (!upgradeFile) throw new Error('请选择升级包文件');
      if (!/^[a-f0-9]{64}$/i.test(upgradeSha.trim())) {
        throw new Error('请填写 64 位十六进制 SHA-256 校验值');
      }
      if (!upgradeSignature.trim()) throw new Error('请填写升级包 Ed25519 签名');
      const totalParts = Math.ceil(upgradeFile.size / PART_SIZE);
      const init = await operationsApi.initUpgrade({
        filename: upgradeFile.name,
        totalSize: upgradeFile.size,
        totalParts,
        sha256: upgradeSha.trim().toLowerCase(),
        signature: upgradeSignature.trim(),
        version: upgradeVersion.trim() || undefined,
      });
      setUploadId(init.uploadId);
      setUploadProgress(0);
      for (let partNo = 1; partNo <= totalParts; partNo += 1) {
        const start = (partNo - 1) * PART_SIZE;
        const end = Math.min(upgradeFile.size, start + PART_SIZE);
        const chunk = await upgradeFile.slice(start, end).arrayBuffer();
        await operationsApi.uploadUpgradePart(init.uploadId, partNo, chunk);
        setUploadProgress(Math.round((partNo / totalParts) * 100));
      }
      await operationsApi.completeUpgrade(init.uploadId, upgradeSha.trim().toLowerCase());
      return init;
    },
    onSuccess: () => {
      toast.success('升级包上传并验签完成，确认后即可触发升级');
      setUpgradeDrawerOpen(false);
    },
    onError: (error) => toast.error(error.message),
  });

  const applyUpgrade = useMutation({
    mutationFn: () => {
      if (!uploadId) throw new Error('请先上传并验签升级包');
      return operationsApi.applyUpgrade(uploadId);
    },
    onSuccess: (created) => {
      toast.success('升级任务已下发至宿主机代理，正在轮询执行阶段');
      setConfirmApplyUpgrade(false);
      setJobId(created.id);
    },
    onError: (error) => toast.error(error.message),
  });

  const diagnostics = useMutation({
    mutationFn: operationsApi.exportDiagnostics,
    onSuccess: () => toast.success('脱敏诊断包已导出'),
    onError: (error) => toast.error(error.message),
  });

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['system'] });
  };

  const copyFingerprint = async () => {
    const fingerprint = license.data?.machineFingerprint;
    if (!fingerprint) return;
    try {
      await navigator.clipboard.writeText(fingerprint);
      toast.success('已复制机器指纹');
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  };

  const licenseStatus = license.data;
  const backupItems = useMemo(() => backups.data?.items ?? [], [backups.data?.items]);

  const metricCards = useMemo(
    () => [
      {
        label: '在线用户',
        value: metrics.data?.onlineUsers ?? 0,
        hint: '最近 15 分钟活跃会话',
        icon: Users,
      },
      {
        label: '队列积压',
        value: metrics.data?.queueBacklog ?? 0,
        hint:
          metrics.data?.queue && Object.keys(metrics.data.queue).length > 0
            ? '事件队列与知识库任务'
            : '队列空闲',
        icon: Activity,
      },
      {
        label: '24 小时异常',
        value: metrics.data?.errors24h ?? 0,
        hint: '非正常结束的审计事件',
        icon: AlertTriangle,
      },
      {
        label: '磁盘剩余空间',
        value: metrics.data ? formatBytes(metrics.data.disk.freeBytes) : '—',
        hint: metrics.data ? `已用 ${metrics.data.disk.usedPercent}%` : '读取中',
        icon: HardDrive,
      },
    ],
    [metrics.data],
  );

  const backupColumns: DataTableColumn<BackupView>[] = useMemo(
    () => [
      {
        id: 'filename',
        header: '备份归档文件',
        cell: ({ row }) => (
          <span className="font-mono text-sm font-medium text-ink">{row.original.filename}</span>
        ),
      },
      {
        id: 'size',
        header: '文件大小',
        cell: ({ row }) => <span className="num text-ink-2">{formatBytes(row.original.sizeBytes)}</span>,
      },
      {
        id: 'createdAt',
        header: '备份时间',
        cell: ({ row }) => <span className="num text-ink-2">{formatTime(row.original.createdAt)}</span>,
      },
      {
        id: 'status',
        header: '状态',
        cell: ({ row }) => (
          <StatusTag
            label={row.original.status === 'completed' ? '可恢复' : '异常'}
            tone={row.original.status === 'completed' ? 'success' : 'danger'}
          />
        ),
      },
      {
        id: 'actions',
        header: '操作',
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void operationsApi.downloadBackup(row.original.id, row.original.filename)
              }
            >
              <Download className="h-3.5 w-3.5" /> 下载
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={row.original.status !== 'completed'}
              onClick={() => {
                setRestoreTarget(row.original);
                setRestorePassword('');
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" /> 恢复
            </Button>
          </div>
        ),
      },
    ],
    [],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="运行监控与运维"
        description="授权管理、自动备份恢复、离线签名包在线升级与脱敏诊断统一收口，保障私有化实例稳定运行。"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={refreshAll}>
              <RefreshCcw className="h-4 w-4" /> 刷新状态
            </Button>
            <Button
              variant="outline"
              disabled={diagnostics.isPending}
              onClick={() => diagnostics.mutate()}
            >
              <Download className="h-4 w-4" /> 导出脱敏诊断包
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {metricCards.map((item) => {
          const Icon = item.icon;
          return (
            <Card key={item.label}>
              <CardContent className="flex items-start justify-between pt-5">
                <div>
                  <p className="text-sm text-ink-2">{item.label}</p>
                  <p className="mt-1 text-2xl font-semibold text-ink num">{item.value}</p>
                  <p className="mt-1 text-xs text-ink-3">{item.hint}</p>
                </div>
                <div className="rounded-control bg-muted p-2 text-primary">
                  <Icon className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-primary" /> 离线授权
              </CardTitle>
              <CardDescription>
                支持 Ed25519 签名离线校验；到期后享 14 天宽限期，超期仍保留只读与导出能力。
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => setLicenseDrawerOpen(true)}>
              <KeyRound className="h-3.5 w-3.5" /> 导入授权
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusTag
                label={licenseStatus ? licenseLabel(licenseStatus.mode) : '读取中'}
                tone={licenseStatus ? licenseTone(licenseStatus.mode) : 'neutral'}
              />
              {licenseStatus?.expiringSoon && (
                <StatusTag label={`${licenseStatus.daysRemaining} 天后到期`} tone="warning" />
              )}
              <span className="text-sm text-ink-2 num">
                在职员工 {licenseStatus?.activeHumanUsers ?? 0} /{' '}
                {licenseStatus?.maxActiveUsers ?? 30}
              </span>
            </div>
            <div className="grid gap-2.5 text-sm sm:grid-cols-2">
              <Info label="授权客户" value={licenseStatus?.customerName ?? '试用客户'} />
              <Info label="到期时间" value={formatTime(licenseStatus?.expiresAt)} />
              <Info label="已启用模块" value={(licenseStatus?.enabledModules ?? ['全部模块']).join('、')} />
              <div className="rounded-control bg-muted/60 px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-ink-3">机器指纹</p>
                  {licenseStatus?.machineFingerprint && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                      onClick={() => void copyFingerprint()}
                    >
                      <Copy className="h-3 w-3" /> 复制
                    </button>
                  )}
                </div>
                <p className="mt-1 truncate font-mono text-xs text-ink">
                  {licenseStatus?.machineFingerprint ?? '—'}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <FileArchive className="h-4 w-4 text-primary" /> 版本与在线升级
              </CardTitle>
              <CardDescription>
                通过宿主机受控代理执行升级，升级前自动全量备份，健康检查失败自动回滚。
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => setUpgradeDrawerOpen(true)}>
                <UploadCloud className="h-3.5 w-3.5" /> 上传升级包
              </Button>
              <Button
                size="sm"
                disabled={!uploadId || applyUpgrade.isPending}
                onClick={() => setConfirmApplyUpgrade(true)}
              >
                {applyUpgrade.isPending ? '下发中…' : '触发升级'}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2.5 sm:grid-cols-2">
              <Info label="当前版本" value={String(version.data?.appVersion ?? '—')} />
              <Info label="运行环境 Node" value={String(version.data?.nodeVersion ?? '—')} />
              <Info label="宿主机代理" value={String(version.data?.upgradeAgentSocket ?? '—')} mono />
              <Info
                label="微信网关"
                value={version.data?.openclawConfigured ? '已配置' : '未配置'}
              />
            </div>

            <div className="rounded-control border border-line bg-muted/40 p-3.5">
              <p className="text-xs font-medium text-ink-2">升级任务状态</p>
              {job.data ? (
                <div className="mt-2 space-y-1.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusTag
                      label={JOB_STATUS_LABELS[job.data.status] ?? job.data.status}
                      tone={jobTone(job.data.status)}
                    />
                    <span className="text-ink-2">{job.data.stage}</span>
                  </div>
                  <p className="text-ink">{job.data.message ?? '等待宿主机代理回报'}</p>
                  <p className="text-xs text-ink-3 num">
                    任务编号：<span className="font-mono">{job.data.id}</span> · 更新于{' '}
                    {formatTime(job.data.updatedAt)}
                  </p>
                </div>
              ) : uploadId ? (
                <p className="mt-2 text-sm text-success">
                  升级包已完成上传与签名校验，请点击右上角「触发升级」开始执行。
                </p>
              ) : (
                <p className="mt-2 text-xs leading-5 text-ink-3">
                  校验通过后，升级任务会先自动全量备份，再加载新镜像、执行向前兼容迁移并做 60 秒健康检查。
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <DatabaseBackup className="h-4 w-4 text-primary" /> 数据备份与恢复
            </CardTitle>
            <CardDescription>
              每日自动备份，默认保留 14 份；恢复操作会覆盖当前数据，必须二次输入当前管理员密码。
            </CardDescription>
          </div>
          <Button disabled={createBackup.isPending} onClick={() => createBackup.mutate()}>
            <DatabaseBackup className="h-4 w-4" />
            {createBackup.isPending ? '备份中…' : '立即创建备份'}
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {metrics.data?.lastBackup && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-muted/60 px-3.5 py-2.5 text-xs text-ink-2">
              <span>
                最近一次备份：
                <span className="font-mono font-medium text-ink">
                  {metrics.data.lastBackup.filename}
                </span>
              </span>
              <span className="num text-ink-3">{formatTime(metrics.data.lastBackup.createdAt)}</span>
            </div>
          )}
          <DataTable
            columns={backupColumns}
            data={backupItems}
            rowKey={(row) => row.id}
            loading={backups.isLoading}
            emptyTitle="暂无备份归档"
            emptyDescription="点击右上角「立即创建备份」可手动生成当前数据库的全量备份。"
          />
        </CardContent>
      </Card>

      <FormDrawer
        open={licenseDrawerOpen}
        onClose={() => setLicenseDrawerOpen(false)}
        title="导入离线授权文件"
        description="粘贴从官方签发的 atlas-license.txt（Base64 文本）完成离线签名校验与授权激活。"
        footer={
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setLicenseDrawerOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!licenseKey.trim() || importLicense.isPending}
              onClick={() => importLicense.mutate()}
            >
              <KeyRound className="h-4 w-4" /> {importLicense.isPending ? '校验中…' : '校验并导入'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="rounded-control bg-muted/60 p-3 text-xs leading-6 text-ink-2">
            当前机器指纹：
            <span className="ml-1 break-all font-mono text-ink">
              {licenseStatus?.machineFingerprint ?? '—'}
            </span>
          </div>
          <FormField
            label="授权文件内容（Base64）"
            required
            hint="请完整粘贴官方提供的 Base64 授权串，不要包含额外空行"
          >
            <Textarea
              rows={8}
              className="font-mono text-xs"
              placeholder="粘贴 atlas-license.txt 内容"
              value={licenseKey}
              onChange={(event) => setLicenseKey(event.target.value)}
            />
          </FormField>
        </div>
      </FormDrawer>

      <FormDrawer
        open={upgradeDrawerOpen}
        onClose={() => setUpgradeDrawerOpen(false)}
        width="md"
        title="上传并验签离线升级包"
        description="分片上传上限 8 MB/片、整包上限 4 GB；必须同时提供 SHA-256 校验值与官方 Ed25519 签名。"
        footer={
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setUpgradeDrawerOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!upgradeFile || startUpgrade.isPending}
              onClick={() => startUpgrade.mutate()}
            >
              <UploadCloud className="h-4 w-4" />
              {startUpgrade.isPending ? `上传中 ${uploadProgress}%` : '上传并验签'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="选择升级包文件" required hint="支持 .tar.gz、.tgz、.zip 格式">
            <input
              type="file"
              accept=".tar.gz,.tgz,.zip"
              className="block w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink-2 file:mr-3 file:rounded-control file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-ink"
              onChange={(event) => setUpgradeFile(event.target.files?.[0] ?? null)}
            />
          </FormField>
          <FormField label="SHA-256 校验值" required hint="64 位十六进制字符串">
            <Input
              className="font-mono text-xs"
              placeholder="例如 9f86d081884c7d659a2feaa0c55ad015..."
              value={upgradeSha}
              onChange={(event) => setUpgradeSha(event.target.value)}
            />
          </FormField>
          <FormField label="官方 Ed25519 签名（Base64）" required hint="来自随包提供的 .sig 文件">
            <Textarea
              rows={4}
              className="font-mono text-xs"
              placeholder="粘贴 .sig 文件中的 Base64 签名"
              value={upgradeSignature}
              onChange={(event) => setUpgradeSignature(event.target.value)}
            />
          </FormField>
          <FormField label="目标版本号（可选）" hint="用于升级记录留痕，例如 1.2.0">
            <Input
              placeholder="例如 1.2.0"
              value={upgradeVersion}
              onChange={(event) => setUpgradeVersion(event.target.value)}
            />
          </FormField>
          {startUpgrade.isPending && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-ink-2 num">
                <span>正在分片上传并校验签名</span>
                <span>{uploadProgress}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}
        </div>
      </FormDrawer>

      <Modal
        open={Boolean(restoreTarget)}
        onClose={() => {
          setRestoreTarget(null);
          setRestorePassword('');
        }}
        width="sm"
        title="确认恢复数据备份？"
        description="高危操作：恢复将使用所选备份全量覆盖当前数据库，请在业务低峰期并确认已完成离线备份后再继续。"
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => {
                setRestoreTarget(null);
                setRestorePassword('');
              }}
            >
              取消
            </Button>
            <Button
              variant="danger"
              disabled={!restorePassword.trim() || restore.isPending}
              onClick={() => restore.mutate()}
            >
              {restore.isPending ? '恢复中…' : '确认覆盖并恢复'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {restoreTarget && (
            <div className="rounded-control border border-danger/30 bg-danger/5 p-3 text-xs leading-5 text-ink">
              <p className="font-medium text-danger">目标备份：{restoreTarget.filename}</p>
              <p className="mt-1 text-ink-2 num">
                备份时间：{formatTime(restoreTarget.createdAt)} · 大小：
                {formatBytes(restoreTarget.sizeBytes)}
              </p>
            </div>
          )}
          <FormField label="当前管理员密码" required hint="用于高危恢复操作的身份二次核验">
            <Input
              type="password"
              autoComplete="current-password"
              placeholder="请输入当前管理员登录密码"
              value={restorePassword}
              onChange={(event) => setRestorePassword(event.target.value)}
            />
          </FormField>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmApplyUpgrade}
        title="确认触发系统在线升级？"
        description="宿主机代理将先自动创建全量备份，随后切换新镜像并执行健康检查；期间服务可能短暂中断 10–30 秒，失败会自动回滚。"
        summary={{
          label: '升级包状态',
          value: upgradeVersion ? `目标版本 ${upgradeVersion}` : '已验签升级包就绪',
        }}
        confirmLabel="确认触发升级"
        tone="danger"
        loading={applyUpgrade.isPending}
        onClose={() => setConfirmApplyUpgrade(false)}
        onConfirm={() => applyUpgrade.mutate()}
      />
    </div>
  );
}

function Info({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-control bg-muted/60 px-3 py-2">
      <p className="text-xs text-ink-3">{label}</p>
      <p className={cn('mt-1 truncate text-sm text-ink', mono && 'font-mono text-xs')}>{value}</p>
    </div>
  );
}
