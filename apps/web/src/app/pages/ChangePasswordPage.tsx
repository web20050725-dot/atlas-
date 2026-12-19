import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField, Input } from '@/components/ui/input';
import { authApi } from '@/features/auth/api';
import { useSessionStore } from '@/stores/session';

export default function ChangePasswordPage() {
  const navigate = useNavigate();
  const user = useSessionStore((state) => state.user);
  const setSession = useSessionStore((state) => state.setSession);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');

  const change = useMutation({
    mutationFn: () => authApi.changePassword({ currentPassword, newPassword }),
    onSuccess: (nextUser) => {
      setSession(nextUser);
      toast.success('密码已更新');
      navigate('/', { replace: true });
    },
    onError: (mutationError) => setError(mutationError.message),
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (newPassword.length < 12) {
      setError('新密码至少 12 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    change.mutate();
  }

  return (
    <main className="grid min-h-[calc(100vh-3.5rem)] place-items-center px-4 py-8">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5" /> 修改初始密码
          </CardTitle>
          <CardDescription>
            {user?.name ?? '当前账号'} 首次登录必须修改密码后才能进入系统。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={handleSubmit} noValidate>
            <FormField label="当前密码" required htmlFor="current-password">
              <Input
                id="current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                placeholder="请输入当前密码"
              />
            </FormField>
            <FormField
              label="新密码"
              required
              htmlFor="new-password"
              hint="至少 12 位，建议包含大小写字母、数字与符号"
            >
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                placeholder="请输入新密码"
              />
            </FormField>
            <FormField label="确认新密码" required htmlFor="confirm-password">
              <Input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="请再次输入新密码"
              />
            </FormField>
            {error ? (
              <p
                role="alert"
                className="rounded-control border border-danger/20 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                {error}
              </p>
            ) : null}
            <Button type="submit" className="w-full" disabled={change.isPending}>
              {change.isPending ? '正在保存…' : '保存并进入系统'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
