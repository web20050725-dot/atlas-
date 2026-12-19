import { Link, Navigate, useNavigate } from 'react-router-dom';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { loginRequestSchema, type LoginRequest } from '@atlas/shared-types';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useLoginMutation } from '@/features/auth/hooks';
import { useSessionStore } from '@/stores/session';

export default function LoginPage() {
  const status = useSessionStore((state) => state.status);
  const mutation = useLoginMutation();
  const navigate = useNavigate();
  const isDemoMode = import.meta.env.VITE_USE_MOCK === 'true';
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginRequest>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: isDemoMode ? { username: 'admin', password: 'atlas123' } : { username: '', password: '' },
  });

  if (status === 'authenticated') {
    return <Navigate to="/" replace />;
  }

  const onSubmit = (values: LoginRequest) => {
    mutation.mutate(values, {
      onSuccess: () => {
        toast.success('登录成功');
        const mustChange = useSessionStore.getState().user?.mustChangePassword;
        navigate(mustChange ? '/change-password' : '/', { replace: true });
      },
      onError: (error) => {
        toast.error(error.message);
      },
    });
  };

  return (
    <main className="grid min-h-screen lg:grid-cols-[1.1fr_0.9fr]">
      <section className="hidden flex-col justify-between border-r border-white/10 bg-[#18191C] p-12 text-white lg:flex">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-full bg-white font-bold text-[#18191C] shadow-sm">
            A
          </span>
          <div>
            <p className="text-lg font-semibold">Atlas</p>
            <p className="text-sm text-white/60">企业一体化管理平台</p>
          </div>
        </div>
        <div className="max-w-lg space-y-4">
          <p className="text-sm tracking-[0.2em] text-white/60">简单好用 · 随时可改</p>
          <h1 className="text-4xl font-semibold leading-tight">
            用对话和可视化，搭建属于你的组织、流程与业务系统。
          </h1>
          <p className="text-sm leading-7 text-white/70">
            报销、请假、采购、生产报工、库存与日常协同办公一站管齐；用对话就能调整审批流程与表单，改错了随时一键撤回。
          </p>
        </div>
        <p className="text-xs text-white/40">Atlas · 私有化部署 · 数据留在客户服务器</p>
      </section>

      <section className="flex items-center justify-center p-6">
        <Card className="w-full max-w-md">
          <CardHeader>
            <div className="mb-2 flex items-center gap-2.5 lg:hidden">
              <span className="grid h-8 w-8 place-items-center rounded-full bg-primary text-sm font-bold text-primary-foreground shadow-sm">
                A
              </span>
              <span className="text-[15px] font-bold tracking-tight text-ink">Atlas</span>
            </div>
            <CardTitle className="text-xl">登录 Atlas</CardTitle>
            <CardDescription>账号密码登录；首次安装请先完成初始化向导。</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={handleSubmit(onSubmit)} noValidate>
              <div className="space-y-2">
                <label className="text-sm font-medium text-ink" htmlFor="username">
                  账号
                </label>
                <Input
                  id="username"
                  autoComplete="username"
                  placeholder="请输入账号"
                  {...register('username')}
                />
                {errors.username ? (
                  <p className="text-xs text-danger">{errors.username.message}</p>
                ) : null}
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium text-ink" htmlFor="password">
                  密码
                </label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="请输入密码"
                  {...register('password')}
                />
                {errors.password ? (
                  <p className="text-xs text-danger">{errors.password.message}</p>
                ) : null}
              </div>

              {mutation.error ? (
                <p
                  role="alert"
                  className="rounded-control border border-danger/20 bg-danger/10 px-3 py-2 text-[13px] text-danger"
                >
                  {mutation.error.message}
                </p>
              ) : null}

              <Button className="w-full" type="submit" disabled={mutation.isPending}>
                {mutation.isPending ? '登录中…' : '登录'}
              </Button>
            </form>

            <div className="mt-5 space-y-2 rounded-control bg-muted px-3 py-2 text-xs leading-6 text-ink-2">
              <p>
                演示账号：<span className="font-medium text-ink">admin</span> /{' '}
                <span className="font-medium text-ink">atlas123</span>（仅用于本地演示模式，非正式生产账号）。
              </p>
              <p>
                首次部署？
                <Link to="/setup" className="font-medium text-primary hover:underline">
                  进入安装向导
                </Link>
              </p>
            </div>
          </CardContent>
        </Card>
      </section>
    </main>
  );
}
