import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Activity,
  AlertTriangle,
  DatabaseBackup,
  Download,
  FileArchive,
  HardDrive,
  KeyRound,
  RefreshCcw,
  ShieldCheck,
  UploadCloud,
  Users,
} from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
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
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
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

export default function SystemOpsPage() {
  const queryClient = useQueryClient();
  const [licenseKey, setLicenseKey] = useState('');
  const [restoreId, setRestoreId] = useState<string | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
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
      if (!restoreId) throw new Error('请选择备份');
      return operationsApi.restoreBackup(restoreId, restorePassword);
    },
    onSuccess: () => {
      toast.success('恢复完成，服务将按运维流程重启并重新校验健康状态');
      setRestorePassword('');
      setRestoreId(null);
    },
    onError: (error) => toast.error(error.message),
  });

  const startUpgrade = useMutation({
    mutationFn: async () => {
      if (!upgradeFile) throw new Error('请选择升级包');
      if (!/^[a-f0-9]{64}$/i.test(upgradeSha.trim())) throw new Error('请填写 64 位 SHA-256');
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
    onSuccess: () => toast.success('升级包上传并验签完成，可以触发升级'),
    onError: (error) => toast.error(error.message),
  });

  const applyUpgrade = useMutation({
    mutationFn: () => {
      if (!uploadId) throw new Error('请先上传并验签升级包');
      return operationsApi.applyUpgrade(uploadId);
    },
    onSuccess: (created) => {
      toast.success('升级任务已交给宿主机代理，正在轮询执行阶段');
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

  const licenseStatus = license.data;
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
            ? 'domain-events + kb'
            : '未配置 Redis 或队列空闲',
        icon: Activity,
      },
      {
        label: '24h 错误',
        value: metrics.data?.errors24h ?? 0,
        hint: '结果非 ok 的审计事件',
        icon: AlertTriangle,
      },
      {
        label: '磁盘剩余',
        value: metrics.data ? formatBytes(metrics.data.disk.freeBytes) : '—',
        hint: metrics.data ? `已用 ${metrics.data.disk.usedPercent}%` : '读取中',
        icon: HardDrive,
      },
    ],
    [metrics.data],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="运行监控与运维"
        description="授权、备份恢复、在线升级与脱敏诊断统一收口；在线升级只通过宿主机 atlas-upgrader，不挂 docker.sock。"
        actions={
          <div className="flex gap-2">
            <Button variant="outline" onClick={refreshAll}>
              <RefreshCcw className="h-4 w-4" /> 刷新
            </Button>
            <Button
              variant="outline"
              disabled={diagnostics.isPending}
              onClick={() => diagnostics.mutate()}
            >
              <Download className="h-4 w-4" /> 导出诊断包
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

      <div className="grid gap-4 xl:grid-cols-[1.1fr_0.9fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4" /> 离线授权
            </CardTitle>
            <CardDescription>
              Ed25519 签名离线校验；未导入自动进入 30 天试用，到期后 14 天宽限，超期仍可查询与导出。
            </CardDescription>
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
              <span className="text-sm text-ink-2">
                人工员工 {licenseStatus?.activeHumanUsers ?? 0} /{' '}
                {licenseStatus?.maxActiveUsers ?? 30}
              </span>
            </div>
            <div className="grid gap-2 text-sm sm:grid-cols-2">
              <Info label="客户" value={licenseStatus?.customerName ?? '试用客户'} />
              <Info label="到期时间" value={formatTime(licenseStatus?.expiresAt)} />
              <Info label="模块" value={(licenseStatus?.enabledModules ?? ['*']).join('、')} />
              <Info label="机器指纹" value={licenseStatus?.machineFingerprint ?? '—'} mono />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium text-ink" htmlFor="license-key">
                导入授权文件（Base64）
              </label>
              <textarea
                id="license-key"
                className="min-h-20 w-full rounded-control border border-line bg-surface px-3 py-2 font-mono text-xs text-ink outline-none focus:border-primary"
                placeholder="粘贴 atlas-license.txt 内容"
                value={licenseKey}
                onChange={(event) => setLicenseKey(event.target.value)}
              />
              <Button
                disabled={!licenseKey.trim() || importLicense.isPending}
                onClick={() => importLicense.mutate()}
              >
                <KeyRound className="h-4 w-4" /> {importLicense.isPending ? '校验中…' : '导入授权'}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <DatabaseBackup className="h-4 w-4" /> 备份与恢复
            </CardTitle>
            <CardDescription>
              每日 03:00 自动备份，默认保留 14 份；恢复必须二次输入当前管理员密码。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between rounded-control bg-muted px-3 py-2 text-sm">
              <div>
                <p className="font-medium text-ink">最近备份</p>
                <p className="text-xs text-ink-3">
                  {metrics.data?.lastBackup
                    ? `${metrics.data.lastBackup.filename} · ${formatTime(metrics.data.lastBackup.createdAt)}`
                    : '暂无备份'}
                </p>
              </div>
              <Button
                size="sm"
                disabled={createBackup.isPending}
                onClick={() => createBackup.mutate()}
              >
                {createBackup.isPending ? '备份中…' : '立即备份'}
              </Button>
            </div>
            <div className="max-h-64 space-y-2 overflow-auto pr-1">
              {(backups.data?.items ?? []).map((item) => (
                <BackupRow
                  key={item.id}
                  item={item}
                  onDownload={() => void operationsApi.downloadBackup(item.id, item.filename)}
                  onRestore={() => {
                    setRestoreId(item.id);
                    setRestorePassword('');
                  }}
                />
              ))}
              {!backups.data?.items.length && (
                <p className="py-4 text-center text-sm text-ink-3">暂无备份归档</p>
              )}
            </div>
            {restoreId && (
              <div className="space-y-2 rounded-control border border-danger/40 bg-danger/5 p-3">
                <p className="text-sm font-medium text-danger">
                  恢复会覆盖当前数据库，请确认已离线备份。
                </p>
                <input
                  type="password"
                  className="h-9 w-full rounded-control border border-line bg-surface px-3 text-sm outline-none focus:border-primary"
                  placeholder="输入当前管理员密码"
                  value={restorePassword}
                  onChange={(event) => setRestorePassword(event.target.value)}
                />
                <div className="flex gap-2">
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={!restorePassword || restore.isPending}
                    onClick={() => restore.mutate()}
                  >
                    {restore.isPending ? '恢复中…' : '确认恢复'}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setRestoreId(null)}>
                    取消
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileArchive className="h-4 w-4" /> 在线升级
          </CardTitle>
          <CardDescription>
            分片上传上限 8 MB/片、整包上限 4 GB；必须同时提供 SHA-256 与官方 Ed25519 签名。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 lg:grid-cols-[1fr_1fr]">
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Info label="当前版本" value={String(version.data?.appVersion ?? '—')} />
              <Info label="Node" value={String(version.data?.nodeVersion ?? '—')} />
              <Info label="升级代理" value={String(version.data?.upgradeAgentSocket ?? '—')} mono />
              <Info
                label="OpenClaw"
                value={version.data?.openclawConfigured ? '已配置' : '未配置'}
              />
            </div>
            <input
              type="file"
              accept=".tar.gz,.tgz,.zip"
              className="block w-full text-sm text-ink-2 file:mr-3 file:rounded-control file:border-0 file:bg-muted file:px-3 file:py-2 file:text-sm file:text-ink"
              onChange={(event) => setUpgradeFile(event.target.files?.[0] ?? null)}
            />
            <input
              className="h-9 w-full rounded-control border border-line bg-surface px-3 font-mono text-xs outline-none focus:border-primary"
              placeholder="升级包 SHA-256（64 位十六进制）"
              value={upgradeSha}
              onChange={(event) => setUpgradeSha(event.target.value)}
            />
            <textarea
              className="min-h-16 w-full rounded-control border border-line bg-surface px-3 py-2 font-mono text-xs outline-none focus:border-primary"
              placeholder="Ed25519 签名（Base64，来自 .sig 文件）"
              value={upgradeSignature}
              onChange={(event) => setUpgradeSignature(event.target.value)}
            />
            <input
              className="h-9 w-full rounded-control border border-line bg-surface px-3 text-sm outline-none focus:border-primary"
              placeholder="目标版本（可选，例如 1.2.0）"
              value={upgradeVersion}
              onChange={(event) => setUpgradeVersion(event.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!upgradeFile || startUpgrade.isPending}
                onClick={() => startUpgrade.mutate()}
              >
                <UploadCloud className="h-4 w-4" />
                {startUpgrade.isPending ? `上传 ${uploadProgress}%` : '上传并验签'}
              </Button>
              <Button
                variant="outline"
                disabled={!uploadId || applyUpgrade.isPending}
                onClick={() => applyUpgrade.mutate()}
              >
                {applyUpgrade.isPending ? '下发中…' : '触发升级'}
              </Button>
            </div>
            {startUpgrade.isPending && (
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            )}
          </div>
          <div className="rounded-control border border-line bg-muted/40 p-4">
            <p className="text-sm font-medium text-ink">升级任务</p>
            {job.data ? (
              <div className="mt-3 space-y-2 text-sm">
                <div className="flex items-center gap-2">
                  <StatusTag label={job.data.status} tone={jobTone(job.data.status)} />
                  <span className="text-ink-2">{job.data.stage}</span>
                </div>
                <p className="text-ink">{job.data.message ?? '等待宿主机代理回报'}</p>
                <p className="font-mono text-[11px] text-ink-3">{job.data.id}</p>
                <p className="text-xs text-ink-3">更新于 {formatTime(job.data.updatedAt)}</p>
              </div>
            ) : (
              <p className="mt-3 text-sm leading-6 text-ink-3">
                校验通过后，升级任务会先自动全量备份，再由宿主机代理加载新镜像、执行向前兼容迁移并做
                60 秒健康检查；失败自动回滚旧镜像。
              </p>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function Info({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-control bg-muted px-3 py-2">
      <p className="text-xs text-ink-3">{label}</p>
      <p className={cn('mt-1 truncate text-sm text-ink', mono && 'font-mono text-xs')}>{value}</p>
    </div>
  );
}

function BackupRow({
  item,
  onDownload,
  onRestore,
}: {
  item: BackupView;
  onDownload: () => void;
  onRestore: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-ink">{item.filename}</p>
        <p className="text-xs text-ink-3">
          {formatBytes(item.sizeBytes)} · {formatTime(item.createdAt)}
        </p>
      </div>
      <div className="flex items-center gap-1">
        <StatusTag
          label={item.status === 'completed' ? '可恢复' : item.status}
          tone={item.status === 'completed' ? 'success' : 'danger'}
        />
        <Button variant="ghost" size="sm" onClick={onDownload}>
          <Download className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="sm" onClick={onRestore}>
          恢复
        </Button>
      </div>
    </div>
  );
}

function jobTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (status === 'succeeded') return 'success';
  if (status === 'running' || status === 'queued') return 'info';
  if (status === 'rolled_back') return 'warning';
  if (status === 'failed') return 'danger';
  return 'neutral';
}
