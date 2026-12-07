import { Link } from 'react-router-dom';

export default function NotFoundPage() {
  return (
    <main className="grid min-h-screen place-items-center bg-canvas p-6">
      <div className="max-w-md space-y-4 text-center">
        <p className="text-sm font-medium text-ink-3">404</p>
        <h1 className="text-2xl font-semibold text-ink">页面不存在</h1>
        <p className="text-sm leading-6 text-ink-2">请检查地址，或回到工作台重新进入。</p>
        <Link className="text-sm text-primary hover:underline" to="/">
          回到工作台
        </Link>
      </div>
    </main>
  );
}
