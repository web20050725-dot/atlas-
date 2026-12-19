import { useNavigate } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export default function ForbiddenPage() {
  const navigate = useNavigate();
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <Card className="w-full max-w-md">
        <CardContent className="flex flex-col items-center space-y-4 p-8 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-full bg-warning/10 text-warning">
            <ShieldAlert className="h-6 w-6" aria-hidden="true" />
          </span>
          <p className="num text-4xl font-bold tracking-tight text-ink">403</p>
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-ink">没有访问权限</h1>
            <p className="text-sm leading-6 text-ink-2">
              当前账号暂无该页面的访问权限，如需开通请联系企业配置管理员为您分配角色。
            </p>
          </div>
          <div className="flex items-center justify-center gap-2.5 pt-2">
            <Button onClick={() => navigate('/')}>回到工作台</Button>
            <Button variant="outline" onClick={() => window.history.back()}>
              返回上一页
            </Button>
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
