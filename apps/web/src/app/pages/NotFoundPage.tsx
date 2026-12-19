import { useNavigate } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export default function NotFoundPage() {
  const navigate = useNavigate();
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <Card className="w-full max-w-md">
        <CardContent className="flex flex-col items-center space-y-4 p-8 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-full bg-muted text-ink-2">
            <Compass className="h-6 w-6" aria-hidden="true" />
          </span>
          <p className="num text-4xl font-bold tracking-tight text-ink">404</p>
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-ink">页面不存在</h1>
            <p className="text-sm leading-6 text-ink-2">
              请检查访问地址是否正确，或点击下方按钮回到工作台重新进入。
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
