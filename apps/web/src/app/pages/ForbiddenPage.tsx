import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';

export default function ForbiddenPage() {
  return (
    <main className="grid min-h-screen place-items-center bg-canvas p-6">
      <div className="max-w-md space-y-4 text-center">
        <p className="text-sm font-medium text-ink-3">403</p>
        <h1 className="text-2xl font-semibold text-ink">没有访问权限</h1>
        <p className="text-sm leading-6 text-ink-2">
          当前账号没有该页面的权限码。请联系配置管理员调整角色权限。
        </p>
        <Button onClick={() => window.history.back()}>返回上一页</Button>
        <div>
          <Link className="text-sm text-primary hover:underline" to="/">
            回到工作台
          </Link>
        </div>
      </div>
    </main>
  );
}
