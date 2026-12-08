import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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

  function submit() {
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
    <main className="grid min-h-screen place-items-center bg-canvas px-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5" /> 修改初始密码
          </CardTitle>
          <CardDescription>
            {user?.name ?? '当前账号'} 首次登录必须修改密码后才能进入系统。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="block space-y-1 text-xs text-ink-2">
            当前密码
            <input
              type="password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              className="h-10 w-full rounded-control border border-line px-3 text-sm outline-none focus:border-primary"
            />
          </label>
          <label className="block space-y-1 text-xs text-ink-2">
            新密码
            <input
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              placeholder="至少 12 位，含大小写、数字与符号"
              className="h-10 w-full rounded-control border border-line px-3 text-sm outline-none focus:border-primary"
            />
          </label>
          <label className="block space-y-1 text-xs text-ink-2">
            确认新密码
            <input
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              className="h-10 w-full rounded-control border border-line px-3 text-sm outline-none focus:border-primary"
            />
          </label>
          {error ? (
            <p className="rounded-control bg-danger/10 px-3 py-2 text-xs text-danger">{error}</p>
          ) : null}
          <Button className="w-full" disabled={change.isPending} onClick={submit}>
            {change.isPending ? '正在保存…' : '保存并进入系统'}
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
