import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField, Input } from '@/components/ui/input';
import { authApi } from '@/features/auth/api';
import { systemApi, type BootstrapInput } from '@/features/system/api';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';
import { cn } from '@/lib/utils';

const steps = ['企业与租户', '管理员账号', '安全策略', '确认安装'];

export default function SetupPage() {
  const navigate = useNavigate();
  const setSession = useSessionStore((state) => state.setSession);
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<BootstrapInput>({
    tenantName: '',
    adminName: '',
    adminUsername: 'admin',
    adminPassword: '',
  });
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');

  const status = useQuery({
    queryKey: queryKeys.system.bootstrap,
    queryFn: systemApi.bootstrapStatus,
    retry: 0,
  });

  const bootstrap = useMutation({
    mutationFn: async () => {
      await systemApi.bootstrap(form);
      await authApi.login({ username: form.adminUsername, password: form.adminPassword });
      const user = await authApi.me();
      return user;
    },
    onSuccess: (user) => {
      setSession(user);
      toast.success('Atlas 初始化完成，已自动登录');
      navigate('/', { replace: true });
    },
    onError: (mutationError) => toast.error(mutationError.message),
  });

  function next() {
    setError('');
    if (step === 0 && form.tenantName.trim().length < 2) {
      setError('请填写至少 2 个字符的企业名称');
      return;
    }
    if (step === 1) {
      if (form.adminName.trim().length < 2) {
        setError('请填写管理员姓名');
        return;
      }
      if (!/^[a-zA-Z][a-zA-Z0-9_]{2,31}$/.test(form.adminUsername)) {
        setError('管理员账号需以字母开头，3–32 位字母、数字或下划线');
        return;
      }
    }
    if (step === 2) {
      if (form.adminPassword.length < 12) {
        setError('密码至少 12 位');
        return;
      }
      if (form.adminPassword !== confirmPassword) {
        setError('两次输入的密码不一致');
        return;
      }
    }
    setStep((prev) => Math.min(prev + 1, steps.length - 1));
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    if (step < steps.length - 1) {
      next();
    } else if (!bootstrap.isPending) {
      bootstrap.mutate();
    }
  }

  if (status.isLoading) {
    return (
      <main className="grid min-h-screen place-items-center">
        <div className="flex items-center gap-2 text-sm text-ink-2">
          <Loader2 className="h-4 w-4 animate-spin" /> 正在检查初始化状态…
        </div>
      </main>
    );
  }

  if (status.data?.initialized) {
    return (
      <main className="grid min-h-screen place-items-center px-4">
        <Card className="w-full max-w-md text-center">
          <CardHeader>
            <CheckCircle2 className="mx-auto h-10 w-10 text-success" />
            <CardTitle>系统已完成初始化</CardTitle>
            <CardDescription>
              {status.data.tenantName ?? '当前租户'} 已完成安装，无需重复执行。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button className="w-full" onClick={() => navigate('/login', { replace: true })}>
              前往登录
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <main className="min-h-screen px-4 py-10">
      <div className="mx-auto max-w-2xl space-y-5">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-full border border-white/15 bg-primary font-bold text-primary-foreground shadow-sm">
              A
            </span>
            <div>
              <p className="text-lg font-bold tracking-tight text-ink">Atlas 首次安装</p>
              <p className="text-xs text-ink-2">
                初始化完成后，账号、权限、配置版本与审计从第一天开始生效。
              </p>
            </div>
          </div>
          <Link
            to="/login"
            className="inline-flex items-center gap-1 text-[13px] font-medium text-ink-2 hover:text-ink"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回登录
          </Link>
        </header>

        <div className="grid grid-cols-4 gap-2">
          {steps.map((label, index) => (
            <div key={label} className="space-y-1.5">
              <div className={cn('h-1.5 rounded-full', index <= step ? 'bg-primary' : 'bg-line')} />
              <p
                className={cn(
                  'text-xs',
                  index === step ? 'font-semibold text-ink dark:text-primary' : 'text-ink-3',
                )}
              >
                {label}
              </p>
            </div>
          ))}
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{steps[step]}</CardTitle>
            <CardDescription>
              {step === 0
                ? '用于生成租户、默认组织与配置版本 v1。'
                : step === 1
                  ? '该账号将成为首个超级管理员，请妥善保管。'
                  : step === 2
                    ? '密码策略将作为租户默认策略，可在系统设置中调整。'
                    : '确认信息后写入数据库并锁定安装入口。'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={handleFormSubmit} noValidate>
              {step === 0 ? (
                <FormField label="企业 / 租户名称" required htmlFor="setup-tenant-name">
                  <Input
                    id="setup-tenant-name"
                    autoFocus
                    value={form.tenantName}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, tenantName: event.target.value }))
                    }
                    placeholder="例如：深圳阿特拉斯科技有限公司"
                  />
                </FormField>
              ) : null}

              {step === 1 ? (
                <>
                  <FormField label="管理员姓名" required htmlFor="setup-admin-name">
                    <Input
                      id="setup-admin-name"
                      autoFocus
                      value={form.adminName}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, adminName: event.target.value }))
                      }
                      placeholder="请输入姓名"
                    />
                  </FormField>
                  <FormField
                    label="管理员账号"
                    required
                    htmlFor="setup-admin-username"
                    hint="需以字母开头，3–32 位字母、数字或下划线"
                  >
                    <Input
                      id="setup-admin-username"
                      value={form.adminUsername}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, adminUsername: event.target.value }))
                      }
                      className="font-mono"
                    />
                  </FormField>
                </>
              ) : null}

              {step === 2 ? (
                <>
                  <FormField
                    label="初始密码"
                    required
                    htmlFor="setup-admin-password"
                    hint="至少 12 位，含大小写、数字与符号"
                  >
                    <Input
                      id="setup-admin-password"
                      autoFocus
                      type="password"
                      value={form.adminPassword}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, adminPassword: event.target.value }))
                      }
                      placeholder="请输入初始密码"
                    />
                  </FormField>
                  <FormField label="确认密码" required htmlFor="setup-confirm-password">
                    <Input
                      id="setup-confirm-password"
                      type="password"
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      placeholder="请再次输入初始密码"
                    />
                  </FormField>
                  <div className="flex items-start gap-2 rounded-control bg-muted px-3 py-2 text-xs leading-5 text-ink-2">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                    首次登录后强制修改密码；安装完成后该入口自动关闭。
                  </div>
                </>
              ) : null}

              {step === 3 ? (
                <dl className="space-y-3 text-sm">
                  {[
                    ['企业名称', form.tenantName],
                    ['管理员', `${form.adminName}（${form.adminUsername}）`],
                    ['初始密码', '已设置 · 首次登录后修改'],
                  ].map(([label, value]) => (
                    <div
                      key={label}
                      className="flex items-center justify-between border-b border-line pb-2"
                    >
                      <dt className="text-ink-2">{label}</dt>
                      <dd className="font-medium text-ink">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}

              {error ? (
                <p
                  role="alert"
                  className="rounded-control border border-danger/20 bg-danger/10 px-3 py-2 text-xs text-danger"
                >
                  {error}
                </p>
              ) : null}

              <div className="flex justify-between gap-2 pt-2">
                <Button
                  variant="outline"
                  disabled={step === 0 || bootstrap.isPending}
                  onClick={() => setStep((prev) => Math.max(prev - 1, 0))}
                >
                  上一步
                </Button>
                {step < steps.length - 1 ? (
                  <Button type="submit">
                    下一步 <ArrowRight className="h-4 w-4" />
                  </Button>
                ) : (
                  <Button type="submit" disabled={bootstrap.isPending}>
                    {bootstrap.isPending ? '正在安装…' : '开始安装'}
                  </Button>
                )}
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
